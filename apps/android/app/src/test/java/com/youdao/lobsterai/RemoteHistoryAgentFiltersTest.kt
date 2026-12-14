package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteHistoryAgentFiltersTest {
    private fun session(device: String = "d1", agent: String? = "app", name: String? = agent) =
        RemoteSessionSummary("task", device, device, "Task", "", "2026-10-20T00:00:00Z", null,
            agentId = agent, agentName = name)

    @Test fun oldAgentSurvivesSwitchingToAnotherAgentAndEmptyResults() {
        var filters = RemoteHistoryAgentFilters().observe(listOf(session()))
        filters = filters.observe(emptyList())
        assertEquals(mapOf("app" to "app"), filters.names("d1"))
        filters = filters.observe(listOf(session(agent = "main"))).observe(emptyList())
        assertEquals(mapOf("app" to "app", "main" to "main"), filters.names("d1"))
    }

    @Test fun pagesAccumulateAndComputersAreIsolated() {
        val filters = RemoteHistoryAgentFilters().observe(listOf(session()))
            .observe(listOf(session(agent = "older")))
            .observe(listOf(session(device = "d2", name = "Other app")))
        assertEquals(mapOf("app" to "app", "older" to "older"), filters.names("d1"))
        assertEquals(mapOf("app" to "Other app"), filters.names("d2"))
        assertTrue(filters.names(null).isEmpty())
        assertTrue(filters.names("unknown").isEmpty())
    }

    @Test fun accessLossAndResetRemoveDiscoveredOptions() {
        var filters = RemoteHistoryAgentFilters().observe(listOf(session(), session(device = "d2")))
        filters = filters.retainDevices(setOf("d2"))
        assertTrue(filters.names("d1").isEmpty())
        assertEquals(mapOf("app" to "app"), filters.names("d2"))
        filters = RemoteHistoryAgentFilters()
        assertTrue(filters.names("d2").isEmpty())
    }

    @Test fun renamedAgentsUpdateWithoutMutatingPreviousState() {
        val before = RemoteHistoryAgentFilters().observe(listOf(session()))
        val after = before.observe(listOf(session(name = "Renamed")))
        assertEquals(mapOf("app" to "app"), before.names("d1"))
        assertEquals(mapOf("app" to "Renamed"), after.names("d1"))
    }

    @Test fun missingMetadataDoesNotEraseKnownAgents() {
        val filters = RemoteHistoryAgentFilters().observe(listOf(session()))
            .observe(listOf(session(agent = null), session(agent = "unknown", name = null)))
        assertEquals(mapOf("app" to "app", "unknown" to "当前 Agent"), filters.names("d1"))
    }

    @Test fun removeAndRetainAgentsPruneDeletedAgentsPerDevice() {
        var filters = RemoteHistoryAgentFilters().observe(listOf(
            session(device = "d1", agent = "main"),
            session(device = "d1", agent = "deleted"),
            session(device = "d2", agent = "deleted"),
        ))
        filters = filters.removeAgents("d1", setOf("deleted"))
        assertEquals(mapOf("main" to "main"), filters.names("d1"))
        assertEquals(mapOf("deleted" to "deleted"), filters.names("d2"))

        filters = filters.observe(listOf(session(device = "d1", agent = "stale")))
            .retainAgents("d1", setOf("main"))
        assertEquals(mapOf("main" to "main"), filters.names("d1"))
        assertEquals(mapOf("deleted" to "deleted"), filters.names("d2"))

        filters = filters.retainAgents("d2", emptySet())
        assertTrue(filters.names("d2").isEmpty())
    }
}
