package com.vanil.ai.provider.ollama;

public record OllamaMessage(
        String role,
        String content
) {
}