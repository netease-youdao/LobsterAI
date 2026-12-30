package com.youdao.lobsterai

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RemoteTaskSearchCacheTest {
    private fun item(id: String, device: String = "desktop", date: String = "2026-11-04T00:00:00Z") =
        JSONObject().put("sessionId", id).put("deviceId", device).put("title", "北京天气")
            .put("updatedAt", date)
    private fun page(vararg items: JSONObject) = JSONObject().put("items", JSONArray(items.toList()))

    @Test fun creditsVersionDoesNotRegressOrReplaceNewerConversationFields() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = RemoteSessionCache(context, "credits-review-${UUID.randomUUID()}.sqlite")
        val scope = "review"
        fun usage(version: String) = JSONObject("""{"schemaVersion":1,"source":"desktop_ledger_snapshot","sourceVersion":"$version","scope":"local_session_turns","coverage":"complete","totals":[],"totalTurnCount":0,"knownTurnCount":0,"pendingTurnCount":0,"unavailableTurnCount":0,"updatedAt":"2026-11-05T00:00:00Z","reasons":[]}""")
        try {
            store.saveSearchItems(scope,page(item("a").put("title","new title").put("taskUsage",usage("9"))))
            store.saveSearchItems(scope,page(item("a", date="2020-01-01T00:00:00Z").put("title","old title").put("taskUsage",usage("10"))))
            val merged = store.searchSummary(scope,"a")!!
            assertEquals("new title",merged.getString("title"))
            assertEquals("2026-11-04T00:00:00Z",merged.getString("updatedAt"))
            assertEquals("10",merged.getJSONObject("taskUsage").getString("sourceVersion"))
            store.saveSearchItems(scope,page(item("a").put("taskUsage",usage("8"))))
            assertEquals("10",store.searchSummary(scope,"a")!!.getJSONObject("taskUsage").getString("sourceVersion"))
            store.saveSearchItems(scope,page(item("a").put("taskUsage", JSONObject())))
            assertEquals("10",store.searchSummary(scope,"a")!!.getJSONObject("taskUsage").getString("sourceVersion"))
            assertNull(store.searchSummary("other", "a"))
        } finally { val name = store.databaseName; store.close(); context.deleteDatabase(name) }
    }

    @Test fun freshSummaryRepairsMalformedCachedBodyWithoutBlockingOtherRows() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = RemoteSessionCache(context, "cache-repair-${UUID.randomUUID()}.sqlite")
        try {
            store.saveSearchItems("owner", page(item("broken")))
            store.writableDatabase.execSQL("UPDATE search_sessions SET body=? WHERE scope=? AND session_id=?",
                arrayOf("{", "owner", "broken"))
            store.saveSearchItems("owner", page(item("broken").put("title", "recovered"), item("healthy")))
            assertEquals("recovered", store.searchSummary("owner", "broken")!!.getString("title"))
            assertEquals(2, store.searchSummaries("owner").size)
            assertNull(store.searchSummary("other", "broken"))
        } finally { val name = store.databaseName; store.close(); context.deleteDatabase(name) }
    }

    @Test fun migrationRetainsCatalogAndSnapshotAndBackfillsBoth() {
        val store = RemoteSessionCache(InstrumentationRegistry.getInstrumentation().targetContext)
        val db = SQLiteDatabase.create(null)
        try {
            db.execSQL("CREATE TABLE catalogs (scope TEXT PRIMARY KEY, body TEXT NOT NULL)")
            db.execSQL("CREATE TABLE snapshots (scope TEXT, session_id TEXT, device_id TEXT, body TEXT, seq TEXT)")
            db.insertOrThrow("catalogs", null, ContentValues().apply {
                put("scope", "5:owner|0:|0:"); put("body", page(item("list")).toString())
            })
            db.insertOrThrow("snapshots", null, ContentValues().apply {
                put("scope", "owner"); put("session_id", "detail"); put("device_id", "desktop"); put("seq", "9")
                put("body", JSONObject().put("session", item("detail")).toString())
            })
            store.onUpgrade(db, 1, 2)
            db.rawQuery("SELECT session_id FROM search_sessions WHERE scope='owner' ORDER BY session_id", null).use {
                assertEquals(2, it.count); assertTrue(it.moveToFirst()); assertEquals("detail", it.getString(0))
            }
            db.rawQuery("SELECT seq FROM snapshots", null).use { assertTrue(it.moveToFirst()); assertEquals("9", it.getString(0)) }
            db.rawQuery("SELECT body FROM catalogs", null).use { assertEquals(1, it.count) }
        } finally { db.close(); store.close() }
    }

    @Test fun summariesSurviveReopenRemainScopedAndFollowDeletion() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = UUID.randomUUID().toString(); val other = UUID.randomUUID().toString()
        var store = RemoteSessionCache(context)
        try {
            store.saveSearchItems(scope, page(item("a"), item("b", "second")))
            store.saveSearchItems(other, page(item("a")))
            store.saveSearchItems(scope, page(item("a", date = "2020-01-01T00:00:00Z")))
            store.close(); store = RemoteSessionCache(context)
            assertEquals(2, store.searchSummaries(scope).size)
            assertEquals("2026-11-04T00:00:00Z", store.searchSummaries(scope).first().getString("updatedAt"))
            store.deleteSession(scope, "a"); assertEquals(listOf("b"), store.searchSummaries(scope).map { it.getString("sessionId") })
            assertEquals(1, store.searchSummaries(other).size)
            store.deleteDevice(scope, "second"); assertTrue(store.searchSummaries(scope).isEmpty())
            store.deleteScope(other); assertTrue(store.searchSummaries(other).isEmpty())
        } finally { store.deleteScope(scope); store.deleteScope(other); store.close() }
    }
    @Test fun clientRejectsOtherAccountsAndRemovedDevices() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val ownerA = UUID.randomUUID().toString(); val ownerB = UUID.randomUUID().toString()
        val scopeA = UUID.randomUUID().toString(); val scopeB = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", android.content.Context.MODE_PRIVATE)
        val keyA = "${AppConfiguration.apiBaseUrl.host}|$ownerA"
        val keyB = "${AppConfiguration.apiBaseUrl.host}|$ownerB"
        val store = RemoteSessionCache(context)
        try {
            prefs.edit().putString(keyA, scopeA).putString(keyB, scopeB).commit()
            store.saveSearchItems(scopeA, page(item("a", "desktop-a")))
            store.saveSearchItems(scopeB, page(item("b", "desktop-b")))
            val client = RemoteDevicesClient(context)
            client.openCachedScope(ownerA)
            assertEquals(listOf("a"), client.localTaskSearch(ownerA, "北京").map { it.id })
            assertTrue(runCatching { client.localTaskSearch(ownerB, "") }.isFailure)
            assertTrue(runCatching { client.localTaskSearchSession(ownerB, "a") }.isFailure)
            client.deleteCachedDevice("desktop-a")
            assertTrue(client.localTaskSearch(ownerA, "").isEmpty())
            assertNull(client.localTaskSearchSession(ownerA, "a"))
            client.openCachedScope(ownerB)
            assertEquals(listOf("b"), client.localTaskSearch(ownerB, "").map { it.id })
            assertNull(client.localTaskSearchSession(ownerB, "a"))
            client.clearCachedProjection()
            assertTrue(runCatching { client.localTaskSearch(ownerB, "") }.isFailure)
            assertTrue(store.searchSummaries(scopeB).isEmpty())
        } finally {
            prefs.edit().remove(keyA).remove(keyB).commit()
            store.deleteScope(scopeA); store.deleteScope(scopeB); store.close()
        }
    }

    @Test fun rejectedOldSnapshotCannotOverwriteSearchOrReplayPosition() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = UUID.randomUUID().toString()
        val store = RemoteSessionCache(context)
        try {
            val current = JSONObject().put("session", item("a").put("title", "当前标题"))
            assertTrue(store.saveSnapshot(scope, "a", "desktop", "42", current))
            // Even an incorrectly newer timestamp cannot bypass snapshot sequence ordering.
            val stale = JSONObject().put("session", item("a", date = "2099-01-01T00:00:00Z").put("title", "旧标题"))
            assertFalse(store.saveSnapshot(scope, "a", "desktop", "41", stale))
            assertEquals("42", store.seq(scope, "a"))
            assertEquals("当前标题", store.snapshot(scope, "a")!!.getJSONObject("session").getString("title"))
            assertEquals("当前标题", store.searchSummary(scope, "a")!!.getString("title"))
        } finally { store.deleteScope(scope); store.close() }
    }


    @Test fun repeatedMultiBatchCatalogSkipsWritesAndIsolatesDevicesWithinAnOwner() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = RemoteSessionCache(context, "batch-${UUID.randomUUID()}.sqlite")
        try {
            val items = (0..200).map { item("task-$it").put("latestSeq", "10") }
            val rows = page(*items.toTypedArray(), item("task-50").put("latestSeq", "9"),
                item("task-51", "other"), item("another", "other"))
            store.saveSearchItems("owner", rows)
            store.saveSearchItems("second", page(item("task-50").put("latestSeq", "14")))
            val db = store.writableDatabase
            db.execSQL("CREATE TRIGGER no_rewrite BEFORE INSERT ON search_sessions " +
                "BEGIN SELECT RAISE(ABORT, 'unchanged summary'); END")
            store.saveSearchItems("owner", rows)
            assertEquals("10", store.searchSummary("owner", "task-50")!!.getString("latestSeq"))
            assertEquals("14", store.searchSummary("second", "task-50")!!.getString("latestSeq"))
            assertEquals(201, store.searchSummaries("owner", "desktop").size)
            assertEquals("another", store.searchSummaries("owner", "other").single().getString("sessionId"))
            assertEquals(202, store.searchSummaries("owner").size)
        } finally { val name = store.databaseName; store.close(); context.deleteDatabase(name) }
    }
}
