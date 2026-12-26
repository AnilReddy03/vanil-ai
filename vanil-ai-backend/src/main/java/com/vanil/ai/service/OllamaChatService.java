package com.vanil.ai.service;

import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import com.vanil.ai.dto.response.ChatResponse;
import com.vanil.ai.provider.ollama.OllamaChatRequest;
import com.vanil.ai.provider.ollama.OllamaChatResponse;
import com.vanil.ai.provider.ollama.OllamaMessage;

@Service
public class OllamaChatService {

    private final RestClient restClient;
    private final String model;

    public OllamaChatService(
            RestClient ollamaRestClient,
            @Value("${vanil.ai.ollama.model}") String model) {

        this.restClient = ollamaRestClient;
        this.model = model;
    }

    public ChatResponse chat(String userMessage) {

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
    }
}