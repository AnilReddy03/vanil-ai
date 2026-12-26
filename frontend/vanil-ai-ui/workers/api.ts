interface AssetsBinding {
  fetch(request: Request): Promise<Response>;
}

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: AssetsBinding;
  CHAT_RATE_LIMITER?: RateLimitBinding;
  BACKEND_ORIGIN?: string;
  VANIL_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

interface ChatRequestPayload {
  message: string;
  turnstileToken?: string;
}

interface ChatResponsePayload {
  model: string;
  response: string;
}

interface TurnstileVerifyResponse {
  success: boolean;
  'error-codes'?: string[];
}

const CHAT_PATH = '/api/v1/chat';
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_MESSAGE_LENGTH = 4000;
const UPSTREAM_TIMEOUT_MS = 55_000;
const TURNSTILE_TIMEOUT_MS = 10_000;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === CHAT_PATH) {
      return handleChatRequest(request, url, env);
    }

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return jsonResponse(404, {
        error: 'Not Found',
        message: 'API endpoint not found.'
      });
    }

    return env.ASSETS.fetch(request);
  }
};

async function handleChatRequest(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse(
      405,
      {
        error: 'Method Not Allowed',
        message: 'Only POST requests are supported on this endpoint.'
      },
      { Allow: 'POST' }
    );
  }

  if (!isAllowedOrigin(request, url, env.ALLOWED_ORIGINS)) {
    return jsonResponse(403, {
      error: 'Forbidden',
      message: 'Cross-origin request rejected.'
    });
  }

  const contentType = (request.headers.get('Content-Type') ?? '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return jsonResponse(415, {
      error: 'Unsupported Media Type',
      message: 'Content-Type must be application/json.'
    });
  }

  const clientIp = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (env.CHAT_RATE_LIMITER) {
    const { success } = await env.CHAT_RATE_LIMITER.limit({ key: clientIp });
    if (!success) {
      return jsonResponse(
        429,
        {
          error: 'Too Many Requests',
          message: 'Rate limit exceeded. Please wait before sending another message.'
        },
        { 'Retry-After': '60' }
      );
    }
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      return jsonResponse(400, {
        error: 'Bad Request',
        message: 'Invalid Content-Length header.'
      });
    }
    if (parsedLength > MAX_REQUEST_BYTES) {
      return jsonResponse(413, {
        error: 'Payload Too Large',
        message: `Request body must not exceed ${MAX_REQUEST_BYTES} bytes.`
      });
    }
  }

  const rawBody = await readBodyWithLimit(request, MAX_REQUEST_BYTES);
  if (rawBody === null) {
    return jsonResponse(413, {
      error: 'Payload Too Large',
      message: `Request body must not exceed ${MAX_REQUEST_BYTES} bytes.`
    });
  }

  const parsedPayload = parseAndValidatePayload(rawBody);
  if (parsedPayload.error) {
    return jsonResponse(400, {
      error: 'Bad Request',
      message: parsedPayload.error
    });
  }

  const payload = parsedPayload.value!;

  if (env.TURNSTILE_SECRET_KEY) {
    const token =
      request.headers.get('cf-turnstile-response') ??
      payload.turnstileToken ??
      '';
    const turnstileOk = await verifyTurnstile(env.TURNSTILE_SECRET_KEY, token, clientIp);
    if (!turnstileOk) {
      return jsonResponse(403, {
        error: 'Forbidden',
        message: 'Security verification failed.'
      });
    }
  }

  const apiKey = env.VANIL_API_KEY?.trim();
  const targetUrl = resolveBackendChatUrl(env.BACKEND_ORIGIN);
  if (!apiKey || !targetUrl) {
    console.error('Worker misconfigured: missing or invalid BACKEND_ORIGIN or VANIL_API_KEY secret.');
    return jsonResponse(503, {
      error: 'Service Unavailable',
      message: 'VANIL AI backend is not configured right now.'
    });
  }

  return forwardToBackend(targetUrl, apiKey, payload.message);
}

function isAllowedOrigin(request: Request, url: URL, configuredOrigins?: string): boolean {
  const originHeader = request.headers.get('Origin');
  if (!originHeader) {
    return true;
  }

  if (originHeader === url.origin) {
    return true;
  }

  if (!configuredOrigins) {
    return false;
  }

  const allowlist = configuredOrigins
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);

  return allowlist.includes(originHeader);
}

async function readBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) {
    return '';
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function parseAndValidatePayload(
  rawBody: string
): { value?: ChatRequestPayload; error?: string } {
  if (!rawBody.trim()) {
    return { error: 'Request body cannot be empty.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { error: 'Malformed JSON request body.' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { error: 'Request body must be a JSON object.' };
  }

  const record = parsed as Record<string, unknown>;
  const rawMessage = record['message'];

  if (typeof rawMessage !== 'string') {
    return { error: 'Field "message" must be a string.' };
  }

  const message = rawMessage.trim();
  if (message.length === 0) {
    return { error: 'Message cannot be empty.' };
  }

  if (message.length > MAX_MESSAGE_LENGTH) {
    return { error: `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.` };
  }

  const turnstileToken =
    typeof record['turnstileToken'] === 'string'
      ? record['turnstileToken']
      : undefined;

  return { value: { message, turnstileToken } };
}

function resolveBackendChatUrl(rawOrigin?: string): URL | null {
  if (!rawOrigin) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin.trim());
  } catch {
    return null;
  }

  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== '/' && parsed.pathname !== '')
  ) {
    return null;
  }

  const isLoopbackHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');

  if (parsed.protocol !== 'https:' && !isLoopbackHttp) {
    return null;
  }

  const target = new URL(CHAT_PATH, parsed.origin);
  if (target.origin !== parsed.origin || target.pathname !== CHAT_PATH) {
    return null;
  }

  return target;
}

async function verifyTurnstile(secretKey: string, token: string, remoteIp: string): Promise<boolean> {
  if (!token || token.length > 2048) {
    return false;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TURNSTILE_TIMEOUT_MS);

  try {
    const formData = new URLSearchParams();
    formData.set('secret', secretKey);
    formData.set('response', token);
    if (remoteIp !== 'unknown') {
      formData.set('remoteip', remoteIp);
    }

    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
      signal: controller.signal
    });

    if (!res.ok) {
      return false;
    }

    const data = (await res.json()) as TurnstileVerifyResponse;
    return data.success === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function forwardToBackend(
  targetUrl: URL,
  apiKey: string,
  message: string
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstreamResponse = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Vanil-Api-Key': apiKey
      },
      body: JSON.stringify({ message }),
      signal: controller.signal,
      redirect: 'manual'
    });

    if (upstreamResponse.ok) {
      let data: unknown;
      try {
        data = await upstreamResponse.json();
      } catch {
        return jsonResponse(502, {
          error: 'Bad Gateway',
          message: 'Received an invalid response from the AI backend.'
        });
      }

      if (
        typeof data !== 'object' ||
        data === null ||
        typeof (data as ChatResponsePayload).model !== 'string' ||
        typeof (data as ChatResponsePayload).response !== 'string'
      ) {
        return jsonResponse(502, {
          error: 'Bad Gateway',
          message: 'Received an unexpected response format from the AI backend.'
        });
      }

      const safeBody: ChatResponsePayload = {
        model: (data as ChatResponsePayload).model,
        response: (data as ChatResponsePayload).response
      };

      return jsonResponse(200, safeBody);
    }

    if (upstreamResponse.status === 429) {
      return jsonResponse(
        429,
        {
          error: 'Too Many Requests',
          message: 'AI model is busy processing another request. Please retry shortly.'
        },
        { 'Retry-After': '5' }
      );
    }

    if (upstreamResponse.status === 400) {
      return jsonResponse(400, {
        error: 'Bad Request',
        message: 'Invalid chat request.'
      });
    }

    if (upstreamResponse.status === 401 || upstreamResponse.status === 403) {
      console.error(`Backend rejected Worker credentials with HTTP ${upstreamResponse.status}.`);
      return jsonResponse(502, {
        error: 'Bad Gateway',
        message: 'Unable to authenticate with the AI backend.'
      });
    }

    if (upstreamResponse.status === 504) {
      return jsonResponse(504, {
        error: 'Gateway Timeout',
        message: 'The local AI model took too long to respond.'
      });
    }

    return jsonResponse(502, {
      error: 'Bad Gateway',
      message: 'The local AI backend is currently unavailable.'
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return jsonResponse(504, {
        error: 'Gateway Timeout',
        message: 'Timed out waiting for the local AI model.'
      });
    }

    return jsonResponse(502, {
      error: 'Bad Gateway',
      message: 'Unable to reach the local AI backend tunnel.'
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders
    }
  });
}
