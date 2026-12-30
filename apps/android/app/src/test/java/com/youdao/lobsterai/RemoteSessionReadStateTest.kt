package com.youdao.lobsterai

import java.time.Instant
import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteSessionReadStateTest {
    private val baseline = Instant.parse("2026-10-27T00:00:00Z")
    private fun session(id: String = "s", status: String = "succeeded", seq: String = "10", run: String = "r", version: String = "2") =
        RemoteSessionSummary(id, "d", "Computer", "Task", "", "", status, runId = run,
            runFinishedAt = "2026-10-27T00:01:00Z", runStatusVersion = version, controlVersion = "2", latestSeq = seq)
    private fun message(id: String = "m", ordinal: String = "2") = RemoteMessageItem(id, ordinal, "1", "assistant", "answer", false,
        status = "complete", contentState = "complete", runId = "r")
    private fun state() = RemoteSessionReadState(baseline)

    @Test fun persistedLegacyRecordsAndMalformedFlagsCannotInventPendingReceipts() {
        val state = state()
        state.observe(session())
        state.observe(session(), read = true)
        val pending = state.entries.getValue("s")
        val json = JSONObject(RemoteReadEntryJson.encode(pending).toString())
        assertTrue(pending.pendingRead)
        assertEquals(pending, RemoteReadEntryJson.decode(json))
        json.remove("pendingRead")
        assertEquals(pending.copy(pendingRead = false), RemoteReadEntryJson.decode(json))
        for (bad in listOf(JSONObject.NULL, "true", 1)) {
            assertFalse(RemoteReadEntryJson.decode(json.put("pendingRead", bad)).pendingRead)
        }
        json.put("pendingRead", true).put("unread", true)
        assertFalse(RemoteReadEntryJson.decode(json).pendingRead)
        json.put("unread", false).put("completed", false)
        assertFalse(RemoteReadEntryJson.decode(json).pendingRead)
        json.put("completed", true).put("runId", JSONObject.NULL)
        assertFalse(RemoteReadEntryJson.decode(json).pendingRead)
    }

    @Test fun remoteReadIsMonotonicOnlyForTheSameCompletedRun() {
        val state = state()
        val receipt = RemoteReadReceipt("d", "s", "r")
        state.observe(session())
        state.receive(receipt.copy(deviceId = "other"))
        state.observe(session().copy(lastReadRunId = "older"))
        assertEquals(setOf("s"), state.unreadIDs)
        state.observe(session(seq = "9").copy(lastReadRunId = "r"))
        assertTrue(state.unreadIDs.isEmpty())
        assertEquals("10", state.entries["s"]?.latestSeq)
        state.observe(session())
        state.observe(session(), read = true)
        assertFalse(state.entries.getValue("s").pendingRead)
        val next = session(run = "r2", seq = "11")
        state.observe(next)
        state.receive(receipt)
        state.observe(session().copy(lastReadRunId = "r"))
        assertEquals(setOf("s"), state.unreadIDs)
        state.observe(next, read = true)
        state.observe(next.copy(controlVersion = "3", runStatus = "running"))
        assertTrue(state.entries.getValue("s").pendingRead)
        state.observe(next.copy(controlVersion = "3"))
        assertTrue(state.entries.getValue("s").pendingRead)
        state.observe(next.copy(lastReadRunId = "r2"))
        assertFalse(state.entries.getValue("s").pendingRead)
    }

    @Test fun earlySocketReadsSurviveReorderingButNeverClearFailuresOrOtherDevices() {
        val state = state()
        val receipt = RemoteReadReceipt("d", "s", "r")
        state.receive(receipt, allowEarly = true)
        state.receive(receipt.copy(runId = "older"), allowEarly = true)
        state.observe(session(status = "running", version = "1"))
        state.observe(session())
        assertTrue(state.unreadIDs.isEmpty())
        state.receive(receipt.copy(sessionId = "failed"), allowEarly = true)
        state.observe(session("failed", status = "failed"))
        assertEquals(setOf("failed"), state.failedUnreadIDs)
        state.observe(session("failed", status = "failed"), read = true)
        assertFalse(state.entries.getValue("failed").pendingRead)
        state.receive(receipt.copy(sessionId = "other", deviceId = "other"), allowEarly = true)
        state.observe(session("other"))
        state.receive(receipt.copy(sessionId = "forgotten"), allowEarly = true)
        state.forgetReceipts(null, "d")
        state.observe(session("forgotten"))
        assertEquals(setOf("other", "forgotten"), state.unreadIDs)
    }

    @Test fun offlineDisplaySurvivesRestartAndLegacyAndFailedRepliesStayLocal() {
        val store = Store()
        val executor = Executor { it.run() }
        val tracker = RemoteSessionReadTracker(store, executor)
        tracker.configure("owner")
        val legacy = session("legacy").copy(runId = null, runStatus = null, localStatus = "completed")
        val failed = session("failed", status = "failed")
        val items = listOf(session(), legacy, failed)
        tracker.observe("owner", items, baseline.toString())
        tracker.receive("owner", RemoteReadReceipt("d", "s", "r"))
        assertTrue("s" in tracker.unreadIDs.value)
        items.forEach { tracker.markDisplayed("owner", it) }
        tracker.configure(null)
        val loaded = store.load("owner")
        assertEquals(listOf("s"), loaded.entries.values.filter { it.pendingRead }.map { it.sessionId })
        loaded.observe(session(run = "r2", seq = "11"))
        assertFalse(loaded.entries.getValue("s").pendingRead)
        loaded.receive(RemoteReadReceipt("d", "s", "r"))
        assertEquals(setOf("s"), loaded.unreadIDs)
    }

    @Test fun knownLegacyServerClearsLocallyWithoutBuildingAnUploadBacklog() {
        val store = Store()
        val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        tracker.configure("owner")
        tracker.observe("owner", listOf(session()), baseline.toString())
        tracker.markDisplayed("owner", session(), queueRead = false)
        assertTrue(tracker.unreadIDs.value.isEmpty())
        assertFalse(store.load("owner").entries.getValue("s").pendingRead)
    }

    @Test fun restartFlushesOnlyMatchingScopeAndPersistsServerAcknowledgement() {
        val store = Store()
        val offline = RemoteSessionReadTracker(store, Executor { it.run() })
        offline.configure("A")
        offline.observe("A", listOf(session(), session("other")), baseline.toString())
        offline.markDisplayed("A", session())
        offline.configure(null)

        val tasks = LinkedBlockingQueue<Runnable>()
        val tracker = RemoteSessionReadTracker(store, Executor { tasks.add(it) })
        val requests = mutableListOf<String>()
        tracker.configure("A") { path, _ ->
            requests.add(path)
            JSONObject().put("accepted", true)
        }
        tracker.receive("B", RemoteReadReceipt("d", "other", "r"))
        tracker.resumeSync("B", reconcile = true)
        tracker.resumeSync("A", reconcile = false)
        while (store.load("A").entries.getValue("s").pendingRead) {
            val work = checkNotNull(tasks.poll(5, TimeUnit.SECONDS)) { "receipt did not finish" }
            work.run()
        }
        assertEquals(listOf("/api/remote/v1/sessions/s/read"), requests)
        assertEquals(setOf("other"), tracker.unreadIDs.value)
        tracker.receive("A", RemoteReadReceipt("d", "other", "r"))
        while (tasks.isNotEmpty()) tasks.remove().run()
        assertTrue(tracker.unreadIDs.value.isEmpty())
        assertFalse(store.load("A").entries.getValue("other").pendingRead)
        assertEquals(1, requests.size)
        tracker.configure(null)
    }

    @Test fun repeatedDetailOnlyChecksTheNewlyCompletedRun() {
        val store = Store()
        val tasks = LinkedBlockingQueue<Runnable>()
        val tracker = RemoteSessionReadTracker(store, Executor { tasks.add(it) })
        val checked = mutableListOf<String>()
        tracker.configure("owner") { _, body ->
            checked.add(body.getJSONArray("sessionIds").toString())
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "s").put("runId", "r")))
        }
        tracker.observe("owner", listOf(session("unrelated")), baseline.toString())
        tracker.observe("owner", listOf(session()), null, catalogVersion = null)
        tracker.observe("owner", listOf(session().copy(controlVersion = "3")), null, catalogVersion = null)
        while (store.states["owner"]?.entries?.get("s")?.unread != false) {
            checkNotNull(tasks.poll(5, TimeUnit.SECONDS)) { "detail check did not finish" }.run()
        }
        assertEquals(listOf("[\"s\"]"), checked)
        assertEquals(setOf("unrelated"), tracker.unreadIDs.value)
        tracker.configure(null)
    }

    @Test fun catalogStartedBeforeReconnectOnlyRechecksItsNewUnreadCompletions() {
        val store = Store()
        val tasks = LinkedBlockingQueue<Runnable>()
        val tracker = RemoteSessionReadTracker(store, Executor { tasks.add(it) })
        val requests = mutableListOf<String>()
        tracker.configure("owner") { _, body ->
            requests.add(body.getJSONArray("sessionIds").toString())
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "late").put("runId", "r")))
        }
        val before = tracker.reconciliationVersion
        tracker.resumeSync("owner", reconcile = true)
        while (tasks.isNotEmpty()) tasks.remove().run()
        tracker.observe("owner", listOf(session("current")), baseline.toString(), catalogVersion = tracker.reconciliationVersion)
        tracker.observe("owner", listOf(session("late"), session("seen").copy(lastReadRunId = "r")),
            baseline.toString(), catalogVersion = before)
        while (store.states["owner"]?.entries?.get("late")?.unread != false) {
            checkNotNull(tasks.poll(5, TimeUnit.SECONDS)) { "late catalog check did not finish" }.run()
        }
        assertEquals(listOf("[\"late\"]"), requests)
        assertEquals(setOf("current"), tracker.unreadIDs.value)
        tracker.configure(null)
    }

    @Test fun refreshingSameRegistrationReconcilesAgainButDowngradeCancelsSync() {
        val store = Store()
        val tasks = LinkedBlockingQueue<Runnable>()
        val tracker = RemoteSessionReadTracker(store, Executor { tasks.add(it) })
        tracker.configure("A") { _, _ -> error("obsolete transport") }
        tracker.observe("A", listOf(session()), baseline.toString())
        tracker.resumeSync("A", reconcile = true)
        tracker.configure("A") { _, _ ->
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "s").put("runId", "r")))
        }
        while (store.states["A"]?.entries?.get("s")?.unread != false) {
            checkNotNull(tasks.poll(5, TimeUnit.SECONDS)) { "registration refresh lost the query" }.run()
        }
        tracker.configure("A")
        tracker.observe("A", listOf(session("new")), null, catalogVersion = null)
        tracker.receive("A", RemoteReadReceipt("d", "new", "r"))
        tracker.resumeSync("A", reconcile = true)
        while (tasks.isNotEmpty()) tasks.remove().run()
        assertEquals(setOf("new"), tracker.unreadIDs.value)
        tracker.configure(null)
    }

    @Test fun switchingAccountsCancelsPendingUploadsAndIgnoresFramesForOldScope() {
        val store = Store()
        val queue = Queue()
        val tracker = RemoteSessionReadTracker(store, queue)
        var count = 0
        val send: RemoteReadPost = { _, _ -> count++; JSONObject().put("accepted", true) }
        tracker.configure("A", send)
        tracker.observe("A", listOf(session()), baseline.toString())
        tracker.markDisplayed("A", session())
        tracker.resumeSync("A", reconcile = true)
        tracker.configure("B", send)
        tracker.observe("B", listOf(session()), baseline.toString())
        tracker.receive("A", RemoteReadReceipt("d", "s", "r"))
        queue.drain()
        assertEquals(0, count)
        assertTrue(store.load("A").entries.getValue("s").pendingRead)
        assertEquals(setOf("s"), tracker.unreadIDs.value)
    }

    @Test fun firstInstallDoesNotFloodHistoricalCompletions() {
        val state = state()
        state.observe(session().copy(runFinishedAt = "2026-10-26T00:00:00Z"))
        state.observe(session("equal").copy(runFinishedAt = baseline.toString()))
        state.observe(session("unknown").copy(runFinishedAt = "bad"))
        assertTrue(state.unreadIDs.isEmpty())
        state.observe(session("new"))
        assertEquals(setOf("new"), state.unreadIDs)
    }

    @Test fun firstLegacyCompletionUsesCreationEvidenceAndStaysReadAfterOpening() {
        val state = state()
        val old = session("old").copy(runStatus = null, runId = null, runFinishedAt = null,
            localStatus = "completed", createdAt = baseline.minusSeconds(1).toString(),
            updatedAt = baseline.plusSeconds(5).toString())
        val local = old.copy(id = "local")
        state.observe(old)
        state.observe(old.copy(id = "new", createdAt = baseline.plusSeconds(1).toString()))
        state.observe(session("newRun").copy(runFinishedAt = null, runStartedAt = baseline.plusSeconds(1).toString()))
        state.observe(local, locallyCreated = true)
        assertEquals(setOf("new", "newRun", "local"), state.unreadIDs)
        state.observe(local, read = true)
        state.observe(local, locallyCreated = true)
        assertFalse("local" in state.unreadIDs)
    }

    @Test fun addingRunDetailsToAnAcknowledgedLegacyResultKeepsItRead() {
        for ((local, terminal) in listOf("completed" to "succeeded", "error" to "failed")) {
            val state = state()
            val full = session(status = terminal).copy(runPresence = RemoteRunPresence.PRESENT)
            val legacy = full.copy(runStatus = null, runId = null, runStatusVersion = null,
                runPresence = RemoteRunPresence.MISSING, localStatus = local)
            state.observe(legacy)
            state.observe(legacy, read = true)
            state.observe(full)
            assertEquals(full.runId, state.entries[full.id]?.runId)
            assertTrue(state.unreadIDs.isEmpty())
            assertTrue(state.failedUnreadIDs.isEmpty())
        }
    }

    @Test fun observedRunningCompletionAndNewRunRequireAReadAgain() {
        val state = state()
        state.observe(session(status = "running", version = "1"))
        state.observe(session().copy(runFinishedAt = null))
        assertEquals(setOf("s"), state.unreadIDs)
        state.observe(session(), read = true)
        assertTrue(state.unreadIDs.isEmpty())
        assertNull(state.observe(session()))
        val next = session(run = "r2", status = "running", seq = "20", version = "1").copy(controlVersion = "3")
        state.observe(next)
        state.observe(next.copy(runStatus = "succeeded", runStatusVersion = "2"))
        assertEquals(setOf("s"), state.unreadIDs)
        assertNull(state.observe(session(), read = true))
        assertEquals(setOf("s"), state.unreadIDs)
    }

    @Test fun failedCancelledAndRunningTasksHaveNoCompletionDot() {
        for (status in listOf("failed", "cancelled", "interrupted", "rejected", "running", "queued")) {
            val state = state()
            state.observe(session(status = status))
            assertTrue(status, state.unreadIDs.isEmpty())
        }
    }

    @Test fun abnormalTerminationHasIndependentWatermarkAndClearsWhenViewedOrRetried() {
        for (status in listOf("failed", "interrupted", "timed_out")) {
            val state = state()
            val failure = session(status = status)
            state.observe(failure)
            assertEquals(setOf("s"), state.failedUnreadIDs)
            assertTrue(state.unreadIDs.isEmpty())
            assertTrue(RemoteSessionReadState.canMarkDisplayed(failure, emptyList(), "10", true, true, false))
            state.observe(failure, read = true)
            assertTrue(state.failedUnreadIDs.isEmpty())
            val retry = session(run = "r2", seq = "11", version = "1", status = "running")
            state.observe(retry)
            state.observe(retry.copy(runStatus = status, runStatusVersion = "2"))
            assertEquals(setOf("s"), state.failedUnreadIDs)
            state.observe(retry.copy(runId = "r3", latestSeq = "12"))
            assertTrue(state.failedUnreadIDs.isEmpty())
        }
    }

    @Test fun delayedAndMalformedSummariesCannotRegressACompletion() {
        val state = state()
        state.observe(session())
        listOf(session(status = "running"), session(seq = "9"), session(version = "1"),
            session().copy(controlVersion = "bad"), session(seq = "-1"), session(version = "bad"),
            session().copy(runId = null), session().copy(deviceId = "other"), session(run = "old")).forEach {
            assertNull(state.observe(it))
        }
        assertEquals(setOf("s"), state.unreadIDs)
    }

    @Test fun sequenceOnlyUpdatesDoNotWriteAndHugeDecimalVersionsRemainOrdered() {
        val state = state()
        state.observe(session())
        assertNull(state.observe(session(seq = "9999999999999999999999999999999999999999")))
        assertEquals("10", state.entries["s"]?.latestSeq)
        assertEquals(1, RemoteSessionReadState.compare("10000000000000000000000000000000000000000", "9999999999999999999999999999999999999999"))
        assertEquals(0, RemoteSessionReadState.compare("0002", "2"))
        assertNull(RemoteSessionReadState.decimal("٢"))
    }

    @Test fun paginationAndEmptyRefreshNeverRemoveUnreadSessions() {
        val state = state()
        (1..50).forEach { state.observe(session(it.toString())) }
        (1..5).forEach { state.observe(session(it.toString()), read = true) }
        assertEquals(45, state.unreadIDs.size)
        assertTrue("50" in state.unreadIDs)
    }

    @Test fun displayedCacheCannotCreateReadStateOrAcknowledgeUnobservedRun() {
        val state = state()
        assertNull(state.observe(session(), read = true))
        state.observe(session(status = "running", version = "1"))
        assertNull(state.observe(session(), read = true))
    }

    @Test fun legacyCompletionRequiresObservedTransition() {
        val state = state()
        val legacy = session().copy(runId = null, runStatus = null, runStatusVersion = null, localStatus = "running")
        state.observe(legacy)
        state.observe(legacy.copy(localStatus = "completed", controlVersion = "3"))
        assertEquals(setOf("s"), state.unreadIDs)
    }

    private fun displayed(messages: List<RemoteMessageItem> = listOf(message()), visible: Boolean = true,
                          foreground: Boolean = true, partial: Boolean = false, seq: String? = "10",
                          loaded: Boolean = false) = RemoteSessionReadState.canMarkDisplayed(
        session(), messages, seq, visible, foreground, partial) { loaded }

    @Test fun backgroundHiddenPartialOrStaleContentCannotBeMarkedRead() {
        assertTrue(displayed())
        assertFalse(displayed(visible = false))
        assertFalse(displayed(foreground = false))
        assertFalse(displayed(partial = true))
        assertFalse(displayed(seq = "9"))
        assertFalse(displayed(seq = null))
        assertFalse(displayed(seq = "bad"))
        assertFalse(displayed(emptyList()))
    }

    @Test fun partialLegacyReplyRequiresCompletionOrCurrentRunEvidence() {
        val reply = message().copy(runId = null)
        val legacy = session().copy(runId = null, runStatus = null, runPresence = RemoteRunPresence.EXPLICIT_NULL,
            localStatus = "completed")
        fun readable(summary: RemoteSessionSummary, result: RemoteMessageItem = reply,
                     earlier: List<RemoteMessageItem> = emptyList()) = RemoteSessionReadState.canMarkDisplayed(
            summary, earlier + result, "10", true, true, true, result)
        assertTrue(readable(legacy))
        assertFalse(readable(legacy.copy(runPresence = RemoteRunPresence.MISSING)))
        assertFalse(readable(legacy.copy(localStatus = "running")))
        assertFalse(readable(session()))
        assertTrue(readable(session(), earlier = listOf(message("user","1").copy(role = "user"))))
        val started = session().copy(runStartedAt = "2026-10-27T00:00:00Z")
        assertTrue(readable(started, reply.copy(createdAt = "2026-10-27T00:00:01Z")))
        assertFalse(readable(started, reply.copy(createdAt = "2026-10-26T23:59:59Z")))
    }

    @Test fun fullPageNeedsSameRunEvidenceAndUsesTheDisplayedTieBreak() {
        val reply = message("b").copy(runId = null)
        val user = message("a").copy(role = "user")
        assertFalse(displayed(listOf(reply)))
        assertFalse(displayed(listOf(user.copy(runId = "old"), reply)))
        assertTrue(displayed(listOf(user, reply)))
        assertFalse(displayed(listOf(reply, user.copy(id = "c"))))
    }

    @Test fun partialViewCanAcknowledgeOnlyTheVerifiedVisibleReply() {
        val reply = message()
        fun canRead(messages: List<RemoteMessageItem>, foreground: Boolean = true) =
            RemoteSessionReadState.canMarkDisplayed(session(), messages, "10", true, foreground, true, reply)
        assertEquals(reply, RemoteSessionReadState.latestReplyOnPage(listOf(reply, message().copy(role = "tool"))))
        assertNull(RemoteSessionReadState.latestReplyOnPage(listOf(reply, message().copy(isReference = true))))
        assertNull(RemoteSessionReadState.latestReplyOnPage(listOf(reply, message().copy(role = "user"))))
        assertTrue(canRead(listOf(reply)))
        assertFalse(canRead(listOf(reply), foreground = false))
        assertFalse(canRead(listOf(reply.copy(revision = "2"))))
        assertFalse(canRead(listOf(reply, message("newer", "3").copy(isReference = true))))
    }

    @Test fun unreadBodyReferenceMustLoadAndStreamingCannotAcknowledge() {
        val ref = RemoteReplyContentReference("content", "1", "10", "hash", "markdown")
        val response = message().copy(blocks = listOf(RemoteContentBlock("markdown", null, null, contentRef = ref)))
        assertFalse(displayed(listOf(response)))
        assertTrue(displayed(listOf(response), loaded = true))
        assertFalse(displayed(listOf(message().copy(status = "streaming"))))
        assertFalse(displayed(listOf(message().copy(contentState = "desktop_only"))))
        assertFalse(displayed(listOf(message(), message("ref", "3").copy(isReference = true))))
    }

    @Test fun oldRunThinkingToolOnlyAndOldAnswerDoNotCount() {
        assertFalse(displayed(listOf(message().copy(runId = "old"))))
        assertFalse(displayed(listOf(message(), message("user", "3").copy(role = "user"))))
        assertFalse(displayed(listOf(message().copy(ordinal = "bad"))))
        for (type in listOf("thinking", "tool")) {
            assertFalse(displayed(listOf(message().copy(blocks = listOf(RemoteContentBlock(type, "working", null))))))
        }
        assertTrue(displayed(listOf(message().copy(blocks = listOf(RemoteContentBlock("artifact", null, null, artifactId = "a"))))))
    }

    private class Queue : Executor {
        val tasks = ArrayDeque<Runnable>()
        override fun execute(command: Runnable) { tasks.addLast(command) }
        fun drain() { while (tasks.isNotEmpty()) tasks.removeFirst().run() }
    }
    private class Store : RemoteSessionReadStoring {
        val states = mutableMapOf<String, RemoteSessionReadState>()
        var loads = 0
        var writes = 0
        var failSave = false
        var failLoad = false
        var failDelete = false
        override fun load(scope: String): RemoteSessionReadState {
            check(!failLoad)
            loads++
            val saved = states[scope] ?: return RemoteSessionReadState()
            return RemoteSessionReadState(saved.baseline, saved.entries.toMutableMap())
        }
        override fun save(scope: String, baseline: Instant, entries: List<RemoteSessionReadState.Entry>) {
            check(!failSave)
            writes++
            val state = states.getOrPut(scope) { RemoteSessionReadState(baseline) }
            entries.forEach { state.entries[it.sessionId] = it }
        }
        override fun delete(scope: String, sessionId: String?, deviceId: String?) {
            check(!failDelete)
            if (sessionId == null && deviceId == null) states.remove(scope)
            else states[scope]?.entries?.values?.removeAll { (sessionId == null || it.sessionId == sessionId) && (deviceId == null || it.deviceId == deviceId) }
        }
    }

    @Test fun readWriteQueuesImmediatelyWithoutMainThreadCallbacksAndSurvivesReset() {
        val store = Store(); val queue = Queue(); val tracker = RemoteSessionReadTracker(store, queue)
        tracker.configure("owner")
        tracker.observe("owner", listOf(session()), baseline.toString())
        tracker.markDisplayed("owner", session())
        tracker.configure(null)
        queue.drain()
        assertFalse(store.states["owner"]!!.entries["s"]!!.unread)
        assertTrue(tracker.unreadIDs.value.isEmpty())
    }

    @Test fun newerReadSupersedesFailedUnreadWrite() {
        val store = Store(); val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        tracker.configure("owner")
        store.failSave = true
        tracker.observe("owner", listOf(session()), baseline.toString())
        tracker.markDisplayed("owner", session())
        store.failSave = false
        tracker.retryPersistence()
        assertFalse(store.states["owner"]!!.entries["s"]!!.unread)
        val writes = store.writes
        tracker.observe("owner", listOf(session(seq = "11")), baseline.toString())
        assertEquals(writes, store.writes)
    }

    @Test fun scopeSwitchDoesNotPublishOrAcknowledgeOtherAccounts() {
        val store = Store(); val queue = Queue(); val tracker = RemoteSessionReadTracker(store, queue)
        tracker.configure("A")
        tracker.observe("A", listOf(session()), baseline.toString())
        tracker.configure("B")
        tracker.markDisplayed("A", session())
        queue.drain()
        assertTrue(tracker.unreadIDs.value.isEmpty())
        assertTrue(store.states["A"]!!.entries["s"]!!.unread)
        tracker.configure("A"); queue.drain()
        assertEquals(setOf("s"), tracker.unreadIDs.value)
    }

    @Test fun revokeOrDeleteCannotResurrectDirtyUnreadWrites() {
        val store = Store(); val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        tracker.configure("owner"); store.failSave = true
        tracker.observe("owner", listOf(session(), session("other").copy(deviceId = "d2")), baseline.toString())
        tracker.forget("owner", deviceId = "d")
        store.failSave = false; tracker.retryPersistence()
        assertEquals(setOf("other"), tracker.unreadIDs.value)
        assertNull(store.states["owner"]?.entries?.get("s"))
        tracker.forget("owner"); tracker.configure(null)
        assertNull(store.states["owner"])
    }

    @Test fun storageLoadFailureOnlyDisablesIndicatorsAndInvalidClockDoesNotCreateBaseline() {
        val store = Store(); store.failLoad = true
        val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        tracker.configure("owner"); tracker.observe("owner", listOf(session()), baseline.toString())
        assertTrue(tracker.unreadIDs.value.isEmpty()); assertEquals(0, store.writes)
        store.failLoad = false; tracker.configure(null); tracker.configure("owner")
        tracker.observe("owner", listOf(session()), "bad")
        assertEquals(0, store.writes)
    }
    @Test fun replacementClientCannotRestoreUnreadAfterOldClientMarksRead() {
        val store = Store(); val queue = Queue(); val old = RemoteSessionReadTracker(store, queue)
        old.configure("A"); old.observe("A", listOf(session()), baseline.toString()); queue.drain()
        val replacement = old.newClient()
        replacement.configure("A"); queue.drain()
        store.failSave = true
        old.markDisplayed("A", session()); old.configure(null); queue.drain()
        assertTrue(replacement.unreadIDs.value.isEmpty())
        store.failSave = false
        replacement.observe("A", listOf(session()), baseline.toString()); queue.drain()
        assertFalse(store.states["A"]!!.entries["s"]!!.unread)
        assertTrue(replacement.unreadIDs.value.isEmpty())
    }

    @Test fun failedDeletionRetriesWithoutRestoringUnreadAndLoadFailureCanRecover() {
        val store = Store(); val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        store.failLoad = true; tracker.configure("A")
        store.failLoad = false; tracker.retryPersistence()
        tracker.observe("A", listOf(session()), baseline.toString())
        assertEquals(setOf("s"), tracker.unreadIDs.value)
        store.failDelete = true; tracker.forget("A", sessionId = "s")
        assertTrue(tracker.unreadIDs.value.isEmpty())
        store.failDelete = false; tracker.retryPersistence()
        assertTrue(store.states["A"]!!.entries.isEmpty())
    }

    @Test fun inactiveCleanCachesAreEvictedAndReloadFromDiskWithoutLosingRead() {
        val store = Store(); val events = mutableListOf<String>()
        val tracker = RemoteSessionReadTracker(store, Executor { it.run() }, reportEvent = { events.add(it) })
        repeat(12) {
            val scope = "owner-$it"
            tracker.configure(scope)
            tracker.observe(scope, listOf(session()), baseline.toString())
            tracker.markDisplayed(scope, session())
        }
        val loads = store.loads
        tracker.configure("owner-0")
        assertEquals(loads + 1, store.loads)
        assertTrue(tracker.unreadIDs.value.isEmpty())
        assertTrue(events.any { it.startsWith("cache_evicted") })
        assertTrue(events.none { it.contains("owner-") || it.contains("Task") })
    }

    @Test fun inactiveDirtyCacheIsRetainedUntilWriteCanBeRetried() {
        val store = Store(); val tracker = RemoteSessionReadTracker(store, Executor { it.run() })
        tracker.configure("unsaved"); store.failSave = true
        tracker.observe("unsaved", listOf(session()), baseline.toString())
        store.failSave = false
        repeat(12) { tracker.configure("other-$it") }
        tracker.configure("unsaved"); tracker.retryPersistence()
        assertTrue(store.states["unsaved"]!!.entries["s"]!!.unread)
    }

    @Test fun badgeDiagnosticsDescribeCompletionReadAndScopeResetWithoutChangingReadState() {
        val events = mutableListOf<BadgeDiagnostic>()
        val tracker = RemoteSessionReadTracker(Store(), Executor { it.run() }, reportDiagnostic = { events.add(it) })
        tracker.configure("private-scope")
        tracker.observe("private-scope", listOf(session()), baseline.toString())
        assertEquals(1, tracker.unreadIDs.value.size)
        tracker.markDisplayed("private-scope", session())
        assertTrue(tracker.unreadIDs.value.isEmpty())
        tracker.configure(null)
        val completed = events.first { it.reason == BadgeDiagnostic.Reason.COMPLETION_OBSERVED }
        assertEquals(0, completed.previous); assertEquals(1, completed.count)
        val read = events.first { it.reason == BadgeDiagnostic.Reason.MARKED_READ }
        assertEquals(1, read.previous); assertEquals(0, read.count)
        assertEquals(BadgeDiagnostic.Reason.SCOPE_CHANGED, events.last().reason)
        assertTrue(events.none { it.fields.contains("private-scope") })
    }


    @Test fun delayedActivityCannotErasePendingReadOrCreateAnotherDotForTheSameRun() {
        val state = state()
        val original = session()
        state.observe(original)
        state.observe(original, read = true)
        val saved = state.entries.getValue("s")
        assertTrue(saved.pendingRead)
        for (status in listOf("running", "waiting_local", "reconciling")) {
            assertNull(state.observe(session(status = status, seq = "11", version = "3").copy(controlVersion = "3")))
            assertEquals(saved, state.entries["s"])
        }
        val next = session(run = "next", seq = "12").copy(controlVersion = "4")
        state.observe(next)
        assertNull(state.receive(saved.receipt!!, allowEarly = true))
        assertEquals(setOf("s"), state.unreadIDs)
        assertNull(state.observe(original, read = true))
        assertTrue(state.entries.getValue("s").unread)
    }
}
