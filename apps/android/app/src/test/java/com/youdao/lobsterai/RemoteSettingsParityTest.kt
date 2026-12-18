package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteSettingsParityTest {
    private fun caps(readable: Boolean = true) = JSONObject("""{"schemaVersion":1,"deviceId":"d","agentId":"main","supported":true,"online":true,"binding":{"id":"b","version":"1","accountEpoch":"1"},"sections":{"identity":{"readable":$readable,"conversationEditable":true,"readReason":"LOCAL_AUTHORIZATION_REQUIRED"}}}""")
    @Test fun bindingWaitsAndThenReadsWithoutManualAuthorization() = runBlocking {
        var calls = 0
        val waits = mutableListOf<Boolean>()
        val result = awaitAgentSettingsCapabilities("d", "main", "identity", listOf(1, 1), waits::add, { true }) {
            calls++; caps(calls == 3)
        }
        assertEquals(3, calls); assertEquals(listOf(true, true, false), waits)
        assertTrue(RemoteAgentSettingsValidation.conversationEditable(result, "identity"))
        assertFalse(RemoteAgentSettingsValidation.directEditable(result, "identity"))
    }
    @Test fun retriesAreBoundedAndOfflineDoesNotRetry() = runBlocking {
        var calls = 0
        assertTrue(runCatching { awaitAgentSettingsCapabilities("d", "main", "identity", listOf(1), validConnection = { true }) {
            calls++; caps(false)
        } }.isFailure)
        assertEquals(2, calls)
        calls = 0
        assertTrue(runCatching { awaitAgentSettingsCapabilities("d", "main", "identity", listOf(1), validConnection = { true }) {
            calls++; caps().put("online", false)
        } }.isFailure)
        assertEquals(1, calls)
    }
    @Test fun cancelOrIdentityChangeStopsBindingRead() = runBlocking {
        var calls = 0
        val job = launch { awaitAgentSettingsCapabilities("d", "main", "identity", listOf(100), validConnection = { true }) {
            calls++; caps(false)
        } }
        yield(); job.cancelAndJoin(); delay(110)
        assertEquals(1, calls)
        assertTrue(runCatching { awaitAgentSettingsCapabilities("d", "main", "identity", validConnection = { false }) {
            fail("Stale connection fetched"); caps()
        } }.isFailure)
    }
    private fun request(id: String = "c", session: String = "s") = JSONObject()
        .put("commandId", id).put("type", "send_message").put("deviceId", "d").put("sessionId", session)
    private fun page(version: String = "4", status: String = "applied", session: String = "s", cursor: String? = null) = JSONObject("""{"items":[{"operationId":"op","source":"conversation","type":"conversation_update","commandId":"c","sessionId":"$session","runId":"r","section":"identity","status":"$status","statusVersion":"$version","updatedAt":"2026-11-18T01:00:00Z","result":{"revision":"r2","effect":"future_safe_boundary"}}],"nextCursor":null}""").apply {
        if (cursor != null) put("nextCursor", cursor)
    }
    private fun start(tracker: RemoteSettingsConversation) {
        tracker.begin("d", "main", null)
        tracker.navigate("d", "main", "s")
        tracker.submitted(request())
        tracker.observe(RemoteCommandResult("c", "applied", "1", null, "s", "r"))
    }
    private suspend fun awaitRevision(tracker: RemoteSettingsConversation) {
        withTimeout(2_000) { while (tracker.revisions.value.values["identity"] != "r2") delay(5) }
    }
    @Test fun onlySubmittedMatchingCommandCanRefreshSettings() = runBlocking {
        var calls = 0
        val tracker = RemoteSettingsConversation({ _, _, id, _ -> assertEquals("c", id); calls++; page() }, scope = this)
        tracker.begin("d", "main", null); tracker.navigate("d", "other", "s")
        tracker.submitted(request()); yield(); assertEquals(0, calls)
        start(tracker); awaitRevision(tracker)
        assertEquals("r2", tracker.revisions.value.values["identity"])
        tracker.clear()
    }
    @Test fun staleVersionsAndEmptyPagesDoNotEraseAppliedEvidence() = runBlocking {
        var response = page("9223372036854775806")
        val tracker = RemoteSettingsConversation({ _, _, _, _ -> response }, scope = this)
        start(tracker); awaitRevision(tracker)
        response = page("9", "claimed"); tracker.refresh(); delay(20)
        assertEquals("r2", tracker.revisions.value.values["identity"])
        response = JSONObject("""{"items":[],"nextCursor":null}"""); tracker.refresh(); delay(20)
        assertEquals("r2", tracker.revisions.value.values["identity"])
        tracker.clear()
    }
    @Test fun paginationAndFailuresNeverPublishForeignReceipts() = runBlocking {
        var foreign = true
        var calls = 0
        val tracker = RemoteSettingsConversation({ _, _, _, cursor ->
            calls++
            if (cursor == null) JSONObject("""{"items":[],"nextCursor":"next"}""")
            else page(session = if (foreign) "other" else "s")
        }, scope = this)
        start(tracker); delay(30)
        assertTrue(calls >= 2); assertTrue(tracker.revisions.value.values.isEmpty())
        foreign = false; tracker.refresh(); awaitRevision(tracker); tracker.clear()
    }
    @Test fun backgroundAndClearIgnoreLateResponses() = runBlocking {
        val result = CompletableDeferred<JSONObject>()
        val tracker = RemoteSettingsConversation({ _, _, _, _ -> result.await() }, scope = this)
        start(tracker); yield(); tracker.setForeground(false); result.complete(page()); delay(20)
        assertTrue(tracker.revisions.value.values.isEmpty())
        tracker.setForeground(true); awaitRevision(tracker)
        tracker.clear(); assertNull(tracker.revisions.value.device)
        tracker.observe(RemoteCommandResult("c", "applied", "2", null, "s", "r")); delay(20)
        assertTrue(tracker.revisions.value.values.isEmpty())
    }
    @Test fun pendingPollIsBoundedAndCannotCrossSessions() = runBlocking {
        var calls = 0
        val tracker = RemoteSettingsConversation({ _, _, _, _ -> calls++; page(status = "claimed") }, intervalMs = 5, lifetimeMs = 30, scope = this)
        start(tracker); delay(70); val stopped = calls; delay(30)
        assertEquals(stopped, calls); assertTrue(tracker.revisions.value.values.isEmpty())
        tracker.navigate("d", "main", "other"); tracker.submitted(request(session = "other")); delay(20)
        assertEquals(stopped, calls); tracker.clear()
    }
    @Test fun newConversationBindsActualResponseAndIgnoresUnrelatedCommands() = runBlocking {
        var calls = 0
        val tracker = RemoteSettingsConversation({ _, _, _, _ -> calls++; page() }, scope = this)
        tracker.begin("d", "main", null); tracker.navigate("d", "main", null)
        tracker.submitted(request().apply { put("type", "create_session"); remove("sessionId") })
        yield(); assertEquals(0, calls)
        tracker.observe(RemoteCommandResult("unrelated", "applied", "1", null, "other", "other"))
        yield(); assertEquals(0, calls)
        tracker.observe(RemoteCommandResult("c", "applied", "1", null, "s", "r"))
        awaitRevision(tracker); tracker.clear()
    }
    @Test fun failedQueryRetainsEvidenceAndCanRetry() = runBlocking {
        var failing = true
        val tracker = RemoteSettingsConversation({ _, _, _, _ ->
            if (failing) error("offline") else page()
        }, scope = this)
        start(tracker); delay(20); assertTrue(tracker.revisions.value.values.isEmpty())
        failing = false; tracker.refresh(); awaitRevision(tracker); tracker.clear()
    }

    @Test fun missingBindingWithoutReasonStillWaitsForAutomaticAccess() = runBlocking {
        var calls = 0
        awaitAgentSettingsCapabilities("d", "main", "identity", listOf(1), validConnection = { true }) {
            caps().apply {
                getJSONObject("sections").getJSONObject("identity").remove("readReason")
                if (++calls == 1) remove("binding")
            }
        }
        assertEquals(2, calls)
    }

    @Test fun succeededRunStopsEmptyPollingWithoutInventingAnUpdate() = runBlocking {
        var calls = 0
        val tracker = RemoteSettingsConversation({ _, _, _, _ -> calls++; JSONObject("""{"items":[],"nextCursor":null}""") }, intervalMs = 5, scope = this)
        start(tracker)
        tracker.observeRun(RemoteSessionSummary("s", "d", "Computer", "Task", "", "2026-11-18T01:00:00Z", "succeeded", runId = "r", agentId = "main"))
        delay(30); val stopped = calls; delay(30)
        assertEquals(stopped, calls); assertTrue(tracker.revisions.value.values.isEmpty()); tracker.clear()
    }

}
