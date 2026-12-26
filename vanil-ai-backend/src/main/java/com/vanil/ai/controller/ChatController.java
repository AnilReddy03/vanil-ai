package com.vanil.ai.controller;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import jakarta.validation.Valid;

import com.vanil.ai.dto.request.ChatRequest;
import com.vanil.ai.dto.response.ChatResponse;
import com.vanil.ai.service.OllamaChatService;

@RestController
@RequestMapping("/api/v1")
public class ChatController {

    private final OllamaChatService ollamaChatService;

    public ChatController(OllamaChatService ollamaChatService) {
        this.ollamaChatService = ollamaChatService;
    }

    @PostMapping("/chat")
    public ResponseEntity<ChatResponse> chat(
            @Valid @RequestBody ChatRequest request) {

        ChatResponse response =
                ollamaChatService.chat(request.message());

        return ResponseEntity.ok(response);
    }
}