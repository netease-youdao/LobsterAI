package com.youdao.lobsterai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.time.Instant

class RemoteSessionDeletionTest {
    private val session = RemoteSessionSummary("session", "desktop", "PC", "private title", "", "", null,
        controlVersion = "9007199254740993", deletionGuard = RemoteSessionDeletionGuard("12", null))
    private var now = Instant.parse("2026-12-29T10:00:00Z")
    private val journal = mutableMapOf<String, String>()
    private val terminal = mutableListOf<String>()

    private fun inbox(exchange: (String, JSONObject?) -> JSONObject) = RemoteDeletionInbox(
        1, { now }, {}, { journal.values.toList() },
        { key, value -> if (value == null) journal.remove(key) else journal[key] = value },
        exchange, { terminal.add(it.state) },
    )

    private fun operation(state: String, version: String = "1") = JSONObject()
        .put("operationId", "op").put("sessionId", "session").put("deviceId", "desktop")
        .put("deletionVersion", "1").put("stateVersion", version).put("state", state)
        .put("action", "delete").put("canWithdraw", true).put("canConfirm", true)
        .put("display", JSONObject().put("title", "private title"))
        .put("confirmation", JSONObject().put("token", "private token").put("requiredAction", "stop_and_delete")
            .put("expiresAt", now.plusSeconds(600).toString()))

    @Test fun lostAcceptanceIsLookedUpByOriginalRequestBeforeAnyRetry() = runBlocking {
        var id = ""
        val first = inbox { path, body ->
            assertEquals("sessions/session/deletions", path)
            id = body!!.getString("requestId")
            assertTrue(journal.getValue("session").contains(id))
            assertEquals("9007199254740993", body.get("expectedControlVersion"))
            assertTrue(body.has("expectedRunId") && body.isNull("expectedRunId"))
            throw IOException("lost response")
        }
        assertTrue(runCatching { first.submit(session, "delete") }.exceptionOrNull() is IOException)
        val second = inbox { path, body ->
            assertNull(body)
            assertEquals("session-deletion-requests/$id", path)
            operation("needs_confirmation", "2")
        }
        second.submit(session, "delete")
        assertEquals("session", second.selectedId)
        assertFalse(journal.getValue("session").contains("private"))
        assertTrue(terminal.isEmpty())

        val third = inbox { path, body ->
            assertNull(body)
            if (path.startsWith("session-deletions?")) JSONObject().put("items", JSONArray()) else {
                assertEquals("session-deletions/op", path)
                operation("completed", "3")
            }
        }
        third.reconcile(true)
        assertEquals(listOf("completed"), terminal)
        assertTrue(journal.isEmpty())
    }

    @Test fun confirmUsesRequiredActionAndExactVersionAndWaitsForCompletion() = runBlocking {
        val version = "9007199254740993"
        val client = inbox { path, body ->
            when (path) {
                "sessions/session/deletions" -> operation("needs_confirmation", version)
                "session-deletions/op/confirm" -> {
                    assertEquals(setOf("confirmationId", "confirmationToken", "expectedStateVersion", "action"),
                        body!!.keys().asSequence().toSet())
                    assertEquals(version, body.get("expectedStateVersion"))
                    assertEquals("private token", body.getString("confirmationToken"))
                    assertEquals("stop_and_delete", body.getString("action"))
                    operation("queued", "9007199254740994").put("deletionVersion", "2")
                }
                "session-deletions/op" -> operation("completed", "9007199254740995").put("deletionVersion", "2")
                else -> error(path)
            }
        }
        client.submit(session, "delete")
        val old = client.pending.getValue("session")
        client.decide(old, withdraw = false)
        assertTrue(runCatching { client.decide(old, withdraw = false) }.isFailure)
        assertTrue(terminal.isEmpty())
        client.reconcile(false)
        assertEquals(listOf("completed"), terminal)
        assertTrue(client.pending.isEmpty())
    }

    @Test fun withdrawalReleasesTheOriginalIdAndKeepsTask() = runBlocking {
        val ids = mutableListOf<String>()
        val client = inbox { path, body ->
            when (path) {
                "sessions/session/deletions" -> {
                    ids += body!!.getString("requestId")
                    operation("blocked")
                }
                "session-deletions/op/withdraw" -> {
                    assertEquals(setOf("withdrawalId", "expectedStateVersion"), body!!.keys().asSequence().toSet())
                    assertEquals("1", body.get("expectedStateVersion"))
                    operation("cancelled", "2")
                }
                else -> error(path)
            }
        }
        client.submit(session, "delete")
        client.decide(client.pending.getValue("session"), withdraw = true)
        assertEquals(listOf("cancelled"), terminal)
        assertFalse(client.tracks("session"))
        client.submit(session, "delete")
        assertEquals(2, ids.distinct().size)
    }

    @Test fun lateUnresolvedPageCannotReviveAWithdrawnOperationOrBlockTheNextOne() = runBlocking {
        var id = "op"
        val client = inbox { path, _ ->
            if (path.endsWith("/withdraw")) operation("cancelled", "2")
            else JSONObject().put("items", JSONArray().put(operation("queued").put("operationId", id)))
        }
        client.reconcile(true)
        client.decide(client.pending.getValue("session"), withdraw = true)
        client.reconcile(true)
        assertTrue(client.pending.isEmpty())
        assertFalse(client.tracks("session"))
        id = "next"
        client.reconcile(true)
        assertEquals("next", client.pending.getValue("session").operationId)
    }

    @Test fun unresolvedPaginationAndUnknownStopNeverAuthorizeActions() = runBlocking {
        var calls = 0
        val client = inbox { path, body ->
            assertNull(body)
            if (++calls == 1) JSONObject().put("items", JSONArray()).put("nextCursor", "a+/b") else {
                assertTrue(path.endsWith("cursor=a%2B%2Fb"))
                JSONObject().put("items", JSONArray().put(operation("needs_confirmation").put("reason", "STOP_UNKNOWN")))
            }
        }
        client.reconcile(true)
        val unknown = client.pending.getValue("session")
        assertNull(unknown.confirmAction(now))
        assertFalse(unknown.withdrawable)
        assertTrue(runCatching { client.decide(unknown, withdraw = false) }.isFailure)
        assertTrue(runCatching { client.decide(unknown, withdraw = true) }.isFailure)
        assertEquals(2, calls)
        assertTrue(terminal.isEmpty())
    }

    @Test fun expiredOrUnsupportedConfirmationIsNeverSent() {
        val op = parseSessionDeletion(operation("needs_confirmation"))
        assertNull(op.confirmAction(now.plusSeconds(600)))
        assertNull(op.copy(canConfirm = false).confirmAction(now))
        assertNull(op.copy(state = "blocked").confirmAction(now))
        assertEquals("stop_and_delete", op.copy(state = "blocked", reason = "AUTHORIZATION_CHANGED").confirmAction(now))
        assertNull(op.copy(state = "reconciling").confirmAction(now))
        assertFalse(op.copy(state = "reconciling").withdrawable)
    }

    @Test fun staleOrMismatchedResultsCannotRemoveAnotherTask() = runBlocking {
        val responses = ArrayDeque(listOf(operation("queued", "9"), operation("completed", "8"),
            operation("completed", "10").put("sessionId", "another"),
            operation("completed", "10").put("deviceId", "another"),
            operation("completed", "10").put("operationId", "another")))
        val client = inbox { _, _ -> responses.removeFirst() }
        client.submit(session, "delete")
        client.reconcile(false)
        repeat(3) { assertTrue(runCatching { client.reconcile(false) }.exceptionOrNull() is IllegalStateException) }
        assertEquals("9", client.pending.getValue("session").stateVersion)
        assertTrue(terminal.isEmpty())
    }

    @Test fun unsafeWithdrawalRequiresReconciliationBeforeNextAction() = runBlocking {
        val client = inbox { path, _ ->
            when (path) {
                "sessions/session/deletions" -> operation("needs_confirmation")
                "session-deletions/op/withdraw" -> throw RemoteApiException(409, 47133, "unsafe")
                "session-deletions/op" -> operation("reconciling", "2").put("reason", "STOP_UNKNOWN")
                else -> error(path)
            }
        }
        client.submit(session, "delete")
        val stale = client.pending.getValue("session")
        assertTrue(runCatching { client.decide(stale, true) }.exceptionOrNull() is RemoteApiException)
        assertFalse(client.pending.getValue("session").withdrawable)
        assertTrue(runCatching { client.decide(stale, false) }.exceptionOrNull() is IllegalStateException)
        client.reconcile(false)
        assertTrue(client.pending.getValue("session").reconciling)
        assertTrue(terminal.isEmpty())
    }

    @Test fun retryAfterIsSharedByForegroundRecoveryAndManualSubmit() = runBlocking {
        var calls = 0
        val client = inbox { _, _ ->
            if (++calls == 1) throw RemoteApiException(429, 47011, "rate limited", retryAfterMs = 60_000)
            operation("queued")
        }
        assertTrue(runCatching { client.submit(session, "delete") }.isFailure)
        now = now.plusSeconds(59)
        assertTrue(runCatching { client.reconcile(true) }.isFailure)
        assertTrue(runCatching { client.submit(session, "delete") }.isFailure)
        assertEquals(1, calls)
        assertFalse(client.tracks(session.id))
        assertTrue(journal.isEmpty())
        now = now.plusSeconds(1)
        client.submit(session, "delete")
        assertEquals(2, calls)
        assertTrue(client.tracks(session.id))
    }

    @Test fun unacceptedCreateDoesNotMaskAnotherPhonesDeletion() = runBlocking {
        val first = inbox { _, _ -> throw IOException("lost response") }
        assertTrue(runCatching { first.submit(session, "delete") }.isFailure)
        var replacement = false
        val client = inbox { path, _ ->
            when {
                path.startsWith("session-deletion-requests/") -> throw RemoteApiException(404, 47016, "missing")
                path.startsWith("session-deletions?") -> JSONObject().put("items", JSONArray().also {
                    if (replacement) it.put(operation("blocked").put("operationId", "new"))
                })
                path == "session-deletions/new" -> operation("completed", "2").put("operationId", "new")
                else -> error(path)
            }
        }
        client.reconcile(true)
        assertFalse(client.tracks(session.id))
        assertTrue(journal.isNotEmpty())
        replacement = true
        client.reconcile(true)
        assertTrue(client.tracks(session.id))
        assertEquals("new", client.pending.getValue(session.id).operationId)
        client.reconcile(false)
        assertEquals(listOf("completed"), terminal)
        assertTrue(journal.isEmpty())
    }

    @Test fun deletionActionMatchesActiveStatesOnTheServer() {
        for (status in listOf("running", "queued", "starting", "waiting_approval", "waiting_user", "cancelling"))
            assertEquals("stop_and_delete", session.copy(runStatus = status).deletionAction())
        for (status in listOf(null, "succeeded", "failed", "cancelled", "interrupted"))
            assertEquals("delete", session.copy(runStatus = status).deletionAction())
    }

    @Test fun restartFindsNewPendingOperationAfterOriginalCancellation() = runBlocking {
        inbox { _, _ -> operation("blocked") }.submit(session, "delete")
        val client = inbox { path, _ ->
            if (path.startsWith("session-deletions?"))
                JSONObject().put("items", JSONArray().put(operation("needs_confirmation").put("operationId", "new")))
            else {
                assertEquals("session-deletions/op", path)
                operation("cancelled", "2")
            }
        }
        client.reconcile(true)
        assertEquals(listOf("cancelled"), terminal)
        assertEquals("new", client.pending.getValue(session.id).operationId)
        assertEquals(session.id, client.selectedId)
    }

    @Test fun requestAndOperationIdsAreRedacted() {
        assertEquals("/api/remote/v1/session-deletions/:id/withdraw",
            RemoteLogPath.redacted("/api/remote/v1/session-deletions/private/withdraw"))
        assertEquals("/api/remote/v1/session-deletion-requests/:id",
            RemoteLogPath.redacted("/api/remote/v1/session-deletion-requests/private"))
    }

    @Test fun networkFailureAndCancellationKeepOriginalId() = runBlocking {
        for (failure in listOf(IOException("offline"), CancellationException("cancelled"))) {
            val client = inbox { _, _ -> throw failure }
            val thrown = runCatching { client.submit(session, "delete") }.exceptionOrNull()
            assertEquals(failure.javaClass, thrown?.javaClass)
            assertEquals(failure.message, thrown?.message)
            assertTrue(client.tracks(session.id))
            assertTrue(terminal.isEmpty())
        }
    }
}
