package com.vanil.ai.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.client.ClientHttpRequestFactory;
import org.springframework.mock.http.client.MockClientHttpRequest;
import org.springframework.mock.http.client.MockClientHttpResponse;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

import com.vanil.ai.dto.response.ChatResponse;

class OllamaChatServiceTest {

    @Test
    void rejectsConcurrentRequestWhenBusy() throws Exception {
        CountDownLatch requestEntered = new CountDownLatch(1);
        CountDownLatch releaseResponse = new CountDownLatch(1);

        ClientHttpRequestFactory blockingFactory = (uri, httpMethod) -> {
            MockClientHttpRequest req = new MockClientHttpRequest(httpMethod, uri);
            requestEntered.countDown();
            try {
                releaseResponse.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            byte[] body = "{\"model\":\"qwen2.5:3b\",\"message\":{\"role\":\"assistant\",\"content\":\"ok\"},\"done\":true}"
                    .getBytes(StandardCharsets.UTF_8);
            MockClientHttpResponse resp = new MockClientHttpResponse(body, HttpStatus.OK);
            resp.getHeaders().add(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE);
            req.setResponse(resp);
            return req;
        };

        ExecutorService executor = Executors.newSingleThreadExecutor();
        try {
            RestClient client = RestClient.builder()
                    .requestFactory(blockingFactory)
                    .baseUrl("http://127.0.0.1:11434")
                    .build();
            OllamaChatService service = new OllamaChatService(client, "qwen2.5:3b", 1);

            Future<ChatResponse> firstCall = executor.submit(() -> service.chat("first"));
            requestEntered.await(5, TimeUnit.SECONDS);

            ResponseStatusException busy = assertThrows(
                    ResponseStatusException.class,
                    () -> service.chat("second"));
            assertEquals(HttpStatus.TOO_MANY_REQUESTS, busy.getStatusCode());

            releaseResponse.countDown();
            ChatResponse result = firstCall.get(5, TimeUnit.SECONDS);
            assertEquals("qwen2.5:3b", result.model());
            assertEquals("ok", result.response());
        } finally {
            releaseResponse.countDown();
            executor.shutdownNow();
        }
    }
}
