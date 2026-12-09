package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteTaskSearchPolicyTest {
    private fun item(i: Int, title: String = "task $i", agent: String = "Agent") = RemoteSessionSummary(
        id = "$i", deviceId = "device${i % 3}", deviceName = "Computer", title = title, preview = "hidden content",
        updatedAt = "2026-11-${(i / 24 + 1).toString().padStart(2, '0')}T${(i % 24).toString().padStart(2, '0')}:00:00Z", runStatus = null,
        agentName = agent)
    @Test fun recentIsLimitedTo100AcrossDevices() {
        val results = RemoteTaskSearchPolicy.select((0..149).map { item(it) }, "  ")
        assertEquals(100, results.size); assertEquals("149", results.first().id)
        assertEquals(3, results.map { it.deviceId }.distinct().size)
    }
    @Test fun searchesOlderTitlesButOnlyRecentAgents() {
        val input = (0..149).map { item(it, if (it == 0) "北京" else "task", "北京") }
        val results = RemoteTaskSearchPolicy.select(input, "北京")
        assertEquals(101, results.size); assertEquals("0", results.first().id)
        assertFalse(results.any { it.id == "1" })
    }
    @Test fun deduplicatesTitleAndAgentMatches() {
        assertEquals(100, RemoteTaskSearchPolicy.select((0..149).map { item(it, "北京", "北京") }, "北京").size)
    }
    @Test fun literalCaseInsensitiveTitlesOnly() {
        val input = listOf(item(0, "Hello [WORLD]"), item(1))
        assertEquals("0", RemoteTaskSearchPolicy.select(input, " [world] ").single().id)
        assertTrue(RemoteTaskSearchPolicy.select(input, "hidden").isEmpty())
        assertTrue(RemoteTaskSearchPolicy.select(input, "%").isEmpty())
    }
    @Test fun multiTokenMatchesAcrossWhitespace() {
        val input = listOf(
            item(0, "北京未来一周天气", "出行助手"),
            item(1, "北京工作周报", "写手"),
            item(2, "上海天气", "出行助手"),
        )
        assertEquals(listOf("0"), RemoteTaskSearchPolicy.select(input, "天气 北京").map { it.id })
        assertEquals(listOf("0"), RemoteTaskSearchPolicy.select(input, "北京 出行助手").map { it.id })
        assertTrue(RemoteTaskSearchPolicy.select(input, "北京 不存在").isEmpty())
    }
}
