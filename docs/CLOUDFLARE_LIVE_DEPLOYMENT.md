# VANIL AI — Cloudflare Live Public Deployment Guide

This guide explains how to expose your existing public Angular frontend at `https://vanil-ai.anilreddy-vasantham.workers.dev` to your locally running **Spring Boot 4.2.1** backend and **Ollama (`qwen2.5:3b`)** model on Windows 11 (8 GB RAM), using only free-tier Cloudflare features and keeping all AI inference on your laptop.

---

## 1. Architecture Overview

```text
Public users
    |
    v
Cloudflare Workers (https://vanil-ai.anilreddy-vasantham.workers.dev)
  - Static Angular assets (served directly via ASSETS binding)
  - Secure API Proxy (workers/api.ts, POST /api/v1/chat only)
      * Per-IP rate limiting (CHAT_RATE_LIMITER: 10 req / 60s per PoP)
      * Request validation, 16 KB body cap, 4000 char message cap
      * Optional Turnstile verification
      * 55 s timeout + no redirect following + open-proxy prevention
      * Injects X-Vanil-Api-Key from Worker secret
    |
    v
Cloudflare Quick Tunnel (https://<random>.trycloudflare.com)
  - Exposes ONLY http://127.0.0.1:8080
  - NEVER exposes Ollama port 11434
    |
    v
Spring Boot on laptop (127.0.0.1:8080)
  - ApiKeyFilter (constant-time X-Vanil-Api-Key verification -> 401)
  - Bean Validation (@NotBlank, @Size(max = 4000))
  - Semaphore concurrency guard (default: 1 concurrent inference)
  - Connect timeout 5 s, read timeout 60 s
    |
    v
Ollama (127.0.0.1:11434)
    |
    v
Qwen 2.5 3B (local inference)
```

---

## 2. Security & Secret Inventory

Never commit any secret to Git, Angular files, `wrangler.jsonc`, or `application.yml`.

| Variable / Secret | Where it lives | Purpose |
| --- | --- | --- |
| `VANIL_API_KEY` | Windows PowerShell session env var (for Spring Boot & local `ng serve`) | Authenticates `/api/**` requests via `X-Vanil-Api-Key` header |
| `VANIL_API_KEY` | Cloudflare Worker secret (`wrangler secret put VANIL_API_KEY`) | Sent by `workers/api.ts` to Spring Boot; **must match** the laptop env var |
| `BACKEND_ORIGIN` | Cloudflare Worker secret (`wrangler secret put BACKEND_ORIGIN`) | Exact Quick Tunnel origin, e.g. `https://<random>.trycloudflare.com` (no trailing path) |
| `TURNSTILE_SECRET_KEY` | Optional Cloudflare Worker secret | Enables Cloudflare Turnstile verification in `workers/api.ts` when set |
| `ALLOWED_ORIGINS` | Optional Cloudflare Worker secret/var | Comma-separated extra allowed `Origin` values (same-origin is always allowed) |

### Optional Spring Boot Environment Variables

All have safe defaults in `vanil-ai-backend/src/main/resources/application.yml`:

- `SERVER_ADDRESS` (default: `127.0.0.1` — binds loopback only so LAN devices cannot reach port 8080)
- `VANIL_MAX_CONCURRENT_REQUESTS` (default: `1` — protects an 8 GB RAM laptop from parallel Ollama OOMs)
- `OLLAMA_BASE_URL` (default: `http://localhost:11434`)
- `OLLAMA_MODEL` (default: `qwen2.5:3b`)
- `OLLAMA_CONNECT_TIMEOUT_MS` (default: `5000`)
- `OLLAMA_READ_TIMEOUT_MS` (default: `60000`)

---

## 3. Prerequisites & Installation (Windows 11)

Open PowerShell and verify existing tools:

```powershell
java -version
mvn -v
node -v
npm -v
ollama --version
```

### Install `cloudflared` (for Cloudflare Tunnel)

```powershell
winget install --id Cloudflare.cloudflared -e
```

Close and reopen PowerShell, then verify:

```powershell
cloudflared --version
```

### Verify Ollama and `qwen2.5:3b`

Ensure Ollama is running (it binds to `127.0.0.1:11434` by default — **do not** set `OLLAMA_HOST=0.0.0.0`):

```powershell
ollama list
```

If `qwen2.5:3b` is not yet pulled:

```powershell
ollama pull qwen2.5:3b
```

---

## 4. Generate a Strong API Key

In PowerShell, generate a 32-byte cryptographically random secret (keep it private):

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$env:VANIL_API_KEY = [Convert]::ToBase64String($bytes)
Write-Host "Key length: $($env:VANIL_API_KEY.Length) characters"
```

Keep that key handy for the current PowerShell session (and store it in your personal password manager if you want to reuse it across restarts). To paste it cleanly into Cloudflare later without printing it on screen:

```powershell
Set-Clipboard -Value $env:VANIL_API_KEY
```

---

## 5. Start Local Services

### Terminal 1 — Ollama

If the Ollama desktop app is not already running:

```powershell
ollama serve
```

> Confirm port `11434` is local-only and **never** point `cloudflared` at port `11434`.

### Terminal 2 — Spring Boot Backend

In PowerShell, set `VANIL_API_KEY` (if not already set in that window) and start Spring Boot:

```powershell
cd C:\Development\VANIL-AI\vanil-ai-backend
$env:VANIL_API_KEY = "<paste-your-strong-api-key>"
mvn spring-boot:run
```

If `VANIL_API_KEY` is blank or missing, Spring Boot **intentionally fails to start** (fail-closed security).

### Optional Local Frontend Development (Terminal 3)

Because `ChatService` calls relative `/api/v1/chat` and `proxy.conf.js` injects `X-Vanil-Api-Key` from `$env:VANIL_API_KEY` inside the dev server process:

```powershell
cd C:\Development\VANIL-AI\frontend\vanil-ai-ui
$env:VANIL_API_KEY = "<paste-the-same-api-key>"
npm start
```

Open `http://localhost:4200`. No API secret is ever embedded in Angular or sent to the browser.

---

## 6. Start Cloudflare Quick Tunnel (No Custom Domain Required)

Open a new PowerShell window and expose **only** Spring Boot (`127.0.0.1:8080`):

```powershell
cloudflared tunnel --url http://127.0.0.1:8080
```

Wait until `cloudflared` prints a URL matching:

```text
https://<random-words>.trycloudflare.com
```

Copy that exact `https://...trycloudflare.com` URL (with **no** trailing `/api/v1/chat` path).

### Quick Tunnel Limitations

- **Ephemeral URL:** Every time you stop and restart `cloudflared`, Cloudflare assigns a **new random** `*.trycloudflare.com` URL. You must update `BACKEND_ORIGIN` using `wrangler secret put BACKEND_ORIGIN` whenever the URL changes.
- **No SLA / uptime guarantee:** Quick Tunnels are intended for testing, demos, and personal projects, not high-availability production.
- **In-flight request cap:** Maximum 200 concurrent in-flight requests per Quick Tunnel (requests above this receive HTTP `429`).
- **No SSE support:** Quick Tunnels do not support Server-Sent Events (this app uses non-streaming JSON `POST /api/v1/chat`, so it works cleanly).
- **Laptop availability:** Your laptop must remain awake, online, and running Ollama + Spring Boot + `cloudflared`.
- **Do NOT expose Ollama (`11434`).** Always target `http://127.0.0.1:8080`.

*(Later, if you buy a custom domain and add it to Cloudflare, you can upgrade to a Named Tunnel for a permanent hostname without changing any code.)*

---

## 7. Build Angular & Deploy Cloudflare Worker

Open PowerShell in `C:\Development\VANIL-AI\frontend\vanil-ai-ui`:

### Step 7.1 — Build Angular for production

```powershell
cd C:\Development\VANIL-AI\frontend\vanil-ai-ui
npm run build
```

Verify output exists in `dist\vanil-ai-ui\browser`.

### Step 7.2 — Authenticate Wrangler (manual browser login)

```powershell
npx wrangler login
```

Complete the Cloudflare authorization flow in your browser. Verify login:

```powershell
npx wrangler whoami
```

### Step 7.3 — Configure Worker Secrets

Run each command and paste the value when prompted (secrets are encrypted by Cloudflare and never written to disk):

```powershell
npx wrangler secret put VANIL_API_KEY
# Paste the exact same value as $env:VANIL_API_KEY on your laptop

npx wrangler secret put BACKEND_ORIGIN
# Paste your Quick Tunnel origin, e.g. https://example-words.trycloudflare.com
```

### Step 7.4 — Deploy the Worker + Static Angular Assets

```powershell
npx wrangler deploy
```

Wrangler deploys both `workers/api.ts` and `./dist/vanil-ai-ui/browser` to:

```text
https://vanil-ai.anilreddy-vasantham.workers.dev
```

*(Note: Updating Worker secrets via `wrangler secret put` takes effect on the deployed Worker automatically.)*

---

## 8. Cloudflare Free-Plan Limitations & Abuse Protection

### Protections Implemented

1. **Worker Per-IP Rate Limiter (`ratelimits` binding):**
   - Configured in `wrangler.jsonc` as `CHAT_RATE_LIMITER`: `10` requests per `60` seconds per `CF-Connecting-IP`.
   - Available on the Cloudflare Workers Free plan.
   - **Important limitation:** Cloudflare Workers Rate Limiting is **approximate and per-PoP (eventually consistent)**, not a strict global counter across all edge regions.
2. **Payload & Message Limits:**
   - Worker enforces `MAX_REQUEST_BYTES = 16384` (16 KB) on both `Content-Length` and actual streamed bytes (`413`).
   - Worker and Spring Boot both enforce `message` length `1..4000` characters (`400`).
3. **Open-Proxy Prevention:**
   - Worker only routes exact `POST /api/v1/chat`. Other `/api/*` paths return JSON `404`.
   - `BACKEND_ORIGIN` must be a valid `https:` URL (or loopback `http://127.0.0.1` / `localhost` for local testing) with no path, query, fragment, or userinfo.
   - Upstream requests use `redirect: 'manual'` and strip all arbitrary client headers.
4. **Origin Check (Defense-in-Depth):**
   - If a browser sends an `Origin` header, the Worker checks it matches the Worker's own origin (or `ALLOWED_ORIGINS`).
   - CORS alone is **not** relied on for security.
5. **Laptop Concurrency Protection:**
   - `OllamaChatService` uses a `Semaphore` with default `vanil.ai.max-concurrent-requests: 1`.
   - A second simultaneous request immediately returns HTTP `429 Too Many Requests` (`Retry-After: 5`) instead of exhausting 8 GB RAM.
6. **Timeouts:**
   - Worker upstream `fetch` timeout: `55 s`.
   - Spring Boot Ollama connect/read timeouts: `5 s` / `60 s`.

### Workers Free-Plan Limits to Keep in Mind

- **Requests:** 100,000 requests/day across your account. Because `run_worker_first` is scoped strictly to `["/api", "/api/*"]`, static Angular files do **not** consume Worker invocations.
- **CPU time:** 10 ms active CPU time per request (waiting on network I/O to your tunnel/Ollama does not count as CPU time).
- **Subrequests:** 50 subrequests per invocation (this Worker uses 1 subrequest, or 2 if Turnstile is enabled).
- **Memory:** 128 MB per isolate.
- **Subrequest wall-clock:** Long-running cold model loads on Ollama can exceed 55 s; keeping `qwen2.5:3b` warm avoids cold-start timeouts.

### Optional: Enabling Cloudflare Turnstile (Bot Protection)

For stronger public abuse protection against automated scripts:

1. Create a free Turnstile widget in Cloudflare Dashboard for `vanil-ai.anilreddy-vasantham.workers.dev`.
2. Set the server secret:
   ```powershell
   npx wrangler secret put TURNSTILE_SECRET_KEY
   ```
3. Add the Turnstile client widget in Angular (using only the public **site key**) and send the token in the `cf-turnstile-response` header or `turnstileToken` JSON field.

The Worker (`workers/api.ts`) already verifies Turnstile tokens automatically as soon as `TURNSTILE_SECRET_KEY` is configured. Note: Do **not** set `TURNSTILE_SECRET_KEY` until you also add the widget to the Angular frontend, or browser requests will receive `403`.

---

## 9. Verification & Testing Commands

### Test 1 — Unauthenticated direct backend request returns `401`

```powershell
curl.exe -i -X POST http://127.0.0.1:8080/api/v1/chat `
  -H "Content-Type: application/json" `
  -d '{"message":"Hello"}'
```

Expected: `HTTP/1.1 401` with `{"error":"Unauthorized","message":"Invalid or missing API key."}`.

### Test 2 — Invalid API key returns `401`

```powershell
curl.exe -i -X POST http://127.0.0.1:8080/api/v1/chat `
  -H "Content-Type: application/json" `
  -H "X-Vanil-Api-Key: wrong-key" `
  -d '{"message":"Hello"}'
```

Expected: `HTTP/1.1 401`.

### Test 3 — Authenticated backend request returns `200`

```powershell
curl.exe -i -X POST http://127.0.0.1:8080/api/v1/chat `
  -H "Content-Type: application/json" `
  -H "X-Vanil-Api-Key: $env:VANIL_API_KEY" `
  -d '{"message":"Reply with OK only."}'
```

Expected: `HTTP/1.1 200` with JSON `{"model":"qwen2.5:3b","response":"..."}`.

### Test 4 — Live Cloudflare Worker API test

```powershell
curl.exe -i -X POST https://vanil-ai.anilreddy-vasantham.workers.dev/api/v1/chat `
  -H "Content-Type: application/json" `
  -d '{"message":"Say hello from VANIL AI."}'
```

Expected: `HTTP/1.1 200` with JSON `{"model":"qwen2.5:3b","response":"..."}`.

### Test 5 — Open-proxy / method / validation checks

```powershell
# Should return 405 Method Not Allowed
curl.exe -i https://vanil-ai.anilreddy-vasantham.workers.dev/api/v1/chat

# Should return 404 Not Found
curl.exe -i https://vanil-ai.anilreddy-vasantham.workers.dev/api/v1/other

# Should return 400 Bad Request
curl.exe -i -X POST https://vanil-ai.anilreddy-vasantham.workers.dev/api/v1/chat `
  -H "Content-Type: application/json" `
  -d '{"message":"   "}'
```

### Test 6 — Automated builds & unit tests

```powershell
# Backend build + tests
cd C:\Development\VANIL-AI\vanil-ai-backend
mvn test

# Frontend production build
cd C:\Development\VANIL-AI\frontend\vanil-ai-ui
npm run build
```

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Spring Boot fails on startup with `VANIL_API_KEY environment variable is not configured` | Missing/blank env var | Set `$env:VANIL_API_KEY` in the same PowerShell session before running `mvn spring-boot:run` |
| Live site returns `503 VANIL AI backend is not configured right now` | `BACKEND_ORIGIN` or `VANIL_API_KEY` Worker secret missing or invalid URL | Re-run `npx wrangler secret put BACKEND_ORIGIN` and `VANIL_API_KEY` |
| Live site returns `502 Unable to authenticate with the AI backend` | Worker `VANIL_API_KEY` does not match laptop `$env:VANIL_API_KEY` | Update Worker secret with `npx wrangler secret put VANIL_API_KEY` |
| Live site returns `502 Unable to reach the local AI backend tunnel` | Quick Tunnel stopped or URL changed after restart | Restart `cloudflared tunnel --url http://127.0.0.1:8080` and update `BACKEND_ORIGIN` secret |
| Live site returns `504` | Cold-loading `qwen2.5:3b` or slow CPU inference exceeded timeout | Run a warm-up prompt via `ollama run qwen2.5:3b "hi"` and keep prompts concise |
| Live site returns `429` (`AI model is busy...`) | Another chat request is currently running on your laptop | Wait a few seconds and click Retry |
| Live site returns `429` (`Rate limit exceeded...`) | More than 10 req/min from your IP | Wait 60 seconds before retrying |
| `ng serve` returns `401` locally | `$env:VANIL_API_KEY` not set in the `npm start` terminal | Set `$env:VANIL_API_KEY` to match Spring Boot and restart `npm start` |

---

## 11. Restart Workflow (After Reboot or Sleep)

1. Start **Ollama** (`ollama serve` if not auto-started) and verify `qwen2.5:3b` is available.
2. Open PowerShell in `C:\Development\VANIL-AI\vanil-ai-backend`, set `$env:VANIL_API_KEY`, and run `mvn spring-boot:run`.
3. Open another PowerShell window and run:
   ```powershell
   cloudflared tunnel --url http://127.0.0.1:8080
   ```
4. Copy the new `https://<random>.trycloudflare.com` URL and update the Worker secret:
   ```powershell
   cd C:\Development\VANIL-AI\frontend\vanil-ai-ui
   npx wrangler secret put BACKEND_ORIGIN
   ```
5. Open `https://vanil-ai.anilreddy-vasantham.workers.dev` and send a test message.

> You only need to re-run `npm run build` and `npx wrangler deploy` when you change Angular code, `workers/api.ts`, or `wrangler.jsonc`.

---

## 12. Optional Local Worker Testing

If you want to test `workers/api.ts` locally before deploying, create `frontend/vanil-ai-ui/.dev.vars` (already gitignored — never commit it!):

```text
BACKEND_ORIGIN=http://127.0.0.1:8080
VANIL_API_KEY=<your-local-api-key>
```

Then run:

```powershell
cd C:\Development\VANIL-AI\frontend\vanil-ai-ui
npm run build
npx wrangler dev
```
