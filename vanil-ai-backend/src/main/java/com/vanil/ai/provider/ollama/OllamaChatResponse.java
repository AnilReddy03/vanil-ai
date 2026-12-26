package com.vanil.ai.provider.ollama;

public record OllamaChatResponse(
        String model,
        OllamaMessage message,
        boolean done
) {
}