package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteSessionModelDraftSubmissionTest {
    private fun submission() = RemoteSessionModelDraftSubmission().apply {
        begin("session", "preparation", "9", "selected", "high")
        bind("preparation", "command")
    }

    private fun consume(
        state: RemoteSessionModelDraftSubmission, version: String? = "10",
        ref: String = "desktop-new-model", thinking: String? = "high",
        commands: Set<String> = emptySet(), sessionId: String = "session",
    ) = state.consumeIfSynced(sessionId, version, RemoteInputModel(ref, "1", ref, thinking), commands)

    @Test fun waitsForApplicationAndSyncedInputVersion() {
        val state = submission()
        listOf("submitting", "accepted", "received", "reconciling").forEach {
            state.observe("command", it)
            assertFalse(consume(state))
        }
        state.observe("command", "applied")
        listOf(null, "invalid", "-1", "+10", "8", "9").forEach { assertFalse(consume(state, version = it)) }
        assertFalse(state.consumeIfSynced("session", "10", null, emptySet()))
        assertTrue(consume(state))
        assertFalse(consume(state))
    }

    @Test fun sameModelAndThinkingCanKeepTheSameInputVersion() {
        val state = submission()
        state.observe("command", "applied")
        assertFalse(consume(state, version = "9", ref = "selected", thinking = "off"))
        assertTrue(consume(state, version = "09", ref = "selected"))
    }

    @Test fun correlatedUserMessageConfirmsLostResponse() {
        val state = submission()
        assertFalse(consume(state, commands = setOf("other-command")))
        assertFalse(consume(state, version = "9", commands = setOf("command")))
        assertTrue(consume(state, commands = setOf("command")))
    }

    @Test fun supportsSnapshotBeforeCommandAndCommandBeforeSnapshot() {
        val state = submission()
        assertFalse(consume(state))
        state.observe("command", "applied")
        assertTrue(consume(state))
        val second = submission()
        second.observe("command", "applied")
        assertFalse(consume(second, version = "9"))
        assertTrue(consume(second))
    }

    @Test fun rejectedAndExpiredSelectionsRemainAvailableForRetry() {
        listOf("rejected", "expired").forEach { status ->
            val state = submission()
            state.observe("command", status)
            assertFalse(consume(state, commands = setOf("command")))
            state.begin("session", "retry-preparation", "9", "selected", "high")
            state.bind("retry-preparation", "retry")
            state.observe("command", "applied")
            assertFalse(consume(state))
            state.observe("retry", "applied")
            assertTrue(consume(state))
        }
    }

    @Test fun laterModelOrThinkingEditCannotBeConsumedByAnOldCommand() {
        val state = submission()
        state.selectionChanged()
        state.bind("preparation", "command")
        state.observe("command", "applied")
        assertFalse(consume(state, commands = setOf("command")))
        // Even choosing the original model again is a new draft.
        state.begin("session", "new-preparation", "9", "selected", "high")
        state.bind("preparation", "command")
        assertFalse(consume(state, commands = setOf("command")))
        state.bind("new-preparation", "new-command")
        assertTrue(consume(state, commands = setOf("new-command")))
    }

    @Test fun ignoresOtherSessionsAndCommands() {
        val state = submission()
        state.observe("other-command", "applied")
        assertFalse(consume(state))
        state.observe("command", "applied")
        assertFalse(consume(state, sessionId = "other-session"))
        assertTrue(consume(state))
    }

    @Test fun keepSessionAndNavigationResetDoNotLeaveAnOldSubmission() {
        val state = submission()
        state.begin("session", "keep", "9", null, null)
        state.bind("keep", "command")
        state.observe("command", "applied")
        assertFalse(consume(state))
        val navigated = submission()
        navigated.selectionChanged()
        assertFalse(consume(navigated, commands = setOf("command")))
    }

    @Test fun unboundPreparationCannotConsumeASelection() {
        val state = RemoteSessionModelDraftSubmission()
        state.begin("session", "preparation", "9", "selected", "high")
        assertFalse(consume(state, commands = setOf("command")))
    }

    @Test fun supportsVersionsBeyondLongRangeAndAbsentThinking() {
        val state = RemoteSessionModelDraftSubmission()
        state.begin("session", "preparation", "18446744073709551616", "selected", null)
        state.bind("preparation", "command")
        state.observe("command", "applied")
        assertFalse(consume(state, version = "18446744073709551615", ref = "selected", thinking = null))
        assertTrue(consume(state, version = "18446744073709551616", ref = "selected", thinking = ""))
    }
}
