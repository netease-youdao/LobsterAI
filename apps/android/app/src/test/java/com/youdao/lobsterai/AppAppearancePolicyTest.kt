package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AppAppearancePolicyTest {
    @Test fun freshInstallAndUnknownThemeFollowSystem() {
        assertEquals(AppThemePreference.SYSTEM, AppThemePreference.fromStorage(null))
        assertEquals(AppThemePreference.SYSTEM, AppThemePreference.fromStorage("unknown"))
        assertFalse(AppThemePreference.LIGHT.isDark(true))
        assertTrue(AppThemePreference.DARK.isDark(false))
    }
    @Test fun explicitSystemThemeTracksSystem() {
        assertTrue(AppThemePreference.SYSTEM.isDark(true))
        assertFalse(AppThemePreference.SYSTEM.isDark(false))
        AppThemePreference.entries.forEach { assertEquals(it, AppThemePreference.fromStorage(it.storageValue)) }
    }
    @Test fun customFontOverridesSystemAndStandardPreservesOriginalSize() {
        assertEquals(1f, AppFontSize.scale(false, 1, 2f), 0f)
        assertEquals(1.35f, AppFontSize.scale(false, 4, 0.85f), 0f)
        assertEquals(2f, AppFontSize.scale(true, 1, 2f), 0f)
    }
    @Test fun invalidFontStepsStayInRange() {
        assertEquals(0, AppFontSize.clamp(-1))
        assertEquals(4, AppFontSize.clamp(99))
        assertEquals(0.94f, AppFontSize.scale(false, -1, 1f), 0f)
        assertEquals(1.35f, AppFontSize.scale(false, 99, 1f), 0f)
    }
    @Test fun fontSettingsUseTheProfileNavigationDepth() {
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("PROFILE", "PROFILE_FONT_SIZE"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("PROFILE_FONT_SIZE", "PROFILE"))
    }
}
