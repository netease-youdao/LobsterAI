package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AppDrawerNavigationTest {
    @Test fun lateCloudRemovalCleansTheListWithoutClosingTheDesktopSession() {
        val actions = mutableListOf<String>()
        fun remove(current: String?, visible: Boolean) {
            AppDrawerNavigation.cloudTaskRemoved(
                current, "cloud-a", visible,
                closeDetail = { actions.add("back") },
                retire = { actions.add(it) },
            )
        }

        remove("cloud-a", false)
        assertEquals(listOf("cloud-a"), actions)
        actions.clear()
        remove("cloud-b", true)
        remove(null, false)
        assertTrue(actions.isEmpty())
        remove("cloud-a", true)
        assertEquals(listOf("back", "cloud-a"), actions)
    }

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
    @Test fun closingUnavailableSessionDetailReturnsToOriginOrStaysPut() {
        assertEquals("HOME", AppDrawerNavigation.sessionDetailClosedRoute("SESSION_DETAIL", "HOME"))
        assertEquals("SESSIONS", AppDrawerNavigation.sessionDetailClosedRoute("SESSION_DETAIL", "SESSIONS"))
        assertEquals("TASK_SEARCH", AppDrawerNavigation.sessionDetailClosedRoute("SESSION_DETAIL", "TASK_SEARCH"))
        assertEquals("HOME", AppDrawerNavigation.sessionDetailClosedRoute("SESSION_DETAIL", "SESSION_DETAIL"))
        assertEquals("HOME", AppDrawerNavigation.sessionDetailClosedRoute("HOME", "SESSIONS"))
        assertEquals("SESSIONS", AppDrawerNavigation.sessionDetailClosedRoute("SESSIONS", "HOME"))
        assertEquals("TASK_SEARCH", AppDrawerNavigation.sessionDetailClosedRoute("TASK_SEARCH", "HOME"))
    }
}
