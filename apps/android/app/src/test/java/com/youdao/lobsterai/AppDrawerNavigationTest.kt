package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AppDrawerNavigationTest {
    @Test fun allDrawerDestinationsCanReopenDrawer() {
        listOf("HOME", "SCHEDULES", "DEVICES", "SESSION_DETAIL").forEach {
            assertTrue(it, AppDrawerNavigation.showsMenu(it))
        }
    }
    @Test fun historyDetailKeepsBackAndHistorySelection() {
        assertFalse(AppDrawerNavigation.showsMenu("SESSIONS"))
        assertFalse(AppDrawerNavigation.showsMenu("SESSION_DETAIL", true))
        assertEquals("SESSIONS", AppDrawerNavigation.selectedMenu("SESSION_DETAIL", true))
        assertNull(AppDrawerNavigation.selectedMenu("SESSION_DETAIL", false))
    }
    @Test fun profileSettingsLoginAndModalRoutesDoNotExposeDrawer() {
        listOf("PROFILE", "PROFILE_ABOUT", "PROFILE_USAGE", "PROFILE_LANGUAGE", "PROFILE_PURCHASE",
            "LOGIN_METHOD", "LEGAL_DOCUMENT", "ACCOUNT_CLOSURE").forEach {
            assertFalse(it, AppDrawerNavigation.showsMenu(it))
            assertNull(AppDrawerNavigation.selectedMenu(it))
        }
    }
}
