package com.youdao.lobsterai

import java.io.IOException
import java.time.Instant
import java.util.concurrent.Executor
import kotlinx.coroutines.Dispatchers
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteSessionReadSyncTest {
    private val state = RemoteSessionReadState(Instant.EPOCH)
    private val work = ArrayDeque<Runnable>()
    private val executor = Executor { work.addLast(it) }
    private val calls = mutableListOf<Pair<String, JSONObject>>()
    private fun drain() {
        while (work.isNotEmpty()) work.removeFirst().run()
    }
    private fun sync(post: RemoteReadPost) = RemoteSessionReadSync(executor,
        post = { path, body -> calls.add(path to body); post(path, body) },
        entries = { state.entries }, apply = { receipts -> receipts.forEach { state.receive(it) } },
        network = Dispatchers.Unconfined, retryDelays = listOf(0, 0, 0))

    private fun observe(id: String, desktop: String = "d", run: String = "r", seq: String = "1",
                        read: Boolean = false) {
        val session = RemoteSessionSummary(id, desktop, "Computer", "Task", "", "", "succeeded",
            runId = run, runFinishedAt = "2026-11-01T00:00:00Z", runStatusVersion = "1",
            controlVersion = "1", latestSeq = seq)
        state.observe(session)
        if (read) state.observe(session, read = true)
    }

    @Test fun negotiatedFramesRequireThreeStringIdentifiers() {
        assertEquals("session_reads_v1", RemoteSessionReads.CAPABILITY)
        assertEquals(mapOf("X-Remote-Session-Reads" to "1"), RemoteSessionReads.headers)
        val frame = JSONObject().put("sessionId", "s").put("runId", "r")
        assertNull(RemoteSessionReads.receipt(frame))
        frame.put("deviceId", "d")
        assertEquals(RemoteReadReceipt("d", "s", "r"), RemoteSessionReads.receipt(frame))
        for (bad in listOf(JSONObject.NULL, 3, " ", true)) {
            assertNull(RemoteSessionReads.receipt(frame.put("runId", bad)))
        }
    }

    @Test fun reconnectBatchesAllPagesByDesktopAndIgnoresUnrequestedOrStaleRuns() {
        repeat(101) { observe("s$it") }
        observe("other", "d2")
        observe("pending", read = true)
        val worker = sync { _, body ->
            val ids = body.getJSONArray("sessionIds")
            val items = JSONArray()
            if (body.getString("deviceId") == "d") {
                repeat(ids.length()) { i ->
                    val id = ids.getString(i)
                    items.put(JSONObject().put("sessionId", id).put("runId", if (id == "s2") "old" else "r"))
                }
                items.put(JSONObject().put("sessionId", "pending").put("runId", "r"))
            } else items.put(JSONObject().put("sessionId", "other").put("runId", "r").put("deviceId", "d"))
            JSONObject().put("items", items)
        }
        worker.reconcile()
        drain()
        assertEquals(listOf(100, 1, 1), calls.map { it.second.getJSONArray("sessionIds").length() })
        assertEquals(listOf("d", "d", "d2"), calls.map { it.second.getString("deviceId") })
        assertTrue(calls.all { it.first == "/api/remote/v1/session-reads/query" })
        assertEquals(setOf("s2", "other"), state.unreadIDs)
        assertTrue(state.entries.getValue("pending").pendingRead)
    }

    @Test fun invalidCachedSessionCannotPoisonTheBatchForValidSessions() {
        observe("pending:local")
        observe("x".repeat(65))
        observe("ok")
        val worker = sync { _, _ ->
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "ok").put("runId", "r")))
        }
        worker.reconcile()
        drain()
        assertEquals("[\"ok\"]", calls.single().second.getJSONArray("sessionIds").toString())
        assertEquals(setOf("pending:local", "x".repeat(65)), state.unreadIDs)
    }

    @Test fun lateDetailIsCheckedOnceWithoutRequeryingUnrelatedPages() {
        observe("s")
        lateinit var worker: RemoteSessionReadSync
        worker = sync { _, _ ->
            if (calls.size == 1) {
                observe("late")
                val receipt = state.entries.getValue("late").receipt!!
                repeat(2) { worker.reconcile(listOf(receipt)) }
                JSONObject().put("items", JSONArray())
            } else JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "late").put("runId", "r")))
        }
        worker.reconcile()
        drain()
        assertEquals(listOf("[\"s\"]", "[\"late\"]"), calls.map { it.second.getJSONArray("sessionIds").toString() })
        assertEquals(setOf("s"), state.unreadIDs)
        assertFalse(state.entries.getValue("late").pendingRead)
    }

    @Test fun queuedDetailCheckSkipsALocallyReadOrReplacedRun() {
        observe("seen")
        observe("changed")
        val worker = sync { _, _ -> JSONObject() }
        worker.reconcile(state.entries.values.mapNotNull { it.receipt })
        observe("seen", read = true)
        observe("changed", run = "new", seq = "2")
        drain()
        assertTrue(calls.isEmpty())
        assertEquals(setOf("changed"), state.unreadIDs)
        assertTrue(state.entries.getValue("seen").pendingRead)
    }

    @Test fun reconnectDuringQueryRunsAgainAndOldResponseCannotAcknowledgeNewRun() {
        observe("s")
        lateinit var worker: RemoteSessionReadSync
        worker = sync { _, _ ->
            if (calls.size == 1) {
                observe("s", run = "new", seq = "2")
                worker.reconcile()
                worker.reconcile()
            }
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "s").put("runId", "r")))
        }
        worker.reconcile()
        drain()
        assertEquals(2, calls.size)
        assertEquals(setOf("s"), state.unreadIDs)
    }

    @Test fun retryableFailuresDoNotStarveOtherSessionsAndRemainPendingUntilReconnect() {
        observe("one", read = true)
        observe("two four", read = true)
        var offline = true
        val worker = sync { path, _ ->
            if (offline && path.contains("/one/")) {
                when (calls.size) {
                    1 -> throw IOException()
                    3 -> JSONObject().put("accepted", false).put("retryable", true)
                    else -> JSONObject().put("accepted", "true")
                }
            } else JSONObject().put("accepted", true)
        }
        worker.flush()
        drain()
        assertEquals(5, calls.size)
        assertEquals("/api/remote/v1/sessions/two%20four/read", calls[1].first)
        assertTrue(calls.all { it.second.length() == 1 && it.second.getString("runId") == "r" })
        assertTrue(state.entries.getValue("one").pendingRead)
        assertFalse(state.entries.getValue("two four").pendingRead)
        offline = false
        worker.flush()
        worker.flush()
        drain()
        assertEquals(6, calls.size)
        assertFalse(state.entries.getValue("one").pendingRead)
        worker.reconcile()
        worker.flush()
        drain()
        assertEquals(6, calls.size)
    }

    @Test fun terminalRejectionAndRevocationAreNotRetried() {
        observe("stale", read = true)
        observe("revoked", read = true)
        val worker = sync { path, _ ->
            if (path.contains("/revoked/")) throw RemoteApiException(403, 47002, "denied")
            JSONObject().put("accepted", false).put("retryable", false)
        }
        repeat(2) { worker.flush(); drain() }
        assertEquals(2, calls.size)
        assertTrue(state.entries.values.none { it.pendingRead || it.unread })
    }

    @Test fun delayedUploadAndRetryCannotClearOrResendASupersededRun() {
        observe("s", read = true)
        observe("deleted", read = true)
        val worker = sync { _, _ ->
            observe("s", run = "new", seq = "2")
            state.entries.remove("deleted")
            JSONObject().put("accepted", true)
        }
        worker.flush()
        drain()
        assertEquals(1, calls.size)
        assertEquals(setOf("s"), state.unreadIDs)
    }

    @Test fun queryRecoversFromTemporaryFailureAndCancellationPreventsQueuedRequests() {
        observe("s")
        val worker = sync { _, _ ->
            if (calls.size == 1) throw IOException()
            JSONObject().put("items", JSONArray().put(JSONObject().put("sessionId", "s").put("runId", "r")))
        }
        worker.reconcile()
        drain()
        assertEquals(2, calls.size)
        assertTrue(state.unreadIDs.isEmpty())
        observe("s2", read = true)
        worker.flush()
        worker.cancel()
        drain()
        assertEquals(2, calls.size)
        assertTrue(state.entries.getValue("s2").pendingRead)
    }
}
