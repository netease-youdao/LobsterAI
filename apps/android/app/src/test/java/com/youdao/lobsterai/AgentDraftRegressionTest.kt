package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AgentDraftRegressionTest {
    private fun agent(id: String, enabled: Boolean = true) = RemoteAgentCatalogItem(
        id, id, null, "owned", "1", enabled, true, "workspace", null, null, null, null, null)
    private fun catalog(status: String = "ready") = RemoteAgentCatalog("main", status, listOf(agent("main"), agent("a"), agent("disabled", false)))
    @Test fun rememberSelectionWithoutCatalogAndResetOnlyWhenComputerChanges() {
        assertEquals("historical", HomeAgentPolicy.restored("historical"))
        assertNull(HomeAgentPolicy.restored(null)); assertNull(HomeAgentPolicy.restored(""))
        assertFalse(HomeAgentPolicy.switched(null, "A")); assertFalse(HomeAgentPolicy.switched("A", "A"))
        assertTrue(HomeAgentPolicy.switched("A", "B")); assertTrue(HomeAgentPolicy.switched("B", "A"))
    }
    @Test fun customAgentCannotSilentlyFallBackToMainOnEitherProtocol() {
        for (v2 in listOf(true, false)) {
            assertTrue(HomeAgentPolicy.submissionError("missing", catalog(), v2, true)!!.contains("新建任务配置"))
            assertTrue(HomeAgentPolicy.submissionError("a", catalog("pending"), v2, true)!!.contains("尚未同步完成"))
            assertTrue(HomeAgentPolicy.submissionError("a", catalog(), v2, false)!!.contains("选择能力"))
        }
    }
    @Test fun availableAgentAndLegacyMainRemainUsable() {
        assertNull(HomeAgentPolicy.submissionError("a", catalog(), true, true))
        assertNull(HomeAgentPolicy.submissionError(null, null, false, false))
        assertNull(HomeAgentPolicy.submissionError("main", null, false, false))
        assertNotNull(HomeAgentPolicy.submissionError("main", catalog(), true, false))
        assertNotNull(HomeAgentPolicy.submissionError("disabled", catalog(), true, true))
    }
    private fun device(caps: Set<String> = setOf("session_agent_v1", "agent_catalog_v1", "agent_selection_v1")) = RemoteDesktop(
        id = "d",
        name = "BIH-L-X9984",
        hostName = "BIH-L-X9984",
        instanceLabel = null,
        connectionStatus = "online",
        blockReason = null,
        remoteEnabled = true,
        grantActive = true,
        hasReadAccess = true,
        hasControlAccess = true,
        capabilities = caps,
    )
    @Test fun missingCatalogDoesNotAttributeHistoryToMainOnCapableComputer() {
        val caps = device().capabilities + "session.create"
        val desktop = device(caps).copy(protocolVersion = 1)
        val server = RemoteControlCapabilities(true, 1024, capabilities = caps)
        val capable = DrawerAgentPolicy.supportsMultiAgent(null, desktop, server)
        assertTrue(capable)
        assertFalse(DrawerAgentPolicy.supportsMultiAgent(null, desktop, server.copy(capabilities = emptySet())))
        assertTrue(DrawerAgentPolicy.supportsMultiAgent(catalog("cached"), desktop, null))
        val history = listOf(item("legacy").copy(agentId = null, agentIcon = "legacy"))
        val groups = DrawerAgentPolicy.directory("d", null, emptyMap(), history, true, capable)
        assertTrue(groups.isEmpty())
        assertNull(HomeAgentPolicy.resolveActiveAgent("d", null, null, groups, history, capable).icon)
    }

    @Test fun homeActiveAgentMatchesIosResolutionAndAvailability() {
        val disabled = HomeAgentPolicy.resolveActiveAgent("d", "disabled", catalog("ready"), emptyList(), emptyList())
        assertEquals("disabled", disabled.id)
        assertFalse(disabled.isMain)
        assertFalse(disabled.canCreate)

        val missing = HomeAgentPolicy.resolveActiveAgent(
            "d",
            "deleted-agent",
            catalog("ready"),
            listOf(DrawerAgent("deleted-agent", "图像创意搭档", "emoji:palette", false, false)),
            emptyList(),
        )
        assertEquals("图像创意搭档", missing.name)
        assertFalse(missing.isMain)
        assertFalse(missing.canCreate)

        val cached = HomeAgentPolicy.resolveActiveAgent("d", "disabled", catalog("cached"), emptyList(), emptyList())
        assertFalse(cached.isMain)
        assertTrue(cached.canCreate)
    }
    @Test fun composerAgentSelectorMatchesIosVisibilityRules() {
        val caps = setOf("session_agent_v1", "agent_catalog_v1", "agent_selection_v1")
        val mainAgent = HomeActiveAgent("main", "主 Agent", null, isMain = true, canCreate = true)
        val customAgent = HomeActiveAgent("img", "图像创意搭档", null, isMain = false, canCreate = false)

        // Cached or pending catalog still shows switcher when multiple agents exist.
        assertTrue(HomeAgentPolicy.showsComposerAgentSelector(false, device(), caps, mainAgent, catalog("cached"), 0))
        assertTrue(HomeAgentPolicy.showsComposerAgentSelector(false, device(), caps, mainAgent, catalog("pending"), 0))
        // Drawer agents count > 1 shows switcher even before catalog arrives.
        assertTrue(HomeAgentPolicy.showsComposerAgentSelector(false, device(), caps, mainAgent, null, 2))
        // Custom agent selected shows switcher even if catalog is null or single-item.
        assertTrue(HomeAgentPolicy.showsComposerAgentSelector(false, device(), caps, customAgent, null, 1))
        // Hidden in cloud mode or when capabilities are missing.
        assertFalse(HomeAgentPolicy.showsComposerAgentSelector(true, device(), caps, customAgent, catalog("ready"), 2))
        assertFalse(HomeAgentPolicy.showsComposerAgentSelector(false, device(emptySet()), caps, customAgent, catalog("ready"), 2))
        assertFalse(HomeAgentPolicy.showsComposerAgentSelector(false, device(), caps, mainAgent, RemoteAgentCatalog("main", "ready", listOf(agent("main"))), 1))
    }
    private fun item(id: String) = RemoteSessionSummary(id, "d", "d", id, "", "", null, agentId = "a")
    @Test fun refreshingExpandedListFetchesEnoughPagesWithoutKeepingDeletedRows() {
        val calls = mutableListOf<String?>()
        val page = DrawerAgentRefresh.load(55) { cursor ->
            calls += cursor
            if (cursor == null) RemoteSessionPage((1..50).map { item("new-$it") }, "p2")
            else RemoteSessionPage((51..100).map { item("new-$it") }, "p3")
        }
        assertEquals(listOf(null, "p2"), calls); assertEquals(100, page.items.size); assertEquals("p3", page.nextCursor)
    }
    @Test fun shortAndEmptyAuthoritativePagesDoNotResurrectOldTasks() {
        assertEquals(2, DrawerAgentRefresh.load(55) { RemoteSessionPage(listOf(item("1"), item("2")), null) }.items.size)
        assertTrue(DrawerAgentRefresh.load(5) { RemoteSessionPage(emptyList(), null) }.items.isEmpty())
    }
    @Test fun duplicateRowsAndRepeatingCursorsStopWithoutInfiniteRefresh() {
        var calls = 0
        val page = DrawerAgentRefresh.load(55) { calls++; RemoteSessionPage(listOf(item("1")), "same") }
        assertEquals(2, calls); assertEquals(1, page.items.size); assertNull(page.nextCursor)
    }
    @Test fun failedRefreshNeverPublishesPartialReplacementAndRetryStartsAtFirstPage() {
        val calls = mutableListOf<String?>()
        try {
            DrawerAgentRefresh.load(55) { cursor ->
                calls += cursor
                if (cursor != null) error("offline")
                RemoteSessionPage((1..50).map { item("$it") }, "p2")
            }
            fail("must propagate error before replacing visible rows")
        } catch (_: IllegalStateException) { }
        DrawerAgentRefresh.load(5) { cursor -> calls += cursor; RemoteSessionPage(emptyList(), null) }
        assertEquals(listOf(null, "p2", null), calls)
    }
    @Test fun cancelledRefreshDoesNotReturnPartialRows() {
        var calls = 0
        try {
            DrawerAgentRefresh.load(55) { if (++calls > 1) throw java.util.concurrent.CancellationException()
                RemoteSessionPage((1..50).map { item("$it") }, "p2") }
            fail("cancellation must propagate")
        } catch (_: java.util.concurrent.CancellationException) { }
        assertEquals(2, calls)
    }
}
