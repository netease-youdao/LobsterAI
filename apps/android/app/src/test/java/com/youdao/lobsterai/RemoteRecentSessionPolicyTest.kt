package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteRecentSessionPolicyTest {
    private fun session(id: String, device: String = "d1", agent: String? = null) =
        RemoteSessionSummary(id, device, device, id, "", "2026-10-14T00:00:00Z", null, agentId = agent)

    @Test fun includesEveryAgentAndKeepsFiveDistinctSessionsInServerOrder() {
        val items = listOf(session("other", "d2"), session("1", agent = "a"), session("2", agent = "b"),
            session("2", agent = "b"), session("3"), session("4"), session("5"), session("6"))
        val recent = RemoteRecentSessionPolicy.visibleSessions(items, "d1")
        assertEquals(listOf("1", "2", "3", "4", "5"), recent.map { it.id })
        assertEquals(listOf("a", "b"), recent.take(2).map { it.agentId })
    }

    @Test fun noComputerAndRevokedAccessNeverShowOtherComputers() {
        val items = listOf(session("1"), session("2", "d2"))
        assertTrue(RemoteRecentSessionPolicy.visibleSessions(items, null).isEmpty())
        assertTrue(RemoteRecentSessionPolicy.visibleSessions(items, "d1", setOf("d2")).isEmpty())
        assertEquals(listOf("2"), RemoteRecentSessionPolicy.visibleSessions(items, "d2", setOf("d2")).map { it.id })
    }
    @Test fun viewAllRequiresFiveVisibleRowsAndEvidenceOfMore() {
        fun rows(count: Int) = (1..count).map { session(it.toString()) }
        for (count in 0..4) assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(count), "d1", "next"))
        assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(5), "d1", null))
        assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(5), "d1", ""))
        assertTrue(RemoteRecentSessionPolicy.hasMore(rows(5), "d1", "next"))
        assertTrue(RemoteRecentSessionPolicy.hasMore(rows(6), "d1", null))
        assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(5) + session("5"), "d1", null))
        assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(5) + session("other", "d2"), "d1", null))
        assertTrue(!RemoteRecentSessionPolicy.hasMore(rows(6), "d1", "next", setOf("d2")))
    }
}
