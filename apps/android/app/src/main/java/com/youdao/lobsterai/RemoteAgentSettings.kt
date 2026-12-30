package com.youdao.lobsterai

import org.json.JSONObject
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext

internal object RemoteAgentSettingsValidation {
    fun capabilities(caps: JSONObject, device: String, agent: String, section: String) {
        check(caps.getInt("schemaVersion") == 1 && caps.getString("deviceId") == device && caps.getString("agentId") == agent)
        check(caps.getBoolean("supported")) { "DESKTOP_SETTINGS_UNSUPPORTED" }
        check(caps.getBoolean("online")) { "DEVICE_OFFLINE" }
        val permission = caps.optJSONObject("sections")?.optJSONObject(section)
        check(caps.optJSONObject("binding") != null && permission?.optBoolean("readable") == true) { permission?.optString("readReason")?.takeIf { it.isNotBlank() } ?: "LOCAL_AUTHORIZATION_REQUIRED" }
    }
    fun directEditable(caps: JSONObject, section: String): Boolean =
        section in setOf("model", "collaboration") && permission(caps, section, "directEditable")

    fun conversationEditable(caps: JSONObject, section: String): Boolean =
        section in setOf("identity", "memory", "userProfile") && permission(caps, section, "conversationEditable")

    private fun permission(caps: JSONObject, section: String, name: String): Boolean =
        caps.optJSONObject("sections")?.optJSONObject(section)?.let {
            it.optBoolean("readable") && it.optBoolean(name)
        } == true

    fun content(result: JSONObject, section: String) {
        val value = result.getJSONObject("value")
        result.getString("revision")
        when (section) {
            "identity", "memory", "userProfile" -> {
                val state = result.getString("documentState"); val text = value.getString("text")
                check(state in setOf("present", "empty", "missing"))
                check(if (state == "present") text.isNotEmpty() else text.isEmpty())
                Instant.parse(result.getString("readAt"))
            }
            "collaboration" -> {
                // Validate nested rows before Compose reads them; malformed remote data
                // must become a recoverable error instead of a rendering exception.
                for (key in listOf("selected", "candidates")) {
                    val agents = value.getJSONArray(key)
                    val seen = HashSet<String>()
                    for (index in 0 until agents.length()) {
                        val agent = agents.getJSONObject(index)
                        val id = agent.get("agentId") as? String
                        val version = agent.get("agentVersion") as? String
                        check(!id.isNullOrBlank() && !version.isNullOrBlank() && seen.add(id))
                        for (field in listOf("name", "icon")) {
                            check(agent.isNull(field) || agent.get(field) is String)
                        }
                    }
                }
            }
            "model" -> check(value.getString("selectionState") in setOf("available", "unavailable", "unconfigured"))
        }
    }
    fun failureReason(error: RemoteApiException): String = when {
        error.httpStatus == 408 || error.httpStatus == 504 -> "TIMEOUT"
        error.reason == "CAPABILITY_UNSUPPORTED" || error.code == 47017 -> "DESKTOP_SETTINGS_UNSUPPORTED"
        error.code == 47201 -> "LOCAL_AUTHORIZATION_REQUIRED"
        error.code == 47202 -> "SETTINGS_ACCESS_REVOKED"
        error.httpStatus == 503 && (error.code == 47200 || error.reason == "SETTINGS_UNAVAILABLE") -> "SETTINGS_TEMPORARILY_UNAVAILABLE"
        error.code == 47001 -> "DEVICE_OFFLINE"
        error.code == 47028 -> "AGENT_UNAVAILABLE"
        error.isReadThrottled -> "SETTINGS_RATE_LIMITED"
        error.httpStatus == 500 -> "SETTINGS_TEMPORARILY_UNAVAILABLE"
        else -> error.reason ?: "UNKNOWN"
    }

    fun failureTitle(reason: String?) = when (reason) {
        "SETTINGS_TEMPORARILY_UNAVAILABLE", "SETTINGS_UNAVAILABLE" -> "设置同步暂时不可用"
        "SERVER_SETTINGS_UNAVAILABLE" -> "设置同步尚未开放"
        "DESKTOP_SETTINGS_UNSUPPORTED", "CAPABILITY_UNSUPPORTED" -> "电脑端暂不支持设置同步"
        "CONNECTION_NOT_READY", "DEVICE_OFFLINE" -> "等待电脑连接"
        "AGENT_UNAVAILABLE" -> "助手暂不可用"
        "LOCAL_AUTHORIZATION_REQUIRED" -> "需要电脑端授权"
        "SETTINGS_ACCESS_REVOKED" -> "设置访问权限已失效"
        else -> "暂时无法读取"
    }
    fun failureMessage(reason: String?) = when (reason) {
        "LOCAL_AUTHORIZATION_REQUIRED" -> "请确认手机和电脑使用同一账号，在电脑端确认设置访问权限后刷新。"
        "SETTINGS_ACCESS_REVOKED" -> "请在电脑端重新确认此手机的设置访问权限，然后刷新。"
        "SETTINGS_TEMPORARILY_UNAVAILABLE", "SETTINGS_UNAVAILABLE" -> "设置服务暂未就绪，请稍后重新检查。"
        "SERVER_SETTINGS_UNAVAILABLE" -> "当前服务尚未开放设置同步。你仍可在电脑端查看，服务就绪后再刷新。"
        "DESKTOP_SETTINGS_UNSUPPORTED", "CAPABILITY_UNSUPPORTED" -> "这台电脑尚未启用设置同步。请在电脑端更新并重新连接。"
        "CONNECTION_NOT_READY" -> "正在连接电脑。请稍后刷新，或返回首页检查连接状态。"
        "DEVICE_OFFLINE" -> "电脑已离线，请连接电脑后重试。"
        "AGENT_UNAVAILABLE" -> "请在电脑端确认该助手已启用，然后刷新。"
        "SETTINGS_RATE_LIMITED" -> "读取过于频繁，请稍后重试。"
        "AGENT_BUSY", "SETTINGS_OPERATION_PENDING" -> "电脑正在处理其他操作，请稍后重试。"
        "LOCAL_ACTION_REQUIRED", "LOCAL_CLEANUP_REQUIRED" -> "此项设置需要在电脑端查看或处理。"
        "SETTINGS_REVISION_CONFLICT" -> "设置已在电脑端更新，请刷新后再保存。"
        "SETTINGS_CONTENT_TOO_LARGE" -> "内容较长，请在电脑端查看。"
        "TIMEOUT" -> "读取超时，请确认电脑在线后重试。"
        "EXPIRED" -> "内容已过期，请刷新查看。"
        else -> "暂时无法读取设置，请稍后重试。"
    }
}

internal fun agentSettingsReads(now: () -> Long = { System.nanoTime() / 1_000_000 }) =
    RemoteGetGate<JSONObject>(throttle = {
        it.isReadThrottled || it.httpStatus == 500 || it.httpStatus == 503 && (it.retryAfterMs ?: 0) > 0
    }, now = now)

/** A delayed response (including a failure) belongs to the connection which started both reads. */
internal fun readAgentSettingsCapabilities(target: RemoteSyncTarget?, requireCurrent: () -> Unit,
    server: () -> JSONObject, settings: () -> JSONObject): JSONObject {
    fun checked(read: () -> JSONObject): JSONObject {
        requireCurrent()
        val result = try { read() } finally { requireCurrent() }
        if (target == null) {
            check(result.isNull("syncTarget")) { "CONNECTION_NOT_READY" }
        } else if (result.has("syncTarget")) {
            val reported = result.optJSONObject("syncTarget")
            // optInt/optString would silently coerce malformed identities.
            check(target.isValid && reported != null &&
                reported.opt("version") == target.version &&
                reported.opt("dataSpaceId") == target.dataSpaceId &&
                reported.opt("dataGeneration") == target.dataGeneration) {
                "CONNECTION_NOT_READY"
            }
        }
        return result
    }
    val capabilities = checked(server)
    val names = checkNotNull(capabilities.optJSONArray("capabilities")) { "CONNECTION_NOT_READY" }
    fun supports(name: String) = (0 until names.length()).any { names.optString(it) == name }
    // Only an unbound legacy caller may accept an advertisement without a target.
    check(!capabilities.isNull("syncTarget") || (target == null && !supports("sync_target_v1"))) {
        "CONNECTION_NOT_READY"
    }
    check(supports("agent_settings_v1")) { "SERVER_SETTINGS_UNAVAILABLE" }
    return checked(settings)
}

/** Read retries never submit an update or change the existing write/reconciliation path. */
internal suspend fun awaitAgentSettingsCapabilities(
    device: String, agent: String, section: String,
    delays: List<Long> = listOf(1_000, 2_000, 3_000, 5_000, 8_000),
    waiting: (Boolean) -> Unit = {}, validConnection: () -> Boolean,
    pause: suspend (Long) -> Unit = { delay(it) },
    fetch: suspend () -> JSONObject,
): JSONObject {
    try {
        var attempt = 0
        var retriedService = false
        while (true) {
            coroutineContext.ensureActive()
            check(validConnection()) { "CONNECTION_NOT_READY" }
            try {
                val caps = fetch()
                coroutineContext.ensureActive()
                check(validConnection()) { "CONNECTION_NOT_READY" }
                RemoteAgentSettingsValidation.capabilities(caps, device, agent, section)
                return caps
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                check(validConnection()) { "CONNECTION_NOT_READY" }
                val api = error as? RemoteApiException
                val reason = api?.let(RemoteAgentSettingsValidation::failureReason) ?: error.message
                if (api?.retryable == false || attempt >= delays.size) throw error
                val transient = api != null && (api.httpStatus == 429 || api.httpStatus == 500 || api.code == 47011)
                // Never poll a mismatched target. A transient service error gets one read-only retry.
                if (transient) {
                    if (retriedService) throw error
                    retriedService = true
                } else if (reason != "LOCAL_AUTHORIZATION_REQUIRED") throw error
                val wait = maxOf(delays[attempt++], api?.retryAfterMs?.toLong() ?: 0L, if (transient) 2_000L else 0L)
                // Longer server cooldowns remain effective across refreshes without leaving the UI spinning.
                if (wait > 8_000L) throw error
                waiting(!transient)
                pause(wait)
            }
        }
    } finally { waiting(false) }
}

internal interface AgentSettingsClient {
    val connectionEpoch: Int
    val settingsReadScope: String? get() = null
    val isReady: Boolean
    val settingsConversation: RemoteSettingsConversation? get() = null
    fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject
    fun agentSettingsModels(deviceId: String): List<RemoteModelCatalogItem>
    fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject
    fun agentSettingsOperation(id: String): JSONObject
    fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog?
}
