package com.youdao.lobsterai

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

internal object RemoteCacheMigrationPolicy {
    fun regressesRun(previous: JSONObject?, incoming: JSONObject): Boolean {
        val old = previous?.optJSONObject("run") ?: return false
        val next = incoming.optJSONObject("run") ?: return false
        if (old.optString("runId").isBlank() || old.optString("runId") != next.optString("runId")) return false
        val status = RemoteSessionReadState.compare(next.optString("statusVersion"), old.optString("statusVersion"))
        return (status != null && status < 0) || RemoteActivityPresentation.isTerminal(old.optString("status")) &&
            !RemoteActivityPresentation.isTerminal(next.optString("status"))
    }

    fun staleScope(previous: String?, negotiated: String): String? =
        previous?.takeIf { it.isNotBlank() && it != negotiated }
}

/** Remote projection cache. A snapshot and its replay position are committed together. */
internal class RemoteSessionCache(context: Context, databaseName: String = "remote-v1.sqlite") : SQLiteOpenHelper(context, databaseName, null, 3) {
    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
        db.enableWriteAheadLogging()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE catalogs (scope TEXT PRIMARY KEY, body TEXT NOT NULL)")
        db.execSQL("CREATE TABLE snapshots (scope TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, body TEXT NOT NULL, seq TEXT NOT NULL, PRIMARY KEY(scope, session_id))")
        db.execSQL("CREATE INDEX snapshots_device ON snapshots(scope, device_id)")
        createSearchTable(db)
        createHistoryTable(db)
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
        if (oldVersion < 3) createHistoryTable(db)
    }

    private fun createHistoryTable(db: SQLiteDatabase) {
        db.execSQL("ALTER TABLE snapshots ADD COLUMN history_key TEXT")
        db.execSQL("CREATE UNIQUE INDEX snapshots_history ON snapshots(history_key)")
        // Deleting a session, device, agent, account or all conversations removes the encrypted prefix too.
        db.execSQL("CREATE TABLE history_pages (binding TEXT NOT NULL REFERENCES snapshots(history_key) ON DELETE CASCADE, " +
            "position INTEGER NOT NULL, body BLOB NOT NULL, PRIMARY KEY(binding, position))")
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
        val existing = readSearchRows(db, scope, items).toMutableMap()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val id = item.optString("sessionId")
            val merged = saveSearchItem(db, scope, item, existing[id]) ?: continue
            existing[id] = merged
        }
    }

    private fun saveSearchItem(db: SQLiteDatabase, scope: String, item: JSONObject,
                               previous: JSONObject? = searchSummary(db, scope, item.optString("sessionId"))): JSONObject? {
        val id = item.optString("sessionId")
        val device = item.optString("deviceId")
        if (id.isBlank() || device.isBlank()) return null
        val updated = item.optString("updatedAt")
        if (previous != null && (previous.optString("deviceId") != device ||
            RemoteCacheMigrationPolicy.regressesRun(previous, item))) return null
        val priorUsage = RemoteTaskCredits.task(previous?.optJSONObject("taskUsage"))
        val incomingUsage = RemoteTaskCredits.task(item.optJSONObject("taskUsage"))
        val mergedUsage = RemoteTaskCredits.newer(priorUsage, incomingUsage)
        val order = RemoteSessionReadState.compare(item.optString("latestSeq"), previous?.optString("latestSeq"))
        val body = if (previous != null && (order?.let { it < 0 } == true ||
                (order == null || order == 0) && previous.optString("updatedAt") > updated))
            previous else item
        // Keep the original envelope intact for other consumers of the catalog response.
        val bodyUsage = if (body === previous) priorUsage else incomingUsage
        val merged = if (mergedUsage == bodyUsage &&
            (mergedUsage != null || !body.has("taskUsage"))) body else JSONObject(body.toString()).apply {
            if (mergedUsage != null) put("taskUsage", JSONObject(mergedUsage)) else remove("taskUsage")
        }
        if (merged === previous) return previous
        val encoded = merged.toString()
        if (encoded == previous?.toString()) return previous
        val values = ContentValues().apply {
            put("scope", scope); put("session_id", id); put("device_id", device)
            put("updated_at", merged.optString("updatedAt")); put("body", encoded)
        }
        check(db.insertWithOnConflict("search_sessions", null, values, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
        return merged
    }

    // Android's minimum supported SQLite does not guarantee JSON SQL functions.
    // Read summary rows only; matching runs on the caller's IO dispatcher.
    fun searchSummary(scope: String, sessionId: String): JSONObject? =
        searchSummary(readableDatabase, scope, sessionId)

    private fun searchSummary(db: SQLiteDatabase, scope: String, sessionId: String): JSONObject? = db.rawQuery(
        "SELECT body FROM search_sessions WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
    ).use { if (it.moveToFirst()) runCatching { JSONObject(it.getString(0)) }.getOrNull() else null }

    private fun readSearchRows(db: SQLiteDatabase, scope: String, rows: org.json.JSONArray): Map<String, JSONObject> = buildMap {
        val ids = (0 until rows.length()).mapNotNull { rows.optJSONObject(it)?.opt("sessionId") as? String }.distinct()
        for (page in ids.chunked(100)) {
            val args = page.joinToString(",") { "?" }
            db.rawQuery("SELECT session_id,body FROM search_sessions WHERE scope=? AND session_id IN ($args)",
                arrayOf(scope, *page.toTypedArray())).use { cursor ->
                while (cursor.moveToNext()) {
                    val body = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                    put(cursor.getString(0), body)
                }
            }
        }
    }

    fun catalogUsage(scope: String, rows: org.json.JSONArray): Map<String, String> = buildMap {
        readSearchRows(readableDatabase, scope, rows).forEach { (id, body) ->
            RemoteTaskCredits.task(body.optJSONObject("taskUsage"))?.let { put(id, it) }
        }
    }

    fun searchSummaries(scope: String, deviceId: String? = null): List<JSONObject> {
        val filter = if (deviceId == null) "scope=?" else "scope=? AND device_id=?"
        val args = if (deviceId == null) arrayOf(scope) else arrayOf(scope, deviceId)
        return readableDatabase.rawQuery(
            "SELECT body FROM search_sessions WHERE $filter ORDER BY updated_at DESC, session_id ASC", args
        ).use { cursor -> buildList { while (cursor.moveToNext()) runCatching { JSONObject(cursor.getString(0)) }.getOrNull()?.let(::add) } }
    }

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
        val bytes = db.rawQuery("SELECT COALESCE(SUM(length(CAST(body AS BLOB))),0) + " +
            "(SELECT COALESCE(SUM(length(body)),0) FROM history_pages) FROM snapshots", null)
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
                "SELECT seq, device_id FROM snapshots WHERE scope=? AND session_id=?", arrayOf(scope, sessionId)
            ).use {
                if (!it.moveToFirst()) null else {
                    if (it.getString(1) != deviceId) return false
                    it.getString(0)
                }
            }
            if (existing != null && compareSeq(existing, seq) > 0) {
                db.setTransactionSuccessful()
                return false
            }
            val incoming = body.optJSONObject("session")
            val previous = if (incoming != null) searchSummary(db, scope, sessionId) else null
            if (incoming != null && RemoteCacheMigrationPolicy.regressesRun(previous, incoming)) return false
            val values = ContentValues().apply {
                put("scope", scope); put("session_id", sessionId); put("device_id", deviceId)
                put("seq", seq); put("body", body.toString())
            }
            // REPLACE would cascade-delete a valid prefix on every refresh of the same snapshot.
            if (existing != seq || db.update("snapshots", values, "scope=? AND session_id=? AND device_id=?",
                    arrayOf(scope, sessionId, deviceId)) == 0) {
                check(db.insertWithOnConflict("snapshots", null, values, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
            }
            if (incoming != null) saveSearchItem(db, scope, incoming, previous)
            db.setTransactionSuccessful()
            return true
        } finally { db.endTransaction() }
    }

    /** Bind only to a committed head. A partial/corrupt chain never advances the resume cursor. */
    fun history(scope: String, sessionId: String, deviceId: String, start: RemoteHistoryCheckpoint,
                resume: Boolean): List<ByteArray> {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val args = arrayOf(scope, sessionId, deviceId, start.seq)
            val where = "scope=? AND session_id=? AND device_id=? AND seq=?"
            val previous = db.rawQuery("SELECT history_key FROM snapshots WHERE $where", args).use {
                check(it.moveToFirst())
                it.getString(0)
            }
            if (previous != null && previous != start.key) clearHistory(previous)
            if (previous != start.key) {
                val values = ContentValues().apply { put("history_key", start.key) }
                check(db.update("snapshots", values, where, args) == 1)
            }
            val rows = mutableListOf<ByteArray>()
            if (resume && previous == start.key) {
                var bytes = 0
                db.rawQuery("SELECT position, body FROM history_pages WHERE binding=? ORDER BY position",
                    arrayOf(start.key)).use {
                    while (it.moveToNext()) {
                        check(rows.size == it.getInt(0) && rows.size < RemoteHistoryCheckpoint.MAX_PAGES)
                        val row = it.getBlob(1)
                        bytes += row.size
                        check(bytes <= RemoteHistoryCheckpoint.MAX_BYTES)
                        rows.add(row)
                    }
                }
            }
            db.setTransactionSuccessful()
            return rows
        } finally { db.endTransaction() }
    }

    fun clearHistory(binding: String) {
        writableDatabase.delete("history_pages", "binding=?", arrayOf(binding))
    }

    /** The next signed cursor lives inside the same authenticated record as the returned messages. */
    fun appendHistory(checkpoint: RemoteHistoryCheckpoint, ciphertext: ByteArray): Boolean {
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (checkpoint.index == 0) clearHistory(checkpoint.key)
            val args = arrayOf(checkpoint.key)
            val fits = db.rawQuery("SELECT COUNT(*), COALESCE(SUM(length(body)),0) FROM history_pages WHERE binding=?",
                args).use {
                it.moveToFirst()
                it.getInt(0) == checkpoint.index && checkpoint.index < RemoteHistoryCheckpoint.MAX_PAGES &&
                    it.getLong(1) + ciphertext.size <= RemoteHistoryCheckpoint.MAX_BYTES
            }
            if (!fits) return false
            val values = ContentValues().apply {
                put("binding", checkpoint.key); put("position", checkpoint.index); put("body", ciphertext)
            }
            db.insertOrThrow("history_pages", null, values)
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

    fun deleteSession(scope: String, sessionId: String) = deleteSessions(scope, setOf(sessionId))

    // A catalog refresh can drop the entire first page. Scan cached agent pages only once.
    fun deleteSessions(scope: String, sessionIds: Set<String>) {
        if (sessionIds.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (id in sessionIds) {
                db.delete("search_sessions", "scope=? AND session_id=?", arrayOf(scope, id))
                db.delete("snapshots", "scope=? AND session_id=?", arrayOf(scope, id))
            }
            // Agent-filtered pages must not resurrect a deleted task on the next offline open.
            val prefix = "${scope.length}:$scope|"
            val catalogs = db.rawQuery("SELECT scope, body FROM catalogs WHERE substr(scope,1,?)=?",
                arrayOf(prefix.length.toString(), prefix)).use { cursor ->
                buildList {
                    while (cursor.moveToNext()) {
                        val body = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                        add(cursor.getString(0) to body)
                    }
                }
            }
            catalogs.forEach { (key, body) ->
                val items = body.optJSONArray("items") ?: return@forEach
                val remaining = org.json.JSONArray()
                for (index in 0 until items.length()) {
                    if (items.optJSONObject(index)?.optString("sessionId") !in sessionIds) remaining.put(items.get(index))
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
                buildList {
                    while (cursor.moveToNext()) {
                        val body = runCatching { JSONObject(cursor.getString(1)) }.getOrNull() ?: continue
                        add(cursor.getString(0) to body)
                    }
                }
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
