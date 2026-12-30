package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteHistoryPaginationTest {
    private fun message(n: Int) = RemoteMessageItem("m$n", "$n", "1", "assistant", "reply $n", false)

    private val device = RemoteDesktop("d", "Desktop", null, null, "online", null, true,
        true, true, grantId = "g", capabilities = emptySet(), grantedPermissions = setOf("sessions:read"))
    private val head = RemoteMessagePage(listOf(message(4)), "new-signed",
        RemoteSessionSummary("s", "d", "Desktop", "title", "", "", null), snapshotSeq = "82")
    private val version = RemoteReadViewVersion("82", "1", "7", "9")

    @Test fun historyWarningsNeedReadAccessAndNeverChangeTaskEligibility() {
        val json = org.json.JSONObject().put("syncing", "1").put("partial", 2).put("blocked", 3)
        val summary = RemoteHistorySummary.parse(json)
        assertEquals(RemoteHistorySummary(1, 2, 3), summary)
        val current = device.copy(historySummary = summary, syncStatus = "error", hasControlAccess = true,
            protocolVersion = 1, capabilities = setOf("session.read", "session.create"))
        assertTrue(current.availableForHomeTask)
        assertEquals(summary, current.visibleHistorySummary)
        assertNull(current.copy(grantActive = false).visibleHistorySummary)
        assertNull(current.copy(remoteEnabled = false).visibleHistorySummary)
        assertNull(current.copy(hasReadAccess = false).visibleHistorySummary)
        assertNull(RemoteHistorySummary.parse(null))
        assertNull(RemoteHistorySummary.parse(json.put("partial", -1)))
        assertNull(RemoteHistorySummary.parse(json.put("partial", "invalid")))
        assertNull(RemoteHistorySummary.parse(json.put("syncing", 0).put("blocked", 0).put("partial", 0)))
        val row = requireNotNull(head.session)
        assertNull(row.historyNotice())
        assertNull(row.copy(syncStatus = "synced").historyNotice())
        assertNotNull(row.copy(syncStatus = "error").historyNotice())
        assertNotNull(row.copy(syncStatus = "stale").historyNotice())
        assertNotNull(row.copy(syncStatus = "syncing").historyNotice())
        assertNull(row.copy(historyState = "unknown").historyNotice())
        assertEquals("会话状态尚未就绪，请在电脑检查同步进度。",
            row.copy(historyState = "blocked", historyReason = "CONTROL_BASELINE_REQUIRED").historyNotice())
        assertEquals("记录有更新，正在重新核对。",
            row.copy(historyState = "syncing", historyReason = "CHANGES_SINCE_CHECK").historyNotice())
    }

    @Test fun detailRejectsLateHeadsEvenAcrossRouteChangesAndUncommittedReads() {
        val history = RemoteHistoryPagination()
        fun show(seq: String, view: RemoteReadViewVersion? = version.copy(readSeq = seq)) =
            history.acceptHead(head.copy(snapshotSeq = null, historySeq = seq), view)
        assertTrue(show("4", null))
        assertTrue(show("7"))
        assertTrue(show("8"))
        history.refresh(head.copy(snapshotSeq = "8", historySeq = "8"), version.copy(readSeq = "8"),
            false, emptyList(), 1, 0)
        assertFalse(show("7"))
        assertFalse(show("4", null))
        assertFalse(show("bad"))
        assertFalse(show("9", version.copy(readSeq = "10")))
        assertEquals("new-signed", history.cursor)
        assertTrue(show("008"))
        history.resetBaseline()
        assertFalse(show("7", null))
        assertTrue(show("9", version.copy(readSeq = "9", readerGeneration = "2", activeSnapshotVersion = "10")))
        assertTrue(show("100000000000000000000000000000000"))
        assertFalse(show("99999999999999999999999999999999"))
        history.reset()
        assertTrue(show("1"))
    }

    @Test fun checkpointBindsCommittedHeadGrantScopeAndReadGeneration() {
        fun key(scope: String = "owner", desktop: RemoteDesktop = device, page: RemoteMessagePage = head,
                route: RemoteReadViewVersion? = version) =
            RemoteHistoryCheckpoint.start(scope, desktop, page, route, 3, 0)?.key
        assertNotNull(key())
        assertEquals(key(), key(page = head.copy(beforeCursor = "newly-signed")))
        assertNotEquals(key(), key(scope = "new-owner"))
        assertNotEquals(key(), key(desktop = device.copy(grantId = "new-grant")))
        assertNotEquals(key(), key(desktop = device.copy(grantedPermissions = setOf("sessions:read", "files:read"))))
        assertNotEquals(key(), key(route = version.copy(readerGeneration = "2")))
        assertNotEquals(key(), key(route = version.copy(activeSnapshotVersion = "9")))
        assertNotEquals(key(), key(route = null))
        assertNotEquals(key(), key(page = head.copy(items = listOf(message(3)))))
        assertNull(key(desktop = device.copy(hasReadAccess = false)))
        assertNull(key(desktop = device.copy(id = "other")))
        assertNull(key(page = head.copy(snapshotSeq = null)))
        assertNull(key(route = version.copy(readSeq = "83")))
    }

    @Test fun encryptedRecordKeepsContentAndNextCursorTogetherAndRejectsCorruption() {
        val first = RemoteHistoryCheckpoint.start("scope", device, head, version, 3, 0)!!
        val secret = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val page = org.json.JSONObject().put("beforeCursor", "signed-next")
            .put("items", org.json.JSONArray().put("private body"))
        val row = RemoteHistoryCipher.encrypt(first, page, secret)
        val resumed = first.restore(listOf(row), { index, data ->
            RemoteHistoryCipher.decrypt(first.key, index, data, secret)
        }, { json ->
            assertEquals("private body", json.getJSONArray("items").getString(0))
            RemoteMessagePage(listOf(message(3)), json.getString("beforeCursor"))
        })
        assertEquals("signed-next", resumed.next)
        assertEquals(listOf(message(3)), resumed.restored.single().items)
        assertTrue(runCatching { RemoteHistoryCipher.decrypt("other", 0, row, secret) }.isFailure)
        assertTrue(runCatching { RemoteHistoryCipher.decrypt(first.key, 1, row, secret) }.isFailure)
        row[row.lastIndex] = (row.last().toInt() xor 1).toByte()
        assertTrue(runCatching { RemoteHistoryCipher.decrypt(first.key, 0, row, secret) }.isFailure)
    }

    @Test fun reopenResumesOnlyAnUnbrokenEncryptedPageChain() {
        val start = RemoteHistoryCheckpoint.start("scope", device, head, version, 3, 0)!!
        fun record(from: String, to: String) = org.json.JSONObject().put("from", from)
            .put("messages", org.json.JSONObject().put("beforeCursor", to))
        fun restore(vararg rows: org.json.JSONObject) = start.restore(rows.map { byteArrayOf() },
            { position, _ -> rows[position] }, { RemoteMessagePage(emptyList(), it.getString("beforeCursor")) })
        val first = record("original", "older")
        val restored = restore(first, record("older", "oldest"))
        val pager = RemoteHistoryPagination()
        pager.refresh(head.copy(checkpoint = restored), version, false, emptyList(), 1, 0)
        assertEquals("oldest", pager.cursor)
        assertEquals(2, pager.checkpoint?.index)
        // A concurrent hot refresh of the same head must not lose the unvalidated continuation.
        assertTrue(pager.refresh(head.copy(checkpoint = start), version, false, head.items, 1, 5))
        assertEquals("oldest", pager.cursor)
        assertTrue(restored.authorizedFor(device))
        assertFalse(restored.authorizedFor(device.copy(grantId = "rotated")))
        assertFalse(restored.authorizedFor(device.copy(hasReadAccess = false)))
        assertFalse(restored.sameBaseline(null))
        assertTrue(restored.sameBaseline(version))
        assertFalse(restored.sameBaseline(version.copy(activeSnapshotVersion = "8")))
        assertFalse(restored.accepts(head.copy(historySeq = "83")))
        assertFalse(restored.accepts(head.copy(orderChanged = true)))
        assertFalse(pager.page("oldest", "older"))
        assertTrue(runCatching { restore(first, record("missing", "oldest")) }.isFailure)
        assertTrue(runCatching { restore(first, record("older", "original")) }.isFailure)
        assertTrue(runCatching { restore(first, record("older", "")) }.isFailure)
        assertTrue(restored.advance(head)!!.restored.isEmpty())
        pager.resetBaseline()
        assertNull(pager.checkpoint)
    }

    @Test fun enteringHistoryLoadsFourteenPagesEvenWithManyVisibleMessagesInLatestTurn() {
        val pager = RemoteHistoryPagination()
        var messages = (701..750).map(::message)
        pager.snapshot("700", false)
        var requests = 0
        while (pager.cursor != null) {
            val cursor = pager.cursor!!
            val end = cursor.toInt()
            val page = RemoteMessagePage(((end - 49)..end).map(::message),
                (end - 50).takeIf { it > 0 }?.toString())
            messages = RemoteMessageMerge.history(messages, page)
            assertTrue(pager.page(cursor, page.beforeCursor))
            requests++
            assertTrue("Pagination must finish", requests <= 14)
        }
        assertEquals(14, requests)
        assertEquals((1..750).map { "m$it" }, messages.map { it.id })
    }

    @Test fun oneVisibleMessagePerPageDoesNotEndHistory() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("3", false)
        (3 downTo 1).forEach { n ->
            assertEquals("$n", pager.cursor)
            assertTrue(pager.page("$n", (n - 1).takeIf { it > 0 }?.toString()))
        }
        assertNull(pager.cursor)
    }

    @Test fun emptyPagesContinueBeyondTheOldEightPageLimit() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("12", false)
        (12 downTo 1).forEach { n ->
            val page = RemoteMessagePage(emptyList(), (n - 1).takeIf { it > 0 }?.toString())
            assertTrue(pager.page("$n", page.beforeCursor))
        }
        assertNull(pager.cursor)
    }

    @Test fun runningTaskDisjointSnapshotKeepsHistoryAndFillsTheNewGap() {
        val pager = RemoteHistoryPagination()
        var messages = (1..50).map(::message)
        pager.snapshot(null, false)
        val snapshot = RemoteMessagePage((101..150).map(::message), "100")
        val retain = RemoteMessageMerge.hasContinuousHistory(messages, snapshot, true)
        assertFalse(retain)
        messages = RemoteMessageMerge.snapshot(messages, snapshot)
        pager.snapshot(snapshot.beforeCursor, retain)
        assertEquals(100, messages.size)
        val page = RemoteMessagePage((1..100).map(::message), null)
        messages = RemoteMessageMerge.history(messages, page)
        assertTrue(pager.page("100", page.beforeCursor))
        assertEquals((1..150).map { "m$it" }, messages.map { it.id })
        assertNull(pager.cursor)
    }

    @Test fun overlappingRealtimeSnapshotsKeepProgressAndReachedBeginning() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("100", false)
        assertTrue(pager.page("100", "50"))
        pager.snapshot("100", true)
        assertEquals("50", pager.cursor)
        assertTrue(pager.page("50", null))
        pager.snapshot("100", true)
        assertNull(pager.cursor)
    }

    @Test fun sparseSnapshotKeepsEarlierMessagesUntilCursorIsConsumed() {
        val pager = RemoteHistoryPagination()
        val old = (1..5).map(::message)
        val snapshot = RemoteMessagePage(emptyList(), "next")
        assertEquals(old, RemoteMessageMerge.snapshot(old, snapshot))
        pager.snapshot(snapshot.beforeCursor, false)
        assertEquals("next", pager.cursor)
        assertTrue(pager.page("next", null))
    }

    @Test fun repeatedCursorIsAnErrorAndDoesNotPretendHistoryIsComplete() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        assertFalse(pager.page("a", "a"))
        assertEquals("a", pager.cursor)
        assertTrue(pager.recoverBaseline(0))
        assertEquals(2_000L, pager.remainingDelay(0))
    }

    @Test fun cyclesAreDetectedAcrossInterleavedRealtimeSnapshots() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        assertTrue(pager.page("a", "b"))
        pager.snapshot("recent", true)
        assertFalse(pager.page("b", "a"))
        assertEquals("b", pager.cursor)
    }

    @Test fun snapshotAndBaselineRebuildCannotReplenishInvalidCursorBudget() {
        val pager = RemoteHistoryPagination()
        repeat(3) { attempt ->
            pager.snapshot("bad", false)
            assertFalse(pager.page("bad", "bad"))
            assertTrue(pager.recoverBaseline(0))
            pager.resetBaseline()
            assertFalse(pager.blocked)
            assertEquals((1L shl (attempt + 1)) * 1_000L, pager.remainingDelay(0))
        }
        pager.snapshot("bad", false)
        assertFalse(pager.recoverBaseline(0))
        assertTrue(pager.blocked)
        pager.snapshot("bad", false)
        assertTrue(pager.blocked)
    }

    @Test fun transientFailureRetriesSameCursorWithBackoffDespiteSnapshotHints() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("older", false)
        pager.failed(100)
        pager.snapshot("older", false)
        assertEquals("older", pager.cursor)
        assertEquals(1_900L, pager.remainingDelay(200))
        pager.failed(2_100)
        assertEquals(4_000L, pager.remainingDelay(2_100))
        pager.failed(6_100)
        assertEquals(8_000L, pager.remainingDelay(6_100))
        pager.failed(14_100)
        assertTrue(pager.blocked)
        pager.retry()
        assertFalse(pager.blocked)
        assertEquals("older", pager.cursor)
        assertEquals(0L, pager.remainingDelay(14_100))
    }

    @Test fun successfulRetryClearsFailureBackoff() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        pager.failed(0)
        assertTrue(pager.page("a", "b"))
        assertEquals(0L, pager.remainingDelay(0))
        pager.failed(3_000)
        assertEquals(2_000L, pager.remainingDelay(3_000))
    }

    @Test fun newDetailResetsCursorAndRetryBudgetAndRejectsOldPage() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("old", false)
        repeat(4) { pager.failed(0) }
        pager.reset()
        pager.snapshot("new", false)
        assertFalse(pager.blocked)
        assertFalse(pager.page("old", null))
        assertEquals("new", pager.cursor)
        assertEquals(0L, pager.remainingDelay(0))
    }
    @Test fun authoritativeCompleteSnapshotClearsAnEarlierHistoryFailure() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("bad", false)
        repeat(4) { pager.failed(0) }
        pager.snapshot(null, false)
        assertFalse(pager.blocked)
        assertNull(pager.cursor)
        assertEquals(0L, pager.remainingDelay(0))
    }

    private val session = RemoteSessionSummary("s", "d", "desktop", "", "", "", null)

    @Test fun lateThirtyIsRecoveredAfterBeginningWithOrWithoutManifest() {
        for (hasManifest in listOf(false, true)) {
            val pager = RemoteHistoryPagination()
            val first = RemoteMessagePage((167..216).map(::message), "166", session, historySeq = "160")
            pager.refresh(first, null, false, emptyList(), 50, 0)
            var current = first.items
            assertTrue(pager.page("166", null))
            current = pager.mergePage(current, RemoteMessagePage((1..166).filter { it != 30 }.map(::message),
                null, historySeq = "160"))
            assertEquals(215, current.size)
            val coverage = if (hasManifest) RemoteHistoryCoverage("238", "manifest", 216) else null
            val head = first.copy(historySeq = "238", session = session.copy(historyCoverage = coverage))
            assertFalse(pager.refresh(head, null, true, current, current.size, 1_000))
            assertTrue(pager.page("166", "100"))
            current = pager.mergePage(current, RemoteMessagePage((101..166).map(::message), "100", historySeq = "238"))
            assertTrue(pager.refresh(head, null, true, current, current.size, 1_100))
            assertEquals("100", pager.cursor)
            assertTrue(pager.page("100", null))
            current = pager.mergePage(current, RemoteMessagePage((1..100).map(::message), null, historySeq = "238"))
            assertEquals((1..216).map { "m$it" }, current.map { it.id })
            assertTrue(pager.refresh(head, null, true, current, current.size, 2_000))
            assertNull(pager.cursor)
        }
    }

    @Test fun appendKeepsProgressButRenewedScopeAndManualReviewInvalidateLastScan() {
        val pager = RemoteHistoryPagination()
        val version = RemoteReadViewVersion("1", "1", "1", "0")
        val initial = RemoteMessagePage((50..99).map(::message), "49", historySeq = "1")
        pager.refresh(initial, version, false, emptyList(), 50, 0)
        assertTrue(pager.page("49", null))
        val all = pager.mergePage(initial.items, RemoteMessagePage((1..49).map(::message), null, historySeq = "1"))
        val head = RemoteMessagePage((51..100).map(::message), "50", historySeq = "2")
        assertTrue(pager.refresh(head, version.copy(readSeq = "2"), true, all, 100, 1_000))
        assertNull(pager.cursor)
        pager.requestRecheck()
        assertFalse(pager.refresh(head, version, true, all, 100, 2_000))
        assertEquals("50", pager.cursor)
        assertTrue(pager.changed(version.copy(readerGeneration = "2")))
        assertTrue(pager.changed(version.copy(activeSnapshotVersion = "2")))
        assertFalse(pager.changed(version.copy(readSeq = "3")))
    }

    @Test fun absentRowsArePrunedOnlyWithinOneReadBaseline() {
        for (seq in listOf("5", "6")) {
            val pager = RemoteHistoryPagination()
            val head = RemoteMessagePage(listOf(message(4)), "3", historySeq = "5")
            pager.refresh(head, null, false, emptyList(), 1, 0)
            assertTrue(pager.page("3", null))
            val merged = pager.mergePage((1..4).map(::message), RemoteMessagePage(
                listOf(message(1), message(3)), null, historySeq = seq))
            assertEquals(seq != "5", merged.any { it.id == "m2" })
        }
    }

    @Test fun equalDisplayOrderCrossesPageAndTerminalDoesNotRegress() {
        val left = message(1).copy(id = "a", ordinal = "999", displayOrdinal = "9007199254740993")
        val end = left.copy(id = "z", ordinal = "1", status = "complete")
        val refreshed = RemoteMessageMerge.snapshot(listOf(left, end),
            RemoteMessagePage(listOf(end.copy(status = "streaming")), "previous"))
        assertEquals(listOf(left, end), refreshed)
    }

    @Test fun coverageRequiresCurrentVerificationAndCooldownHonorsTheServer() {
        val json = org.json.JSONObject().put("state", "verified").put("inventoryComplete", true)
            .put("manifestVersion", "manifest").put("verifiedThrough", "17").put("readSeq", "18").put("messages", "216")
        assertEquals(RemoteHistoryCoverage("18", "manifest", 216), RemoteHistoryCoverage.parse(json))
        assertNull(RemoteHistoryCoverage.parse(json.put("state", "syncing")))
        val pager = RemoteHistoryPagination()
        pager.failed(100, 75_000)
        assertEquals(74_900L, pager.remainingDelay(200))
    }
}
