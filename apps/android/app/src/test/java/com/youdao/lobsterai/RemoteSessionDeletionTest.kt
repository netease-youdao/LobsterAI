package com.youdao.lobsterai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class RemoteSessionDeletionTest {
    private fun operation(state: String, version: String = "1") = RemoteSessionDeletionOperation(
        operationId = "op", sessionId = "session", deviceId = "desktop", deletionVersion = "1",
        stateVersion = version, state = state, reason = null, action = "delete",
        canWithdraw = true, canConfirm = state == "needs_confirmation", completedAt = null, retryAfterMs = 10,
    )

    @Test fun acceptanceWaitsForDesktopCompletion() = runBlocking {
        val delays = mutableListOf<Long>()
        val responses = ArrayDeque(listOf(operation("running", "2"), operation("completed", "3")))
        val result = awaitRemoteSessionDeletion(operation("queued"), read = {
            assertEquals("op", it)
            responses.removeFirst()
        }, pause = { delays += it })
        assertEquals("completed", result.state)
        assertEquals(listOf(1000L, 1000L), delays)
        assertTrue(responses.isEmpty())
    }

    @Test fun immediateCompletionDoesNotPoll() = runBlocking {
        assertEquals("completed", awaitRemoteSessionDeletion(operation("completed"),
            read = { error("Must not poll") }, pause = { error("Must not wait") }).state)
    }

    @Test fun blockedConfirmationAndCancellationAreNotSuccess() = runBlocking {
        for (state in listOf("blocked", "needs_confirmation", "cancelled")) {
            val result = runCatching { awaitRemoteSessionDeletion(operation(state),
                read = { error("Must not poll") }, pause = { error("Must not wait") }) }
            assertTrue(result.exceptionOrNull() is IllegalStateException)
            assertNotEquals("Must not poll", result.exceptionOrNull()?.message)
            assertNotEquals("Must not wait", result.exceptionOrNull()?.message)
        }
    }

    @Test fun mismatchedResultCannotRemoveAnotherTask() = runBlocking {
        val result = runCatching { awaitRemoteSessionDeletion(operation("queued"),
            read = { operation("completed").copy(sessionId = "another") }, pause = {}) }
        assertEquals("服务返回的删除任务不匹配，请刷新后重试。", result.exceptionOrNull()?.message)
    }

    @Test fun staleCompletionDoesNotFinishNewerOperation() = runBlocking {
        var calls = 0
        val result = awaitRemoteSessionDeletion(operation("running", "9"),
            read = { calls++; operation("completed", if (calls == 1) "8" else "10") }, pause = {})
        assertEquals("10", result.stateVersion)
        assertEquals(2, calls)
    }

    @Test fun networkFailureAndCancellationPropagate() = runBlocking {
        for (failure in listOf(java.io.IOException("offline"), CancellationException("cancelled"))) {
            val result = runCatching { awaitRemoteSessionDeletion(operation("queued"),
                read = { throw failure }, pause = {}) }
            assertSame(failure, result.exceptionOrNull())
        }
    }
}
