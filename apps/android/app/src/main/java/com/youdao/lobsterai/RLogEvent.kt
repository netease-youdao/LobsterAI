package com.youdao.lobsterai

import java.net.URLEncoder
import java.util.UUID

/** No arbitrary payloads: each event has a fixed, reviewable field allowlist. */
internal enum class RLogAction(val suffix: String, val specific: Set<String> = emptySet()) {
    APP_STARTED("app_started"), LIFECYCLE("lifecycle"), AUTH("auth_action"),
    INPUT("input_submit", setOf("command_id", "command_type", "command_status", "conversation_state", "input_mode", "attachment_count", "decision")),
    COMMAND("remote_command", INPUT.specific),
    DEVICE("device_action", setOf("device_platform", "device_app_version", "connection_status", "grant_status")),
    MODEL("model_selected", setOf("model_source", "selection_mode")), AGENT("agent_selected", setOf("agent_kind")),
    VOICE("voice_input", setOf("recording_duration_ms", "has_transcript")),
    PURCHASE("purchase_action", setOf("product_id", "plan_id", "store_environment", "fulfillment_status")),
    AD("ad_action", setOf("placement", "ad_id", "ad_revision", "creative_type")),
    FEEDBACK("feedback_action", setOf("category", "image_count", "include_logs")),
    SETTINGS("setting_changed", setOf("setting_key", "old_value", "new_value")),
    NAVIGATION("navigation", setOf("section")), RECOMMENDATION("recommendation", setOf("recommendation_id", "example_id")),
    FILE("file_action", setOf("resource_source", "file_category", "file_bytes", "total_bytes", "attachment_count", "version_mode")),
    HISTORY("history_action", setOf("result_count")), USAGE("usage_action", setOf("activity_mode", "category")),
    SEARCH("search_action", setOf("result_count")),
    AGENT_SETTINGS("agent_settings_action", setOf("section")),
    CONVERSATION("conversation_action", setOf("decision")), CHECK_IN("check_in_action"),
    STORAGE("storage_action", setOf("category")), DRAWER("drawer_action"),
    HELP("help_action", setOf("category")), PRICING("pricing_action", setOf("category"));
    val wireName get() = "lobsterai_android_$suffix"
}

internal data class RLogContext(val revision: Long, val fields: Map<String, String>)
internal data class RLogInstallation(val uuid: String, val firstChannel: String)
internal data class RLogEvent(val action: RLogAction, val fields: Map<String, String>, val context: RLogContext,
                             val id: String = UUID.randomUUID().toString(), val createdAt: Long = System.currentTimeMillis()) {
    fun url(installation: RLogInstallation, channel: String): String? {
        if (!valid() || !uuid(installation.uuid) || !channel(installation.firstChannel) || !channel(channel)) return null
        val values = context.fields + fields + mapOf("_npid" to "wisdom", "_ncat" to "actions",
            "action" to action.wireName, "uuid" to installation.uuid, "eventId" to id, "uts" to createdAt.toString(),
            "os_platform" to "android", "client_schema_version" to "3", "firstKeyfrom" to installation.firstChannel,
            "latestKeyfrom" to channel, "keyfrom" to channel, "distribution_channel" to channel)
        return ("https://rlogs.youdao.com/rlog.php?" + values.toSortedMap().entries.joinToString("&") {
            URLEncoder.encode(it.key, "UTF-8") + "=" + URLEncoder.encode(it.value, "UTF-8")
        }).takeIf { it.toByteArray(Charsets.UTF_8).size <= 8192 }
    }
    fun valid(): Boolean = uuid(id) && createdAt >= 0 && fields.size <= 32 && fields.all { (key, value) ->
        (key in common || key in action.specific) && when (key) {
            "operation_id", "command_id" -> uuid(value)
            in numbers -> value.toLongOrNull()?.let { it >= 0 } == true
            "has_transcript", "include_logs" -> value == "true" || value == "false"
            else -> value.length in 1..96 && token.matches(value)
        }
    }
    companion object {
        private val common = setOf("operation", "operation_id", "stage", "outcome", "reason_code", "duration_ms", "page", "entry")
        private val numbers = setOf("duration_ms", "recording_duration_ms", "attachment_count", "total_bytes", "image_count", "file_bytes", "result_count")
        private val token = Regex("[A-Za-z0-9_.-]+")
        fun uuid(value: String): Boolean = value.length == 36 && runCatching { UUID.fromString(value).toString().equals(value, true) }.getOrDefault(false)
        fun channel(value: String): Boolean = value.length in 1..64 && Regex("[a-z][a-z0-9_-]*").matches(value)
    }
}

/** Owner IDs are cache keys only; they must never be substituted for the server yid. */
internal class RLogIdentity {
    var owner: String? = null; private set
    var generation = 0L; private set
    private var yid: String? = null
    private var status: String? = null
    private var confirmedAt = Long.MIN_VALUE
    fun select(value: String?, force: Boolean = false) {
        if (!force && owner == value) return
        owner = value; generation++; yid = null; status = null; confirmedAt = Long.MIN_VALUE
    }
    fun confirm(stamp: Long, id: String?, subscription: String?, enterprise: Boolean, now: Long) {
        if (owner == null || generation != stamp) return
        id?.trim()?.takeIf { it.isNotEmpty() && it.toByteArray().size <= 256 }?.let { yid = it }
        status = if (enterprise) "enterprise" else subscription
        confirmedAt = now
    }
    fun fields(now: Long): Map<String, String> = buildMap {
        put("is_logged_in", (owner != null).toString()); put("log_Usid", yid ?: "")
        put("user_identity_state", if (owner == null) "anonymous" else if (yid == null) "missing" else "available")
        yid?.let { put("user_id", it) }
        if (owner == null) { put("identityType", "free"); put("is_subscriber", "false") }
        else if (confirmedAt != Long.MIN_VALUE && now - confirmedAt in 0 until 300_000 && status in setOf("active", "free", "enterprise")) {
            put("subscriptionStatus", checkNotNull(status)); put("identityType", if (status == "active") "subscription" else checkNotNull(status))
            put("is_subscriber", (status == "active").toString())
        }
    }
}
