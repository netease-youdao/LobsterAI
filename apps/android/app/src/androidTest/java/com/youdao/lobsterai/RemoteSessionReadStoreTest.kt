package com.youdao.lobsterai

import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.time.Instant
import java.util.UUID
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteSessionReadStoreTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val baseline = Instant.parse("2026-10-27T00:00:00Z")
    private fun entry(id: String = "s", device: String = "d", unread: Boolean = true) =
        RemoteSessionReadState.Entry(id, device, "r", "2", "2", "10", true, unread)

    @Test fun reopenRetainsReadAndUnreadAndIsolatesOwnerAndDevice() {
        val name = "read-test-${UUID.randomUUID()}.sqlite"
        try {
            RemoteSessionReadStore(context, name).use { store ->
                store.save("A", baseline, listOf(entry(), entry("read", unread = false), entry("other", "d2")))
                store.save("B", baseline, listOf(entry()))
            }
            RemoteSessionReadStore(context, name).use { store ->
                assertEquals(setOf("s", "other"), store.load("A").unreadIDs)
                assertEquals(setOf("s"), store.load("B").unreadIDs)
                store.save("A", baseline.plusSeconds(3600), listOf(entry(unread = false)))
                assertEquals(baseline, store.load("A").baseline)
                store.delete("A", deviceId = "d")
                assertEquals(setOf("other"), store.load("A").entries.keys)
                store.delete("A", sessionId = "other")
                assertTrue(store.load("A").entries.isEmpty())
                assertEquals(baseline, store.load("A").baseline)
                store.delete("A")
                assertNull(store.load("A").baseline)
                assertEquals(setOf("s"), store.load("B").unreadIDs)
            }
        } finally { context.deleteDatabase(name) }
    }

    @Test fun failedWriteRollsBackWholeBatchAndExistingReadState() {
        val name = "read-test-${UUID.randomUUID()}.sqlite"
        try {
            RemoteSessionReadStore(context, name).use { store ->
                store.save("A", baseline, listOf(entry(unread = false)))
                store.writableDatabase.execSQL("CREATE TRIGGER fail_entry BEFORE INSERT ON entries WHEN NEW.session_id='fail' BEGIN SELECT RAISE(ABORT, 'test failure'); END")
                assertTrue(runCatching { store.save("A", baseline, listOf(entry(), entry("fail"))) }.isFailure)
                assertFalse(store.load("A").entries.getValue("s").unread)
                assertEquals(setOf("s"), store.load("A").entries.keys)
                assertTrue(runCatching { store.save("B", baseline, listOf(entry("fail"))) }.isFailure)
                assertNull(store.load("B").baseline)
            }
        } finally { context.deleteDatabase(name) }
    }

    @Test fun futureReadDatabaseDisablesOnlyIndicatorsAndDoesNotTouchSessionCache() {
        val name = "read-test-${UUID.randomUUID()}.sqlite"
        val scope = "test-${UUID.randomUUID()}"
        val cache = RemoteSessionCache(context)
        try {
            cache.saveSnapshot(scope, "s", "d", "42", JSONObject().put("snapshotSeq", "42"))
            val cacheVersion = cache.readableDatabase.version
            SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath(name), null).use { db ->
                db.execSQL("CREATE TABLE future_payload(value TEXT)")
                db.execSQL("INSERT INTO future_payload VALUES('keep')")
                db.version = 2
            }
            RemoteSessionReadStore(context, name).use { store ->
                val tracker = RemoteSessionReadTracker(store, java.util.concurrent.Executor { it.run() })
                tracker.configure(scope)
                assertTrue(tracker.unreadIDs.value.isEmpty())
            }
            SQLiteDatabase.openDatabase(context.getDatabasePath(name).path, null, SQLiteDatabase.OPEN_READONLY).use { db ->
                assertEquals(2, db.version)
                db.rawQuery("SELECT value FROM future_payload", null).use { assertTrue(it.moveToFirst()); assertEquals("keep", it.getString(0)) }
            }
            assertEquals("42", cache.seq(scope, "s"))
            assertEquals(cacheVersion, cache.readableDatabase.version)
        } finally { cache.deleteScope(scope); cache.close(); context.deleteDatabase(name) }
    }

    @Test fun corruptReadRecordDoesNotCrashTrackerOrRewriteData() {
        val name = "read-test-${UUID.randomUUID()}.sqlite"
        try {
            RemoteSessionReadStore(context, name).use { store ->
                store.save("A", baseline, listOf(entry()))
                store.writableDatabase.execSQL("UPDATE entries SET body='broken' WHERE scope='A'")
                var failures = 0
                val tracker = RemoteSessionReadTracker(store, java.util.concurrent.Executor { it.run() }) { failures++ }
                tracker.configure("A")
                assertTrue(tracker.unreadIDs.value.isEmpty())
                assertEquals(1, failures)
                store.readableDatabase.rawQuery("SELECT body FROM entries WHERE scope='A'", null).use {
                    assertTrue(it.moveToFirst()); assertEquals("broken", it.getString(0))
                }
            }
        } finally { context.deleteDatabase(name) }
    }

    @Test fun parserPreservesCompletionIdentityAndWatermarks() {
        val client = RemoteDevicesClient(context)
        val method = RemoteDevicesClient::class.java.getDeclaredMethod("parseSession", JSONObject::class.java).apply { isAccessible = true }
        val parsed = method.invoke(client, JSONObject().put("sessionId", "s").put("deviceId", "d")
            .put("latestSeq", "123456789012345678901234567890").put("controlVersion", "12")
            .put("localStatus", "completed").put("run", JSONObject().put("runId", "r")
                .put("status", "succeeded").put("statusVersion", "9").put("finishedAt", baseline.toString()))) as RemoteSessionSummary
        assertEquals("9", parsed.runStatusVersion)
        assertEquals("123456789012345678901234567890", parsed.latestSeq)
        assertEquals("completed", parsed.localStatus)
    }
    @Test fun addingReadDatabasePreservesExistingProjectionDraftAndPendingCommand() {
        val name = "read-upgrade-${UUID.randomUUID()}.sqlite"
        val owner = "upgrade-${UUID.randomUUID()}"
        val cache = RemoteSessionCache(context)
        val commands = RemoteCommandStore(context)
        val pending = RemotePendingSend("command", "s", "pending text", "{}", status = "accepted", statusVersion = "2")
        try {
            cache.saveSnapshot(owner, "s", "d", "42", JSONObject().put("snapshotSeq", "42"))
            val cacheVersion = cache.readableDatabase.version
            commands.saveDraft(owner, "s", "unsent draft")
            commands.savePending(owner, pending)
            // Represents the first read-database open after an upgrade; legacy stores already exist.
            RemoteSessionReadStore(context, name).use { it.save(owner, baseline, listOf(entry())) }
            RemoteSessionReadStore(context, name).use { assertEquals(setOf("s"), it.load(owner).unreadIDs) }
            assertEquals("42", cache.seq(owner, "s"))
            assertEquals(cacheVersion, cache.readableDatabase.version)
            assertEquals("unsent draft", RemoteCommandStore(context).loadDraft(owner, "s"))
            assertEquals(pending, RemoteCommandStore(context).loadPending(owner, "s"))
        } finally { commands.clearOwner(owner); cache.deleteScope(owner); cache.close(); context.deleteDatabase(name) }
    }

}
