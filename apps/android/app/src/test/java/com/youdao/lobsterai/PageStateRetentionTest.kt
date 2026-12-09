package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class PageStateRetentionPolicyTest {
    @Test fun thousandsOfConversationsDoNotGrowSavedStateOrEvictHistory() {
        val keys = mutableMapOf<String, String>()
        PageStateRetention.discardedKeys(keys, "SESSIONS", "owner:history:1", false)
        repeat(2000) { index ->
            val discarded = PageStateRetention.discardedKeys(keys, "SESSION_DETAIL", "owner:detail:$index", false)
            assertEquals(if (index == 0) emptySet<String>() else setOf("owner:detail:${index-1}"), discarded)
            assertEquals(2, keys.size)
            assertEquals("owner:history:1", keys["SESSIONS"])
        }
    }
    @Test fun accountChangeReleasesEveryOldRouteAndRepeatedFrameKeepsCurrentState() {
        val keys = mutableMapOf("HOME" to "a:home", "SESSIONS" to "a:history")
        assertEquals(setOf("a:home", "a:history"), PageStateRetention.discardedKeys(keys, "HOME", "b:home", true))
        assertEquals(mapOf("HOME" to "b:home"), keys)
        assertTrue(PageStateRetention.discardedKeys(keys, "HOME", "b:home", false).isEmpty())
    }
}
