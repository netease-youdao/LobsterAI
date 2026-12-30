package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class RemotePendingPostTest {
    private val pending = RemotePendingSend("command", "session", "draft", "{}")

    @Test fun busyRejectionIsRecordedBeforeAReopenedDetailCanRetry() = runBlocking {
        for (attempt in listOf(pending, pending.copy(retryCount = 1))) {
            var stored = attempt
            val reopened = attempt.copy()
            val failure = runCatching {
                attempt.postTracked({ error ->
                    assertTrue(reopened.isPosting)
                    stored = checkNotNull(attempt.rejectedIfCurrent(stored, RemoteCommandMessages.forError(error)))
                }) {
                    assertTrue(reopened.isPosting)
                    throw RemoteApiException(409, 47004, "会话有尚未核对的启动命令")
                }
            }
            assertTrue(failure.exceptionOrNull() is RemoteApiException)
            assertFalse(reopened.isPosting)
            assertTrue(stored.isFailure)
            assertEquals("0", stored.statusVersion)
            assertEquals(attempt.text, stored.text)
            assertEquals("正在等待电脑确认上一轮执行结果，请稍后刷新。", stored.error)
        }
    }

    @Test fun lateRejectionCannotReplaceAnotherSendOrAcceptedReceipt() {
        for (current in listOf(null, pending.copy(id = "new"), pending.copy(sessionId = "new"),
            pending.copy(requestBody = "changed"), pending.copy(status = "accepted", statusVersion = "1"))) {
            assertNull(pending.rejectedIfCurrent(current, "rejected"))
        }
    }

    @Test fun ambiguousFailuresStillRequireReconciliation() = runBlocking {
        for (failure in listOf(IOException("offline"), RemoteApiException(429, 47011, "busy"),
            RemoteApiException(503, 47004, "unknown"))) {
            val result = runCatching {
                pending.postTracked({ fail("Uncertain failure cannot settle the command") }) { throw failure }
            }
            assertEquals(failure.javaClass, result.exceptionOrNull()?.javaClass)
            assertFalse(pending.isPosting)
        }
    }

    @Test fun acceptedWithoutSessionSurvivesClosingCreateAndStaleReceipts() {
        val create = pending.copy(sessionId = "__new__", scope = "target")
        val accepted = RemoteCommandResult(create.id, "accepted", "1", null, null, acceptedAt = "first")
        val restored = create.updated(accepted).copy()
        assertEquals("accepted", restored.status)
        assertFalse(restored.unacknowledgedIn("target"))
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteApiException(404, 47016, "missing")))
        val applied = restored.updated(accepted.copy(status = "applied", statusVersion = "3"))
        val bound = applied.updated(accepted.copy(status = "applied", statusVersion = "3", sessionId = "s", runId = "r"))
        assertEquals("s", bound.receipt().sessionId)
        assertEquals("r", bound.receipt().runId)
        assertEquals("first", bound.acceptedAt)
        for (late in listOf(accepted, accepted.copy(statusVersion = "4", status = "received"),
            accepted.copy(statusVersion = "5", status = "expired"),
            bound.receipt().copy(statusVersion = "6", sessionId = "wrong"),
            bound.receipt().copy(statusVersion = "7", runId = "wrong"),
            bound.receipt().copy(statusVersion = "-1"))) assertEquals(bound, bound.updated(late))
        assertFalse(create.sameRequest(create.copy(scope = "other")))
        assertNull(create.rejectedIfCurrent(create.copy(scope = "other"), "busy"))
    }

    @Test fun continuationWithNoSessionInReceiptKeepsOriginalRequestAndDoesNotRegress() {
        val result = RemoteCommandResult(pending.id, "received", "2", null, null, "r")
        val received = pending.updated(result)
        assertEquals("received", received.status)
        assertTrue(pending.sameRequest(received))
        assertEquals(received, received.updated(result.copy(status = "accepted", statusVersion = "3")))
        assertEquals(received, received.updated(result.copy(sessionId = "another", statusVersion = "4")))
        assertEquals(received, received.updated(result.copy(runId = "another", statusVersion = "5")))
        val race = received.updated(result.copy(statusVersion = "3", status = "rejected", error = "PREPARATION_FAILED"))
        assertFalse(race.isFailure)
        assertEquals("applied", race.updated(result.copy(statusVersion = "4", status = "applied")).status)
    }

    @Test fun backgroundReceiptRefusesOtherSessionOrRunAndAppliedRegression() {
        val activity = RemoteBackgroundActivity()
        activity.submitted("c", "device", "s", "12")
        val applied = RemoteCommandResult("c", "applied", "3", null, "s", "r")
        activity.command(applied)
        activity.command(applied.copy(statusVersion = "4", status = "rejected"))
        activity.command(applied.copy(statusVersion = "5", runId = "other"))
        activity.command(applied.copy(statusVersion = "6", sessionId = "other"))
        assertEquals(applied, activity.pendingCommands().single().result)
    }

    @Test fun missingAfterTimeoutOrConflictNeverPostsTwiceAndOnlyQueriesOriginalId() {
        val missing = RemoteApiException(404, 47016, "missing")
        for (error in listOf(IOException("offline"), RemoteApiException(409, 47043, "bound"),
            RemoteApiException(503, 47003, "busy"), missing)) {
            var posts = 0
            val queries = mutableListOf<String>()
            val failure = runCatching {
                RemoteCommandSubmissionPolicy.submitOnce("original", null, {}, {},
                    submit = { posts++; throw error },
                    lookup = { queries.add(it); throw missing }, sleep = {})
            }
            assertSame(error, failure.exceptionOrNull())
            assertEquals(1, posts)
            assertEquals(List(6) { "original" }, queries)
        }
    }

    @Test fun lateOriginalReceiptHealsWithoutRepostingOrPromotingAnUnrelatedCommand() {
        val accepted = RemoteCommandResult("original", "accepted", "1", null, null)
        val applied = accepted.copy(status = "applied", statusVersion = "3", sessionId = "s", runId = "r")
        var posts = 0
        var queries = 0
        val observed = mutableListOf<RemoteCommandResult?>()
        val waits = mutableListOf<Long>()
        val result = RemoteCommandSubmissionPolicy.submitOnce("original", null, {}, { observed.add(it) },
            submit = { posts++; accepted },
            lookup = {
                assertEquals("original", it)
                when (++queries) {
                    1 -> throw RemoteApiException(404, 47016, "missing")
                    2 -> throw RemoteApiException(429, 47011, "busy", retryAfterMs = 3_100)
                    3 -> applied.copy(id = "different")
                    else -> applied
                }
            }, sleep = { waits.add(it) })
        assertEquals(listOf(250L, 500L, 3_100L, 1_000L), waits)
        assertEquals(listOf(accepted, applied), observed)
        assertEquals(1, posts)
        assertEquals(applied, result)
    }

    @Test fun definitiveVersionConflictNeverStartsAnAutomaticRetry() {
        var posts = 0
        val rejected = RemoteApiException(409, 47005, "version changed")
        val failure = runCatching {
            RemoteCommandSubmissionPolicy.submitOnce("original", "s", {}, {},
                submit = { posts++; throw rejected }, lookup = { error("unexpected lookup") }, sleep = {})
        }
        assertSame(rejected, failure.exceptionOrNull())
        assertEquals(1, posts)
    }
}
