package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class LoginPhoneRegionTest {
    @Test fun matchesWebOrderAndFormatsEachDestination() {
        assertEquals(listOf("86", "886", "852", "853", "60", "65"), LoginPhoneRegion.entries.map { it.prefix })
        assertEquals(LoginPhoneRegion.MAINLAND, LoginPhoneRegion.fromPrefix(null))
        for ((prefix, raw, expected) in listOf(
            Triple("86", "13800138000", "13800138000"),
            Triple("886", "0912345678", "886-912345678"),
            Triple("852", "51234567", "852-51234567"),
            Triple("853", "61234567", "853-61234567"),
            Triple("60", "0123456789", "60-123456789"),
            Triple("60", "01112345678", "60-1112345678"),
            Triple("65", "81234567", "65-81234567"),
        )) {
            val region = LoginPhoneRegion.fromPrefix(prefix)
            assertEquals(raw, region.editedNumber("", raw))
            assertEquals(expected, region.loginNumber(raw))
            assertEquals(expected, region.loginNumber(raw.removePrefix("0")))
            assertNull(region.editedNumber("", raw + "00"))
            assertNull(region.loginNumber(raw + "00"))
            assertNull(region.loginNumber("0" + raw))
            assertNull(region.loginNumber(""))
            assertNull(region.loginNumber("１２３４５６７８"))
        }
        assertEquals("138 0013 8000", LoginPhoneRegion.displayNumber("13800138000"))
        assertEquals("+65 81234567", LoginPhoneRegion.displayNumber("65-81234567"))
    }

    @Test fun rejectsInvalidPrefixesAndAllowsDeletionAfterSwitching() {
        assertNull(LoginPhoneRegion.MAINLAND.loginNumber("23800138000"))
        assertNull(LoginPhoneRegion.TAIWAN.loginNumber("0812345678"))
        assertNull(LoginPhoneRegion.MALAYSIA.loginNumber("0234567890"))
        assertNull(LoginPhoneRegion.HONG_KONG.loginNumber("01234567"))
        assertNull(LoginPhoneRegion.HONG_KONG.editedNumber("", "5123-4567"))
        assertEquals("1380013800", LoginPhoneRegion.HONG_KONG.editedNumber("13800138000", "1380013800"))
        assertNull(LoginPhoneRegion.HONG_KONG.loginNumber("1380013800"))
    }

    @Test fun formattedMainlandPasteKeepsAllDigitsAndNeverSilentlyTruncates() {
        val mainland = LoginPhoneRegion.MAINLAND
        assertEquals("13800138000", mainland.editedNumber("", "138 0013 8000"))
        assertEquals("13800138000", mainland.editedNumber("", "138-0013-8000"))
        assertNull(mainland.editedNumber("", "138 0013 8000 1"))
        assertNull(mainland.editedNumber("", "138a00138000"))
        assertNull(mainland.editedNumber("", "+86 138 0013 8000"))
    }

    @Test fun cooldownIsPerCanonicalDestinationAndSurvivesRestore() {
        var now = 1_000L
        val cooldown = LoginCodeCooldowns { now }
        cooldown.record("886-912345678")
        now += 10_000
        cooldown.record("852-81234567")
        assertEquals(0L, cooldown.remaining("65-81234567"))
        val restored = LoginCodeCooldowns { now }
        cooldown.active().forEach { (number, deadline) -> restored.record(number, deadline) }
        assertEquals(50_000L, restored.remaining(LoginPhoneRegion.TAIWAN.loginNumber("0912345678")))
        now += 50_000
        assertEquals(0L, restored.remaining("886-912345678"))
        assertEquals(10_000L, restored.remaining("852-81234567"))
        now += 10_000
        assertTrue(restored.active().isEmpty())
    }

    @Test fun accountAndProfileMaskPhoneNumbersButKeepUnrelatedNumericNicknames() {
        val user = LoginUser("user", null, "852-51234567", null)
        assertEquals("852-51****67", user.maskedDisplayName)
        assertEquals("51****67", ProfileContent.from(ProfileSummary("51234567", null), user).displayName)
        assertEquals("12345678", user.copy(nickname = "12345678").maskedDisplayName)
        assertEquals("+65 81****67", maskPhoneNumber("+65 81234567"))
        assertEquals("+88691****78", maskPhoneNumber("+886912345678"))
        assertEquals("138****8000", maskPhoneNumber("13800138000"))
    }
}
