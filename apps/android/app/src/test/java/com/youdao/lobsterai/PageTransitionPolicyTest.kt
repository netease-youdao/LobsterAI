package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class PageTransitionPolicyTest {
    @Test fun searchEntryAndReturnUseOriginRatherThanNumericDepth() {
        listOf("HOME", "DEVICES", "SESSION_DETAIL").forEach { source ->
            assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve(source, "TASK_SEARCH"))
            assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("TASK_SEARCH", source))
        }
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("TASK_SEARCH", "SESSION_DETAIL", toSearchDetail = true))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("SESSION_DETAIL", "TASK_SEARCH", fromSearchDetail = true))
    }

    @Test fun profileHistoryAndDetailPushAndPopOneLevelAtATime() {
        listOf("PROFILE" to "SESSIONS", "SESSIONS" to "SESSION_DETAIL", "SESSIONS" to "CLOUD_DETAIL").forEach { (parent, child) ->
            assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve(parent, child))
            assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve(child, parent))
            assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve(child, parent, accountChanged = true))
        }
    }

    @Test fun everyProfileDestinationPushesAndReturnsToItsParent() {
        listOf("PROFILE_PURCHASE", "PROFILE_LANGUAGE", "PROFILE_FONT_SIZE", "PROFILE_PRIVACY",
            "PROFILE_PRICING", "PROFILE_USAGE", "PROFILE_STORAGE", "PROFILE_HELP",
            "PROFILE_ABOUT", "ACCOUNT_CLOSURE").forEach { child ->
            assertEquals("Opening $child", PageMotion.FORWARD, PageTransitionPolicy.resolve("PROFILE", child))
            assertEquals("Returning from $child", PageMotion.BACK, PageTransitionPolicy.resolve(child, "PROFILE"))
        }
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("PROFILE_HELP", "PROFILE_FEEDBACK"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("PROFILE_FEEDBACK", "PROFILE_HELP"))
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("PROFILE_FEEDBACK", "LEGAL_DOCUMENT"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("LEGAL_DOCUMENT", "PROFILE_FEEDBACK"))
    }

    @Test fun forwardAndReturnPathsRespectTheExistingHierarchy() {
        listOf("PROFILE", "DEVICES", "SESSIONS", "LOGIN_METHOD", "SESSION_DETAIL").forEach {
            assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("HOME", it))
            assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve(it, "HOME"))
        }
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("SESSION_DETAIL", "SESSIONS"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("LOGIN_CODE", "LOGIN_PHONE"))
    }
    @Test fun myReturnsToItsConversationSource() {
        listOf("SESSION_DETAIL", "CLOUD_DETAIL").forEach { detail ->
            assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve(detail, "PROFILE"))
            assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("PROFILE", detail))
        }
    }
    @Test fun purchasePushesFromConversationAndReturnsToItsCaller() {
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("SESSION_DETAIL", "PROFILE_PURCHASE"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("PROFILE_PURCHASE", "SESSION_DETAIL"))
        assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve("PROFILE_PURCHASE", "LEGAL_DOCUMENT"))
        assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("LEGAL_DOCUMENT", "PROFILE_PURCHASE"))
    }
    @Test fun legalDocumentsReturnToTheirCallerAtAnyDepth() {
        listOf("HOME", "PROFILE", "PROFILE_ABOUT", "LOGIN_METHOD", "LOGIN_CODE").forEach {
            assertEquals(PageMotion.FORWARD, PageTransitionPolicy.resolve(it, "LEGAL_DOCUMENT"))
            assertEquals(PageMotion.BACK, PageTransitionPolicy.resolve("LEGAL_DOCUMENT", it))
        }
    }
    @Test fun accountChangesAndPeerReplacementFadeWithoutPretendingToPopAStack() {
        assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve("LOGIN_CODE", "HOME", true))
        assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve("PROFILE", "HOME", true))
        assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve("HOME", "HOME", true))
        assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve("DEVICES", "SESSIONS"))
    }
    @Test fun recompositionAndUnknownRoutesHaveSafeDefaults() {
        assertEquals(PageMotion.NONE, PageTransitionPolicy.resolve("SESSION_DETAIL", "SESSION_DETAIL"))
        assertEquals(PageMotion.RESET, PageTransitionPolicy.resolve("UNKNOWN", "HOME"))
    }
}
