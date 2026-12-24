package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteOptimisticContinuationTest {
    private fun pending() = RemoteOptimisticContinuation("s", "实时aqi是什么", emptySet(),
        setOf("old-user"), setOf("weather"), "old-run", "2", "send", "new-run")
    private fun session(status: String = "running", run: String = "new-run") =
        RemoteSessionSummary("s", "d", "Computer", "Task", "", "", status, run)
    private fun message(id: String, ordinal: String, role: String = "assistant", run: String? = null,
                        command: String? = null, text: String = "") =
        RemoteMessageItem(id, ordinal, "1", role, text, false, status = "streaming",
            runId = run, commandId = command, preview = text)
    private fun user() = message("question", "4", "user", "new-run", "send")
    private fun reply() = message("reply", "5", run = "new-run")

    @Test fun placeholderOnlyHidesThePreviousRunStatus() {
        val p = pending()
        assertTrue(p.awaitsRunProjection(session("cancelled", "old-run"), emptyList()))
        for (state in listOf("waiting_approval", "waiting_local", "failed", "cancelled", "future")) {
            assertFalse(p.awaitsRunProjection(session(state), emptyList()))
            assertFalse(p.canRetire(session(state), emptyList()))
        }
        assertFalse(p.copy(runId = null).awaitsRunProjection(session(), emptyList()))
        assertTrue(p.copy(runId = null).awaitsRunProjection(session(run = "old-run"), listOf(user())))
    }

    @Test fun oldReplyRevisionsAndLateBackfillDoNotAcknowledgeFollowup() {
        val p = pending()
        val old = message("weather", "2", run = "old-run").copy(revision = "99")
        val late = message("late", "3", run = "old-run")
        assertFalse(p.hasResponse(listOf(old, late)))
        for (status in listOf("running", "succeeded")) {
            val s = session(status, "old-run")
            assertFalse(p.canRetire(s, listOf(old, late)))
            assertFalse(RemoteActivityPresentation.isActive(listOf(old, late), s, continuation = p))
            assertFalse(RemoteActivityPresentation.showsStreamingIndicator(old, s, continuation = p))
        }
    }
    @Test fun responseBeforeUserKeepsLocalQuestion() {
        val p = pending()
        assertTrue(p.hasResponse(listOf(reply())))
        assertFalse(p.canRetire(session(), listOf(reply())))
        assertTrue(p.canRetire(session(), listOf(reply(), user())))
        assertTrue(RemoteActivityPresentation.showsStreamingIndicator(reply(), session(), continuation = p))
    }
    @Test fun terminalBeforeUserKeepsLocalQuestion() {
        val p = pending()
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted")) {
            assertTrue(p.hasTerminalRun(session(status), emptyList()))
            assertFalse(p.canRetire(session(status), emptyList()))
            assertTrue(p.canRetire(session(status), listOf(user())))
        }
    }
    @Test fun anotherDevicesTurnDoesNotAcknowledgeFollowup() {
        val other = message("other-user", "4", "user", "other-run", "other-command", "实时aqi是什么")
        val response = message("other-reply", "5", run = "other-run", command = "other-command")
        assertNull(pending().projectedUser(listOf(other)))
        assertFalse(pending().hasResponse(listOf(other, response)))
    }
    @Test fun receiptAfterProjectionReconcilesExistingMessages() {
        val p = pending().copy(commandId = null, runId = null)
        val messages = listOf(user(), reply())
        assertFalse(p.canRetire(session(), messages))
        assertTrue(p.copy(commandId = "send").canRetire(session(), messages))
    }
    @Test fun legacyProjectionRequiresMatchingTextAndLaterResponse() {
        val p = pending()
        val u = message("question", "4", "user", text = p.text)
        val old = message("backfill", "1")
        assertNull(p.projectedUser(listOf(u.copy(preview = "another question"))))
        assertFalse(p.hasResponse(listOf(u, old)))
        assertFalse(p.canRetire(session(), listOf(u)))
        assertTrue(p.canRetire(session(), listOf(u, message("reply", "5"))))
    }
    @Test fun legacyRunBeforeReceiptCanBeCorrelatedByUniqueText() {
        val p = pending().copy(runId = null)
        val u = user().copy(commandId = null, preview = p.text)
        assertEquals(u, p.projectedUser(listOf(u)))
        assertTrue(p.canRetire(session(), listOf(u, reply())))
        assertTrue(p.canRetire(session("succeeded"), listOf(u)))
    }
    @Test fun commandIdentityWinsOverLegacyTextMatch() {
        val p = pending()
        val legacy = message("legacy", "3", "user", text = p.text)
        for (messages in listOf(listOf(legacy, user()), listOf(user(), legacy))) {
            assertEquals(user(), p.projectedUser(messages))
        }
    }
    @Test fun lateHistoryAndLargeOrdinalsCannotMatchCurrentQuestion() {
        val p = pending().copy(baselineDisplayOrdinal = "9007199254740993")
        val old = message("history", "9007199254740992", "user", text = p.text)
        val u = old.copy(id = "question", ordinal = "9007199254740994")
        assertNull(p.projectedUser(listOf(old)))
        assertEquals(u, p.projectedUser(listOf(old, u)))
        assertEquals("9007199254740994", RemoteOptimisticContinuation.latestOrdinal(listOf(u, old)))
    }
    @Test fun identicalUnlinkedQuestionsAreNotGuessed() {
        val p = pending()
        val u = message("first", "3", "user", text = p.text)
        assertNull(p.projectedUser(listOf(u, u.copy(id = "second", ordinal = "4"))))
    }
    @Test fun attachmentOnlyInputMatchesCommandOrRun() {
        val p = pending().copy(text = "", attachmentIds = setOf("image"))
        for (u in listOf(user().copy(runId = null), user().copy(commandId = null))) {
            assertEquals(u, p.projectedUser(listOf(u)))
            assertFalse(p.canRetire(session(), listOf(u)))
            assertTrue(p.canRetire(session(), listOf(u, reply())))
        }
    }
    @Test fun knownIdentityConflictsOverrideMatchingText() {
        val p = pending()
        for (u in listOf(user().copy(commandId = "other", preview = p.text),
            user().copy(commandId = null, runId = "other", preview = p.text),
            user().copy(id = "old-user", preview = p.text))) {
            assertNull(p.projectedUser(listOf(u)))
        }
    }
    @Test fun unlinkedReplyCannotCrossAnotherUserTurn() {
        val own = reply().copy(runId = null)
        val otherUser = message("other", "6", "user", "other-run", "other")
        val otherReply = message("other-reply", "7")
        assertTrue(pending().hasResponse(listOf(user(), own, otherUser)))
        assertFalse(pending().hasResponse(listOf(user(), otherUser, otherReply)))
    }
    @Test fun otherSessionCannotRetireOrEndThisContinuation() {
        val other = session("succeeded").copy(id = "another-session")
        assertFalse(pending().canRetire(other, listOf(user(), reply())))
        assertFalse(pending().hasTerminalRun(other, listOf(user())))
    }
    @Test fun referenceIsNotAcknowledgementUntilFullMessageArrives() {
        val u = user().copy(isReference = true)
        assertNull(pending().projectedUser(listOf(u)))
        assertFalse(pending().hasResponse(listOf(reply().copy(isReference = true))))
        assertFalse(pending().canRetire(session(), listOf(u, reply())))
    }
    @Test fun noContinuationPreservesExistingActivityPresentation() {
        val old = message("weather", "2", run = "old-run")
        assertTrue(RemoteActivityPresentation.showsStreamingIndicator(old, session(run = "old-run")))
        assertTrue(RemoteActivityPresentation.isActive(listOf(old), session(run = "old-run")))
        assertFalse(RemoteActivityPresentation.isActive(listOf(old), session("succeeded", "old-run")))
    }
    @Test fun toolReplyAndCommandOnlyReplyBothAcknowledgeTheCorrectTurn() {
        for (r in listOf(reply().copy(role = "tool"), reply().copy(runId = null, commandId = "send"))) {
            assertTrue(pending().canRetire(session(), listOf(user(), r)))
        }
    }

    @Test fun delayedUserBubbleSeparatesAdjacentResponseGroupsAndDisappearsOnProjection() {
        val p = pending()
        val old = message("old", "2")
        val hidden = reply().copy(id = "tool", ordinal = "3", blocks = listOf(RemoteContentBlock("tool", null, null)))
        val messages = listOf(old, hidden, reply())
        val anchor = p.placementResponseId(messages)
        assertEquals("reply", anchor)
        val bubble = RemoteConversationEntry.PendingUser("pending", "s", p.text, 0, false)
        val rows = RemoteConversationTimeline.entries(messages, emptyList(), pendingUser = bubble, placementResponseId = anchor)
        assertEquals(listOf("response:old", bubble.key, "response:reply"), rows.map { it.key })
        assertEquals(listOf("reply"), rows.last().messageIds)
        assertNull(p.placementResponseId(messages + user()))
        val create = bubble.copy(isCreate = true)
        assertEquals(create, RemoteConversationTimeline.entries(messages, emptyList(), pendingUser = create).first())
    }

    @Test fun anonymousLateAndCurrentFragmentsWaitForProjectedTurnBoundary() {
        val pending = pending()
        val baseline = message("weather", "2")
        val old = message("backfilled", "3")
        val current = message("fragment", "5")
        val linked = reply().copy(ordinal = "6")
        val bubble = RemoteConversationEntry.PendingUser("pending", "s", pending.text, 0, false)
        fun rows(turn: RemoteOptimisticContinuation, messages: List<RemoteMessageItem>) =
            RemoteConversationTimeline.entries(turn.messagesForDisplay(messages), emptyList(),
                pendingUser = bubble.takeIf { turn.projectedUser(messages) == null },
                placementResponseId = turn.placementResponseId(messages))
                .flatMap { if (it == bubble) listOf(bubble.key) else it.messageIds }

        for (turn in listOf(pending.copy(runId = null), pending)) {
            val unowned = listOf(baseline, old, current)
            assertEquals(listOf("weather", "pending"), rows(turn, unowned))
            assertNull(turn.placementResponseId(unowned))
            assertFalse(turn.hasResponse(unowned))
            assertEquals(listOf("weather", "pending", "reply"), rows(turn, unowned + linked))
            assertEquals(listOf("weather", "backfilled", "question", "fragment", "reply"),
                rows(turn, listOf(baseline, old, user(), current, linked)))
        }
        assertNull(pending.placementResponseId(listOf(current.copy(runId = "foreign"))))
    }

    @Test fun commandMatchedReplyTakesPrecedenceOverEarlierUnownedRun() {
        val turn = pending().copy(runId = null)
        val foreign = message("other-reply", "3", run = "other-run")
        val own = message("own-reply", "5", command = turn.commandId)
        val messages = listOf(foreign, own)
        val anchor = turn.placementResponseId(messages)
        assertEquals(own.id, anchor)
        val bubble = RemoteConversationEntry.PendingUser("pending", "s", turn.text, 0, false)
        val rows = RemoteConversationTimeline.entries(turn.messagesForDisplay(messages), emptyList(),
            pendingUser = bubble, placementResponseId = anchor)
        assertEquals(listOf("response:other-reply", "pending", "response:own-reply"), rows.map { it.key })
    }

    @Test fun preReceiptPlacementSkipsOldAndOtherDeviceTurns() {
        val p = pending().copy(runId = null)
        val late = message("late", "3", run = "old-run")
        val other = message("other", "4", "user", "foreign-run", "foreign")
        assertNull(p.placementResponseId(listOf(late)))
        assertEquals("reply", p.placementResponseId(listOf(late, reply())))
        assertNull(p.placementResponseId(listOf(other, reply().copy(runId = "foreign-run"))))
        assertEquals("reply", pending().placementResponseId(listOf(other, reply())))
    }

    @Test fun commandLinkedReplyResolvesRunAndAttachmentOnlyUser() {
        val p = pending().copy(runId = null, text = "", attachmentIds = setOf("image"))
        val r = reply().copy(commandId = p.commandId)
        for (u in listOf(user().copy(commandId = null), user().copy(commandId = null, runId = null))) {
            val messages = listOf(u, r)
            assertEquals("new-run", p.effectiveRunId(messages))
            assertEquals(u, p.projectedUser(messages))
            assertTrue(p.canRetire(session(), messages))
        }
        val older = user().copy(ordinal = "3", commandId = null, runId = null)
        assertNull(p.projectedUser(listOf(older, user().copy(commandId = "foreign"), r)))
    }

    @Test fun attachmentOnlyUserStillMatchesWhenForeignUserSharesDisplayOrdinal() {
        val p = pending().copy(text = "", attachmentIds = setOf("image"))
        val own = message("attachment", "4", "user")
        val foreign = user().copy(id = "foreign", runId = "other", commandId = "other")
        assertEquals(own, p.projectedUser(listOf(own, foreign, reply())))
    }

    @Test fun malformedOrdinalCannotAcknowledgeLegacyTurnAndReferenceCannotInterruptIt() {
        val p = pending()
        val invalid = message("invalid", "oops", "user", text = p.text)
        assertNull(p.projectedUser(listOf(invalid)))
        val middle = message("ref", "5", "user").copy(isReference = true)
        val later = message("unlinked", "6")
        assertTrue(p.hasResponse(listOf(user(), middle, later)))
        assertFalse(p.hasResponse(listOf(user(), message("invalid", "oops"))))
    }
}
