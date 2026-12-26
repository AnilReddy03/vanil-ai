package com.vanil.ai;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

@SpringBootTest(properties = {
		"vanil.security.api-key=unit-test-only-api-key"
})
class VanilAiBackendApplicationTests {

	@Test
	void contextLoads() {
	}

}
