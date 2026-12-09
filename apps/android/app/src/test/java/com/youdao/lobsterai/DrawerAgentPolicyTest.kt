package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class DrawerAgentPolicyTest {
    private fun session(id: String, agent: String? = null, device: String = "online") =
        RemoteSessionSummary(id, device, device, id, "", "2026-11-04", null,
            agentId = agent, agentName = agent)
    private fun agent(id: String, enabled: Boolean = true, workspace: String? = "workspace") =
        RemoteAgentCatalogItem(id, "Catalog $id", "agent-avatar-svg:code", "owned", "1", enabled, true,
            workspace, null, null, null, null, null)
    private fun catalog(vararg items: RemoteAgentCatalogItem) = RemoteAgentCatalog("main", "ready", items.toList())

    @Test fun allCatalogAgentsKeepServerOrderIncludingEmptyAgents() {
        val result = DrawerAgentPolicy.directory("online", catalog(agent("main"), agent("b"), agent("a")),
            emptyMap(), emptyList(), true)
        assertEquals(listOf("main", "b", "a"), result.map { it.id })
        assertTrue(result.all { it.canCreate })
    }
    @Test fun historicalAgentsSurviveIncompleteCatalogButCannotCreate() {
        val result = DrawerAgentPolicy.directory("online", catalog(agent("main")), mapOf("agentA" to "A"),
            listOf(session("1", "agentB"), session("2", "agentA")), true)
        assertEquals(listOf("main", "agentA", "agentB"), result.map { it.id })
        assertFalse(result[1].canCreate); assertFalse(result[2].canCreate)
    }
    @Test fun versionedDeletionWinsOverVersionlessHistoryInEitherOrder() {
        val legacy = session("old", "a")
        val deleted = session("new", "a").copy(agentVersion = "1", agentState = "deleted")
        for (history in listOf(listOf(legacy, deleted), listOf(deleted, legacy))) {
            val group = DrawerAgentPolicy.directory("online", catalog(), emptyMap(), history, true).single()
            assertEquals(AgentRestriction.DELETED, group.restriction)
            assertFalse(group.canCreate)
        }
    }
    @Test fun paddedAgentIdKeepsItsOwnTasksAndDeletionState() {
        val history = listOf(session("old", "a"), session("new", " a ").copy(agentVersion = "1", agentState = "deleted"))
        val groups = DrawerAgentPolicy.directory("online", catalog(), emptyMap(), history, true).associateBy { it.id }
        assertEquals(AgentRestriction.UNSYNCED, groups.getValue("a").restriction)
        assertEquals(AgentRestriction.DELETED, groups.getValue(" a ").restriction)
        assertEquals(listOf("old"), DrawerAgentPolicy.tasks(history, "online", "a").map { it.id })
    }
    @Test fun otherComputerHistoryNeverIntroducesGroupsOrTasks() {
        val result = DrawerAgentPolicy.directory("online", null, emptyMap(),
            listOf(session("1", "a"), session("2", "b", "offline")), false)
        assertEquals(listOf("a"), result.map { it.id })
        assertEquals(listOf("1"), DrawerAgentPolicy.tasks(listOf(session("1", "a"), session("2", "a", "offline")),
            "online", "a").map { it.id })
    }
    @Test fun authoritativeNameAndIconOverrideHistoricalAliasesWithoutDuplicates() {
        val result = DrawerAgentPolicy.directory("online", catalog(agent("a")), mapOf("a" to "Old name"),
            listOf(session("1", "a")), true)
        assertEquals(1, result.size); assertEquals("Catalog a", result.single().name)
        assertEquals("agent-avatar-svg:code", result.single().icon)
    }
    @Test fun pendingCachedOfflineAndDisabledAgentsCannotCreate() {
        val ready = catalog(agent("a"))
        for (status in listOf("pending", "cached")) assertFalse(DrawerAgentPolicy.directory("online",
            ready.copy(syncStatus = status), emptyMap(), emptyList(), true).single().canCreate)
        assertFalse(DrawerAgentPolicy.directory("online", ready, emptyMap(), emptyList(), false).single().canCreate)
        assertTrue(DrawerAgentPolicy.directory("online", catalog(agent("a", false), agent("b", workspace = null)),
            emptyMap(), emptyList(), true).none { it.canCreate })
    }
    @Test fun legacyTasksBelongToMainAndDoNotCreateAnAppAgent() {
        val result = DrawerAgentPolicy.directory("online", null, emptyMap(), listOf(session("1"), session("2", " ")), true)
        assertEquals(listOf("main"), result.map { it.id }); assertEquals("Lobster", result.single().name)
        assertEquals(2, DrawerAgentPolicy.tasks(listOf(session("1"), session("2", " ")), "online", "main").size)
    }
    @Test fun unattributedTasksDoNotBelongToMainOnMultiAgentDevices() {
        val anonymousTask = session("anon-1", agent = null)
        val mainTask = session("main-1", agent = "main")
        assertNull(DrawerAgentPolicy.attributedAgentId(anonymousTask, defaultAgentId = "main", supportsMultiAgent = true))
        assertEquals("main", DrawerAgentPolicy.attributedAgentId(mainTask, defaultAgentId = "main", supportsMultiAgent = true))
        assertEquals("main", DrawerAgentPolicy.attributedAgentId(anonymousTask, defaultAgentId = "main", supportsMultiAgent = false))
        assertEquals(
            listOf("main-1"),
            DrawerAgentPolicy.tasks(listOf(anonymousTask, mainTask), "online", "main", supportsMultiAgent = true).map { it.id }
        )
    }
    @Test fun groupTasksPreserveOrderAndDeduplicateAtPageBoundaries() {
        val items = listOf(session("1", "a"), session("2", "b"), session("1", "a"), session("3", "a"))
        assertEquals(listOf("1", "3"), DrawerAgentPolicy.tasks(items, "online", "a").map { it.id })
    }
    @Test fun timelineUsesLocalCalendarBoundariesAcrossDstAndMissingDates() {
        val zone = java.time.ZoneId.of("America/New_York")
        val now = java.time.Instant.parse("2026-11-02T05:10:00Z")
        assertEquals("今天", drawerDateLabel("2026-11-02T05:00:00Z", now, false, zone))
        assertEquals("昨天", drawerDateLabel("2026-11-01T04:40:00Z", now, false, zone))
        assertEquals("2–7 天前", drawerDateLabel("2026-10-26T04:00:00Z", now, false, zone))
        assertEquals("更早", drawerDateLabel("2026-10-26T03:59:59Z", now, true, zone))
        assertEquals("今天", drawerDateLabel("", now, true, zone))
        assertEquals("更早", drawerDateLabel("", now, false, zone))
    }

    @Test fun avatarSetMatchesDesktopAndUnknownValuesUseLobster() {
        assertEquals(30, AgentAvatarResources.icons.size)
        AgentAvatarResources.icons.forEach { (name, resource) ->
            assertEquals(resource, AgentAvatarResources.resource("agent-avatar-svg:$name"))
        }
        for (value in listOf(null, "", "🤖", "agent-avatar-svg:unknown", "https://example.com/a.svg", "code")) {
            assertEquals(R.drawable.agent_avatar_lobster, AgentAvatarResources.resource(value))
        }
    }
}
