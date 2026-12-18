package com.youdao.lobsterai

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

internal object RemoteCacheMigrationPolicy {
    fun staleScope(previous: String?, negotiated: String): String? =
        previous?.takeIf { it.isNotBlank() && it != negotiated }
}

/** Remote projection cache. A snapshot and its replay position are committed together. */
internal class RemoteSessionCache(context: Context, databaseName: String = "remote-v1.sqlite") : SQLiteOpenHelper(context, databaseName, null, 2) {
    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE catalogs (scope TEXT PRIMARY KEY, body TEXT NOT NULL)")
        db.execSQL("CREATE TABLE snapshots (scope TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, body TEXT NOT NULL, seq TEXT NOT NULL, PRIMARY KEY(scope, session_id))")
        db.execSQL("CREATE INDEX snapshots_device ON snapshots(scope, device_id)")
        createSearchTable(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            createSearchTable(db)
            db.rawQuery("SELECT scope, body FROM catalogs", null).use { cursor ->
                while (cursor.moveToNext()) {
                    val key = cursor.getString(0)
                    val length = key.substringBefore(':').toIntOrNull() ?: continue
                    val start = key.indexOf(':') + 1
                    if (length < 0 || length > key.length - start) continue
                    val scope = key.substring(start, start + length)
                    val data = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                    saveSearchItems(db, scope, data)
                }
            }
            db.rawQuery("SELECT scope, body FROM snapshots", null).use { cursor ->
                while (cursor.moveToNext()) {
                    val data = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                    data.optJSONObject("session")?.let { saveSearchItem(db, cursor.getString(0), it) }
                }
            }
        }
    }

    private fun createSearchTable(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE search_sessions (scope TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, updated_at TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope, session_id))")
        db.execSQL("CREATE INDEX search_sessions_order ON search_sessions(scope, updated_at DESC, session_id)")
    }

    fun saveSearchItems(scope: String, body: JSONObject) {
        val db = writableDatabase
        db.beginTransaction()
        try { saveSearchItems(db, scope, body); db.setTransactionSuccessful() }
        finally { db.endTransaction() }
    }

    private fun saveSearchItems(db: SQLiteDatabase, scope: String, body: JSONObject) {
        val items = body.optJSONArray("items") ?: return
        for (i in 0 until items.length()) items.optJSONObject(i)?.let { saveSearchItem(db, scope, it) }
    }

    private fun saveSearchItem(db: SQLiteDatabase, scope: String, item: JSONObject) {
        val id = item.optString("sessionId")
        val device = item.optString("deviceId")
        if (id.isBlank() || device.isBlank()) return
        val updated = item.optString("updatedAt")
        val previous = db.rawQuery("SELECT body FROM search_sessions WHERE scope=? AND session_id=?",
            arrayOf(scope, id)).use { if (it.moveToFirst()) runCatching { JSONObject(it.getString(0)) }.getOrNull() else null }
        val mergedUsage = RemoteTaskCredits.newer(RemoteTaskCredits.task(previous?.optJSONObject("taskUsage")), RemoteTaskCredits.task(item.optJSONObject("taskUsage")))
        val body = if (previous != null && previous.optString("updatedAt") > updated) previous else JSONObject(item.toString())
        if (mergedUsage != null) body.put("taskUsage", JSONObject(mergedUsage)) else body.remove("taskUsage")
        val values = ContentValues().apply {
            put("scope", scope); put("session_id", id); put("device_id", device)
            put("updated_at", body.optString("updatedAt")); put("body", body.toString())
        }
        check(db.insertWithOnConflict("search_sessions", null, values, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
    }

    // Android's minimum supported SQLite does not guarantee JSON SQL functions.
    // Read summary rows only; matching runs on the caller's IO dispatcher.
    fun searchSummary(scope: String, sessionId: String): JSONObject? = readableDatabase.rawQuery(
        "SELECT body FROM search_sessions WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
    ).use { if (it.moveToFirst()) JSONObject(it.getString(0)) else null }

    fun searchSummaries(scope: String): List<JSONObject> = readableDatabase.rawQuery(
        "SELECT body FROM search_sessions WHERE scope=? ORDER BY updated_at DESC, session_id ASC", arrayOf(scope)
    ).use { cursor -> buildList { while (cursor.moveToNext()) add(JSONObject(cursor.getString(0))) } }


    fun saveCatalog(scope: String, body: JSONObject) {
        val values = ContentValues().apply { put("scope", scope); put("body", body.toString()) }
        check(writableDatabase.insertWithOnConflict("catalogs", null, values,
            SQLiteDatabase.CONFLICT_REPLACE) != -1L)
    }

    fun catalog(scope: String): JSONObject? = readableDatabase.rawQuery(
        "SELECT body FROM catalogs WHERE scope=?", arrayOf(scope)
    ).use { if (it.moveToFirst()) JSONObject(it.getString(0)) else null }

    fun saveSnapshot(scope: String, sessionId: String, deviceId: String, seq: String, body: JSONObject,
                     expectedEpoch: Long = RemoteConversationMaintenance.epoch): Boolean =
        synchronized(RemoteConversationMaintenance.lock) {
            if (expectedEpoch != RemoteConversationMaintenance.epoch) false
            else saveSnapshotUnchecked(scope, sessionId, deviceId, seq, body)
        }

    /** Leaves catalogs, search summaries and all separate command/recovery stores intact. */
    fun maintainConversations(remove: Boolean): Long = synchronized(RemoteConversationMaintenance.lock) {
        val db = writableDatabase
        val bytes = db.rawQuery("SELECT COALESCE(SUM(length(CAST(body AS BLOB))),0) FROM snapshots", null)
            .use { it.moveToFirst(); it.getLong(0) }
        if (remove) {
            RemoteConversationMaintenance.invalidate()
            db.beginTransaction()
            try { db.delete("snapshots", null, null); db.setTransactionSuccessful() }
            finally { db.endTransaction() }
            // Logical deletion remains successful even if free pages cannot be compacted now.
            runCatching { db.execSQL("VACUUM"); db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() } }
        }
        bytes
    }

    private fun saveSnapshotUnchecked(scope: String, sessionId: String, deviceId: String, seq: String, body: JSONObject): Boolean {
        require(seq.isNotEmpty() && seq.all(Char::isDigit))
        val db = writableDatabase
        db.beginTransaction()
        try {
            val existing = db.rawQuery(
                "SELECT seq FROM snapshots WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
            ).use { if (it.moveToFirst()) it.getString(0) else null }
            if (existing != null && compareSeq(existing, seq) > 0) {
                db.setTransactionSuccessful()
                return false
            }
            val values = ContentValues().apply {
                put("scope", scope); put("session_id", sessionId); put("device_id", deviceId)
                put("seq", seq); put("body", body.toString())
            }
            check(db.insertWithOnConflict("snapshots", null, values,
                SQLiteDatabase.CONFLICT_REPLACE) != -1L)
            body.optJSONObject("session")?.let { saveSearchItem(db, scope, it) }
            db.setTransactionSuccessful()
            return true
        } finally { db.endTransaction() }
    }

    private fun compareSeq(left: String, right: String): Int {
        val a = left.trimStart('0').ifEmpty { "0" }
        val b = right.trimStart('0').ifEmpty { "0" }
        return if (a.length != b.length) a.length.compareTo(b.length) else a.compareTo(b)
    }

    fun snapshot(scope: String, sessionId: String): JSONObject? = readableDatabase.rawQuery(
        "SELECT body FROM snapshots WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
    ).use { if (it.moveToFirst()) JSONObject(it.getString(0)) else null }

    fun seq(scope: String, sessionId: String): String? = readableDatabase.rawQuery(
        "SELECT seq FROM snapshots WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
    ).use { if (it.moveToFirst()) it.getString(0) else null }

    fun deleteSession(scope: String, sessionId: String) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("search_sessions", "scope=? AND session_id=?", arrayOf(scope, sessionId))
            db.delete("snapshots", "scope=? AND session_id=?", arrayOf(scope, sessionId))
            // Agent-filtered pages must not resurrect a deleted task on the next offline open.
            val prefix = "${scope.length}:$scope|"
            val catalogs = db.rawQuery("SELECT scope, body FROM catalogs WHERE substr(scope,1,?)=?",
                arrayOf(prefix.length.toString(), prefix)).use { cursor ->
                buildList { while (cursor.moveToNext()) add(cursor.getString(0) to JSONObject(cursor.getString(1))) }
            }
            catalogs.forEach { (key, body) ->
                val items = body.optJSONArray("items") ?: return@forEach
                val remaining = org.json.JSONArray()
                for (index in 0 until items.length()) {
                    if (items.optJSONObject(index)?.optString("sessionId") != sessionId) remaining.put(items.get(index))
                }
                if (remaining.length() != items.length()) saveCatalog(key, body.put("items", remaining))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun deleteAgentSessions(scope: String, deviceId: String, agentIds: Set<String>) {
        if (agentIds.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            val staleIds = db.rawQuery(
                "SELECT session_id, body FROM search_sessions WHERE scope=? AND device_id=?",
                arrayOf(scope, deviceId),
            ).use { cursor ->
                buildList {
                    while (cursor.moveToNext()) {
                        val sessionId = cursor.getString(0)
                        val body = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                        val agentId = body.optJSONObject("agent")?.optString("agentId")?.takeIf { it.isNotBlank() }
                        if (agentId != null && agentId in agentIds) add(sessionId)
                    }
                }
            }
            for (sessionId in staleIds) {
                db.delete("search_sessions", "scope=? AND session_id=?", arrayOf(scope, sessionId))
                db.delete("snapshots", "scope=? AND session_id=?", arrayOf(scope, sessionId))
            }
            val prefix = "${scope.length}:$scope|"
            val catalogs = db.rawQuery(
                "SELECT scope, body FROM catalogs WHERE substr(scope,1,?)=?",
                arrayOf(prefix.length.toString(), prefix),
            ).use { cursor ->
                buildList { while (cursor.moveToNext()) add(cursor.getString(0) to JSONObject(cursor.getString(1))) }
            }
            catalogs.forEach { (key, body) ->
                if (key.endsWith("|agents")) return@forEach
                val items = body.optJSONArray("items") ?: return@forEach
                val remaining = org.json.JSONArray()
                for (index in 0 until items.length()) {
                    val item = items.optJSONObject(index)
                    val itemDevice = item?.optString("deviceId")
                    val itemAgent = item?.optJSONObject("agent")?.optString("agentId")?.takeIf { it.isNotBlank() }
                    val itemSessionId = item?.optString("sessionId")
                    val remove = (itemDevice == deviceId && itemAgent != null && itemAgent in agentIds) ||
                        (itemSessionId != null && itemSessionId in staleIds)
                    if (!remove) remaining.put(items.get(index))
                }
                if (remaining.length() != items.length()) saveCatalog(key, body.put("items", remaining))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun deleteDevice(scope: String, deviceId: String) {
        writableDatabase.delete("search_sessions", "scope=? AND device_id=?", arrayOf(scope, deviceId))
        writableDatabase.delete("snapshots", "scope=? AND device_id=?", arrayOf(scope, deviceId))
        deleteCatalogs(scope)
    }

    fun deleteScope(scope: String) {
        writableDatabase.delete("search_sessions", "scope=?", arrayOf(scope))
        writableDatabase.delete("snapshots", "scope=?", arrayOf(scope))
        deleteCatalogs(scope)
    }

    private fun deleteCatalogs(scope: String) {
        val prefix = "${scope.length}:$scope|"
        writableDatabase.delete("catalogs", "substr(scope,1,?)=?",
            arrayOf(prefix.length.toString(), prefix))
    }
}

/** Shared by client instances so an older network response cannot restore cleared history. */
internal object RemoteConversationMaintenance {
    val lock = Any()
    @Volatile var epoch: Long = 0
        private set
    fun invalidate() { check(Thread.holdsLock(lock)); epoch++ }
}
