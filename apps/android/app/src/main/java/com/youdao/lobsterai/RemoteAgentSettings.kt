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
    fun failureTitle(reason: String?) = when (reason) {
        "SERVER_SETTINGS_UNAVAILABLE", "SETTINGS_UNAVAILABLE" -> "设置同步尚未开放"
        "DESKTOP_SETTINGS_UNSUPPORTED" -> "电脑端尚未就绪"
        "CONNECTION_NOT_READY", "DEVICE_OFFLINE" -> "等待电脑连接"
        "LOCAL_AUTHORIZATION_REQUIRED", "SETTINGS_ACCESS_REVOKED" -> "暂时无法连接设置"
        else -> "暂时无法读取"
    }
    fun failureMessage(reason: String?) = when (reason) {
        "LOCAL_AUTHORIZATION_REQUIRED", "SETTINGS_ACCESS_REVOKED" -> "请确认手机和电脑登录了同一账号，并保持电脑端在线，然后重试。若仍无法连接，请更新电脑端；旧版电脑如有手机授权提示，请先完成确认。"
        "SERVER_SETTINGS_UNAVAILABLE", "SETTINGS_UNAVAILABLE" -> "当前服务尚未开放设置同步。你仍可在电脑端查看，服务就绪后再刷新。"
        "DESKTOP_SETTINGS_UNSUPPORTED" -> "这台电脑尚未启用设置同步。请在电脑端更新并重新连接。"
        "CAPABILITY_UNSUPPORTED" -> "设置同步暂不可用，请在电脑端查看。"
        "CONNECTION_NOT_READY" -> "正在连接电脑。请稍后刷新，或返回首页检查连接状态。"
        "DEVICE_OFFLINE" -> "电脑已离线，请连接电脑后重试。"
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

/** Read retries never submit an update or change the existing write/reconciliation path. */
internal suspend fun awaitAgentSettingsCapabilities(
    device: String, agent: String, section: String,
    delays: List<Long> = listOf(1_000, 2_000, 3_000, 5_000, 8_000),
    waiting: (Boolean) -> Unit = {}, validConnection: () -> Boolean,
    fetch: suspend () -> JSONObject,
): JSONObject {
    try {
        var attempt = 0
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
                val reason = (error as? RemoteApiException)?.reason ?: error.message
                if (!validConnection() || reason !in setOf("LOCAL_AUTHORIZATION_REQUIRED", "SETTINGS_ACCESS_REVOKED", "CONNECTION_NOT_READY") || attempt >= delays.size) throw error
                waiting(true)
                delay(delays[attempt++])
            }
        }
    } finally { waiting(false) }
}

internal interface AgentSettingsClient {
    val connectionEpoch: Int
    val isReady: Boolean
    val settingsConversation: RemoteSettingsConversation? get() = null
    fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject
    fun agentSettingsModels(deviceId: String): List<RemoteModelCatalogItem>
    fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject
    fun agentSettingsOperation(id: String): JSONObject
    fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog?
}
