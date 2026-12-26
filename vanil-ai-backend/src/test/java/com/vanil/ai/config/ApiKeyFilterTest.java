package com.vanil.ai.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.validation.beanvalidation.LocalValidatorFactoryBean;
import org.springframework.web.client.RestClient;

import com.vanil.ai.controller.ChatController;
import com.vanil.ai.dto.response.ChatResponse;
import com.vanil.ai.exception.GlobalExceptionHandler;
import com.vanil.ai.service.OllamaChatService;

class ApiKeyFilterTest {

    private static final String TEST_API_KEY = "unit-test-only-api-key";

    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        OllamaChatService stubService = new OllamaChatService(
                RestClient.builder()
                        .requestFactory(new SimpleClientHttpRequestFactory())
                        .baseUrl("http://127.0.0.1:11434")
                        .build(),
                "qwen2.5:3b",
                1) {
            @Override
            public ChatResponse chat(String userMessage) {
                return new ChatResponse("qwen2.5:3b", "Echo: " + userMessage);
            }
        };

        LocalValidatorFactoryBean validator = new LocalValidatorFactoryBean();
        validator.afterPropertiesSet();

        mockMvc = MockMvcBuilders
                .standaloneSetup(new ChatController(stubService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setValidator(validator)
                .addFilters(new ApiKeyFilter(TEST_API_KEY))
                .build();
    }

    @Test
    void constructorRejectsBlankApiKey() {
        assertThrows(IllegalStateException.class, () -> new ApiKeyFilter(""));
        assertThrows(IllegalStateException.class, () -> new ApiKeyFilter("   "));
    }

    @Test
    void returns401WhenHeaderMissing() throws Exception {
        mockMvc.perform(post("/api/v1/chat")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"hello\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("Unauthorized"));
    }

    @Test
    void returns401WhenHeaderInvalid() throws Exception {
        mockMvc.perform(post("/api/v1/chat")
                        .header("X-Vanil-Api-Key", "wrong-key")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"hello\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("Unauthorized"));
    }

    @Test
    void returns401ForProtectedPathWithTrailingSlash() throws Exception {
        mockMvc.perform(post("/api/v1/chat/")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"hello\"}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void allowsOptionsPreflightWithoutApiKey() throws Exception {
        var result = mockMvc.perform(options("/api/v1/chat")).andReturn();
        assertEquals(200, result.getResponse().getStatus());
    }

    @Test
    void returns200WhenApiKeyValid() throws Exception {
        mockMvc.perform(post("/api/v1/chat")
                        .header("X-Vanil-Api-Key", TEST_API_KEY)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"hello\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model").value("qwen2.5:3b"))
                .andExpect(jsonPath("$.response").value("Echo: hello"));
    }

    @Test
    void returns400WhenMessageBlank() throws Exception {
        mockMvc.perform(post("/api/v1/chat")
                        .header("X-Vanil-Api-Key", TEST_API_KEY)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Bad Request"));
    }

    @Test
    void returns400WhenMessageExceedsMaxLength() throws Exception {
        String longMessage = "a".repeat(4001);
        mockMvc.perform(post("/api/v1/chat")
                        .header("X-Vanil-Api-Key", TEST_API_KEY)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"message\":\"" + longMessage + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Message cannot exceed 4000 characters"));
    }
}
