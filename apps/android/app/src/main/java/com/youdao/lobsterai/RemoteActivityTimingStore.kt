package com.youdao.lobsterai

import android.content.Context
import android.util.Log
import java.security.MessageDigest
import org.json.JSONObject

/** Main-thread presentation metadata; independent of replaceable snapshot/history windows. */
internal class RemoteActivityTimingStore(
    load: () -> String?,
    private val save: (String) -> Unit,
    private val capacity: Int = 256,
    private val log: (String) -> Unit = {},
) {
    private data class Anchor(val start: Long, val runKey: String?, val updatedAt: Long)
    data class Interval(val start: Long, val finish: Long) {
        fun duration(): String? = RemoteActivityPresentation.formatDuration(start, finish)
    }
    private data class Turn(val key: String?, val alias: String?, val runKey: String?, val interval: Interval?)
    private var anchors: MutableMap<String, Anchor> = runCatching {
        val json = JSONObject(load() ?: "{}")
        json.keys().asSequence().associateWithTo(linkedMapOf()) { key ->
            val value = json.getJSONObject(key)
            Anchor(value.getLong("start"), value.optString("runKey").takeIf { it.isNotEmpty() }, value.getLong("updatedAt"))
        }
    }.getOrDefault(linkedMapOf())

    fun observe(namespace: String, session: RemoteSessionSummary, messages: List<RemoteMessageItem>,
                tools: List<RemoteToolState>, now: Long = System.currentTimeMillis()) {
        val previous = anchors.toMap()
        anchors.entries.removeAll { it.value.start <= 0 || now - it.value.updatedAt >= RETENTION_MS }
        var latestKeys = emptySet<String>()
        RemoteConversationTimeline.entries(messages, tools).forEach { entry ->
            val response = when (entry) {
                is RemoteConversationEntry.Message -> listOf(entry.value)
                is RemoteConversationEntry.Response -> entry.values
                is RemoteConversationEntry.Tools, is RemoteConversationEntry.PendingUser, is RemoteConversationEntry.ModelChange -> emptyList()
            }
            val turn = turn(namespace, session, response, messages, tools)
            val key = turn.key ?: return@forEach
            val candidate = turn.interval?.start ?: return@forEach
            latestKeys = setOfNotNull(key, turn.alias)
            val start = listOfNotNull(candidate, anchors[key]?.start, turn.alias?.let { anchors[it]?.start }).min()
            val old = anchors[key]
            val runKey = turn.runKey ?: old?.runKey
            if (old?.start != start || old?.runKey != runKey) {
                anchors[key] = Anchor(start, runKey, now)
                log("activity_anchor key=${key.take(8)} source=message reason=${if (old == null) "observed" else "earlier_evidence"} start_ms=$start")
            }
            turn.alias?.takeIf { it != key }?.let { alias ->
                if (anchors[alias]?.start != start || anchors[alias]?.runKey != runKey) {
                    anchors[alias] = Anchor(start, runKey, now)
                }
            }
        }
        if (anchors.size > capacity.coerceAtLeast(1)) {
            anchors = anchors.entries.sortedWith(compareByDescending<Map.Entry<String, Anchor>> { it.key in latestKeys }
                .thenByDescending { it.value.updatedAt }.thenBy { it.key })
                .take(capacity.coerceAtLeast(1)).associateTo(linkedMapOf()) { it.key to it.value }
        }
        if (anchors != previous) {
            val json = JSONObject()
            anchors.forEach { (key, value) -> json.put(key, JSONObject()
                .put("start", value.start).put("runKey", value.runKey).put("updatedAt", value.updatedAt)) }
            save(json.toString())
        }
    }

    fun interval(namespace: String, session: RemoteSessionSummary, response: List<RemoteMessageItem>,
                 messages: List<RemoteMessageItem>, tools: List<RemoteToolState>): Interval? {
        val turn = turn(namespace, session, response, messages, tools)
        val interval = turn.interval ?: return null
        val start = listOfNotNull(interval.start, turn.key?.let { anchors[it]?.start },
            turn.alias?.let { anchors[it]?.start }).min()
        return Interval(start, interval.finish.coerceAtLeast(start))
    }

    private fun turn(namespace: String, session: RemoteSessionSummary, response: List<RemoteMessageItem>,
                     messages: List<RemoteMessageItem>, tools: List<RemoteToolState>): Turn {
        val first = response.firstOrNull() ?: return Turn(null, null, null, null)
        val replies = response.filterNot { it.isReference }
        var user = replies.firstOrNull()?.takeIf { it.role == "user" }
            ?: messages.filter { !it.isReference && it.role == "user" && compare(it, first) < 0 }
                .maxWithOrNull(::compare)
        val explicitRun = replies.firstNotNullOfOrNull { it.runId }
        fun key(kind: String, id: String): String {
            val text = listOf(namespace, session.deviceId, session.id, kind, id)
                .joinToString("|") { "${it.toByteArray(Charsets.UTF_8).size}:$it" }
            return MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
        }
        if (explicitRun != null && user != null) {
            val boundRun = anchors[key("user", user.id)]?.runKey
            if ((user.runId != null && user.runId != explicitRun) ||
                (boundRun != null && boundRun != key("run", explicitRun))) user = null
        }
        val runKey = (explicitRun ?: user?.runId)?.let { key("run", it) }
        val alias = user?.let { key("user", it.id) }
        val dates = RemoteActivityPresentation.turnDates(response, tools, listOfNotNull(user))
        val interval = dates.minOrNull()?.let { Interval(it, dates.max()) }
        return Turn(runKey ?: alias, alias, runKey, interval)
    }

    private fun compare(left: RemoteMessageItem, right: RemoteMessageItem): Int {
        val a = (left.displayOrdinal ?: left.ordinal).trimStart('0').ifEmpty { "0" }
        val b = (right.displayOrdinal ?: right.ordinal).trimStart('0').ifEmpty { "0" }
        return if (a.length != b.length) a.length.compareTo(b.length) else a.compareTo(b)
    }

    companion object {
        private const val RETENTION_MS = 30L * 24 * 60 * 60 * 1000
        fun create(context: Context): RemoteActivityTimingStore {
            val prefs = context.applicationContext.getSharedPreferences("remote_activity_timing_v1", Context.MODE_PRIVATE)
            return RemoteActivityTimingStore(load = { prefs.getString("anchors", null) },
                save = { prefs.edit().putString("anchors", it).apply() },
                log = { Log.i("LobsterRenderer", it) })
        }
    }
}
