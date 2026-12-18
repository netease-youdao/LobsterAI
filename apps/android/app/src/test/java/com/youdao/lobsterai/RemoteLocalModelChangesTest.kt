package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteLocalModelChangesTest {
    private val a = RemoteLocalModelChanges.Selection("a", "subscription", "A")
    private val b = RemoteLocalModelChanges.Selection("b", "subscription", "B")
    private val c = RemoteLocalModelChanges.Selection("c", "custom", "C")
    private fun message(id: String, ordinal: String, role: String) =
        RemoteMessageItem(id, ordinal, "1", role, "text", false)

    @Test fun confirmationTracksTheCachedModelUntilAnotherTurnStarts() {
        val state = RemoteLocalModelChanges()
        assertNull(state.cachedModelRequiringConfirmation(a, b, null, false))
        assertEquals(a, state.cachedModelRequiringConfirmation(a, b, null, true))
        assertEquals(a, state.cachedModelRequiringConfirmation(a, b, "u1", false))
        assertTrue(state.notices.isEmpty())
        val pending = state.record(a, b, "10", "u1")
        assertNull(pending.cachedModelRequiringConfirmation(b, b, "u1", false))
        assertNull(pending.cachedModelRequiringConfirmation(b, a, "u1", false))
        assertEquals(a, pending.cachedModelRequiringConfirmation(b, b.copy(source = "custom"), "u1", false))
        assertEquals(b, pending.cachedModelRequiringConfirmation(b, a, "u2", false))
        assertEquals(b, pending.seal().cachedModelRequiringConfirmation(b, a, "u1", false))
    }

    @Test fun consecutiveSelectionsMergeAtOriginalAnchorAndRevertingRemovesNotice() {
        val first = RemoteLocalModelChanges().record(a, b, "10", "u1")
        val merged = first.record(b, c, "12", "u1")
        assertEquals(1, merged.notices.size)
        assertEquals(a, merged.notices.single().previous)
        assertEquals(c, merged.notices.single().next)
        assertEquals("10", merged.notices.single().afterOrdinal)
        assertTrue(merged.record(c, a, "12", "u1").notices.isEmpty())
    }
    @Test fun sameSelectionAndLabelChangesDoNotReopenTip() {
        val state = RemoteLocalModelChanges().record(a, b, "10", null)
        assertSame(state, state.record(b, b.copy(name = "new label"), "12", null))
    }
    @Test fun sendFreezesRecordEvenBeforeNextMessageArrives() {
        val first = RemoteLocalModelChanges().record(a, b, "10", "u1")
        val sent = first.seal().record(b, a, "10", "u1")
        assertEquals(2, sent.notices.size)
        assertEquals(first.notices.first().id, sent.notices.first().id)
        assertTrue(RemoteLocalModelChanges().notices.isEmpty())
    }
    @Test fun nextRemoteUserMessageAlsoFreezesPriorRecord() {
        val state = RemoteLocalModelChanges().record(a, b, "10", "u1").record(b, a, "20", "u2")
        assertEquals(listOf("10", "20"), state.notices.map { it.afterOrdinal })
    }
    @Test fun recordsRemainBetweenTurnsAcrossHistoryAndStreamingUpdates() {
        val state = RemoteLocalModelChanges().record(a, b, "10", "u1")
        val original = listOf(message("u1", "9", "user"), message("r1", "10", "assistant"))
        fun keys(messages: List<RemoteMessageItem>) = RemoteConversationTimeline.entries(messages, emptyList(), state.notices).map { it.key }
        val notice = "model-change:${state.notices.single().id}"
        assertEquals(listOf("message:u1", "response:r1", notice), keys(original))
        val extended = original + message("fragment", "11", "assistant") + message("u2", "12", "user") + message("r2", "13", "assistant")
        assertEquals(listOf("message:older", "message:u1", "response:r1", notice, "message:u2", "response:r2"),
            keys(listOf(message("older", "1", "user")) + extended))
        assertTrue(RemoteConversationTimeline.entries(original, emptyList()).none { it is RemoteConversationEntry.ModelChange })
    }
    @Test fun ordinalComparisonDoesNotOverflowAndSourceIsPartOfIdentity() {
        assertTrue(RemoteLocalModelChanges.compareOrdinal("999999999999999999999", "1000000000000000000000") < 0)
        assertEquals(0, RemoteLocalModelChanges.compareOrdinal("0009", "9"))
        assertFalse(a.matches(a.copy(source = "custom")))
    }
}
