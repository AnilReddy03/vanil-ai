package com.vanil.ai.service;

import java.util.List;
import java.util.concurrent.Semaphore;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;

import com.vanil.ai.dto.response.ChatResponse;
import com.vanil.ai.provider.ollama.OllamaChatRequest;
import com.vanil.ai.provider.ollama.OllamaChatResponse;
import com.vanil.ai.provider.ollama.OllamaMessage;

@Service
public class OllamaChatService {

    private final RestClient restClient;
    private final String model;
    private final Semaphore concurrencyGuard;

    public OllamaChatService(
            RestClient ollamaRestClient,
            @Value("${vanil.ai.ollama.model}") String model,
            @Value("${vanil.ai.max-concurrent-requests:1}") int maxConcurrentRequests) {

        if (maxConcurrentRequests < 1) {
            throw new IllegalArgumentException(
                    "vanil.ai.max-concurrent-requests must be at least 1");
        }

        this.restClient = ollamaRestClient;
        this.model = model;
        this.concurrencyGuard = new Semaphore(maxConcurrentRequests);
    }

    public ChatResponse chat(String userMessage) {

        if (!concurrencyGuard.tryAcquire()) {
            throw new ResponseStatusException(
                    HttpStatus.TOO_MANY_REQUESTS,
                    "AI model is busy processing another request. Please retry shortly.");
        }

        try {
            OllamaChatRequest request = new OllamaChatRequest(
                    model,
                    List.of(new OllamaMessage("user", userMessage)),
                    false
            );

            OllamaChatResponse response = restClient
                    .post()
                    .uri("/api/chat")
                    .body(request)
                    .retrieve()
                    .body(OllamaChatResponse.class);

            if (response == null || response.message() == null) {
                throw new IllegalStateException(
                        "No response received from Ollama");
            }

            return new ChatResponse(
                    response.model(),
                    response.message().content()
            );
        } finally {
            concurrencyGuard.release();
        }
    }
}
