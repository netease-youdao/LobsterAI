package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Local catalog fixtures only. The 128-row health decision is made on desktop. */
@RunWith(AndroidJUnit4::class)
class SyncManySessionDeviceTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val client by lazy { RemoteDevicesClient(context) }
    private val parser = RemoteDevicesClient::class.java
        .getDeclaredMethod("parseSearchSummary", JSONObject::class.java).apply { isAccessible = true }
    private val device = "many-d"
    private val scope = "many-scope"
    private fun id(index: Int) = "s-" + index.toString().padStart(4, '0')
    private fun parse(row: JSONObject) = parser.invoke(client, row) as RemoteSessionSummary
    private fun row(index: Int, seq: Int = 1, state: String = "synced"): JSONObject =
        JSONObject().put("sessionId", id(index)).put("deviceId", device)
            .put("latestSeq", seq.toString()).put("syncStatus", state)
            .put("title", "Entry $index").put("preview", "row-$index-v$seq")
            .put("updatedAt", "2026-12-30T01:00:00Z")
            .put("agent", JSONObject().put("agentId", "main"))
    private fun rows(range: IntRange) = JSONArray().apply { for (index in range) put(row(index)) }

    @Test fun overlappingCatalogPagesKeepAll257AndTailAfterReplayAndReopen() {
        val db = "many-${UUID.randomUUID()}.sqlite"
        val expected = (1..257).map { id(it) }
        try {
            RemoteSessionCache(context, db).use { cache ->
                repeat(3) {
                    var fetchCount = 0
                    val page = DrawerAgentRefresh.load(expected.size) { cursor ->
                        val start = cursor?.toInt() ?: 1
                        val stop = minOf(start + 49, expected.size)
                        fetchCount++
                        check(fetchCount <= 6)
                        val accepted = JSONArray()
                        val summaries = RemoteCatalogRows.decode(rows(start..stop), device, "main", accepted, ::parse)
                        cache.saveSearchItems(scope, JSONObject().put("items", accepted))
                        RemoteSessionPage(summaries, if (stop == expected.size) null else stop.toString())
                    }
                    assertEquals(6, fetchCount)
                    assertNull(page.nextCursor)
                    assertEquals(expected, page.items.map { it.id })
                    assertTrue(page.items.all { it.historyNotice() == null })
                }
            }
            RemoteSessionCache(context, db).use { cache ->
                val entries = cache.searchSummaries(scope, device).map(::parse)
                assertEquals(expected, entries.map { it.id })
                assertEquals("row-129-v1", entries[128].preview)
                assertEquals("row-257-v1", entries.last().preview)
                assertTrue(entries.all { it.historyNotice() == null })
                assertTrue(cache.searchSummaries(scope, "another-device").isEmpty())
                assertTrue(cache.searchSummaries("another-scope", device).isEmpty())
            }
        } finally { context.deleteDatabase(db) }
    }

    @Test fun onlyTailReportsProblemsThenRejectsStaleSnapshotAndStaleCatalog() {
        val db = "tail-${UUID.randomUUID()}.sqlite"
        val tail = id(129)
        try {
            RemoteSessionCache(context, db).use { cache ->
                cache.saveSearchItems(scope, JSONObject().put("items", rows(1..129)))
                fun save(seq: Int, status: String) = cache.saveSnapshot(scope, tail, device, seq.toString(),
                    JSONObject().put("snapshotSeq", seq.toString()).put("session", row(129, seq, status)))
                fun notices() = cache.searchSummaries(scope, device).map(::parse)
                    .filter { it.historyNotice() != null }
                assertTrue(notices().isEmpty())
                assertTrue(save(2, "stale"))
                val delayed = notices().single()
                assertEquals(tail, delayed.id)
                assertEquals("stale", delayed.syncStatus)
                assertTrue(save(3, "error"))
                val failed = notices().single()
                assertEquals(tail, failed.id)
                assertEquals("error", failed.syncStatus)
                assertNotEquals(delayed.historyNotice(), failed.historyNotice())
                assertTrue(save(4, "synced"))
                assertFalse(save(3, "error"))
                cache.saveSearchItems(scope, JSONObject().put("items", rows(1..128).put(row(129, 3, "error"))))
            }
            RemoteSessionCache(context, db).use { cache ->
                val stored = cache.searchSummaries(scope, device).map(::parse)
                assertEquals((1..129).map { id(it) }, stored.map { it.id })
                assertTrue(stored.all { it.historyNotice() == null })
                assertEquals("row-129-v4", stored.last().preview)
                assertEquals("4", cache.seq(scope, tail))
                assertEquals("synced", cache.snapshot(scope, tail)!!.getJSONObject("session").getString("syncStatus"))
            }
        } finally { context.deleteDatabase(db) }
    }

    @Test fun displayConfirmsStaleButShowsErrorImmediatelyAndClearsOnRecovery() {
        val parseDesktop = RemoteDevicesClient::class.java
            .getDeclaredMethod("parseDesktop", JSONObject::class.java).apply { isAccessible = true }
        fun desktop(status: String, blocked: Int = 0): RemoteDesktop {
            val response = JSONObject().put("deviceId", device).put("remoteEnabled", true)
                .put("registrationStatus", "active").put("connectionStatus", "online").put("syncStatus", status)
                .put("historySummary", JSONObject().put("syncing", 0).put("partial", 0).put("blocked", blocked))
                .put("grant", JSONObject().put("status", "active").put("permissions", JSONArray().put("sessions:read")))
            return parseDesktop.invoke(client, response) as RemoteDesktop
        }
        val synced = desktop("synced")
        val stale = desktop("stale")
        val error = desktop("error", 1)
        val start = RemoteDesktopPresenceDisplay.forSync().update(listOf(synced), 0)
        val transient = start.update(listOf(stale), 100)
        assertEquals("synced", transient.status(stale))
        assertTrue(transient.needsConfirmation)
        val recovered = transient.update(listOf(synced), 200)
        assertFalse(recovered.needsConfirmation)
        assertNull(synced.visibleHistorySummary)
        val confirmed = transient.update(listOf(stale), 100 + RemoteDesktopPresenceDisplay.CONFIRMATION_DELAY_MS)
        assertEquals("stale", confirmed.status(stale))
        val failed = transient.update(listOf(error), 200)
        assertEquals("error", failed.status(error))
        assertEquals(1, error.visibleHistorySummary!!.blocked)
        assertFalse(error.availableForHomeTask)
        assertNull(error.copy(hasReadAccess = false).visibleHistorySummary)
        assertEquals("synced", failed.update(listOf(synced), 300).status(synced))
    }
}
