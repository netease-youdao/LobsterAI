package com.youdao.lobsterai

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.time.Instant
import org.json.JSONObject

/** Optional indicators are isolated from the projection cache and pending-command databases. */
internal class RemoteSessionReadStore(context: Context, name: String = "remote-session-read.sqlite") :
    SQLiteOpenHelper(context.applicationContext, name, null, 1), RemoteSessionReadStoring {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE baselines (scope TEXT PRIMARY KEY, since TEXT NOT NULL)")
        db.execSQL("CREATE TABLE entries (scope TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope, session_id))")
        db.execSQL("CREATE INDEX entries_device ON entries(scope, device_id)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Unsupported read-state migration $oldVersion -> $newVersion")
    }

    override fun load(scope: String): RemoteSessionReadState {
        val db = readableDatabase
        val baseline = db.rawQuery("SELECT since FROM baselines WHERE scope=?", arrayOf(scope)).use {
            if (it.moveToFirst()) Instant.parse(it.getString(0)) else null
        }
        val entries = mutableMapOf<String, RemoteSessionReadState.Entry>()
        db.rawQuery("SELECT body FROM entries WHERE scope=?", arrayOf(scope)).use { cursor ->
            while (cursor.moveToNext()) {
                val entry = RemoteReadEntryJson.decode(JSONObject(cursor.getString(0)))
                entries[entry.sessionId] = entry
            }
        }
        return RemoteSessionReadState(baseline, entries)
    }

    override fun save(scope: String, baseline: Instant, entries: List<RemoteSessionReadState.Entry>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.execSQL("INSERT OR IGNORE INTO baselines(scope,since) VALUES(?,?)", arrayOf(scope, baseline.toString()))
            entries.forEach { entry ->
                val body = RemoteReadEntryJson.encode(entry).toString()
                val values = ContentValues().apply {
                    put("scope", scope); put("session_id", entry.sessionId); put("device_id", entry.deviceId); put("body", body)
                }
                check(db.insertWithOnConflict("entries", null, values, SQLiteDatabase.CONFLICT_REPLACE) != -1L)
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    override fun delete(scope: String, sessionId: String?, deviceId: String?) {
        val where = "scope=?" + (if (sessionId != null) " AND session_id=?" else "") + (if (deviceId != null) " AND device_id=?" else "")
        val args = listOfNotNull(scope, sessionId, deviceId).toTypedArray()
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("entries", where, args)
            if (sessionId == null && deviceId == null) db.delete("baselines", "scope=?", arrayOf(scope))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
    companion object {
        @Volatile private var instance: RemoteSessionReadStore? = null
        fun shared(context: Context): RemoteSessionReadStore = instance ?: synchronized(this) {
            instance ?: RemoteSessionReadStore(context).also { instance = it }
        }
    }

}

/** The optional pending flag lives in the existing entry JSON, including across app upgrades. */
internal object RemoteReadEntryJson {
    fun decode(json: JSONObject): RemoteSessionReadState.Entry {
        val completed = json.getBoolean("completed")
        val unread = json.getBoolean("unread")
        val runId = if (json.isNull("runId")) null else json.getString("runId")
        val entry = RemoteSessionReadState.Entry(json.getString("sessionId"), json.getString("deviceId"), runId,
            json.getString("statusVersion"), json.getString("controlVersion"), json.getString("latestSeq"),
            completed, unread, json.optBoolean("failed"), json.optBoolean("failedUnread"),
            pendingRead = json.opt("pendingRead") == true && !unread && completed && runId != null)
        check(entry.sessionId.isNotBlank() && entry.deviceId.isNotBlank() && runId?.isBlank() != true && (!unread || completed))
        check((!entry.failedUnread || entry.failed) && !(entry.failed && completed))
        check(listOf(entry.statusVersion, entry.controlVersion, entry.latestSeq).all { RemoteSessionReadState.decimal(it) == it })
        return entry
    }

    fun encode(entry: RemoteSessionReadState.Entry): JSONObject =
        JSONObject().put("sessionId", entry.sessionId).put("deviceId", entry.deviceId)
            .put("runId", entry.runId ?: JSONObject.NULL).put("statusVersion", entry.statusVersion)
            .put("controlVersion", entry.controlVersion).put("latestSeq", entry.latestSeq)
            .put("completed", entry.completed).put("unread", entry.unread)
            .put("failed", entry.failed).put("failedUnread", entry.failedUnread)
            .put("pendingRead", entry.pendingRead)
}
