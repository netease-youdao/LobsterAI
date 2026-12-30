package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class RemoteMessageMergeTest {
    private fun message(id: String, ordinal: String, revision: String = "1", reference: Boolean = false) =
        RemoteMessageItem(id, ordinal, revision, "assistant", id, reference)

    @Test fun uncommittedSnapshotCannotRemoveMessagesBeforeItsSequenceIsVerified() {
        val current = listOf(message("first", "1"), message("latest", "2"))
        val page = RemoteMessagePage(current.take(1), null, historySeq = "7")
        assertEquals(current, RemoteMessageMerge.snapshot(current, page))
        assertEquals(page.items, RemoteMessageMerge.snapshot(current, page.copy(historySeq = "9"), headVerified = true))
    }

    @Test fun snapshotAddsReplyWithoutDroppingOlderHistory() {
        val current = listOf(message("old", "1"), message("user", "2"))
        val page = RemoteMessagePage(listOf(message("user", "2"), message("reply", "3")), "older")
        assertEquals(listOf("old", "user", "reply"), RemoteMessageMerge.snapshot(current, page).map { it.id })
    }

    @Test fun routineRefreshKeepsReachedBeginningAndRequiresContinuousCoverage() {
        val loaded = listOf(message("old", "1"), message("recent", "50"))
        val page = RemoteMessagePage(listOf(message("recent", "50"), message("reply", "51")), "recent-page")
        org.junit.Assert.assertTrue(RemoteMessageMerge.hasContinuousHistory(loaded, page, true))
        assertEquals(listOf("old", "recent", "reply"), RemoteMessageMerge.snapshot(loaded, page).map { it.id })
        assertFalse(RemoteMessageMerge.hasContinuousHistory(loaded, page, false))
        assertFalse(RemoteMessageMerge.hasContinuousHistory(loaded, page.copy(beforeCursor = null), true))
        assertFalse(RemoteMessageMerge.hasContinuousHistory(loaded,
            page.copy(items = listOf(message("gap", "100"))), true))
        assertEquals(listOf("recent", "reply"),
            RemoteMessageMerge.snapshot(loaded, page, preserveHistory = false).map { it.id })
    }

    @Test fun sameVersionReferenceDoesNotReplaceLoadedBody() {
        val current = listOf(message("reply", "4", "2"))
        val page = RemoteMessagePage(listOf(message("reply", "4", "2", reference = true)), null)
        assertFalse(RemoteMessageMerge.snapshot(current, page).single().isReference)
    }

    @Test fun snapshotRemovesMessagesAbsentFromCompletePage() {
        val current = listOf(message("deleted", "1"), message("user", "2"))
        val page = RemoteMessagePage(listOf(message("user", "2")), null)
        assertEquals(listOf("user"), RemoteMessageMerge.snapshot(current, page).map { it.id })
    }

    @Test fun v4DisplayOrdinalControlsVisibleOrder() {
        val answer = message("answer", "3").copy(displayOrdinal = "2")
        val thinking = message("thinking", "2").copy(displayOrdinal = "3")
        val page = RemoteMessagePage(listOf(thinking, answer), null)
        assertEquals(listOf("answer", "thinking"), RemoteMessageMerge.snapshot(emptyList(), page).map { it.id })
    }
    @Test fun emptyCompleteSnapshotStillDeletesAbsentMessages() {
        val old = listOf(message("old", "1"))
        assertEquals(emptyList<RemoteMessageItem>(),
            RemoteMessageMerge.snapshot(old, RemoteMessagePage(emptyList(), null)))
    }

    @Test fun changedReadBaselineDoesNotRetainSparseOldMessages() {
        val old = listOf(message("old", "1"))
        assertEquals(emptyList<RemoteMessageItem>(), RemoteMessageMerge.snapshot(old,
            RemoteMessagePage(emptyList(), "older"), preserveHistory = false))
    }

    @Test fun historyOverlapDeduplicatesWithoutReplacingNewerLiveContent() {
        val current = listOf(message("live", "100", "3"))
        val older = RemoteMessagePage(listOf(message("old", "1"), message("live", "100", "1")), null)
        val merged = RemoteMessageMerge.history(current, older)
        assertEquals(listOf("old", "live"), merged.map { it.id })
        assertEquals("3", merged.last().revision)
    }

    @Test fun resolvedPresetLabelSurvivesStaleHistoryAndLaterModelChanges() {
        for (name in listOf("快速（deepseek-flash）", "旗舰（glm-5.3）")) {
            val initial = message("reply", "2", "1").copy(modelDisplayName = "deepseek-flash")
            val resolved = initial.copy(revision = "2", modelDisplayName = name)
            val live = RemoteMessageMerge.snapshot(listOf(initial), RemoteMessagePage(listOf(resolved), null))
            assertEquals(name, live.single().modelDisplayName)
            val history = RemoteMessageMerge.history(live, RemoteMessagePage(listOf(initial), null))
            assertEquals(name, history.single().modelDisplayName)
            val later = message("later", "4").copy(modelDisplayName = "other-model")
            val refreshed = RemoteMessageMerge.snapshot(history, RemoteMessagePage(listOf(later), "older"))
            assertEquals(listOf(name, "other-model"), refreshed.map { it.modelDisplayName })
        }
    }

    @Test fun modelLabelsRemainOptionalForLegacyMessages() {
        val legacy = message("old", "1")
        val custom = message("custom", "2").copy(modelDisplayName = "custom-model")
        val merged = RemoteMessageMerge.snapshot(listOf(legacy), RemoteMessagePage(listOf(custom), "older"))
        assertEquals(listOf(null, "custom-model"), merged.map { it.modelDisplayName })
    }

    @Test fun tiedAndInvalidOrdinalsHaveStableOrderAcrossSnapshotsAndHistory() {
        val reply = message("a", "10")
        val user = reply.copy(id = "z", role = "user", displayOrdinal = "010")
        val earlier = reply.copy(id = "earlier", ordinal = "9", displayOrdinal = "10")
        val bad = reply.copy(id = "bad", displayOrdinal = "?")
        val huge = reply.copy(id = "huge", ordinal = "99999999999999999999")
        val expected = listOf(reply, earlier, user, huge, bad)
        for (seed in 0..20) {
            val page = RemoteMessagePage(expected.shuffled(kotlin.random.Random(seed)), null)
            assertEquals(expected, RemoteMessageMerge.snapshot(emptyList(), page))
            assertEquals(expected, RemoteMessageMerge.history(emptyList(), page))
        }
    }

    @Test fun snapshotAppliesSameRevisionOrderRepairAndRetainsFullReply() {
        val user = message("user", "10").copy(role = "user", displayOrdinal = "20")
        val reply = message("reply", "11").copy(displayOrdinal = "19")
        val old = message("old", "1")
        val repaired = user.copy(displayOrdinal = "18")
        val page = RemoteMessagePage(listOf(reply.copy(isReference = true), repaired), "older")
        assertEquals(listOf(old, repaired, reply), RemoteMessageMerge.snapshot(listOf(old, reply, user), page))
    }

    @Test fun historyCannotUndoSameRevisionRepairButReadViewCanApplyOne() {
        val repaired = message("reply", "20").copy(displayOrdinal = "3")
        val stale = repaired.copy(displayOrdinal = "20")
        val stalePage = RemoteMessagePage(listOf(stale), "cursor")
        assertEquals(repaired, RemoteMessageMerge.history(listOf(repaired), stalePage).single())
        assertEquals(repaired, RemoteMessageMerge.readView(listOf(stale), stalePage.copy(items = listOf(repaired))).single())
        assertEquals(repaired, RemoteMessageMerge.history(listOf(stale.copy(isReference = true)),
            stalePage.copy(items = listOf(repaired))).single())
    }

    @Test fun malformedFirstRowCannotDiscardLoadedHistoryOrBreakPageOverlap() {
        val earlier = message("earlier", "1")
        val boundary = message("boundary", "10")
        val invalid = message("invalid", "bad")
        val current = listOf(earlier, boundary)
        for (items in listOf(listOf(invalid, boundary), listOf(boundary, invalid))) {
            val page = RemoteMessagePage(items, "previous")
            assertEquals(listOf(earlier, boundary, invalid), RemoteMessageMerge.snapshot(current, page))
            org.junit.Assert.assertTrue(RemoteMessageMerge.hasContinuousHistory(current, page, true))
        }
    }
}
