package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AgentAvatarSelectionTest {
    private fun item(version: String, icon: String?) = RemoteAgentCatalogItem("a", "Agent", icon,
        "owned", version, true, true, "w", null, null, null, null, null)
    private fun session(version: String?, icon: String?, device: String = "d", agent: String = "a") =
        RemoteSessionSummary("s", device, device, "Task", "", "", null,
            agentId = agent, agentIcon = icon, agentVersion = version)
    private fun resolve(item: RemoteAgentCatalogItem?, vararg sessions: RemoteSessionSummary) =
        AgentAvatarSelection.icon("d", "a", item, sessions.toList())

    @Test fun newerVersionWinsAndEqualCatalogNullIsAuthoritative() {
        assertEquals("new", resolve(item("9", "old"), session("10", "new")))
        assertEquals("new", resolve(item("10", "new"), session("9", "old")))
        assertNull(resolve(item("10", null), session("9", "old"), session("10", "old")))
        assertNull(resolve(item("9", "old"), session("10", null)))
        assertEquals("new", resolve(item("99999999999999999999", "old"), session("100000000000000000000", "new")))
    }
    @Test fun historyChoosesNewestIncludingNullAndIsolatesDeviceAndAgent() {
        assertNull(resolve(null, session("8", "old"), session("10", null), session("9", "older")))
        assertNull(resolve(null, session("99", "wrong", device = "other"), session("99", "wrong", agent = "other")))
        assertEquals("new", resolve(null, session(null, "legacy"), session("10", "new")))
        assertEquals("catalog", resolve(item("10", "catalog"), session(null, "legacy")))
        assertEquals("legacy", resolve(null, session("", "legacy"), session("10", "new")))
        assertEquals("catalog", resolve(item("", "catalog"), session("10", "new")))
    }
    @Test fun directoryUsesSamePolicyWithoutChangingCreationEligibility() {
        val result = DrawerAgentPolicy.directory("d", RemoteAgentCatalog("a", "ready", listOf(item("9", "old"))),
            emptyMap(), listOf(session("10", null)), true).single()
        assertNull(result.icon)
        assertTrue(result.canCreate)
    }
    @Test fun legacyMainAvatarAndUnknownVersionsKeepExistingFallback() {
        val legacy = session(null, "📋").copy(agentId = null)
        assertEquals("📋", AgentAvatarSelection.icon("d", "main", null, listOf(legacy)))
        assertNull(AgentAvatarSelection.icon("d", "a", null, listOf(legacy)))
        val result = DrawerAgentPolicy.directory("d", null, emptyMap(), listOf(legacy), false).single()
        assertEquals("main", result.id)
        assertEquals("📋", result.icon)
        assertFalse(result.canCreate)
    }

    @Test fun unattributedHistoryCannotOverwriteMainAvatarWhenCatalogIsAvailable() {
        val main = item("1", "catalog").copy(id = "main")
        val history = listOf(session("2", "unrelated").copy(agentId = null))
        for (items in listOf(listOf(main), emptyList())) {
            val catalog = RemoteAgentCatalog("main", "ready", items)
            val drawer = DrawerAgentPolicy.directory("d", catalog, mapOf("main" to "Main"), history, true)
            val home = HomeAgentPolicy.resolveActiveAgent("d", null, catalog, drawer, history)
            val expected = items.firstOrNull()?.icon
            assertEquals(expected, drawer.single().icon)
            assertEquals(expected, home.icon)
        }
    }

    @Test fun emojiAcceptsSingleSequencesAndRejectsTextAndMarkup() {
        listOf("📋", "🤖", "👩🏽‍💻", "🇨🇳", "1️⃣", "❤️").forEach { assertEquals(it, AgentAvatarEmoji.resolve(it)) }
        listOf(null, "", "1", "#", "abc", "📋hello", "🤖📋", "<svg/>", "https://example.com", "agent-avatar-svg:code")
            .forEach { assertNull(AgentAvatarEmoji.resolve(it)) }
    }
}
