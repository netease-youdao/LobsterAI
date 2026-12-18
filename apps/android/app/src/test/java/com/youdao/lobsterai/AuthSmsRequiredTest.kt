package com.youdao.lobsterai

import com.youdao.lobsterai.auth.AuthSmsRequired
import org.junit.Assert.*
import org.junit.Test

class AuthSmsRequiredTest {
    @Test fun validInstructionsPreserveContentWithoutIncludingItInException() {
        val result = requireNotNull(AuthSmsRequired.create(" 12345 ", " VERIFY 42 "))
        assertEquals("12345", result.number)
        assertEquals("VERIFY 42", result.body)
        assertFalse(result.toString().contains(result.body))
        assertFalse(result.toString().contains(result.number))
    }
    @Test fun malformedInstructionsCannotBecomeSmsChallenge() {
        listOf(null, "", "12", "1".repeat(21), "123;456", "+12345").forEach {
            assertNull(AuthSmsRequired.create(it, "VERIFY"))
        }
        listOf(null, "", " ", "a".repeat(129), "A\nB", "A\u0000B").forEach {
            assertNull(AuthSmsRequired.create("12345", it))
        }
    }
}
