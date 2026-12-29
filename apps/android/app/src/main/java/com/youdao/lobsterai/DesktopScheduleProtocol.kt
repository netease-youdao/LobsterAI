package com.youdao.lobsterai

import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatterBuilder
import java.util.UUID

internal data class DesktopScheduleSignal(val deviceId: String, val operationId: String?)
internal data class DesktopHistoryRef(val id: String, val sourceId: String, val revision: String)

private fun JSONObject.actions(key: String): Set<String> {
    val list = optJSONArray(key) ?: return emptySet()
    return (0 until list.length()).mapTo(mutableSetOf()) { list.getString(it) }
}

internal data class DesktopBinding(val id: String, val version: String, val epoch: String, val manages: Boolean)

internal class DesktopAccess(data: JSONObject) {
    val online = data.optBoolean("online")
    val ready = online && data.optBoolean("supported")
    val zone = data.field("timeZone")?.let { runCatching { ZoneId.of(it) }.getOrNull() }
    val binding = data.optJSONObject("binding")?.takeIf { it.field("mode") in setOf("view", "manage") }?.let {
        DesktopBinding(it.getString("bindingId"), it.getString("bindingVersion"), it.getString("accountEpoch"),
            it.getString("mode") == "manage")
    }
    val clock = ScheduleClock.from(data.field("serverTime"))
    val actions = data.actions("actions")
    val readable get() = ready && binding != null && clock != null && "list" in actions
    val manageable get() = readable && binding?.manages == true

    fun allows(type: String): Boolean = readable && type in actions &&
        (type in DesktopScheduleWire.reads && type != "preview" || manageable)
}

internal enum class DesktopFilter(val value: String) {
    ALL("all"), ENABLED("enabled"), PAUSED("paused"), ENDED("ended");
    val title get() = when (this) {
        ALL -> scheduleText("全部", "All")
        ENABLED -> scheduleText("已启用", "Enabled")
        PAUSED -> scheduleText("已暂停", "Paused")
        ENDED -> scheduleText("已结束", "Ended")
    }
}

internal class DesktopPlan(data: JSONObject) {
    val id = data.getString("scheduleId")
    val name = data.getString("name")
    val enabled = data.getBoolean("enabled")
    val state = DesktopFilter.entries.firstOrNull { it != DesktopFilter.ALL && it.value == data.field("scheduleState") }
    val revision = data.getString("revision")
    val activity = data.field("activityRevision")
    val runId = data.field("runningRunId")
    val schedule = data.optJSONObject("schedule")
    val zone = data.field("timeZone") ?: schedule?.field("tz") ?: "UTC"
    val last = data.field("lastRunAt")
    val next = data.field("nextRunAt")
    val status = data.field("lastStatus")
    val missed = data.optBoolean("lastDeliveryFailed")
    val readOnly = data.field("readOnlyReason")
    val agent = data.field("agentLabel")
    val model = data.field("modelLabel")
    val actions = data.actions("allowedActions")
    val message = data.field("message")
    val workspace = data.field("workspaceLabel")
    val modelRef = data.optJSONObject("model")?.field("modelRef")
    val agentId = data.optJSONObject("agent")?.field("agentId")

    fun allows(access: DesktopAccess, action: String): Boolean {
        if (action !in actions || !access.allows(DesktopScheduleWire.type(action))) return false
        return when (action) {
            "update" -> runId == null
            "pause" -> enabled
            "resume" -> !enabled
            "stopRun" -> runId != null
            "runNow", "delete" -> activity != null && runId == null
            else -> true
        }
    }

    fun intent(action: String) = JSONObject().put("type", DesktopScheduleWire.type(action))
        .put("scheduleId", id).put("expectedRevision", revision).apply {
            when (action) {
                "pause", "resume" -> put("enabled", action == "resume")
                "stopRun" -> put("expectedRunId", checkNotNull(runId))
                "delete", "runNow" -> {
                    put("expectedActivityRevision", checkNotNull(activity))
                    if (action == "delete") put("confirmDelete", true)
                }
                "update" -> Unit
                else -> error("Unsupported schedule action")
            }
        }
}

internal class DesktopRun(data: JSONObject) {
    val id = data.getString("runId")
    val started = data.getString("startedAt")
    val status = data.getString("status")
    val duration = if (data.isNull("durationMs")) null else data.getLong("durationMs")
    val delivery = data.field("deliveryStatus")
    val history = data.optJSONObject("historyRef")?.let {
        DesktopHistoryRef(it.getString("id"), it.getString("sourceId"), it.getString("revision"))
    }
}

internal data class DesktopPage<T>(val items: List<T>, val next: String?, val observedAt: String?) {
    companion object {
        fun <T> decode(data: JSONObject, previous: DesktopPage<T>?, decode: (JSONObject) -> T, key: (T) -> String): DesktopPage<T> {
            val rows = data.getJSONArray("items")
            require(rows.length() <= 50)
            val fresh = List(rows.length()) { decode(rows.getJSONObject(it)) }
            return DesktopPage((previous?.items.orEmpty() + fresh).distinctBy(key),
                data.field("nextCursor")?.takeUnless { it == previous?.next }, data.field("observedAt") ?: previous?.observedAt)
        }
    }
}

internal class DesktopPreview(val intent: JSONObject, data: JSONObject, original: DesktopPlan? = null) {
    val id = data.getString("previewId")
    val zone = data.getString("timeZone")
    val rule = data.getJSONObject("schedule")
    val enabled = data.getBoolean("enabled")
    val times = data.getJSONArray("nextRunTimes").let { list ->
        List(list.length()) { list.getString(it).also { time -> Instant.parse(time) } }
    }
    val agent = data.field("agentLabel")
    val model = data.field("modelLabel")
    val workspace = data.field("workspaceLabel")
    val type = intent.getString("type")
    val deadline: Instant = minOf(Instant.parse(data.getString("validUntil")), times.firstOrNull()?.let(Instant::parse) ?: Instant.MAX)

    init {
        require(times.size <= 3 && (times.isNotEmpty() || type == "runNow"))
        if (original != null) require(original.id == intent.getString("scheduleId") &&
            original.revision == intent.getString("expectedRevision"))
        val value = intent.optJSONObject("value")
        val target = when (type) {
            "create" -> checkNotNull(value).getBoolean("enabled")
            "setEnabled" -> intent.getBoolean("enabled")
            else -> checkNotNull(original).enabled
        }
        require(enabled == target)
        val requested = requireNotNull((value ?: intent.optJSONObject("patch"))?.optJSONObject("schedule") ?: original?.schedule)
        require(rule.getString("kind") == requested.getString("kind"))
        when (rule.getString("kind")) {
            "at" -> {
                val at = Instant.parse(requested.getString("at"))
                require(at == Instant.parse(rule.getString("at")))
                if (times.isNotEmpty()) require(times.size == 1 && at == Instant.parse(times.single()))
            }
            "cron" -> {
                require(rule.getString("expr") == requested.getString("expr"))
                require(rule.field("tz") == requested.field("tz") && (rule.field("tz") ?: zone) == zone)
            }
            "every" -> require(rule.getLong("everyMs") == requested.getLong("everyMs") &&
                rule.getLong("anchorMs") == requested.getLong("anchorMs"))
            else -> throw IllegalArgumentException()
        }
    }

    fun confirm(now: Instant): JSONObject {
        require(now < deadline)
        return JSONObject(intent.toString()).put("previewId", id)
    }
}

internal object DesktopScheduleWire {
    const val CAPABILITY = "desktop_schedules_v1"
    val reads = setOf("list", "get", "runs", "preview")
    private val timestamp = DateTimeFormatterBuilder().appendInstant(3).toFormatter()
    fun instant(value: Instant): String = timestamp.format(value)
    fun type(action: String): String = if (action in setOf("pause", "resume")) "setEnabled" else action

    fun request(access: DesktopAccess, intent: JSONObject, id: String = UUID.randomUUID().toString()): JSONObject {
        val type = intent.getString("type")
        require(access.allows(type))
        val binding = checkNotNull(access.binding)
        val issued = checkNotNull(access.clock).now
        return JSONObject(intent.toString()).put("operationId", id).put("schemaVersion", 1)
            .put("bindingId", binding.id).put("bindingVersion", binding.version).put("accountEpoch", binding.epoch)
            .put("issuedAt", instant(issued)).put("expiresAt", instant(issued.plusSeconds(if (type in reads) 30 else 60)))
            .also { require(it.toString().toByteArray().size <= 32 * 1024) }
    }
}

// HTTP success means receipt only. Never present an accepted or claimed write as applied.
internal class DesktopReceipt(data: JSONObject, id: String, read: Boolean) {
    val status = data.getString("status")
    val version = data.getString("statusVersion").toBigInteger()
    val retry = data.optLong("retryAfterMs").takeIf { it > 0 }
    val result = data.optJSONObject("result")
    val code = data.optJSONObject("error")?.optInt("code")
    val success = status == if (read) "succeeded" else "applied"
    val final = success || status == "expired" || status == "rejected"
    init { require(data.getString("operationId") == id) }
}
