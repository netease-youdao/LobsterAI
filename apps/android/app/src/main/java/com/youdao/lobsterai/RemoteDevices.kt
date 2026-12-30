package com.youdao.lobsterai

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import com.youdao.lobsterai.auth.AuthSession
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class RemoteDesktop(
    val id: String,
    val name: String,
    val hostName: String?,
    val instanceLabel: String?,
    val connectionStatus: String,
    val blockReason: String?,
    val remoteEnabled: Boolean,
    val grantActive: Boolean,
    val hasReadAccess: Boolean,
    val hasControlAccess: Boolean = false,
    val grantId: String? = null,
    val protocolVersion: Int = 0,
    val capabilities: Set<String>,
    val syncStatus: String = "",
    val lastSeenAt: String? = null,
    val platform: String? = null,
    val appVersion: String? = null,
    val grantedPermissions: Set<String> = emptySet(),
    val metadataVersion: String? = null,
    val historySummary: RemoteHistorySummary? = null,
) {
    val canReviewHistory get() = remoteEnabled && grantActive && hasReadAccess && blockReason == null
    val visibleHistorySummary get() = historySummary?.takeIf { canReviewHistory }
    val platformLabel: String? get() = when (platform?.trim()?.lowercase()) {
        "darwin", "macos", "osx", "mac" -> "macOS"
        "win32", "windows", "win" -> "Windows"
        "linux" -> "Linux"
        else -> platform?.trim()
    }

    val metadataSummary: String get() {
        val version = appVersion?.trim()?.takeIf { it.isNotEmpty() }?.let { if (it.startsWith("v", true)) it else "v$it" }
        val detail = instanceLabel?.trim()?.takeUnless { it.lowercase() in setOf("默认配置", "default", "lobsterai") }
        return listOfNotNull(platformLabel, version, hostName?.takeUnless { it == displayName }, detail?.takeUnless { it == displayName })
            .filter(String::isNotBlank).joinToString(" · ")
    }
    val displayName: String get() = name.ifBlank { hostName ?: "未命名电脑" }
    val isOnline: Boolean get() = connectionStatus == "online"
    val isSyncOnly: Boolean get() = remoteEnabled && "session.read" in capabilities &&
        capabilities.none { it in remoteCommands }
    private companion object {
        val remoteCommands = setOf("session.create", "session.continue", "run.cancel", "approval.respond", "question_response_v1", "session.permission_preset")
    }
    val availableForHomeTask: Boolean get() = protocolVersion == 1 && isOnline && remoteEnabled &&
        blockReason == null && grantActive && hasReadAccess && hasControlAccess && "session.create" in capabilities
    val supportsSameAccountAccess: Boolean get() = "same_account_access" in capabilities
}

internal fun desktopReadNotice(device: RemoteDesktop?, errorCode: Int?): Pair<String, String>? = when {
    errorCode == 47009 || errorCode == 47011 -> null
    device?.blockReason == "DEVICE_RETIRED" -> "电脑已移除" to "该电脑已从账号中移除，无法继续加载未同步的消息。"
    device?.remoteEnabled == false || device?.blockReason == "REMOTE_DISABLED" ->
        "电脑已关闭远程控制" to "该任务记录暂未同步。请在电脑端开启远程控制后重新查看。"
    device?.connectionStatus == "offline" ->
        "电脑已离线" to "该任务记录暂未同步。在电脑上打开 LobsterAI 并保持联网，上线后将自动加载。"
    else -> null
}

internal fun shouldRecoverDesktopRead(previous: RemoteDesktop?, updated: RemoteDesktop?,
    lastReadError: Int?, needsSnapshot: Boolean): Boolean =
    needsSnapshot && updated?.hasReadAccess == true && updated.isOnline && desktopReadNotice(updated, null) == null &&
        (desktopReadNotice(previous, null) != null || lastReadError == 47001)

internal data class RemoteDesktopSnapshot(
    val items: List<RemoteDesktop>,
    val onlineSlotsUsed: Int?,
    val registeredDesktops: Int? = null,
    val maxRegisteredDesktops: Int? = null,
    val maxOnlineDesktops: Int? = null,
)

internal data class RemoteSyncTarget(
    val version: Int,
    val dataSpaceId: String,
    val dataGeneration: String,
) {
    val isValid: Boolean get() = version == 1 &&
        dataSpaceId.toByteArray(Charsets.UTF_8).size in 1..64 &&
        dataSpaceId.matches(Regex("^[A-Za-z0-9_-]+$")) &&
        dataGeneration.matches(Regex("^[1-9][0-9]{0,18}$"))

    companion object {
        fun parse(value: JSONObject?): RemoteSyncTarget? = value?.let {
            RemoteSyncTarget(
                version = it.optInt("version"),
                dataSpaceId = it.optString("dataSpaceId"),
                dataGeneration = it.optString("dataGeneration"),
            )
        }
    }
}

internal object RemoteSyncTargetPolicy {
    private const val ERROR = "服务数据身份校验失败，请稍后重试。"

    fun discover(capabilities: Set<String>, value: JSONObject?): RemoteSyncTarget =
        discover(capabilities, RemoteSyncTarget.parse(value))

    fun discover(capabilities: Set<String>, target: RemoteSyncTarget?): RemoteSyncTarget {
        check("sync_target_v1" in capabilities && target?.isValid == true) { ERROR }
        return target
    }

    fun verify(discovered: RemoteSyncTarget, registrationValue: JSONObject?): RemoteSyncTarget =
        verify(discovered, RemoteSyncTarget.parse(registrationValue))

    fun verify(discovered: RemoteSyncTarget, registered: RemoteSyncTarget?): RemoteSyncTarget {
        check(registered?.isValid == true && registered == discovered) { ERROR }
        return registered
    }
}

internal object RemoteSyncTargetHeaders {
    fun protected(additional: Map<String, String>, target: RemoteSyncTarget): Map<String, String> =
        additional + mapOf(
            "X-Remote-Data-Space-Id" to target.dataSpaceId,
            "X-Remote-Data-Generation" to target.dataGeneration,
        )
}

internal object RemoteCacheNamespace {
    fun compose(
        host: String,
        userId: String,
        scopeKey: String,
        mobileDeviceId: String,
        projectionVersion: Int,
        syncTarget: RemoteSyncTarget,
    ): String = listOf(
        host, userId, scopeKey, mobileDeviceId, projectionVersion.toString(),
        "sync-target-v${syncTarget.version}", syncTarget.dataSpaceId, syncTarget.dataGeneration,
    ).joinToString("|") { "${it.toByteArray(Charsets.UTF_8).size}:$it" }
}

internal object RemoteSyncTargetEvents {
    @Volatile var listener: (() -> Unit)? = null

    fun notifyChanged() {
        listener?.invoke()
    }
}
internal data class RemoteDeviceConnectionPolicy(
    val version: Int,
    val enabled: Boolean,
    val clusterReady: Boolean,
    val maxOnlineDesktops: Int,
) {
    val available: Boolean get() = version == 2 && enabled && clusterReady
}
internal data class RemoteDeviceConnection(
    val deviceId: String,
    val connectionState: String,
    val connectionVersion: String,
    val admissionState: String,
    val slotOccupied: Boolean,
    val releaseState: String?,
    val canRemove: Boolean,
    val resumeRequiresUpgrade: Boolean,
)
internal data class RemoteDeviceConnectionSnapshot(
    val observedAt: String,
    val presenceAvailable: Boolean,
    val onlineSlotsUsed: Int?,
    val maxOnlineDesktops: Int,
    val connections: List<RemoteDeviceConnection>,
)
internal data class RemoteMobileConnectionPolicy(
    val limit: Int,
    val availability: String,
    val managementAvailable: Boolean,
) {
    val available: Boolean get() = availability == "available" && managementAvailable
}
internal data class RemoteMobileConnection(
    val deviceId: String,
    val displayName: String,
    val platform: String,
    val shortLabel: String,
    val state: String,
    val connectionToken: String?,
    val occupiesSlot: Boolean,
    val canDisconnect: Boolean,
    val registeredName: String? = null,
)
internal data class RemoteMobileConnectionSnapshot(
    val limit: Int,
    val used: Int?,
    val presenceAvailable: Boolean,
    val managementAvailable: Boolean,
    val currentDevice: RemoteMobileConnection,
    val items: List<RemoteMobileConnection>,
) {
    // A full space only blocks an App that does not already own a connection slot.
    val isCurrentDeviceBlockedByCapacity: Boolean
        get() = presenceAvailable && limit > 0 && used != null &&
            !currentDevice.occupiesSlot && used >= limit
}
internal data class RemoteAccessRequest(val id: String, val status: String)
internal data class RemoteInputModel(
    val ref: String,
    val version: String,
    val displayName: String,
    val thinkingLevel: String?,
    val source: String? = null,
)
internal data class RemoteSessionDeletionGuard(
    val version: String,
    val runId: String?,
)
private const val FORK_TITLE_PREFIX = "⑂·"
private const val LITERAL_TITLE_PREFIX = "⑂="

internal data class RemoteSessionSummary(
    val id: String,
    val deviceId: String,
    val deviceName: String,
    val title: String,
    val preview: String,
    val updatedAt: String,
    val runStatus: String?,
    val runId: String? = null,
    val runStartedAt: String? = null,
    val runFinishedAt: String? = null,
    val controlVersion: String? = null,
    val deviceHostName: String? = null,
    val agentId: String? = null,
    val agentName: String? = null,
    val syncStatus: String = "",
    val syncedAt: String? = null,
    val inputVersion: String? = null,
    val inputModel: RemoteInputModel? = null,
    val deletionGuard: RemoteSessionDeletionGuard? = null,
    val runErrorMessage: String? = null,
    val runStatusVersion: String? = null,
    val latestSeq: String? = null,
    val localStatus: String? = null,
    val runPresence: RemoteRunPresence = RemoteRunPresence.MISSING,
    val agentIcon: String? = null,
    val agentVersion: String? = null,
    val taskUsage: String? = null,
    val createdAt: String? = null,
    val agentState: String? = null,
    val agentKind: String? = null,
    val isForked: Boolean = false,
    val lastReadRunId: String? = null,
    val permissionPreset: String? = null,
    val historyCoverage: RemoteHistoryCoverage? = null,
    val historyState: String? = null,
    val historyReason: String? = null,
) {
    val displayTitle: String
        get() = title.ifBlank { L10n.source("未命名会话") }

    val statusPresentation: RemoteSessionStatusPresentation?
        get() = RemoteSessionStatusPresentation.forSession(this)

    fun forReadView(sessionState: String): RemoteSessionSummary =
        if (sessionState == "complete") this else copy(runPresence = RemoteRunPresence.MISSING)
}
internal data class RemoteSessionPage(val items: List<RemoteSessionSummary>, val nextCursor: String?)

internal data class RemoteSessionDeletionAvailability(
    val available: Boolean,
    val reason: String?,
)

internal data class RemoteSessionDeletionOperation(
    val operationId: String,
    val sessionId: String,
    val deviceId: String,
    val deletionVersion: String,
    val stateVersion: String,
    val state: String,
    val reason: String?,
    val action: String,
    val canWithdraw: Boolean,
    val canConfirm: Boolean,
    val completedAt: String?,
    val retryAfterMs: Int?,
    val confirmation: RemoteDeletionConfirmation? = null,
    val displayTitle: String? = null,
    val deviceName: String? = null,
)

internal object RemoteDeviceSelection {
    fun resolvedDeviceId(current: String?, devices: List<RemoteDesktop>): String? =
        current?.takeIf { id -> devices.any { it.id == id && it.hasReadAccess } }
            ?: sortedForSwitcher(devices).firstOrNull { it.hasReadAccess }?.id

    fun sortedForSwitcher(devices: List<RemoteDesktop>) = devices.sortedBy { device ->
        when {
            device.availableForHomeTask -> 0
            device.hasReadAccess && device.isOnline -> 1
            device.hasReadAccess -> 2
            else -> 3
        }
    }

    // A refresh can revoke access or temporarily omit the chosen computer. Its draft
    // must not silently move to another readable computer, even one with the same name.
    fun homeTarget(current: String?, devices: List<RemoteDesktop>, pinned: Boolean): String? =
        if (current != null && pinned) current else resolvedDeviceId(current, devices)

    // Discovery chooses a default via homeTarget. A send can only use the published selection.
    fun homeExecutionDevice(current: String?, devices: List<RemoteDesktop>): RemoteDesktop? =
        devices.firstOrNull { it.id == current && it.availableForHomeTask }

    // The picker and the drawer must distinguish the same computers even after
    // a connection change reorders them. Do not expose the underlying device IDs.
    fun label(device: RemoteDesktop, devices: List<RemoteDesktop>): String {
        val name = device.displayName.compactDrawerDeviceName()
        val matching = devices.filter { it.hasReadAccess == device.hasReadAccess &&
            it.displayName.compactDrawerDeviceName().equals(name, ignoreCase = true) }
        if (matching.size < 2) return device.displayName
        val index = matching.map { it.id }.sorted().indexOf(device.id)
        return if (index < 0) device.displayName else "#${index + 1} · ${device.displayName}"
    }

    fun filterOptions(devices: List<RemoteDesktop>, sessions: List<RemoteSessionSummary>): List<Pair<String, String>> {
        val names = mutableMapOf<String, String>()
        devices.filter { it.hasReadAccess }.forEach { names[it.id] = label(it, devices) }
        if (devices.isEmpty()) sessions.forEach { names[it.deviceId] = it.deviceName }
        return names.toList().sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.second })
    }

    /** Device list responses are authoritative; never merge an older cached connectionStatus over them. */
    fun refreshedSnapshot(incoming: RemoteDesktopSnapshot): RemoteDesktopSnapshot = incoming
}
internal data class RemoteMessageItem(
    val id: String,
    val ordinal: String,
    val revision: String,
    val role: String,
    val body: String,
    val isReference: Boolean,
    val blocks: List<RemoteContentBlock> = emptyList(),
    val status: String = "",
    val contentState: String = "",
    val runId: String? = null,
    val createdAt: String = "",
    val preview: String = "",
    val commandId: String? = null,
    val displayOrdinal: String? = null,
    val contentUnavailableReason: String? = null,
    val modelDisplayName: String? = null,
    val turnUsage: RemoteTurnUsage? = null,
)
internal data class RemoteReplyContentReference(
    val contentId: String,
    val version: String,
    val sizeBytes: String,
    val sha256: String,
    val format: String,
)
internal data class RemoteContentBlock(
    val type: String,
    val text: String?,
    val name: String?,
    val blockId: String? = null,
    val toolCallId: String? = null,
    val toolName: String? = null,
    val contentRef: RemoteReplyContentReference? = null,
    val displayKind: String? = null,
    val artifactId: String? = null,
    val artifactVersion: String? = null,
    val assetId: String? = null,
    val assetVersion: String? = null,
    val referenceMode: String? = null,
    val version: String? = null,
    val intent: String? = null,
    val mimeType: String? = null,
    val sizeBytes: String? = null,
    val availability: String? = null,
    val reason: String? = null,
    val displayStatus: String? = null,
    val displayMode: String? = null,
    // UI references derived from the manifest must recheck ownership before opening.
    val artifactReplyMessageIds: Set<String>? = null,
) {
    val isDesktopQuote: Boolean get() = type == "text" && blockId?.startsWith("quote_") == true
}

internal object RemoteProjectionPolicy {
    fun negotiate(serverVersions: List<Int>, capabilities: Set<String>): Int? = when {
        6 in serverVersions && setOf("task_credits_v1", "reply_content_v1", "question_response_v1").all { it in capabilities } -> 6
        5 in serverVersions && "question_response_v1" in capabilities -> 5
        4 in serverVersions && "reply_content_v1" in capabilities -> 4
        else -> null
    }
}

internal enum class RemoteProtocolBlockReason {
    CAPABILITY_MISSING,
    REQUEST_47009,
    PROJECTION_MISMATCH,
}

/** Fail-closed state for the current host/owner/projection configuration. */
internal class RemoteProtocolGate {
    var blockedReason: RemoteProtocolBlockReason? = null
        private set

    val isBlocked: Boolean get() = blockedReason != null

    fun capabilityResult(supported: Boolean) {
        blockedReason = if (supported) null else RemoteProtocolBlockReason.CAPABILITY_MISSING
    }

    fun protocolUnsupported() {
        blockedReason = RemoteProtocolBlockReason.REQUEST_47009
    }

    fun projectionMismatch() {
        blockedReason = RemoteProtocolBlockReason.PROJECTION_MISMATCH
    }

    fun clearForIdentityChange() {
        blockedReason = null
    }
}
internal data class RemoteToolState(
    val id: String,
    val runId: String?,
    val revision: String,
    val name: String,
    val status: String,
    val summary: String,
    val startedAt: String?,
    val finishedAt: String? = null,
    val error: String? = null,
)
internal data class RemoteMessagePage(
    val items: List<RemoteMessageItem>,
    val beforeCursor: String?,
    val session: RemoteSessionSummary? = null,
    val tools: List<RemoteToolState> = emptyList(),
    val toolsNextCursor: String? = null,
    val serverTime: String? = null,
    val approvals: List<RemoteApproval> = emptyList(),
    val snapshotSeq: String? = null,
    val questions: List<RemoteQuestion> = emptyList(),
    val questionsNextCursor: String? = null,
    val approvalsNextCursor: String? = null,
    // Independent of the persisted WS replay position, including on older pages.
    val historySeq: String? = snapshotSeq,
    val orderChanged: Boolean = false,
    val checkpoint: RemoteHistoryCheckpoint? = null,
    val historyBody: JSONObject? = null,
)
internal data class RemoteReadViewVersion(
    val readSeq: String,
    val readerGeneration: String,
    val activeSnapshotVersion: String,
    val controlCheckpointVersion: String,
)

internal data class RemoteReadViewResult(
    val page: RemoteMessagePage,
    val state: RemoteReadViewState,
    val retryAfterMs: Long,
    val approvalsNextCursor: String?,
    val routeGeneration: Int = 0,
    val version: RemoteReadViewVersion? = null,
) {
    val isPartial get() = !state.complete

    fun acceptsDecisionPage(next: RemoteReadViewResult): Boolean =
        next.state.decisionsReady && routeGeneration == next.routeGeneration && version == next.version
}

internal data class RemoteReadViewState(
    val session: String,
    val control: String,
    val decisions: String,
    val display: String,
) {
    val decisionsReady get() = session == "complete" && control == "ready" && decisions == "complete" &&
        (display == "complete" || display == "partial")
    val complete get() = decisionsReady && display == "complete"
}
internal data class RemoteMessageDetail(val message: RemoteMessageItem?, val tools: List<RemoteToolState>, val toolsNextCursor: String?)
internal data class RemoteToolPage(val items: List<RemoteToolState>, val nextCursor: String?)
internal fun remoteReconcileIntervalSeconds(configured: Int?): Int = (configured ?: 30).coerceIn(30, 60)

internal data class RemoteControlCapabilities(
    val canSendText: Boolean,
    val maxTextBytes: Int,
    val projectionVersion: Int = 1,
    val capabilities: Set<String> = emptySet(),
    val fileUpload: Boolean = false,
    val modelSelection: Boolean = false,
    val replyContentLimits: RemoteReplyContentLimits = RemoteReplyContentLimits.fromServer(null, null),
    val sessionControl: Boolean = false,
    val remoteApproval: Boolean = false,
    val artifactDownload: Boolean = false,
    val reconcileIntervalSeconds: Int = remoteReconcileIntervalSeconds(null),
    val deviceConnectionPolicy: RemoteDeviceConnectionPolicy? = null,
    val mobileConnectionPolicy: RemoteMobileConnectionPolicy? = null,
    val sessionDeletion: RemoteSessionDeletionAvailability? = null,
)
internal data class RemoteAgentCatalogItem(
    val id: String,
    val name: String,
    val icon: String?,
    val kind: String,
    val version: String,
    val enabled: Boolean,
    val workspaceAvailable: Boolean,
    val defaultWorkspaceId: String?,
    val unavailableReason: String?,
    val defaultModelLabel: String?,
    val defaultModelRef: String?,
    val defaultModelVersion: String?,
    val defaultThinking: String?,
) {
    val isMainAgent: Boolean get() = id == "main" || kind == "default"
    val canCreate: Boolean get() = enabled && workspaceAvailable && defaultWorkspaceId != null
}
internal data class RemoteAgentCatalog(
    val defaultAgentId: String,
    val syncStatus: String,
    val items: List<RemoteAgentCatalogItem>,
)
internal enum class RemoteModelSource { SUBSCRIPTION, CUSTOM }

internal data class RemoteModelCatalogItem(
    val ref: String,
    val version: String,
    val source: RemoteModelSource,
    val displayName: String,
    val providerLabel: String?,
    val available: Boolean,
    val supportsImage: Boolean,
    val supportsToolCalling: Boolean,
    val thinkingOptions: List<String>,
    val defaultThinking: String?,
    val modelId: String? = null,
    val unavailableReason: String? = null,
) {
    // Presentation only. Defaults, selection and submission must still require available.
    val isSubscriptionLocked: Boolean get() = source == RemoteModelSource.SUBSCRIPTION &&
        !available && unavailableReason == "PERMISSION_DENIED"
    val isVisibleInPicker: Boolean get() = available || isSubscriptionLocked
    val key: String get() = "$ref@$version"
    val enabledThinkingOptions: List<String> get() = thinkingOptions.filter { it != "off" }
    val supportsThinkingToggle: Boolean get() = "off" in thinkingOptions && enabledThinkingOptions.isNotEmpty()

    fun effectiveThinkingLevel(selected: String?): String? =
        (selected ?: defaultThinking)?.takeIf { it in thinkingOptions } ?: thinkingOptions.firstOrNull()

    val preferredEnabledThinkingLevel: String?
        get() = defaultThinking?.takeIf { it != "off" && it in enabledThinkingOptions }
            ?: enabledThinkingOptions.firstOrNull()
}
internal data class RemoteInputCapabilities(
    val schemaVersions: Set<Int>,
    val capabilities: Set<String>,
    val createSupported: Boolean,
    val createAvailable: Boolean,
    val textInput: Boolean,
    val fileUpload: Boolean,
    val modelSelection: Boolean,
    val maxTextBytes: Int,
    val maxAttachments: Int,
    val models: List<RemoteModelCatalogItem>,
    val sendSupported: Boolean = false,
    val sendAvailable: Boolean = false,
    val maxFileBytes: Int? = null,
)
internal data class RemoteHomeMetadata(
    val agents: RemoteAgentCatalog?,
    val input: RemoteInputCapabilities?,
    val models: List<RemoteModelCatalogItem>,
)
internal data class RemoteUploadedInput(val assetId: String, val version: String, val image: Boolean)
internal data class RemotePreparationReceipt(
    val id: String,
    val status: String,
    val statusVersion: String,
    val inputDigest: String?,
    val reason: String?,
    val expiresAt: String,
    val serverTime: String? = null,
)
internal data class RemoteCommandResult(
    val id: String, val status: String, val statusVersion: String,
    val error: String?, val sessionId: String?, val runId: String? = null,
    val acceptedAt: String? = null, val updatedAt: String? = null,
    val executionTarget: RemoteExecutionTarget? = null,
    val inputVersionConflict: Boolean = false,
    val catalogConflict: Boolean = false,
)
internal data class RemoteExecutionTarget(
    val agentId: String?,
    val agentVersion: String?,
    val workspaceId: String?,
)

internal class RemotePayloadDecodingException(
    val diagnostic: String,
) : IllegalStateException("远程服务响应格式错误")

internal object RemoteCommandParser {
    private fun JSONObject.stringOrNull(name: String, path: String = name): String? {
        if (!has(name) || isNull(name)) return null
        val value = get(name)
        if (value !is String) throw RemotePayloadDecodingException("type_mismatch@$path")
        return value.takeIf(String::isNotBlank)
    }

    private fun JSONObject.requiredStringValue(name: String): String {
        if (!has(name)) throw RemotePayloadDecodingException("key_not_found@$name")
        return stringOrNull(name) ?: throw RemotePayloadDecodingException("value_not_found@$name")
    }

    fun executionTarget(
        agentId: String?, agentVersion: String?, workspaceId: String?,
    ): RemoteExecutionTarget = RemoteExecutionTarget(agentId, agentVersion, workspaceId)

    fun parse(data: JSONObject): RemoteCommandResult {
        val target = data.optJSONObject("executionTarget")
        return RemoteCommandResult(
            id = data.requiredStringValue("commandId"),
            status = data.requiredStringValue("status"),
            statusVersion = data.requiredStringValue("statusVersion"),
            error = data.optJSONObject("error")?.stringOrNull("message"),
            catalogConflict = data.optJSONObject("error")?.let {
                RemoteInputConflict.refreshCatalog(it.optInt("code"), it.optString("reason"))
            } == true,
            inputVersionConflict = data.optJSONObject("error")?.let {
                it.optInt("code") == RemoteInputConflict.CODE || it.optString("reason") == RemoteInputConflict.REASON
            } == true,
            sessionId = data.stringOrNull("sessionId"),
            runId = data.stringOrNull("runId"),
            acceptedAt = data.stringOrNull("acceptedAt"),
            updatedAt = data.stringOrNull("updatedAt"),
            executionTarget = target?.let {
                executionTarget(
                    agentId = it.stringOrNull("agentId", "executionTarget.agentId"),
                    agentVersion = it.stringOrNull("agentVersion", "executionTarget.agentVersion"),
                    workspaceId = it.stringOrNull("workspaceId", "executionTarget.workspaceId"),
                )
            },
        )
    }
}

internal object RemoteLogPath {
    private val identifierCollections = setOf("agents", "agent-settings-operations",
        "devices", "access-requests", "grants", "sessions", "commands",
        "messages", "tools", "approvals", "runs", "input-assets",
        "input-preparations", "artifacts", "artifact-uploads", "session-deletions", "session-deletion-requests",
    )
    private val staticDeviceRoutes = setOf("register")

    fun redacted(path: String): String {
        val segments = path.substringBefore('?').split('/').filter(String::isNotBlank)
        val result = mutableListOf<String>()
        var collection: String? = null
        segments.forEach { segment ->
            val pendingCollection = collection
            if (pendingCollection != null) {
                result += if (pendingCollection == "devices" && segment in staticDeviceRoutes) segment else ":id"
                collection = null
            } else {
                result += segment
                if (segment in identifierCollections) collection = segment
            }
        }
        return "/" + result.joinToString("/")
    }
}
// A gateway timeout with no API envelope is still an unconfirmed response to a command.
internal class RemoteTimeoutResponseException(status: Int, cause: Throwable) :
    IllegalStateException("远程服务响应格式错误（HTTP $status）", cause)

internal class RemoteApiException(
    val httpStatus: Int,
    val code: Int,
    message: String,
    val reasonDetail: String? = null,
    val retryAfterMs: Int? = null,
    val reason: String? = null,
    val retryable: Boolean? = null,
    val limitKind: String? = null,
) : Exception(message) {
    fun withRetryAfter(header: String?) = RemoteApiException(httpStatus, code, message.orEmpty(),
        reasonDetail, maxOf(retryAfterMs ?: 0, RemoteRetryAfter.millis(header) ?: 0), reason, retryable, limitKind)

    val isSyncTargetChanged: Boolean get() = httpStatus == 409 && code == 47039
    val isReadThrottled: Boolean get() = httpStatus == 429 || code == 47011 ||
        (httpStatus == 503 && (code == 47003 || code == -1))
}

internal object RemoteApiErrorPresentation {
    private const val SERVICE_NOT_READY = "服务尚未就绪，请稍后重试。"

    fun message(raw: String?, fallback: String): String {
        val value = raw?.trim().orEmpty()
        if (value.isEmpty()) return fallback
        val normalized = value.lowercase()
        return if (value.contains("服务数据身份") || value.contains("数据身份尚未就绪") ||
            normalized.contains("service data identity")) SERVICE_NOT_READY else value
    }
}

internal class RemoteStaleSnapshot : Exception()

internal object RemoteCachePolicy {
    fun mayShowAfter(error: Throwable): Boolean =
        error is RemoteStaleSnapshot || error is java.io.IOException || error is RemoteApiException &&
            (error.httpStatus == 408 || error.httpStatus == 429 || error.httpStatus >= 500 ||
                error.code == 47014)

    fun accessRevoked(error: Throwable): Boolean =
        error is RemoteApiException && (error.httpStatus == 403 || error.code == 47002)
}

internal object RemoteCommandSubmissionPolicy {
    private val terminal = setOf("applied", "expired", "rejected")
    private val serverStates = terminal + setOf("queued", "accepted", "received", "reconciling")

    fun needsReceipt(status: String, sessionId: String?, runId: String?): Boolean =
        status !in terminal || status == "applied" && (sessionId.isNullOrBlank() || runId.isNullOrBlank())

    // A preparation error can race a successful bind. Keep it pending until a definitive receipt.
    fun merge(previous: RemoteCommandResult, incoming: RemoteCommandResult): RemoteCommandResult? {
        if (incoming.status !in serverStates || previous.id != incoming.id ||
            previous.sessionId != null && incoming.sessionId != null && previous.sessionId != incoming.sessionId ||
            previous.runId != null && incoming.runId != null && previous.runId != incoming.runId) return null
        val order = RemoteSessionReadState.compare(incoming.statusVersion, previous.statusVersion) ?: return null
        val status = if (incoming.status == "rejected" && incoming.error == "PREPARATION_FAILED")
            "reconciling" else incoming.status
        if (order < 0 || previous.status in terminal && status != previous.status ||
            previous.status == "received" && status == "accepted") return null
        return incoming.copy(
            status = status,
            sessionId = incoming.sessionId ?: previous.sessionId,
            runId = incoming.runId ?: previous.runId,
            acceptedAt = previous.acceptedAt ?: incoming.acceptedAt,
            updatedAt = incoming.updatedAt ?: previous.updatedAt,
        )
    }

    /** A timeout, preparation race or missing row must never trigger another POST. */
    fun submitOnce(
        commandId: String, sessionId: String?, requireCurrent: () -> Unit, observe: (RemoteCommandResult?) -> Unit,
        submit: () -> RemoteCommandResult, lookup: (String) -> RemoteCommandResult, sleep: (Long) -> Unit = Thread::sleep,
    ): RemoteCommandResult {
        val original = RemoteCommandResult(commandId, "submitting", "0", null, sessionId)
        requireCurrent()
        val post = runCatching { checkNotNull(merge(original, submit())) { "命令回执身份不匹配" } }
        val failure = post.exceptionOrNull()
        if (failure != null && !shouldReconcile(failure)) throw failure
        var latest = post.getOrNull()
        observe(latest)
        if (latest != null && !shouldReconcile(latest)) return latest

        var minimumDelay = (failure as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0L
        for (delayMs in longArrayOf(250, 500, 750, 1_000, 1_500, 2_000)) {
            requireCurrent()
            if (minimumDelay > 6_000L) break
            sleep(maxOf(delayMs, minimumDelay))
            requireCurrent()
            minimumDelay = 0
            val queried = try {
                lookup(commandId)
            } catch (error: Exception) {
                if (!shouldReconcile(error)) break
                minimumDelay = (error as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0L
                continue
            }
            requireCurrent()
            val receipt = merge(latest ?: original, queried) ?: continue
            observe(receipt)
            latest = receipt
            if (!shouldReconcile(receipt) || receipt.status == "applied") return receipt
        }
        return latest ?: throw checkNotNull(failure)
    }

    fun shouldReconcile(error: Throwable): Boolean =
        error !is RemoteApiException || error.httpStatus >= 500 || error.httpStatus == 408 ||
            error.isReadThrottled || error.code == 47043 || isMissing(error)

    fun isMissing(error: Throwable): Boolean =
        error is RemoteApiException && error.httpStatus == 404 && error.code == 47016

    fun shouldReconcile(result: RemoteCommandResult): Boolean =
        (result.sessionId == null && result.status !in setOf("rejected", "expired")) ||
            result.status in setOf("rejected", "reconciling") && result.error == "PREPARATION_FAILED"
}

/** Minimal Android counterpart of iOS RemoteAuthService + RemoteDeviceService. */
internal class RemoteDevicesClient(context: Context) : AgentSettingsClient {
    override val settingsConversation = RemoteSettingsConversation(fetch = { device, agent, command, cursor ->
        val epoch = connectionEpoch
        val path = "/api/remote/v1/devices/${encode(device)}/agents/${encode(agent)}/conversation-changes" +
            "?commandId=${encode(command)}&limit=20" + (cursor?.let { "&cursor=${encode(it)}" } ?: "")
        val page = get(path, checkNotNull(accessToken), checkNotNull(deviceCredential))
        check(connectionEpoch == epoch && isReady) { "CONNECTION_NOT_READY" }
        page
    })
    private val catalogRequestGate = RemoteCatalogRequestGate()
    private val commandReads = RemoteCommandReadGate()
    private val settingsReads = agentSettingsReads()
    private val deviceReads = RemoteDeviceReads()
    private val environmentScope = AppConfiguration.capture()
    private val app = context.applicationContext
    private val sessionCache = RemoteSessionCache(app)
    internal val sessionReads = RemoteSessionReadTracker.create(app)
    // Publish support only after registration and sync-target verification have both succeeded.
    @Volatile internal var sessionReadScope: String? = null
        private set

    internal fun resumeSessionReads(epoch: Int, scope: String?, reconcile: Boolean) = synchronized(cacheLock) {
        if (scope != null && epoch == identityEpoch && scope == sessionReadScope && isReady)
            sessionReads.resumeSync(scope, reconcile)
    }

    internal fun receiveSessionRead(epoch: Int, scope: String?, frame: JSONObject) = synchronized(cacheLock) {
        if (scope != null && epoch == identityEpoch && scope == sessionReadScope && isReady) {
            RemoteSessionReads.receipt(frame)?.takeUnless { it.deviceId in restrictedCacheDevices }
                ?.let { sessionReads.receive(scope, it) }
        }
    }

    internal val backgroundActivity = RemoteBackgroundActivity()
    private fun observeSessionReads(scope: String, sessions: List<RemoteSessionSummary>, serverTime: String?,
                                    catalogVersion: Long? = null) {
        sessionReads.observe(scope, sessions, serverTime, backgroundActivity.locallyCreatedSessionIds(sessions), catalogVersion)
        backgroundActivity.observe(sessions)
        sessions.forEach(settingsConversation::observeRun)
    }

    fun markSessionDisplayed(session: RemoteSessionSummary) = synchronized(cacheLock) {
        cacheScope?.takeIf { session.deviceId !in restrictedCacheDevices }?.let {
            // Cached offline scopes have not negotiated yet. Known legacy servers stay local.
            sessionReads.markDisplayed(it, session, queueRead = activeOwner == null || sessionReadScope == it)
        }
    }
    private val cacheScopes = app.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
    private val identityStore = RemoteMobileIdentityStore(app)
    private val inputRecoveryStore = RemoteInputRecoveryStore(app)
    private val baseUrl: URL = environmentScope.apiBaseUrl.also {
        require(it.protocol == "https" && !it.host.isNullOrBlank() && it.userInfo == null &&
            it.query == null && it.ref == null && (it.path.isEmpty() || it.path == "/")) {
            "远程 API 地址必须是 HTTPS 服务根地址"
        }
    }

    @Volatile private var accessToken: String? = null
    @Volatile private var authenticationUser: LoginUser? = null
    @Volatile private var authenticationSession: AuthSession? = null
    private var deviceCredential: String? = null
    @Volatile var currentMobileDeviceShortLabel: String? = null
        private set
    private var activeOwner: String? = null
    private var cacheOwnerId: String? = null
    private var cacheScope: String? = null
    @Volatile private var deletionScope: String? = null
    val commandScope: String? get() = deletionScope
    override val settingsReadScope: String? get() = commandScope
    internal val activityTimingNamespace: String? get() = cacheScope
    private var syncTarget: RemoteSyncTarget? = null
    private val cacheLock = Any()
    private var cacheGeneration = 0
    private var catalogRefreshSerial = 0
    private var recentCatalogRefreshSerial = 0
    private val agentCatalogRequests = mutableMapOf<String, Any>()
    private val restrictedCacheDevices = mutableSetOf<String>()
    @Volatile private var identityEpoch = 0
    override val connectionEpoch: Int get() = identityEpoch
    private fun catalogCacheKey(scope: String, deviceId: String?, agentId: String?): String =
        listOf(scope, deviceId.orEmpty(), agentId.orEmpty()).joinToString("|") { "${it.length}:$it" }
    private val accessRequestIds = mutableMapOf<String, String>()
    private val connectionOperationIds = mutableMapOf<String, String>()
    var controlCapabilities: RemoteControlCapabilities? = null
        private set
    private val readRoute = RemoteReadRoute()
    val readRouteGeneration: Int get() = readRoute.generation
    private var projectionVersion: Int = 1
    private val clock = RemoteServerClock { android.os.SystemClock.elapsedRealtime() }
    private val connectionLock = Any()
    @Volatile private var connectionSerial = 0L
    private val protocolGate = RemoteProtocolGate()
    val hasServerClock: Boolean get() = clock.now() != null
    override val isReady: Boolean get() = AppConfiguration.capture() === environmentScope && accessToken != null && deviceCredential != null

    fun clearSession() = resetSession(null)

    private fun resetSession(reconnectingOwner: String?) {
        settingsConversation.clear()
        synchronized(cacheLock) {
            identityEpoch++
            deletionScope = null
            readRoute.reset()
            cacheGeneration++
            sessionReadScope = null
            backgroundActivity.forget()
            // A failed same-owner login must not detach the cached offline read tracker.
            if (reconnectingOwner == null || activeOwner != null || cacheOwnerId != reconnectingOwner) {
                cacheScope = null
                sessionReads.configure(null)
                restrictedCacheDevices.clear()
            }
        }
        accessToken = null
        authenticationUser = null
        authenticationSession = null
        deviceCredential = null
        currentMobileDeviceShortLabel = null
        syncTarget = null
        activeOwner = null
        accessRequestIds.clear()
        connectionOperationIds.clear()
        controlCapabilities = null
        clock.clear()
        protocolGate.clearForIdentityChange()
    }

    fun load(owner: LoginUser, session: AuthSession, automaticAccessSuppressedDeviceIds: Set<String> = emptySet()): RemoteDesktopSnapshot {
        val serial = connectionSerial
        synchronized(connectionLock) {
            if (serial == connectionSerial || !isReady || activeOwner != owner.ownerId) {
                connect(owner, session, mayRetrySyncTarget = true)
                connectionSerial++
            }
        }
        return devicesWithAutoAccess(automaticAccessSuppressedDeviceIds)
    }

    private fun connect(
        owner: LoginUser,
        session: AuthSession,
        mayRetrySyncTarget: Boolean,
    ) {
        require(if (owner.browserOrigin != null) session.identity.browserOrigin == owner.browserOrigin
            else session.sessionCookie.isNotBlank() && session.loginCookie.isNotBlank()) {
            "登录票据不可用，请重新登录"
        }
        if (activeOwner != owner.ownerId) resetSession(owner.ownerId)
        val expectedEpoch = connectionEpoch
        authenticationUser = owner
        authenticationSession = session
        val initialToken = authenticate(owner, session)
        if (connectionEpoch != expectedEpoch) throw java.util.concurrent.CancellationException("Connection changed")
        accessToken = initialToken
        val capability = request("GET", "/api/remote/v1/capabilities", null, initialToken, null, null,
            headers = RemoteSessionReads.headers)
        // A cached JWT may have been refreshed by the safe capabilities read.
        val token = checkNotNull(accessToken) { "登录状态已变化，请重新操作" }
        val versions = capability.optJSONArray("protocolVersions")
        val supportsV1 = (0 until (versions?.length() ?: 0)).any { versions?.optInt(it) == 1 }
        check(capability.optBoolean("enabled") && supportsV1) { "远程控制服务暂不可用" }
        val features = capability.optJSONObject("features")
        val projectionVersions = capability.optJSONArray("projectionVersions")
        val serverCapabilities = capability.optJSONArray("capabilities")
        val capabilityNames = (0 until (serverCapabilities?.length() ?: 0)).mapNotNull {
            serverCapabilities?.optString(it)?.takeIf(String::isNotBlank)
        }.toSet()
        val discoveredSyncTarget = RemoteSyncTargetPolicy.discover(
            capabilityNames,
            capability.optJSONObject("syncTarget"),
        )
        val negotiatedProjection = RemoteProjectionPolicy.negotiate(
            (0 until (projectionVersions?.length() ?: 0)).map { projectionVersions?.optInt(it) ?: 0 },
            capabilityNames,
        )
        protocolGate.capabilityResult(negotiatedProjection != null)
        if (negotiatedProjection != projectionVersion) readRoute.reset()
        projectionVersion = checkNotNull(negotiatedProjection) {
            "远控环境版本未就绪，请更新服务端和桌面端后重试"
        }
        val connectionPolicy = capability.optJSONObject("deviceConnectionPolicy")?.let { policy ->
            RemoteDeviceConnectionPolicy(
                policy.optInt("version"), policy.optBoolean("enabled"),
                policy.optBoolean("clusterReady"), policy.optInt("maxOnlineDesktops"),
            )
        }
        val mobileConnectionPolicy = capability.optJSONObject("mobileConnectionPolicy")?.let { policy ->
            RemoteMobileConnectionPolicy(
                limit = policy.optInt("limit"),
                availability = policy.optString("availability"),
                managementAvailable = policy.optBoolean("managementAvailable"),
            )
        }
        val sessionDeletion = capability.optJSONObject("sessionDeletion")?.let { deletion ->
            RemoteSessionDeletionAvailability(
                available = deletion.optBoolean("available"),
                reason = deletion.nullableString("reason"),
            )
        }
        controlCapabilities = RemoteControlCapabilities(
            features?.optBoolean("sessionControl") == true && features.optBoolean("textInput"),
            capability.optJSONObject("limits")?.optInt("maxTextBytes")?.takeIf { it > 0 } ?: 0,
            projectionVersion,
            capabilityNames,
            features?.optBoolean("fileUpload") == true,
            features?.optBoolean("modelSelection") == true,
            RemoteReplyContentLimits.fromServer(
                capability.optJSONObject("limits")?.optInt("maxReplyContentBytes")?.takeIf { it >= 0 },
                capability.optJSONObject("limits")?.optInt("replyContentChunkBytes")?.takeIf { it >= 0 },
            ),
            features?.optBoolean("sessionControl") == true,
            features?.optBoolean("remoteApproval") == true,
            features?.optBoolean("artifactDownload") == true,
            remoteReconcileIntervalSeconds(capability.optJSONObject("limits")?.optInt("reconcileIntervalSeconds")),
            connectionPolicy,
            mobileConnectionPolicy,
            sessionDeletion,
        )
        Log.i("LobsterRemote", "Capabilities negotiated projection=$projectionVersion questions=${"question_response_v1" in capabilityNames} connection_v2=${connectionPolicy?.available == true}")
        updateServerClock(capability.nullableString("serverTime"))

        if (connectionEpoch != expectedEpoch) throw java.util.concurrent.CancellationException("Connection changed")
        val identity = identityStore.getOrCreate(owner.ownerId)
        val registrationPath = if ("device_connection_management_v2" in capabilityNames &&
            connectionPolicy?.available == true) "/api/remote/v2/devices/register"
        else "/api/remote/v1/devices/register"
        val registrationBody = JSONObject().apply {
            put("installationId", identity.installationId)
            put("deviceKey", identity.deviceKey)
            put("kind", "mobile")
            put("name", Build.MODEL.take(100))
            put("platform", "android")
            put("appVersion", BuildConfig.VERSION_NAME)
            put("protocolVersion", 1)
        }
        val registration = RemoteRegistration.coalesce(listOf(baseUrl.host, registrationPath, owner.ownerId,
            identity.installationId, discoveredSyncTarget, LoginGateway.sessionGeneration(), projectionVersion)) {
            if (connectionEpoch != expectedEpoch) throw java.util.concurrent.CancellationException("Connection changed")
            post(registrationPath, registrationBody, token = token)
        }
        val registeredSyncTarget = try {
            RemoteSyncTargetPolicy.verify(discoveredSyncTarget, registration.optJSONObject("syncTarget"))
        } catch (error: IllegalStateException) {
            if (mayRetrySyncTarget) {
                Log.w("LobsterRemote", "Synchronization target mismatch; rediscovering once")
                return connect(owner, session, mayRetrySyncTarget = false)
            }
            throw error
        }
        val mobileId = registration.requiredString("deviceId")
        val credential = "$mobileId.${identity.deviceKey}"
        val userId = registration.requiredString("userId")
        val scopeKey = registration.requiredString("scopeKey")
        val negotiatedCacheScope = RemoteCacheNamespace.compose(
            host = baseUrl.host,
            userId = userId,
            scopeKey = scopeKey,
            mobileDeviceId = mobileId,
            projectionVersion = projectionVersion,
            syncTarget = registeredSyncTarget,
        )
        if (connectionEpoch != expectedEpoch) throw java.util.concurrent.CancellationException("Connection changed")
        RemoteCacheMigrationPolicy.staleScope(
            cacheScopes.getString("${baseUrl.host}|${owner.ownerId}", null), negotiatedCacheScope)
            ?.let { oldScope ->
                sessionReads.forget(oldScope)
                runCatching { sessionCache.deleteScope(oldScope) }
                    .onFailure { Log.w("LobsterRemote", "Previous projection cache cleanup failed") }
            }
        val sendRead: RemoteReadPost? = if (RemoteSessionReads.CAPABILITY in capabilityNames) { path, body ->
            request("POST", path, body, checkNotNull(accessToken), credential, null, requireReadConnection = {
                synchronized(cacheLock) {
                    if (connectionEpoch != expectedEpoch || cacheScope != negotiatedCacheScope ||
                        credential != deviceCredential || sessionReadScope != negotiatedCacheScope)
                        throw java.util.concurrent.CancellationException("Session read connection changed")
                }
            })
        } else null
        synchronized(cacheLock) {
            if (connectionEpoch != expectedEpoch) throw java.util.concurrent.CancellationException("Connection changed")
            if (cacheScope != negotiatedCacheScope) backgroundActivity.forget()
            cacheScope = negotiatedCacheScope
            // Projection upgrades do not change the issuer of an outstanding deletion.
            deletionScope = sha256(JSONArray(listOf(baseUrl.host, userId, scopeKey, mobileId,
                registeredSyncTarget.version, registeredSyncTarget.dataSpaceId, registeredSyncTarget.dataGeneration))
                .toString().toByteArray())
            cacheOwnerId = owner.ownerId
            accessToken = token
            syncTarget = registeredSyncTarget
            activeOwner = owner.ownerId
            deviceCredential = credential
            sessionReads.configure(negotiatedCacheScope, sendRead)
            sessionReadScope = negotiatedCacheScope.takeIf { sendRead != null }
        }
        cacheScopes.edit().putString("${baseUrl.host}|${owner.ownerId}", negotiatedCacheScope).commit()
        // Match the server's App Connections label for this mobile registration.
        currentMobileDeviceShortLabel = userId.toLongOrNull()?.let { numericId ->
            val input = JSONArray(listOf(numericId, scopeKey, mobileId)).toString().replace("\\/", "/")
            sha256(input.toByteArray(Charsets.UTF_8)).take(6).uppercase()
        }
    }

    fun devicesWithAutoAccess(automaticAccessSuppressedDeviceIds: Set<String> = emptySet()): RemoteDesktopSnapshot {
        val first = devices()
        val serverSupportsAutoAccess = "same_account_access" in controlCapabilities?.capabilities.orEmpty()
        var approved = false
        if (serverSupportsAutoAccess) {
            first.items.filter { !it.grantActive && it.remoteEnabled && it.supportsSameAccountAccess &&
                it.id !in automaticAccessSuppressedDeviceIds }
                .forEach { device ->
                    runCatching { submitAccess(device.id) }
                        .onSuccess { if (it.status == "approved") approved = true }
                }
        }
        return if (approved) devices() else first
    }

    fun submitAccess(deviceId: String): RemoteAccessRequest {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encodedId = java.net.URLEncoder.encode(deviceId, "UTF-8").replace("+", "%20")
        val requestId = accessRequestIds.getOrPut(deviceId) { UUID.randomUUID().toString().lowercase() }
        val data = post("/api/remote/v1/devices/$encodedId/access-requests", JSONObject().apply {
            put("requestId", requestId)
            put("permissions", org.json.JSONArray().put("sessions:read").put("sessions:control"))
        }, token, credential)
        return RemoteAccessRequest(data.requiredString("requestId"), data.requiredString("status"))
    }

    fun accessStatus(requestId: String): RemoteAccessRequest {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encodedId = java.net.URLEncoder.encode(requestId, "UTF-8").replace("+", "%20")
        val data = get("/api/remote/v1/access-requests/$encodedId", token, credential)
        return RemoteAccessRequest(data.requiredString("requestId"), data.requiredString("status"))
    }

    fun revokeGrant(grantId: String) {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encodedId = java.net.URLEncoder.encode(grantId, "UTF-8").replace("+", "%20")
        post("/api/remote/v1/grants/$encodedId/revoke", JSONObject(), token, credential)
    }

    fun retireDevice(deviceId: String) {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encodedId = java.net.URLEncoder.encode(deviceId, "UTF-8").replace("+", "%20")
        post("/api/remote/v1/devices/$encodedId/retire", JSONObject(), token, credential)
    }

    fun deviceConnections(): RemoteDeviceConnectionSnapshot {
        val data = get(
            "/api/remote/v2/device-connections",
            checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" },
            checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" },
        )
        val quota = data.optJSONObject("quota") ?: error("连接列表响应缺少 quota")
        val array = data.optJSONArray("connections") ?: error("连接列表响应缺少 connections")
        return RemoteDeviceConnectionSnapshot(
            observedAt = data.requiredString("observedAt"),
            presenceAvailable = data.optBoolean("presenceAvailable"),
            onlineSlotsUsed = quota.optInt("onlineSlotsUsed").takeIf {
                quota.has("onlineSlotsUsed") && !quota.isNull("onlineSlotsUsed")
            },
            maxOnlineDesktops = quota.optInt("maxOnlineDesktops"),
            connections = (0 until array.length()).map { parseConnection(array.getJSONObject(it)) },
        ).also { snapshot ->
            Log.d("LobsterRemote", "Connection snapshot loaded count=${snapshot.connections.size} presence=${snapshot.presenceAvailable} slots=${snapshot.onlineSlotsUsed ?: -1}")
        }
    }

    fun removeConnection(deviceId: String, expectedVersion: String): String? {
        val operationKey = "$deviceId|$expectedVersion"
        val requestId = connectionOperationIds.getOrPut(operationKey) {
            UUID.randomUUID().toString().lowercase()
        }
        Log.i("LobsterRemote", "Connection removal requested")
        val data = post(
            "/api/remote/v2/devices/${encode(deviceId)}/connection/remove",
            JSONObject().put("requestId", requestId)
                .put("expectedConnectionVersion", expectedVersion),
            checkNotNull(accessToken), checkNotNull(deviceCredential),
        )
        Log.i("LobsterRemote", "Connection removal accepted release=${data.nullableString("releaseState") ?: "unknown"}")
        check(data.optString("requestId") == requestId && data.optString("deviceId") == deviceId) {
            "连接操作回执异常，请刷新后重试。"
        }
        if (data.nullableString("releaseState") == "released") connectionOperationIds.remove(operationKey)
        return data.nullableString("connectionVersion")?.takeIf {
            data.optString("connectionState") == "removed" && data.optString("releaseState") == "released"
        }
    }

    fun mobileConnections(): RemoteMobileConnectionSnapshot {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val items = mutableListOf<RemoteMobileConnection>()
        val seenCursors = mutableSetOf<String>()
        var cursor: String? = null
        var firstPage: JSONObject? = null
        repeat(10) {
            val query = buildString {
                append("?limit=50")
                cursor?.let { append("&cursor=").append(encode(it)) }
            }
            val page = get("/api/remote/v1/mobile-connections$query", token, credential)
            if (firstPage == null) firstPage = page
            val array = page.optJSONArray("items") ?: error("App 连接列表响应缺少 items")
            for (index in 0 until array.length()) items += parseMobileConnection(array.getJSONObject(index))
            check(items.size <= 500) { "App 连接列表数据过多" }
            val next = page.nullableString("nextCursor")
            if (next.isNullOrBlank()) {
                val root = checkNotNull(firstPage)
                return RemoteMobileConnectionSnapshot(
                    limit = root.optInt("limit"),
                    used = root.optInt("used").takeIf { root.has("used") && !root.isNull("used") },
                    presenceAvailable = root.optBoolean("presenceAvailable"),
                    managementAvailable = root.optBoolean("managementAvailable"),
                    currentDevice = parseMobileConnection(
                        root.optJSONObject("currentDevice") ?: error("App 连接列表响应缺少 currentDevice")
                    ),
                    items = items,
                )
            }
            check(seenCursors.add(next)) { "App 连接列表分页游标重复" }
            cursor = next
        }
        error("App 连接列表分页过多，请稍后重试")
    }

    fun disconnectMobileConnection(connection: RemoteMobileConnection) {
        val expectedToken = connection.connectionToken
            ?: error("App 连接状态已变化，请刷新后重试")
        post(
            "/api/remote/v1/mobile-connections/${encode(connection.deviceId)}/disconnect",
            JSONObject().put("requestId", UUID.randomUUID().toString().lowercase())
                .put("expectedConnectionToken", expectedToken),
            checkNotNull(accessToken), checkNotNull(deviceCredential),
        )
    }

    private fun parseConnection(item: JSONObject) = RemoteDeviceConnection(
        deviceId = item.requiredString("deviceId"),
        connectionState = item.requiredString("connectionState"),
        connectionVersion = item.requiredString("connectionVersion"),
        admissionState = item.requiredString("admissionState"),
        slotOccupied = item.optBoolean("slotOccupied"),
        releaseState = item.nullableString("releaseState"),
        canRemove = item.optBoolean("canRemove"),
        resumeRequiresUpgrade = item.optBoolean("resumeRequiresUpgrade"),
    )

    private fun parseMobileConnection(item: JSONObject) = RemoteMobileConnection(
        deviceId = item.requiredString("deviceId"),
        displayName = item.requiredString("displayName"),
        platform = item.requiredString("platform"),
        shortLabel = item.requiredString("shortLabel"),
        state = item.requiredString("state"),
        connectionToken = item.nullableString("connectionToken"),
        occupiesSlot = item.optBoolean("occupiesSlot"),
        canDisconnect = item.optBoolean("canDisconnect"),
        registeredName = item.nullableString("registeredName"),
    )

    val historyReadable: Boolean get() = isReady && "automation_history_read_v1" in controlCapabilities?.capabilities.orEmpty()

    val supportsRunQuestions: Boolean get() = historyReadable && controlCapabilities?.canSendText == true &&
        "automation_follow_up_v1" in controlCapabilities?.capabilities.orEmpty()

    fun askAboutRun(device: RemoteDesktop, item: AutomationHistoryEntry, draft: RunQuestionDraft): RunConversation {
        val epoch = connectionEpoch
        val expectedScope = cacheScope
        check(supportsRunQuestions && device.availableForHomeTask && syncTarget != null && expectedScope != null)
        val data = post("/api/remote/v1/automation-history/follow-up", item.request(device.id, draft),
            checkNotNull(accessToken), checkNotNull(deviceCredential))
        check(connectionEpoch == epoch && expectedScope == cacheScope && historyReadable)
        return RunConversation(data.getString("sessionId"), data.getBoolean("submitted"))
    }

    fun automationHistory(device: String, kind: AutomationKind, cursor: String?): AutomationHistoryPage {
        val epoch = connectionEpoch
        val expectedScope = cacheScope
        check(historyReadable && syncTarget != null)
        val path = "/api/remote/v1/automation-history?actions=1&deviceId=${encode(device)}&kind=${kind.wire}" +
            (cursor?.let { "&cursor=${encode(it)}" } ?: "")
        val page = get(path, checkNotNull(accessToken), checkNotNull(deviceCredential))
        check(connectionEpoch == epoch && expectedScope == cacheScope && historyReadable)
        return AutomationHistoryPage.decode(page, kind)
    }

    fun sessions(deviceId: String? = null, agentId: String? = null, cursor: String? = null): RemoteSessionPage =
        fetchSessionCatalog(deviceId, agentId, cursor, limit = 50, recent = false)

    fun recentSessions(deviceId: String): RemoteSessionPage =
        fetchSessionCatalog(deviceId, agentId = null, cursor = null, limit = RemoteRecentSessionPolicy.LIMIT, recent = true)

    private fun fetchSessionCatalog(
        deviceId: String?, agentId: String?, cursor: String?, limit: Int, recent: Boolean,
    ): RemoteSessionPage {
        val expectedScope = cacheScope
        val expectedEpoch = connectionEpoch
        val expectedGeneration = synchronized(cacheLock) { cacheGeneration }
        val refreshSerial = synchronized(cacheLock) {
            when {
                cursor != null -> -1
                recent -> ++recentCatalogRefreshSerial
                else -> ++catalogRefreshSerial
            }
        }
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val includeReadState = expectedScope != null && expectedScope == sessionReadScope
        val catalogVersion = if (includeReadState) sessionReads.reconciliationVersion else null
        val query = buildList {
            add("limit=${limit.coerceIn(1, 100)}")
            if (includeReadState) add("readState=1")
            if (historyNegotiated) add("historyCoverage=1")
            if (deviceId != null) add("deviceId=${encode(deviceId)}")
            if (deviceId != null && agentId != null) add("agentId=${encode(agentId)}")
            if (cursor != null) add("cursor=${encode(cursor)}")
        }.joinToString("&")
        val data = catalogRequestGate.execute(scope = expectedScope to expectedEpoch, requireCurrent = {
            environmentScope.requireCurrent()
            if (expectedEpoch != connectionEpoch || expectedScope != cacheScope || credential != deviceCredential)
                throw java.util.concurrent.CancellationException("Catalog connection changed")
        }) {
            Log.d("LobsterRemote", "Catalog GET recent=$recent agent=${agentId ?: "all"} page=${cursor != null}")
            get("/api/remote/v1/sessions?$query", accessToken ?: token, credential)
        }
        val array = data.optJSONArray("items") ?: error("会话列表响应缺少 items")
        val sanitized = JSONArray()
        // Read usage once for this page, rather than one SQLite query per row.
        val usage = runCatching { expectedScope?.let { sessionCache.catalogUsage(it, array) } }.getOrNull().orEmpty()
        val items = RemoteCatalogRows.decode(array, deviceId, agentId, sanitized) {
            parseSession(it, includeReadState, usage[it.optString("sessionId")])
        }
        val damaged = items.size != array.length()
        if (damaged) {
            Log.w("LobsterRemote", "Catalog isolated invalid rows count=${array.length() - items.size}")
            data.put("items", sanitized)
        }
        val nextCursor = data.nullableString("nextCursor")
        if (cursor == null) {
            synchronized(cacheLock) {
                val currentSerial = if (recent) recentCatalogRefreshSerial else catalogRefreshSerial
                if (expectedScope != null && expectedScope == cacheScope &&
                    expectedGeneration == cacheGeneration && refreshSerial == currentSerial) {
                    // Separate keys and serials keep the five-item drawer response out of history pagination.
                    val key = catalogCacheKey(expectedScope, deviceId, agentId) + if (recent) "|recent" else ""
                    val previousItems = runCatching {
                        sessionCache.catalog(key)?.optJSONArray("items")?.let { prev ->
                            RemoteCatalogRows.decode(prev, deviceId, agentId) {
                                parseSession(it, includeReadState = false, cachedUsage = null)
                            }
                        }
                    }.getOrNull().orEmpty()
                    val currentIds = items.mapTo(mutableSetOf()) { it.id }
                    val oldestCurrentInstant = items.mapNotNull { RemoteSessionReadState.instant(it.updatedAt) }.minOrNull()
                    val missing = mutableSetOf<String>()
                    for (prev in previousItems) {
                        if (damaged || prev.id in currentIds) continue
                        val prevInstant = RemoteSessionReadState.instant(prev.updatedAt)
                        val removedFromWindow = nextCursor == null ||
                            (oldestCurrentInstant != null && prevInstant != null && prevInstant.isAfter(oldestCurrentInstant))
                        if (removedFromWindow) missing += prev.id
                    }
                    runCatching { sessionCache.deleteSessions(expectedScope, missing) }.onFailure {
                        Log.w("LobsterRenderer", "Session cache cleanup failed type=${it.javaClass.simpleName}")
                    }
                    runCatching { sessionCache.saveCatalog(key, data) }.onFailure {
                        Log.w("LobsterRenderer", "Session catalog cache write failed recent=$recent type=${it.javaClass.simpleName}")
                    }
                }
            }
        }
        synchronized(cacheLock) {
            if (expectedScope != null && expectedScope == cacheScope && expectedGeneration == cacheGeneration) {
                runCatching { sessionCache.saveSearchItems(expectedScope, data) }.onFailure {
                    Log.w("LobsterRenderer", "Local search index write failed type=${it.javaClass.simpleName}")
                }
                observeSessionReads(expectedScope, items.filter { it.deviceId !in restrictedCacheDevices },
                    data.nullableString("serverTime"), catalogVersion)
            }
        }
        return RemoteSessionPage(items, nextCursor)
    }

    fun localTaskSearchSession(ownerId: String, sessionId: String): RemoteSessionSummary? = synchronized(cacheLock) {
        check(cacheOwnerId == ownerId)
        val scope = cacheScope ?: return@synchronized null
        sessionCache.searchSummary(scope, sessionId)
            ?.let { runCatching { parseSearchSummary(it) }.getOrNull() }
            ?.takeIf { it.id == sessionId && it.deviceId !in restrictedCacheDevices }
    }

    fun localTaskSearch(ownerId: String, query: String): List<RemoteSessionSummary> = synchronized(cacheLock) {
        check(cacheOwnerId == ownerId) { "本地任务暂不可用，请稍后重试" }
        val scope = cacheScope ?: return@synchronized emptyList()
        val items = sessionCache.searchSummaries(scope).mapNotNull { runCatching { parseSearchSummary(it) }.getOrNull() }
            .filter { it.deviceId !in restrictedCacheDevices }
        RemoteTaskSearchPolicy.select(items, query)
    }

    fun hasLocalSearchScope(ownerId: String): Boolean = hasDrawerOwner(ownerId) ||
        cacheScopes.contains("${baseUrl.host}|$ownerId")

    fun hasDrawerOwner(ownerId: String): Boolean = synchronized(cacheLock) {
        cacheOwnerId == ownerId && cacheScope != null
    }

    fun cachedDrawerPage(ownerId: String, deviceId: String, agentId: String): RemoteSessionPage? = synchronized(cacheLock) {
        if (cacheOwnerId != ownerId || deviceId in restrictedCacheDevices) return@synchronized null
        cachedSessions(deviceId, agentId)
    }

    /** Device-scoped history identities, including tasks beyond the recent five. */
    fun cachedDrawerSessions(ownerId: String, deviceId: String): List<RemoteSessionSummary> = synchronized(cacheLock) {
        if (cacheOwnerId != ownerId || deviceId in restrictedCacheDevices) return@synchronized emptyList()
        val scope = cacheScope ?: return@synchronized emptyList()
        sessionCache.searchSummaries(scope, deviceId)
            .mapNotNull { runCatching { parseSearchSummary(it) }.getOrNull() }
            .filter { it.deviceId == deviceId }
    }

    override fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog? = synchronized(cacheLock) {
        if (deviceId in restrictedCacheDevices) return@synchronized null
        val scope = cacheScope ?: return@synchronized null
        runCatching { sessionCache.catalog(catalogCacheKey(scope, deviceId, null) + "|agents")
            ?.let(::parseAgents)?.copy(syncStatus = "cached") }.getOrNull()
    }

    fun cachedSessions(deviceId: String? = null, agentId: String? = null): RemoteSessionPage? = cacheScope?.let { scope ->
        cachedSessions(scope, deviceId, agentId)
    }

    fun cachedRecentSessions(deviceId: String): RemoteSessionPage? = cacheScope?.let { scope ->
        cachedSessions(scope, deviceId, null, recent = true) ?: cachedSessions(scope, deviceId, null)
    }

    fun persistedRecentSessions(ownerId: String, deviceId: String): RemoteSessionPage? {
        val scope = cacheScopes.getString("${baseUrl.host}|$ownerId", null) ?: return null
        return cachedSessions(scope, deviceId, null, recent = true) ?: persistedSessions(ownerId, deviceId, null)
    }

    fun persistedSessions(ownerId: String, deviceId: String? = null, agentId: String? = null): RemoteSessionPage? {
        val scope = cacheScopes.getString("${baseUrl.host}|$ownerId", null) ?: return null
        return cachedSessions(scope, deviceId, agentId) ?: deviceId?.let { expectedDeviceId ->
            cachedSessions(scope, null, null)?.let { page ->
                page.copy(items = page.items.filter { session ->
                    session.deviceId == expectedDeviceId && (agentId == null || session.agentId == agentId)
                }, nextCursor = null)
            }
        }
    }

    private fun cachedSessions(scope: String, deviceId: String?, agentId: String?, recent: Boolean = false): RemoteSessionPage? =
        runCatching { sessionCache.catalog(catalogCacheKey(scope, deviceId, agentId) + if (recent) "|recent" else "")?.let { data ->
            val array = data.optJSONArray("items") ?: return@let null
            val usage = runCatching { sessionCache.catalogUsage(scope, array) }.getOrNull().orEmpty()
            RemoteSessionPage(RemoteCatalogRows.decode(array, deviceId, agentId) {
                parseSession(it, includeReadState = false, cachedUsage = usage[it.optString("sessionId")])
            }, data.nullableString("nextCursor"))
        } }.getOrNull()

    override fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject {
        val epoch = connectionEpoch
        val owner = activeOwner
        val scope = settingsReadScope
        val credential = checkNotNull(deviceCredential) { "CONNECTION_NOT_READY" }
        val target = checkNotNull(syncTarget?.takeIf { it.isValid }) { "CONNECTION_NOT_READY" }
        val token = checkNotNull(accessToken) { "CONNECTION_NOT_READY" }
        fun requireCurrent() {
            synchronized(cacheLock) {
                check(isReady && epoch == connectionEpoch && owner == activeOwner &&
                    scope == settingsReadScope && credential == deviceCredential && target == syncTarget) { "CONNECTION_NOT_READY" }
            }
        }
        fun read(path: String) = request("GET", path, null, token, credential, null,
            pinnedTarget = target, requireReadConnection = ::requireCurrent)
        val path = "/api/remote/v1/devices/${encode(deviceId)}/agents/${encode(agentId)}/settings-capabilities"
        requireCurrent()
        try {
            return settingsReads.read(epoch, "$scope|$path") {
                readAgentSettingsCapabilities(target, ::requireCurrent,
                    server = { read("/api/remote/v1/capabilities") }, settings = { read(path) })
            }
        } finally { requireCurrent() }
    }
    override fun agentSettingsModels(deviceId: String): List<RemoteModelCatalogItem> = parseModels(
        get("/api/remote/v1/devices/${encode(deviceId)}/models", checkNotNull(accessToken), checkNotNull(deviceCredential)),
    )

    override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject = post(
        "/api/remote/v1/devices/${encode(deviceId)}/agents/${encode(agentId)}/settings-operations", request,
        checkNotNull(accessToken), checkNotNull(deviceCredential))
    override fun agentSettingsOperation(id: String): JSONObject = get("/api/remote/v1/agent-settings-operations/${encode(id)}",
        checkNotNull(accessToken), checkNotNull(deviceCredential))

    fun deletionInbox(onTerminal: (RemoteSessionDeletionOperation) -> Unit): RemoteDeletionInbox? {
        val scope = deletionScope ?: return null
        val epoch = connectionEpoch
        val credential = deviceCredential ?: return null
        if (controlCapabilities?.capabilities?.contains("session_delete_v1") != true) return null
        val preferences = app.getSharedPreferences("remote_deletions_$scope", Context.MODE_PRIVATE)
        fun checkIdentity() {
            if (!isReady || epoch != connectionEpoch || scope != deletionScope || credential != deviceCredential)
                throw java.util.concurrent.CancellationException("Connection changed")
        }
        return RemoteDeletionInbox(
            epoch, ::serverNow, ::checkIdentity,
            load = { preferences.all.values.filterIsInstance<String>() },
            save = { id, record ->
                checkIdentity()
                check(preferences.edit().putString(id, record).commit()) { "删除请求保存失败，请稍后重试。" }
            },
            exchange = { path, body ->
                checkIdentity()
                val result = request(if (body == null) "GET" else "POST", "/api/remote/v1/$path", body,
                    checkNotNull(accessToken), credential, null, requireReadConnection = ::checkIdentity)
                checkIdentity()
                result
            },
            onTerminal = onTerminal,
        )
    }

    fun openCachedScope(ownerId: String) = synchronized(cacheLock) {
        if (activeOwner == null) {
            cacheScope = cacheScopes.getString("${baseUrl.host}|$ownerId", null)
            cacheOwnerId = ownerId
            sessionReads.configure(cacheScope)
        }
    }

    /** Re-reads authoritative device connection state without re-registering the phone. */
    fun devices(): RemoteDesktopSnapshot {
        val serial = deviceReads.begin()
        val expectedEpoch = connectionEpoch
        val expectedScope = cacheScope
        val result = fetchPages(
            checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" },
            checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" },
        )
        synchronized(cacheLock) {
            // A previous account's delayed device list must not delete the current read queue.
            if (expectedEpoch != connectionEpoch || expectedScope != cacheScope)
                throw java.util.concurrent.CancellationException("Device connection changed")
            val latest = deviceReads.finish(expectedEpoch, serial, result)
            latest.items.filter { it.hasReadAccess }.forEach { restrictedCacheDevices.remove(it.id) }
            cacheScope?.let { scope ->
                latest.items.filterNot { it.hasReadAccess }.forEach {
                    backgroundActivity.forget(deviceId = it.id)
                    sessionReads.forget(scope, deviceId = it.id)
                }
            }
            return latest
        }
    }

    private val historyNegotiated get() = projectionVersion >= 4 &&
        "history_coverage_v1" in controlCapabilities?.capabilities.orEmpty()
    private val historyAnchor get() = if (historyNegotiated) "&historyAnchor=1" else ""

    fun snapshot(sessionId: String, expectedDeviceId: String? = null): RemoteMessagePage {
        val expectedScope = cacheScope
        val storageEpoch = RemoteConversationMaintenance.epoch
        val expectedGeneration = synchronized(cacheLock) { cacheGeneration }
        val data = sessionGet(sessionId, "snapshot?messageLimit=50$historyAnchor")
        val seq = data.requiredString("snapshotSeq")
        check(RemoteSessionReadState.decimal(seq) != null) { "会话读取序号无效" }
        val messages = parseMessagePage(data.optJSONObject("messages") ?: error("会话快照缺少 messages"))
        val page = messages.copy(
            session = data.optJSONObject("session")?.let(::parseSession),
            tools = parseTools(data.optJSONArray("tools")),
            toolsNextCursor = data.nullableString("toolsNextCursor"),
            serverTime = data.nullableString("serverTime"),
            approvals = parseApprovals(data.optJSONArray("pendingApprovals") ?: data.optJSONArray("approvals")),
            approvalsNextCursor = data.nullableString("approvalsNextCursor"),
            snapshotSeq = seq,
            historySeq = seq,
            questions = parseQuestions(data.optJSONArray("pendingQuestions")),
            questionsNextCursor = data.nullableString("questionsNextCursor"),
        )
        check(page.session?.id == sessionId &&
            (expectedDeviceId == null || page.session.deviceId == expectedDeviceId)) {
            "会话快照身份不匹配"
        }
        val deviceId = page.session?.deviceId
        val persisted = synchronized(cacheLock) {
            expectedScope != null && expectedScope == cacheScope &&
                expectedGeneration == cacheGeneration && deviceId != null &&
                deviceId !in restrictedCacheDevices && run {
                    // The offline head is never sufficient to resume. Keep signed history cursors encrypted.
                    data.optJSONObject("messages")?.remove("beforeCursor")
                    commitHead(expectedScope, sessionId, deviceId, seq, data, storageEpoch)
                }
        }
        synchronized(cacheLock) {
            if (expectedScope != null && expectedScope == cacheScope && expectedGeneration == cacheGeneration &&
                deviceId !in restrictedCacheDevices) {
                observeSessionReads(expectedScope, listOfNotNull(page.session), page.serverTime)
                page.session?.let { backgroundActivity.observeProjectedCommands(it, page.items) }
                if (persisted) backgroundActivity.recordProgress(sessionId, seq)
            }
        }
        return page.copy(snapshotSeq = seq.takeIf { persisted })
    }

    // A rejected transaction (older head or invalidated storage epoch) cannot update
    // observers or the UI. A storage failure still permits a server-verified online view.
    private fun commitHead(scope: String, sessionId: String, deviceId: String, seq: String,
                           body: JSONObject, epoch: Long): Boolean {
        val committed = runCatching {
            sessionCache.saveSnapshot(scope, sessionId, deviceId, seq, body, epoch)
        }.getOrNull()
        if (committed == false) throw RemoteStaleSnapshot()
        return committed == true
    }

    fun readView(sessionId: String, expectedDeviceId: String, beforeCursor: String? = null,
                 toolsCursor: String? = null, approvalsCursor: String? = null,
                 questionsCursor: String? = null, expectedReadGeneration: Int? = null): RemoteReadViewResult {
        val route = readRoute.generation
        val epoch = identityEpoch
        val paged = listOf(beforeCursor, toolsCursor, approvalsCursor, questionsCursor).any { it != null }
        if (readRoute.requiresBaseline(paged, expectedReadGeneration)) throw RemoteReadBaselineRequired()
        val supportsPartial = (controlCapabilities?.projectionVersion ?: 0) >= 5 &&
            "partial_read_view_v1" in controlCapabilities?.capabilities.orEmpty() && !readRoute.unavailable
        val result = if (supportsPartial) {
            try {
                partialReadView(sessionId, expectedDeviceId, beforeCursor, toolsCursor, approvalsCursor, questionsCursor)
            } catch (error: RemoteApiException) {
                check(identityEpoch == epoch) { "会话身份已更新" }
                if (!readRoute.reject(error.httpStatus, error.code, route)) throw error
                Log.i("LobsterRemote", "Read endpoint fallback code=47017 paged=$paged")
                if (paged) throw RemoteReadBaselineRequired()
                val fallbackRoute = readRoute.generation
                return legacyReadView(sessionId, expectedDeviceId).also {
                    check(identityEpoch == epoch) { "会话身份已更新" }
                    if (readRoute.generation != fallbackRoute) throw RemoteReadBaselineRequired()
                }.copy(routeGeneration = fallbackRoute)
            }
        } else legacyReadView(sessionId, expectedDeviceId, beforeCursor, toolsCursor, approvalsCursor, questionsCursor)
        check(identityEpoch == epoch) { "会话身份已更新" }
        if (readRoute.generation != route) throw RemoteReadBaselineRequired()
        return result.copy(routeGeneration = route)
    }

    fun prepareHistory(device: RemoteDesktop, page: RemoteMessagePage, version: RemoteReadViewVersion?,
                       resume: Boolean): RemoteHistoryCheckpoint? {
        val session = page.session ?: return null
        val (scope, generation) = synchronized(cacheLock) {
            if (!isReady || device.id in restrictedCacheDevices) return null
            (cacheScope ?: return null) to cacheGeneration
        }
        val start = RemoteHistoryCheckpoint.start(scope, device, page, version, generation,
            RemoteConversationMaintenance.epoch) ?: return null
        return runCatching {
            val records = sessionCache.history(scope, session.id, device.id, start, resume)
            start.restore(records, { position, bytes -> RemoteHistoryCipher.decrypt(start.key, position, bytes) },
                ::parseMessagePage)
        }.getOrElse {
            runCatching { sessionCache.clearHistory(start.key) }
            start
        }
    }

    fun readHistory(sessionId: String, deviceId: String, cursor: String, generation: Int?,
                    checkpoint: RemoteHistoryCheckpoint?): RemoteReadViewResult {
        fun valid(c: RemoteHistoryCheckpoint) = synchronized(cacheLock) {
            c.generation == cacheGeneration && c.epoch == RemoteConversationMaintenance.epoch &&
                deviceId !in restrictedCacheDevices && c.next == cursor && isReady
        }
        fun restart(): Nothing {
            checkpoint?.let { runCatching { sessionCache.clearHistory(it.key) } }
            throw RemoteReadBaselineRequired()
        }
        if (checkpoint != null && !valid(checkpoint)) restart()
        val result = try {
            readView(sessionId, deviceId, beforeCursor = cursor, expectedReadGeneration = generation)
        } catch (failure: RemoteApiException) {
            if (checkpoint != null && (failure.code in setOf(47008, 47015) ||
                checkpoint.restored.isNotEmpty() && failure.httpStatus in setOf(400, 410))) restart()
            throw failure
        }
        if (checkpoint == null || result.isPartial) return result
        if (!valid(checkpoint) || !checkpoint.sameBaseline(result.version)) restart()
        val page = result.page
        val prefix = checkpoint.restored
        if (prefix.isNotEmpty() && (!checkpoint.accepts(page) ||
            page.beforeCursor != null && prefix.any { it.beforeCursor == page.beforeCursor })) restart()
        val next = checkpoint.advance(page)
        val persisted = runCatching {
            if (next == null || page.historyBody == null) {
                sessionCache.clearHistory(checkpoint.key)
                false
            } else {
                val encrypted = RemoteHistoryCipher.encrypt(checkpoint, page.historyBody)
                sessionCache.appendHistory(checkpoint, encrypted)
            }
        }.getOrDefault(false)
        // Signed cursor accepted under the live grant and snapshot. Only now expose the cached prefix.
        return result.copy(page = page.copy(items = if (prefix.isEmpty()) page.items else
            prefix.flatMap { it.items } + page.items, checkpoint = next.takeIf { persisted }, historyBody = null))
    }

    private fun legacyReadView(sessionId: String, expectedDeviceId: String, beforeCursor: String? = null,
                               toolsCursor: String? = null, approvalsCursor: String? = null,
                               questionsCursor: String? = null): RemoteReadViewResult {
        var approvalsNext: String? = null
        val page = when {
            beforeCursor != null -> olderMessages(sessionId, beforeCursor)
            toolsCursor != null -> moreTools(sessionId, toolsCursor).let {
                RemoteMessagePage(emptyList(), null, tools = it.items, toolsNextCursor = it.nextCursor)
            }
            approvalsCursor != null -> {
                val data = sessionGet(sessionId, "approvals?status=pending&limit=100&cursor=${encode(approvalsCursor)}")
                approvalsNext = data.nullableString("nextCursor")
                RemoteMessagePage(emptyList(), null, approvals = parseApprovals(data.optJSONArray("items")))
            }
            questionsCursor != null -> questions(sessionId, questionsCursor).let {
                RemoteMessagePage(emptyList(), null, questions = it.items, questionsNextCursor = it.nextCursor)
            }
            else -> snapshot(sessionId, expectedDeviceId).also { approvalsNext = it.approvalsNextCursor }
        }
        return RemoteReadViewResult(page, RemoteReadViewState("complete", "ready", "complete", "complete"), 2_000, approvalsNext)
    }

    private fun partialReadView(sessionId: String, expectedDeviceId: String, beforeCursor: String? = null,
                 toolsCursor: String? = null, approvalsCursor: String? = null,
                 questionsCursor: String? = null): RemoteReadViewResult {
        val scope = cacheScope
        val cacheGenerationAtStart = synchronized(cacheLock) { cacheGeneration }
        val storageEpoch = RemoteConversationMaintenance.epoch
        check((controlCapabilities?.projectionVersion ?: 0) >= 5 &&
            "partial_read_view_v1" in controlCapabilities?.capabilities.orEmpty()) {
            "当前服务不支持会话读取视图"
        }
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新会话" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新会话" }
        val query = buildList {
            add("messageLimit=50")
            if (historyNegotiated) add("historyAnchor=1")
            beforeCursor?.takeIf(String::isNotBlank)?.let { add("beforeCursor=${encode(it)}") }
            toolsCursor?.takeIf(String::isNotBlank)?.let { add("toolsCursor=${encode(it)}") }
            approvalsCursor?.takeIf(String::isNotBlank)?.let { add("approvalsCursor=${encode(it)}") }
            questionsCursor?.takeIf(String::isNotBlank)?.let { add("questionsCursor=${encode(it)}") }
        }.joinToString("&")
        val data = get("/api/remote/v2/sessions/${encode(sessionId)}/read-view?$query", token, credential)
        check(data.requiredString("viewVersion") == "1") { "会话读取视图版本不受支持" }
        val identity = data.optJSONObject("identity") ?: error("会话读取视图缺少身份")
        check(identity.requiredString("sessionId") == sessionId &&
            identity.requiredString("deviceId") == expectedDeviceId) { "会话内容已更新，请重新打开" }
        val control = data.optJSONObject("control") ?: error("会话读取视图缺少控制状态")
        val decisions = data.optJSONObject("decisions") ?: error("会话读取视图缺少决策状态")
        val messages = parseMessagePage(data.optJSONObject("messages") ?: error("会话读取视图缺少消息"))
        val tools = data.optJSONObject("tools") ?: error("会话读取视图缺少工具记录")
        val seq = data.requiredString("readSeq")
        check(seq.isNotBlank() && seq.all(Char::isDigit)) { "会话读取序号无效" }
        listOf("readerGeneration", "activeSnapshotVersion", "controlCheckpointVersion").forEach { field ->
            check(data.opt(field) is String) { "会话读取视图缺少 $field" }
        }
        val serverTime = data.requiredString("serverTime")
        val session = data.optJSONObject("session")?.let(::parseSession)?.forReadView(data.optString("sessionState"))
        check(session == null || session.id == sessionId && session.deviceId == expectedDeviceId) {
            "会话读取视图身份不匹配"
        }
        val parsedTools = parseTools(tools.optJSONArray("items"))
        val parsedApprovals = parseApprovals(decisions.optJSONArray("approvals"))
        val parsedQuestions = parseQuestions(decisions.optJSONArray("questions"))
        val state = RemoteReadViewState(if (session == null) "unavailable" else data.optString("sessionState"),
            control.optString("state"), decisions.optString("state"), data.optString("displayState"))
        val head = beforeCursor == null && toolsCursor == null && approvalsCursor == null && questionsCursor == null
        if (head && !state.complete && (RemoteSessionReadState.compare(seq, cachedSeq(sessionId)) ?: 0) < 0) {
            throw RemoteStaleSnapshot()
        }
        val persisted = if (state.complete && head) {
            val normalized = JSONObject().apply {
                put("snapshotSeq", seq)
                put("session", data.getJSONObject("session"))
                put("messages", data.getJSONObject("messages").apply { remove("beforeCursor") })
                put("tools", tools.optJSONArray("items") ?: JSONArray())
                put("toolsNextCursor", tools.opt("nextCursor"))
                put("pendingApprovals", decisions.optJSONArray("approvals") ?: JSONArray())
                put("pendingQuestions", decisions.optJSONArray("questions") ?: JSONArray())
                put("questionsNextCursor", decisions.opt("questionsNextCursor"))
            }
            synchronized(cacheLock) {
                scope != null && scope == cacheScope && cacheGenerationAtStart == cacheGeneration &&
                    expectedDeviceId !in restrictedCacheDevices &&
                    commitHead(scope, sessionId, expectedDeviceId, seq, normalized, storageEpoch)
            }
        } else false
        synchronized(cacheLock) {
            if (state.complete && scope != null && scope == cacheScope && cacheGenerationAtStart == cacheGeneration &&
                expectedDeviceId !in restrictedCacheDevices) {
                observeSessionReads(scope, listOfNotNull(session), serverTime)
                session?.let { backgroundActivity.observeProjectedCommands(it, messages.items) }
                if (persisted) backgroundActivity.recordProgress(sessionId, seq)
            }
        }
        return RemoteReadViewResult(
            page = messages.copy(
                session = session,
                tools = parsedTools,
                toolsNextCursor = tools.nullableString("nextCursor"),
                approvals = parsedApprovals,
                questions = parsedQuestions,
                questionsNextCursor = decisions.nullableString("questionsNextCursor"),
                snapshotSeq = seq.takeIf { persisted },
                historySeq = seq,
                historyBody = if (beforeCursor != null) data.optJSONObject("messages") else null,
                serverTime = serverTime,
            ),
            state = state,
            retryAfterMs = control.optLong("retryAfterMs", 2_000).coerceIn(1_000, 10_000),
            approvalsNextCursor = decisions.nullableString("approvalsNextCursor"),
            version = RemoteReadViewVersion(seq, data.getString("readerGeneration"),
                data.getString("activeSnapshotVersion"), data.getString("controlCheckpointVersion")),
        )
    }

    fun cachedSnapshot(sessionId: String): RemoteMessagePage? = cacheScope?.let { scope ->
        runCatching { sessionCache.snapshot(scope, sessionId)?.let { data ->
            val messages = parseMessagePage(data.getJSONObject("messages"))
            messages.copy(session = data.optJSONObject("session")?.let(::parseSession),
                tools = parseTools(data.optJSONArray("tools")),
                toolsNextCursor = data.nullableString("toolsNextCursor"),
                approvals = parseApprovals(data.optJSONArray("pendingApprovals") ?: data.optJSONArray("approvals"), legacyCache = true),
                snapshotSeq = data.requiredString("snapshotSeq"),
                historySeq = data.requiredString("snapshotSeq"),
                questions = parseQuestions(data.optJSONArray("pendingQuestions")),
                questionsNextCursor = data.nullableString("questionsNextCursor"))
        } }.getOrNull()
    }

    fun cachedSeq(sessionId: String): String? = cacheScope?.let { scope ->
        runCatching { sessionCache.seq(scope, sessionId) }.getOrNull()
    }

    fun deleteCachedSession(sessionId: String, deviceId: String? = null, forgetReadState: Boolean = true) { synchronized(cacheLock) {
        cacheGeneration++ // A request started before deletion must not restore its old catalog.
        cacheScope?.let { scope ->
            backgroundActivity.forget(sessionId = sessionId)
            if (forgetReadState) sessionReads.forget(scope, sessionId = sessionId)
            runCatching {
                val device = deviceId ?: sessionCache.snapshot(scope, sessionId)
                    ?.optJSONObject("session")?.nullableString("deviceId")
                sessionCache.deleteSession(scope, sessionId)
                if (device != null) {
                    val base = catalogCacheKey(scope, device, null)
                    for (key in listOf(base, "$base|recent")) {
                        val catalog = sessionCache.catalog(key) ?: continue
                        val items = catalog.optJSONArray("items") ?: continue
                        val remaining = org.json.JSONArray()
                        for (index in 0 until items.length()) {
                            if (items.optJSONObject(index)?.optString("sessionId") != sessionId) remaining.put(items.get(index))
                        }
                        if (remaining.length() != items.length()) {
                            catalog.put("items", remaining)
                            sessionCache.saveCatalog(key, catalog)
                        }
                    }
                }
            }
        }
    } }
    fun deleteCachedDevice(deviceId: String) { synchronized(cacheLock) {
        cacheGeneration++
        restrictedCacheDevices += deviceId
        cacheScope?.let { scope ->
            backgroundActivity.forget(deviceId = deviceId)
            sessionReads.forget(scope, deviceId = deviceId)
            if (runCatching { sessionCache.deleteDevice(scope, deviceId) }.isFailure) {
                cacheOwnerId?.let { cacheScopes.edit().remove("${baseUrl.host}|$it").commit() }
            }
        }
    } }
    fun clearCachedProjection() = synchronized(cacheLock) { detachCachedProjection().invoke() }

    // Invalidate readers under the lock. Logout can then delete the captured scope on an IO thread.
    fun detachCachedProjection(): () -> Unit = synchronized(cacheLock) {
        cacheGeneration++
        val scope = cacheScope
        scope?.let { sessionReads.forget(it) }
        backgroundActivity.forget()
        sessionReadScope = null
        sessionReads.configure(null)
        cacheOwnerId?.let { cacheScopes.edit().remove("${baseUrl.host}|$it").apply() }
        cacheOwnerId = null
        cacheScope = null
        return@synchronized {
            if (scope != null) runCatching { sessionCache.deleteScope(scope) }
            Unit
        }
    }

    fun connectionTicket(): String {
        val data = post("/api/remote/v1/connection-tickets", JSONObject()
            .put("protocolVersion", 1).put("projectionVersion", projectionVersion),
            checkNotNull(accessToken), checkNotNull(deviceCredential),
            headers = if (sessionReadScope != null) RemoteSessionReads.headers else emptyMap())
        check(data.optInt("protocolVersion") == 1) { "WebSocket 协议版本不匹配" }
        check(data.optInt("projectionVersion", projectionVersion) == projectionVersion) {
            "WebSocket 投影版本不匹配"
        }
        check(Instant.parse(data.requiredString("expiresAt")).isAfter(serverNow())) {
            "WebSocket 票据已过期"
        }
        val raw = data.requiredString("wsUrl")
        val url = java.net.URI(raw)
        val expectedPort = baseUrl.port.takeIf { it >= 0 } ?: 443
        val actualPort = url.port.takeIf { it >= 0 } ?: 443
        check(url.scheme == "wss" && url.host.equals(baseUrl.host, ignoreCase = true) &&
            actualPort == expectedPort &&
            url.path == "/api/remote/v1/ws" && url.rawQuery?.startsWith("ticket=") == true &&
            url.userInfo == null && url.fragment == null) { "WebSocket 地址无效" }
        return raw
    }

    fun artifacts(sessionId: String, cursor: String? = null): RemoteArtifactPage {
        val query = buildList {
            add("limit=50")
            cursor?.let { add("cursor=${encode(it)}") }
        }.joinToString("&")
        val data = sessionGet(sessionId, "artifacts?$query")
        val items = data.optJSONArray("items") ?: error("产物列表响应缺少 items")
        val valid = (0 until items.length()).mapNotNull { index ->
            val row = items.optJSONObject(index) ?: return@mapNotNull null
            if (row.opt("sessionId") != sessionId || row.opt("artifactId") !is String) return@mapNotNull null
            runCatching { parseArtifact(row) }.getOrNull()
        }
        return RemoteArtifactPage(valid, data.nullableString("nextCursor"), data.requiredString("snapshotRevision"))
    }

    fun artifact(sessionId: String, artifactId: String, version: String? = null): RemoteArtifact {
        val suffix = "artifacts/${encode(artifactId)}" + version?.let { "?version=${encode(it)}" }.orEmpty()
        return parseArtifact(sessionGet(sessionId, suffix))
    }

    private companion object {
        // Readers of the same version share resumable .part and .etag files across clients.
        val artifactLocks = Array(32) { Any() }
    }

    fun downloadArtifact(sessionId: String, artifact: RemoteArtifact, version: RemoteArtifactVersion, purpose: ArtifactPurpose = ArtifactPurpose.CONTENT, progress: ((Int) -> Unit)? = null): RemoteDownloadedFile {
        check(artifact.sessionId == sessionId && RemoteArtifactPolicy.downloadable(artifact, version)) {
            "产物尚未准备完成，请稍后重试"
        }
        return AppAnalytics.measure(RLogAction.FILE, "operation" to "download", "resource_source" to "artifact",
            "file_category" to RLogContract.fileCategory(version.mimeType), "file_bytes" to checkNotNull(version.validatedSize)) {
            synchronized(artifactLocks[(artifact.id.hashCode() and Int.MAX_VALUE) % artifactLocks.size]) {
                val identity = listOf(checkNotNull(activeOwner), sessionId, artifact.id, version.version)
                val base = "/api/remote/v1/sessions/${encode(sessionId)}/artifacts/${encode(artifact.id)}/versions/${encode(version.version)}"
                val name = version.fileName ?: artifact.name
                val transfer = version.transfer(name, purpose)
                val key = if (transfer.representation == ArtifactRepresentation.CONTENT) identity else identity + transfer.representation.endpoint
                val ref = if (transfer.representation == ArtifactRepresentation.COMPATIBLE) OriginalArtifactRef(
                    checkNotNull(activeOwner), environmentScope.environment.name, checkNotNull(cacheScope), sessionId,
                    artifact.id, version.version, name, version.mimeType, version.sha256) else null
                val downloaded = downloadProtectedFile(key, "$base/${transfer.representation.endpoint}", transfer.name,
                    transfer.mime, transfer.size, transfer.sha256, progress)
                if (transfer.website != null && purpose == ArtifactPurpose.EXPORT) WebsitePreview.open(downloaded.file, transfer.website).close()
                downloaded.copy(displayName = if (transfer.website != null) transfer.name else name, website = transfer.website,
                    previewKind = version.previewKind, copyOnly = version.isPreviewOnly, original = ref, versionSize = version.validatedSize)
            }
        }
    }

    fun loadOriginal(ref: OriginalArtifactRef): RemoteDownloadedFile {
        val generation = LoginGateway.sessionGeneration()
        val owner = requireNotNull(AccountStore(app).read()).also { require(it.ownerId == ref.owner) }
        require(environmentScope.environment.name == ref.environment)
        connect(owner, LoginGateway.currentSession(app), mayRetrySyncTarget = true)
        require(cacheScope == ref.scope)
        val detail = artifact(ref.session, ref.artifact, ref.version)
        val version = requireNotNull(detail.selected(ref.version))
        require(detail.id == ref.artifact && detail.sessionId == ref.session && version.sha256 == ref.sha256 &&
            !version.isPreviewOnly && version.mimeType == ref.mime && (version.fileName ?: detail.name) == ref.name)
        return downloadArtifact(ref.session, detail, version).also {
            environmentScope.requireCurrent()
            require(LoginGateway.sessionGeneration() == generation && AccountStore(app).read()?.ownerId == ref.owner)
        }
    }

    // Rows from search_sessions already contain the reconciled usage for their own scope.
    private fun parseSearchSummary(item: JSONObject): RemoteSessionSummary =
        parseSession(item, includeReadState = false, cachedUsage = null)

    private fun parseSession(item: JSONObject): RemoteSessionSummary = parseSession(item, includeReadState = false,
        cachedUsage = runCatching {
            cacheScope?.let { sessionCache.searchSummary(it, item.requiredString("sessionId")) }
                ?.let { RemoteTaskCredits.task(it.optJSONObject("taskUsage")) }
        }.getOrNull())

    private fun parseSession(item: JSONObject, includeReadState: Boolean, cachedUsage: String?): RemoteSessionSummary {
        val runPresence = RemoteRunPresence.parse(item)
        val wireTitle = item.nullableString("title") ?: "未命名会话"
        val isForked = wireTitle.startsWith(FORK_TITLE_PREFIX)
        return RemoteSessionSummary(
            id = item.requiredString("sessionId"),
            deviceId = item.requiredString("deviceId"),
            deviceName = item.nullableString("deviceName") ?: item.nullableString("deviceHostName") ?: "未命名电脑",
            title = wireTitle.removePrefix(if (isForked) FORK_TITLE_PREFIX else LITERAL_TITLE_PREFIX),
            isForked = isForked,
            lastReadRunId = if (includeReadState) item.opt("lastReadRunId") as? String else null,
            preview = item.nullableString("preview").orEmpty(),
            updatedAt = item.nullableString("updatedAt").orEmpty(),
            createdAt = item.nullableString("createdAt"),
            runStatus = item.optJSONObject("run")?.nullableString("status"),
            runId = item.optJSONObject("run")?.nullableString("runId"),
            runStartedAt = item.optJSONObject("run")?.nullableString("startedAt"),
            runFinishedAt = item.optJSONObject("run")?.nullableString("finishedAt"),
            runStatusVersion = item.optJSONObject("run")?.nullableString("statusVersion"),
            latestSeq = item.nullableString("latestSeq"),
            localStatus = item.nullableString("localStatus"),
            runPresence = runPresence,
            taskUsage = RemoteTaskCredits.newer(cachedUsage, RemoteTaskCredits.task(item.optJSONObject("taskUsage"))),
            runErrorMessage = item.optJSONObject("run")?.optJSONObject("error")?.nullableString("message"),
            controlVersion = item.nullableString("controlVersion"),
            permissionPreset = item.nullableString("permissionPreset"),
            historyCoverage = RemoteHistoryCoverage.parse(item.optJSONObject("historyCoverage")),
            historyState = item.optJSONObject("historyCoverage")?.nullableString("state"),
            historyReason = item.optJSONObject("historyCoverage")?.nullableString("reasonCode"),
            deviceHostName = item.nullableString("deviceHostName"),
            agentId = item.optJSONObject("agent")?.nullableString("agentId"),
            agentName = item.optJSONObject("agent")?.nullableString("name"),
            agentIcon = item.optJSONObject("agent")?.nullableString("icon"),
            agentVersion = item.optJSONObject("agent")?.agentVersionString(),
            agentKind = item.optJSONObject("agent")?.nullableString("kind"),
            agentState = item.optJSONObject("agent")?.nullableString("state"),
            syncStatus = item.nullableString("syncStatus").orEmpty(),
            syncedAt = item.nullableString("syncedAt"),
            inputVersion = item.nullableString("inputVersion"),
            inputModel = item.optJSONObject("inputModel")?.let { model ->
                RemoteInputModel(
                    ref = model.requiredString("modelRef"),
                    version = model.requiredString("version"),
                    displayName = model.nullableString("displayName") ?: "未命名模型",
                    thinkingLevel = model.nullableString("thinkingLevel"),
                    source = model.nullableString("source"),
                )
            },
            deletionGuard = item.optJSONObject("deletionGuard")?.let { guardValue ->
                RemoteSessionDeletionGuard(
                    version = guardValue.requiredString("version"),
                    runId = guardValue.nullableString("runId"),
                )
            },
        )
    }

    private fun parseArtifact(item: JSONObject): RemoteArtifact = RemoteArtifact(
        id = item.requiredString("artifactId"), sessionId = item.requiredString("sessionId"),
        name = item.nullableString("name") ?: "未命名产物", revision = item.requiredString("revision"),
        latestVersion = item.nullableString("latestVersion"), availability = item.requiredString("availability"),
        syncState = item.requiredString("syncState"), reason = item.nullableString("reason"),
        latest = item.optJSONObject("latest")?.let(::parseArtifactVersion),
        pendingVersion = item.nullableString("pendingArtifactVersion"),
        selectedVersion = item.optJSONObject("selectedVersion")?.let(::parseArtifactVersion),
        localArtifactId = item.nullableString("localArtifactId"),
    )

    private fun parseArtifactVersion(item: JSONObject) = RemoteArtifactVersion(
        item.requiredString("artifactVersion"), item.requiredString("assetId"),
        item.requiredString("assetVersion"), item.nullableString("fileName"),
        item.requiredString("mimeType"), item.requiredString("sizeBytes"),
        item.requiredString("sha256"), item.requiredString("publishedAt"),
        item.optJSONObject("previewBundle")?.let { RemotePreviewBundle(it.requiredString("sizeBytes"), it.requiredString("sha256")) },
        item.nullableString("previewKind"),
        item.optJSONObject("compatiblePreview")?.let {
            RemoteCompatiblePreview(it.requiredString("mimeType"), it.requiredString("sizeBytes"), it.requiredString("sha256"))
        },
        item.opt("originalAvailable") == false && item.optJSONObject("previewOnly") != null,
        messageId = item.nullableString("messageId"),
        originalAvailable = item.opt("originalAvailable") != false,
    )

    fun olderMessages(sessionId: String, beforeCursor: String): RemoteMessagePage {
        val encodedCursor = java.net.URLEncoder.encode(beforeCursor, "UTF-8")
        val messages = sessionGet(sessionId, "messages?limit=50&beforeCursor=$encodedCursor$historyAnchor")
        return parseMessagePage(messages).copy(historyBody = messages)
    }

    fun messageDetail(sessionId: String, messageId: String, minRevision: String): RemoteMessageDetail {
        val encodedId = java.net.URLEncoder.encode(messageId, "UTF-8").replace("+", "%20")
        val encodedRevision = java.net.URLEncoder.encode(minRevision, "UTF-8").replace("+", "%20")
        val data = sessionGet(sessionId, "messages/$encodedId?minRevision=$encodedRevision")
        return RemoteMessageDetail(
            data.optJSONObject("message")?.let(::parseMessage),
            parseTools(data.optJSONArray("tools")),
            data.nullableString("toolsNextCursor"),
        )
    }

    fun replyContent(sessionId: String, messageId: String, block: RemoteContentBlock): String {
        val reference = requireNotNull(block.contentRef)
        val blockId = requireNotNull(block.blockId)
        val contentId = encode(reference.contentId)
        val version = encode(reference.version)
        val metadata = sessionGet(sessionId, "contents/$contentId/versions/$version")
        val limits = controlCapabilities?.replyContentLimits ?: RemoteReplyContentLimits.fromServer(null, null)
        val parsedMetadata = RemoteReplyContentMetadata(
            metadata.requiredString("contentId"), metadata.requiredString("version"),
            metadata.requiredString("messageId"), metadata.requiredString("blockId"),
            metadata.requiredString("sizeBytes"), metadata.requiredString("sha256"),
            metadata.requiredString("format"), metadata.optInt("chunkCount", -1),
        )
        val assembly = RemoteReplyContentAssembly(reference, parsedMetadata, messageId, blockId, limits)
        var cursor: String? = null
        var result: String? = null
        do {
            val query = cursor?.let { "?cursor=${java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20")}" }.orEmpty()
            val page = sessionGet(sessionId, "contents/$contentId/versions/$version/chunks$query")
            val items = page.optJSONArray("items") ?: error("正文分片响应缺少 items")
            val parsedItems = (0 until items.length()).map { index ->
                val item = items.getJSONObject(index)
                RemoteReplyContentChunk(
                    item.optInt("index", -1),
                    if (item.has("text") && !item.isNull("text")) item.getString("text") else error("正文分片缺少 text"),
                    item.requiredString("sizeBytes"), item.requiredString("sha256"),
                )
            }
            cursor = page.nullableString("nextCursor")
            result = assembly.applyPage(
                page.requiredString("contentId"), page.requiredString("version"),
                page.requiredString("sha256"), parsedItems, cursor,
            )
        } while (!cursor.isNullOrBlank())
        return checkNotNull(result) { "正文加载不完整，请重试" }
    }

    fun inputAttachmentPreview(assetId: String, sessionId: String, messageId: String): ByteArray {
        require(assetId.isNotBlank() && sessionId.isNotBlank() && messageId.isNotBlank())
        val query = "?sessionId=${encode(sessionId)}&messageId=${encode(messageId)}"
        return getBytes(
            "/api/remote/v1/input-assets/${encode(assetId)}/content$query",
            checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" },
            checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" },
            12 * 1024 * 1024,
        )
    }

    fun inputAttachmentMetadata(assetId: String, sessionId: String, messageId: String): RemoteInputAssetMetadata {
        require(assetId.isNotBlank() && sessionId.isNotBlank() && messageId.isNotBlank())
        val query = "?sessionId=${encode(sessionId)}&messageId=${encode(messageId)}"
        val data = get("/api/remote/v1/input-assets/${encode(assetId)}$query",
            checkNotNull(accessToken), checkNotNull(deviceCredential))
        return RemoteInputAssetMetadata(
            data.requiredString("assetId"), data.requiredString("version"), data.requiredString("fileName"),
            data.requiredString("mimeType"), data.requiredString("sizeBytes"), data.requiredString("sha256"),
            data.requiredString("status"),
        )
    }

    fun downloadInputAttachment(
        block: RemoteContentBlock, sessionId: String, messageId: String,
    ): RemoteDownloadedFile {
        val assetId = requireNotNull(block.assetId)
        val metadata = inputAttachmentMetadata(assetId, sessionId, messageId)
        check(RemoteInputAttachmentPolicy.downloadable(block, metadata, sessionId, messageId)) {
            "历史附件信息不完整，请刷新会话后重试"
        }
        val query = "?sessionId=${encode(sessionId)}&messageId=${encode(messageId)}"
        return AppAnalytics.measure(RLogAction.FILE, "operation" to "download", "resource_source" to "input_attachment",
            "file_category" to RLogContract.fileCategory(metadata.mimeType), "file_bytes" to checkNotNull(metadata.validatedSize)) {
            downloadProtectedFile(
                cacheIdentity = listOf(checkNotNull(activeOwner), sessionId, messageId, metadata.assetId, metadata.version),
                path = "/api/remote/v1/input-assets/${encode(metadata.assetId)}/content$query",
                displayName = metadata.fileName, mimeType = metadata.mimeType,
                expectedSize = checkNotNull(metadata.validatedSize), expectedSha256 = metadata.sha256,
            )
        }
    }

    fun moreTools(sessionId: String, cursor: String): RemoteToolPage {
        val encodedCursor = java.net.URLEncoder.encode(cursor, "UTF-8").replace("+", "%20")
        val data = sessionGet(sessionId, "tools?limit=50&cursor=$encodedCursor")
        return RemoteToolPage(parseTools(data.optJSONArray("items")), data.nullableString("nextCursor"))
    }

    fun updateServerClock(value: String?) = clock.observe(value)

    fun serverNow(): Instant = clock.now() ?: Instant.now()

    fun sendExpiration(lifetimeSeconds: Long = RemotePendingSend.SEND_LIFETIME_SECONDS): String =
        checkNotNull(clock.now()) { "服务器时间尚未同步，请稍后重试" }.plusSeconds(lifetimeSeconds).toString()

    fun sendMessage(request: JSONObject, attribution: TaskAttribution? = null): RemoteCommandResult {
        val epoch = identityEpoch
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val version = request.optString("expectedControlVersion").takeIf { request.has("expectedControlVersion") }
        val path = RemoteCancellationPolicy.path(request.optString("type"), request.optString("sessionId"), version)
        val body = if (path == "/api/remote/v1/commands") request else JSONObject(RemoteCancellationPolicy.body(
            request.getString("commandId"), request.getString("deviceId"),
            request.getJSONObject("payload").getString("runId"), checkNotNull(version), request.getString("expiresAt")))
        val submitsTurn = request.optString("type") in setOf("create_session", "send_message")
        synchronized(cacheLock) {
            check(epoch == identityEpoch) { "会话身份已更新" }
            settingsConversation.submitted(request)
            if (submitsTurn) {
                backgroundActivity.submitted(request.getString("commandId"), request.getString("deviceId"),
                    request.nullableString("sessionId"), version)
            }
        }
        return try {
            parseCommand(post(path, body, token, credential, attribution = attribution.takeIf { submitsTurn }), path).also {
                check(it.id == request.getString("commandId") && epoch == identityEpoch &&
                    (it.sessionId == null || !request.has("sessionId") || it.sessionId == request.optString("sessionId"))) {
                    "命令回执身份不匹配"
                }
                synchronized(cacheLock) { if (identityEpoch == epoch) { backgroundActivity.command(it); settingsConversation.observe(it) } }
            }
        } catch (error: Exception) {
            if (error is RemoteApiException && error.isReadThrottled) {
                commandReads.throttled(epoch, request.getString("commandId"), error)
            }
            if (!RemoteCommandSubmissionPolicy.shouldReconcile(error)) synchronized(cacheLock) {
                if (identityEpoch == epoch) backgroundActivity.abandon(request.optString("commandId"))
            }
            throw error
        }
    }

    /** Mirrors iOS RemoteCommandService: an uncertain POST is reconciled by command id. */
    fun sendMessageReconciled(request: JSONObject, attribution: TaskAttribution? = null,
        observe: (RemoteCommandResult?) -> Unit = {}): RemoteCommandResult {
        val commandId = request.requiredString("commandId")
        val originalEpoch = connectionEpoch
        val originalScope = checkNotNull(commandScope)
        fun requireCurrent() {
            if (originalEpoch != connectionEpoch || originalScope != commandScope || !isReady)
                throw java.util.concurrent.CancellationException("Connection changed")
        }
        return RemoteCommandSubmissionPolicy.submitOnce(
            commandId, request.nullableString("sessionId"), ::requireCurrent, observe,
            submit = { sendMessage(request, attribution) }, lookup = ::command,
        )
    }

    fun homeMetadata(device: RemoteDesktop, includeAgents: Boolean = true): RemoteHomeMetadata {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encoded = encode(device.id)
        val server = controlCapabilities
        val agents = if (includeAgents) agentCatalog(device) else null
        val input = if (projectionVersion >= 2 && "input_schema_v2" in device.capabilities) {
            runCatching {
                parseInputCapabilities(get("/api/remote/v1/devices/$encoded/input-capabilities", token, credential))
            }.getOrNull()
        } else null
        val models = if (input != null) runCatching {
            parseModels(get("/api/remote/v1/devices/$encoded/models", token, credential))
        }.getOrElse { input.models } else emptyList()
        return RemoteHomeMetadata(agents, input, models)
    }

    fun agentCatalog(device: RemoteDesktop, reportRevocation: Boolean = false): RemoteAgentCatalog? {
        val server = controlCapabilities ?: return null
        if ("agent_catalog_v1" !in server.capabilities ||
            "agent_catalog_v1" !in device.capabilities || !device.hasReadAccess) return null
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val scope = cacheScope
        val request = Any()
        val generation = synchronized(cacheLock) {
            agentCatalogRequests[device.id] = request
            cacheGeneration
        }
        return try {
            val data = get("/api/remote/v1/devices/${encode(device.id)}/agents", token, credential)
            val catalog = parseAgents(data)
            synchronized(cacheLock) {
                if (scope == null || scope != cacheScope || generation != cacheGeneration ||
                    credential != deviceCredential || device.id in restrictedCacheDevices) return null
                if (agentCatalogRequests[device.id] !== request) return cachedAgentCatalog(device.id)
                if (catalog.syncStatus != "partial") {
                    val agentsKey = catalogCacheKey(scope, device.id, null) + "|agents"
                    if (catalog.syncStatus == "ready") {
                        val previous = runCatching { sessionCache.catalog(agentsKey)?.let(::parseAgents) }.getOrNull()
                        val currentIds = catalog.items.mapTo(mutableSetOf()) { it.id }
                        val removedIds = previous?.items?.map { it.id }?.filter { it !in currentIds }?.toSet().orEmpty()
                        if (removedIds.isNotEmpty()) {
                            runCatching { sessionCache.deleteAgentSessions(scope, device.id, removedIds) }
                        }
                    }
                    runCatching { sessionCache.saveCatalog(agentsKey, data) }
                }
            }
            catalog
        } catch (error: Exception) {
            if (error is java.util.concurrent.CancellationException ||
                reportRevocation && RemoteCachePolicy.accessRevoked(error)) throw error
            null
        } finally {
            synchronized(cacheLock) {
                if (agentCatalogRequests[device.id] === request) agentCatalogRequests.remove(device.id)
            }
        }
    }

    fun createSessionV1(
        deviceId: String,
        text: String,
        agent: RemoteAgentCatalogItem?,
        commandId: String = UUID.randomUUID().toString().lowercase(),
    ): Pair<JSONObject, RemoteCommandResult> {
        val payload = JSONObject().put("text", text)
        if (agent != null) {
            payload.put("agentId", agent.id)
            payload.put("expectedAgentVersion", agent.version)
        }
        val request = JSONObject().apply {
            put("commandId", commandId)
            put("type", "create_session")
            put("deviceId", deviceId)
            put("expiresAt", sendExpiration())
            put("payload", payload)
        }
        return request to sendMessage(request)
    }

    fun uploadInputs(
        deviceId: String,
        draftId: String,
        inputs: List<RemoteUploadInput>,
        purpose: String = "create_session",
        sessionId: String? = null,
        fixedText: String = "",
        progress: (completedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): List<RemoteUploadedInput> {
        if (inputs.isEmpty()) return emptyList()
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val policy = get("/api/remote/v1/file-policy?deviceId=${encode(deviceId)}", token, credential)
        check(policy.optJSONObject("features")?.optBoolean("inputUpload") == true) {
            "当前环境尚未开启附件上传。"
        }
        val policyVersion = policy.requiredString("policyVersion")
        val limits = policy.optJSONObject("limits") ?: error("文件策略缺少 limits")
        val maxCount = limits.optInt("maxInputCount", 0)
        check(maxCount > 0 && inputs.size <= maxCount) { "附件数量超过当前电脑允许的上限。" }
        val maxTotal = limits.requiredLongString("maxInputBytes")
        val remaining = policy.optJSONObject("usage")?.requiredLongString("uploadRemainingBytes") ?: 0L
        val total = inputs.sumOf { it.size.toLong() }
        check(total <= maxTotal && total <= remaining) { "附件总大小或上传额度超过当前限制。" }
        val imageBytes = inputs.filter { it.image }.sumOf { it.size.toLong() }
        val imageFrameBytes = inputs.filter { it.image }.sumOf { 4L * ((it.size.toLong() + 2L) / 3L) }
        check(imageBytes <= limits.requiredLongString("maxImageBytes") &&
            imageFrameBytes <= limits.requiredLongString("maxImageFrameBytes")) {
            "图片总大小超过当前电脑允许的上限。"
        }
        val types = policy.optJSONArray("types")
        inputs.forEach { input ->
            val extension = input.fileName.substringAfterLast('.', "").lowercase()
            val rule = (0 until (types?.length() ?: 0)).mapNotNull { types?.optJSONObject(it) }
                .firstOrNull { item -> item.optBoolean("inputAllowed") &&
                    (0 until (item.optJSONArray("extensions")?.length() ?: 0)).any {
                        item.optJSONArray("extensions")?.optString(it)?.lowercase() == extension
                    }
                } ?: error("所选附件类型暂不支持。")
            check(input.size > 0 && input.size.toLong() <= rule.requiredLongString("maxFileBytes")) {
                "单个附件大小超过当前电脑允许的上限。"
            }
            if (input.image) check(rule.optString("category") == "image") { "所选图片格式不受当前电脑支持。" }
        }
        val uploaded = mutableListOf<RemoteUploadedInput>()
        val owner = checkNotNull(activeOwner) { "远程登录已失效，请刷新电脑列表" }
        val existingRecovery = inputRecoveryStore.load(owner, draftId)?.takeIf { existing ->
            existing.deviceId == deviceId && existing.purpose == purpose && existing.sessionId == sessionId &&
                existing.fixedText == fixedText && existing.attachments.size == inputs.size &&
                existing.attachments.zip(inputs).all { (saved, input) ->
                    saved.sizeBytes == input.size.toLong() && saved.sha256 == input.sha256
                }
        }
        var recovery = existingRecovery ?: RemoteInputRecoveryReducer.staged(owner, deviceId, draftId, purpose, sessionId, fixedText, inputs).also {
            inputRecoveryStore.stage(it, inputs)
        }
        return AppAnalytics.measure(RLogAction.FILE,
            "operation" to if (existingRecovery == null) "upload" else "resume_upload",
            "resource_source" to "input_attachment", "attachment_count" to inputs.size) {
            var completedBefore = 0L
            inputs.forEachIndexed { inputIndex, input ->
                uploaded += uploadOneInput(
                    deviceId, draftId, input, policyVersion, token, credential,
                    completedBefore, total, recovery.attachments[inputIndex].uploadRequestId, progress,
                ) { assetId, version, partCount, completedPart ->
                    recovery = RemoteInputRecoveryReducer.asset(recovery, inputIndex, assetId, version, partCount)
                    if (completedPart != null) {
                        recovery = RemoteInputRecoveryReducer.completedPart(recovery, inputIndex, completedPart)
                    }
                    inputRecoveryStore.save(recovery)
                }
                completedBefore += input.size
                progress(completedBefore, total)
            }
            uploaded
        }
    }

    private fun uploadOneInput(
        deviceId: String, draftId: String, input: RemoteUploadInput, policyVersion: String,
        token: String, credential: String, completedBefore: Long, totalBytes: Long,
        uploadRequestId: String,
        progress: (Long, Long) -> Unit,
        checkpoint: (assetId: String, version: String?, partCount: Int, completedPart: Int?) -> Unit,
    ): RemoteUploadedInput {
        val fileHash = input.sha256
        val create = post("/api/remote/v1/devices/${encode(deviceId)}/input-assets", JSONObject().apply {
            put("uploadRequestId", uploadRequestId)
            put("source", "mobile_draft")
            put("draftId", draftId)
            put("fileName", input.fileName)
            put("mimeType", input.mimeType)
            put("sizeBytes", input.size.toString())
            put("sha256", fileHash)
        }, token, credential, headers = mapOf("X-Remote-File-Policy-Version" to policyVersion))
        val assetId = create.requiredString("assetId")
        val partBytes = create.requiredLongString("partBytes").toInt()
        check(partBytes in 1..16 * 1024 * 1024) { "附件上传状态异常，请重新选择后重试。" }
        val partCount = create.optInt("partCount")
        check(partCount == 1 + (input.size - 1) / partBytes) { "附件上传状态异常，请重新选择后重试。" }
        val completed = create.optJSONArray("completedParts")
        val completedParts = (0 until (completed?.length() ?: 0)).map { completed?.optInt(it) }.toSet()
        checkpoint(assetId, create.nullableString("version"), partCount, null)
        var uploadedForInput = 0L
        for (partNo in 1..partCount) {
            val start = (partNo - 1) * partBytes
            val count = minOf(partBytes, input.size - start)
            if (partNo !in completedParts) {
                val part = input.part(start, count)
                putBytes("/api/remote/v1/input-assets/${encode(assetId)}/parts/$partNo", part, token, credential,
                    mapOf("X-Content-SHA256" to sha256(part), "X-Remote-File-Policy-Version" to policyVersion))
            }
            checkpoint(assetId, create.nullableString("version"), partCount, partNo)
            uploadedForInput += count
            progress(completedBefore + uploadedForInput, totalBytes)
        }
        val ready = post("/api/remote/v1/input-assets/${encode(assetId)}/complete",
            JSONObject().put("sha256", fileHash), token, credential,
            headers = mapOf("X-Remote-File-Policy-Version" to policyVersion))
        check(ready.optString("status") == "ready") { "附件上传状态异常，请重新选择后重试。" }
        checkpoint(assetId, ready.requiredString("version"), partCount, null)
        return RemoteUploadedInput(ready.requiredString("assetId"), ready.requiredString("version"), input.image)
    }

    fun createPreparation(
        deviceId: String,
        text: String,
        agent: RemoteAgentCatalogItem,
        model: RemoteModelCatalogItem?,
        thinking: String?,
        draftId: String,
        uploaded: List<RemoteUploadedInput>,
        requestedPreparationId: String,
        onReceipt: (RemotePreparationReceipt) -> Unit = {},
    ): RemotePreparationReceipt {
        val modelJson = if (model == null) JSONObject().put("mode", "inherit_agent") else JSONObject().apply {
            put("mode", "selected"); put("modelRef", model.ref); put("expectedVersion", model.version)
        }
        val input = JSONObject().apply {
            put("text", text)
            put("agent", JSONObject().put("agentId", agent.id).put("expectedVersion", agent.version))
            put("model", modelJson)
            put("options", JSONObject().apply { if (!thinking.isNullOrBlank()) put("thinkingLevel", thinking) })
            put("attachments", JSONArray().apply { uploaded.forEach { item -> put(JSONObject().apply {
                put("kind", "uploaded_asset"); put("assetId", item.assetId); put("version", item.version)
                put("intent", if (item.image) "image" else "file")
            }) } })
        }
        val recovery = ensureRecovery(deviceId, draftId, "create_session", null, text)
        val preparationId = recovery.preparationId ?: requestedPreparationId
        inputRecoveryStore.save(RemoteInputRecoveryReducer.preparing(recovery, preparationId))
        val request = JSONObject().apply {
            put("preparationId", preparationId)
            put("inputSchemaVersion", 2)
            put("purpose", "create_session")
            put("draftId", draftId)
            put("input", input)
        }
        val data = post("/api/remote/v1/devices/${encode(deviceId)}/input-preparations", request,
            checkNotNull(accessToken), checkNotNull(deviceCredential))
        return parsePreparation(data).also(onReceipt).also { checkpointPreparation(draftId, it) }
    }

    fun createMessagePreparation(
        deviceId: String,
        session: RemoteSessionSummary,
        text: String,
        model: RemoteModelCatalogItem?,
        thinking: String?,
        draftId: String,
        uploaded: List<RemoteUploadedInput>,
        requestedPreparationId: String,
        onReceipt: (RemotePreparationReceipt) -> Unit = {},
    ): RemotePreparationReceipt {
        val modelJson = if (model == null) JSONObject().put("mode", "keep_session") else JSONObject().apply {
            put("mode", "selected")
            put("modelRef", model.ref)
            put("expectedVersion", model.version)
        }
        val input = JSONObject().apply {
            put("text", text)
            put("model", modelJson)
            put("options", JSONObject().apply { if (!thinking.isNullOrBlank()) put("thinkingLevel", thinking) })
            put("attachments", JSONArray().apply { uploaded.forEach { item -> put(JSONObject().apply {
                put("kind", "uploaded_asset")
                put("assetId", item.assetId)
                put("version", item.version)
                put("intent", if (item.image) "image" else "file")
            }) } })
        }
        val recovery = ensureRecovery(deviceId, draftId, "send_message", session.id, text)
        val preparationId = recovery.preparationId ?: requestedPreparationId
        inputRecoveryStore.save(RemoteInputRecoveryReducer.preparing(recovery, preparationId))
        val request = JSONObject().apply {
            put("preparationId", preparationId)
            put("inputSchemaVersion", 2)
            put("purpose", "send_message")
            put("draftId", draftId)
            put("sessionId", session.id)
            put("expectedControlVersion", session.controlVersion ?: "0")
            put("expectedInputVersion", session.inputVersion ?: "0")
            put("input", input)
        }
        val data = post("/api/remote/v1/devices/${encode(deviceId)}/input-preparations", request,
            checkNotNull(accessToken), checkNotNull(deviceCredential))
        return parsePreparation(data).also(onReceipt).also { checkpointPreparation(draftId, it) }
    }

    fun preparedMessageRequest(
        session: RemoteSessionSummary,
        receipt: RemotePreparationReceipt,
        commandId: String = UUID.randomUUID().toString().lowercase(),
    ): JSONObject {
        val digest = receipt.inputDigest?.takeIf(String::isNotBlank) ?: error("输入准备状态异常，请稍后重试。")
        return JSONObject().apply {
            put("commandId", commandId)
            put("type", "send_message")
            put("deviceId", session.deviceId)
            put("sessionId", session.id)
            put("expectedControlVersion", session.controlVersion ?: "0")
            put("expectedInputVersion", session.inputVersion ?: "0")
            put("inputSchemaVersion", 2)
            put("expiresAt", sendExpiration())
            put("payload", JSONObject().put("inputPreparationId", receipt.id).put("inputDigest", digest))
        }.also { checkpointCommand(receipt.id, it) }
    }

    fun preparation(id: String, onReceipt: (RemotePreparationReceipt) -> Unit = {}): RemotePreparationReceipt = parsePreparation(get(
        "/api/remote/v1/input-preparations/${encode(id)}", checkNotNull(accessToken), checkNotNull(deviceCredential)))
        .also(onReceipt)
        .also { receipt -> findRecoveryByPreparation(id)?.let { checkpointPreparation(it.draftId, receipt) } }

    fun cancelPreparation(id: String, expectedStatusVersion: String?): RemotePreparationReceipt {
        val body = JSONObject().apply {
            expectedStatusVersion?.takeIf(String::isNotBlank)?.let { put("expectedStatusVersion", it) }
        }
        return parsePreparation(post(
            "/api/remote/v1/input-preparations/${encode(id)}/cancel",
            body,
            checkNotNull(accessToken),
            checkNotNull(deviceCredential),
        )).also { receipt ->
            findRecoveryByPreparation(id)?.let { checkpointPreparation(it.draftId, receipt) }
        }
    }

    fun checkpointCommand(preparationId: String, request: JSONObject) {
        val record = findRecoveryByPreparation(preparationId) ?: return
        inputRecoveryStore.save(RemoteInputRecoveryReducer.commandSaved(
            record, request.requiredString("commandId"), request.toString()))
    }

    fun finishInputRecoveryForCommand(commandId: String) {
        val owner = activeOwner ?: return
        inputRecoveryStore.loadAll(owner).firstOrNull { it.commandId == commandId }?.let {
            inputRecoveryStore.remove(owner, it.draftId)
        }
    }

    fun recoverableInputs(): List<RemoteInputRecoveryRecord> =
        activeOwner?.let(inputRecoveryStore::loadAll).orEmpty().filter { it.stage != RemoteInputRecoveryStage.TERMINAL }

    fun clearInputRecovery(owner: String) = inputRecoveryStore.clearOwner(owner)

    fun clearProtectedDownloads(owner: String) {
        File(app.cacheDir, "remote-downloads/${environmentScope.environment.name}/${sha256(owner.toByteArray())}").deleteRecursively()
    }

    private fun checkpointPreparation(draftId: String, receipt: RemotePreparationReceipt) {
        val owner = activeOwner ?: return
        inputRecoveryStore.load(owner, draftId)?.let {
            inputRecoveryStore.save(RemoteInputRecoveryReducer.preparation(it, receipt))
        }
    }

    private fun findRecoveryByPreparation(id: String): RemoteInputRecoveryRecord? =
        activeOwner?.let(inputRecoveryStore::loadAll)?.firstOrNull { it.preparationId == id }

    private fun ensureRecovery(
        deviceId: String, draftId: String, purpose: String, sessionId: String?, text: String,
    ): RemoteInputRecoveryRecord {
        val owner = checkNotNull(activeOwner) { "远程登录已失效，请刷新电脑列表" }
        return inputRecoveryStore.load(owner, draftId)
            ?: RemoteInputRecoveryReducer.staged(owner, deviceId, draftId, purpose, sessionId, text, emptyList()).also {
                inputRecoveryStore.stage(it, emptyList())
            }
    }

    fun createPreparedSession(
        deviceId: String, receipt: RemotePreparationReceipt,
        commandId: String = UUID.randomUUID().toString().lowercase(),
    ): Pair<JSONObject, RemoteCommandResult> {
        val digest = receipt.inputDigest?.takeIf(String::isNotBlank) ?: error("输入准备状态异常，请稍后重试。")
        val request = JSONObject().apply {
            put("commandId", commandId); put("type", "create_session"); put("deviceId", deviceId)
            put("inputSchemaVersion", 2); put("expiresAt", sendExpiration())
            put("payload", JSONObject().put("inputPreparationId", receipt.id).put("inputDigest", digest))
        }
        return request to sendMessage(request)
    }

    fun command(commandId: String): RemoteCommandResult {
        val epoch = identityEpoch
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新电脑列表" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新电脑列表" }
        val encodedId = java.net.URLEncoder.encode(commandId, "UTF-8").replace("+", "%20")
        val path = "/api/remote/v1/commands/$encodedId"
        return commandReads.read(epoch, commandId) {
            parseCommand(get(path, token, credential), path)
        }.also {
            check(it.id == commandId && epoch == identityEpoch) { "命令回执身份不匹配" }
            synchronized(cacheLock) { if (identityEpoch == epoch) { backgroundActivity.command(it); settingsConversation.observe(it) } }
        }
    }

    fun setPermissionPreset(session: RemoteSessionSummary, preset: String): RemoteCommandResult {
        require(preset in sessionPermissionLabels)
        val request = JSONObject().apply {
            put("commandId", UUID.randomUUID().toString())
            put("type", "set_permission_preset")
            put("deviceId", session.deviceId)
            put("sessionId", session.id)
            put("expectedControlVersion", requireNotNull(session.controlVersion))
            put("expiresAt", sendExpiration(30))
            put("payload", JSONObject().put("permissionPreset", preset))
        }
        return sendMessageReconciled(request)
    }

    fun respondToApproval(
        session: RemoteSessionSummary,
        approval: RemoteApproval,
        decision: String,
        commandId: String = UUID.randomUUID().toString().lowercase(),
    ): RemoteCommandResult {
        require(decision in setOf("approve", "deny"))
        val expiry = clock.decisionExpiry(approval.expiresAt)
        val request = JSONObject().apply {
            put("commandId", commandId); put("type", "approval_response")
            put("deviceId", session.deviceId); put("sessionId", session.id)
            put("expiresAt", expiry.toString())
            put("payload", JSONObject().apply {
                put("runId", approval.runId)
                put("approvalId", approval.id); put("approvalVersion", approval.version)
                put("operationDigest", approval.operationDigest); put("decision", decision)
            })
        }
        return sendMessageReconciled(request)
    }

    fun questions(sessionId: String, cursor: String): RemoteQuestionPage {
        val data = sessionGet(sessionId, "questions?limit=20&cursor=${encode(cursor)}")
        return RemoteQuestionPage(
            parseQuestions(data.optJSONArray("items")), data.nullableString("nextCursor"),
            data.requiredString("readSeq"),
        )
    }

    fun respondToQuestion(
        session: RemoteSessionSummary,
        question: RemoteQuestion,
        action: String,
        answers: Map<String, List<String>>,
        commandId: String = UUID.randomUUID().toString().lowercase(),
    ): RemoteCommandResult {
        require(question.accepts(action, answers))
        val expiry = clock.decisionExpiry(question.expiresAt)
        Log.i("LobsterRemote", "Question response prepared action=$action item_count=${question.items.size}")
        val request = JSONObject().apply {
            put("commandId", commandId); put("type", "question_response")
            put("deviceId", session.deviceId); put("sessionId", session.id)
            put("expiresAt", expiry.toString())
            put("payload", JSONObject().apply {
                put("runId", question.runId); put("questionId", question.id)
                put("questionVersion", question.version); put("operationDigest", question.operationDigest)
                put("action", action)
                put("answers", JSONObject().apply {
                    answers.forEach { (id, values) -> put(id, JSONArray(values)) }
                })
            })
        }
        return sendMessageReconciled(request)
    }

    private fun parseCommand(data: JSONObject, path: String): RemoteCommandResult = try {
        RemoteCommandParser.parse(data)
    } catch (error: Throwable) {
        val reason = (error as? RemotePayloadDecodingException)?.diagnostic
            ?: error.javaClass.simpleName.ifBlank { "unknown" }
        Log.e(
            "LobsterRemote",
            "HTTP success payload decoding failed path=${RemoteLogPath.redacted(path)} reason=$reason",
        )
        throw error
    }

    private fun parseAgents(data: JSONObject): RemoteAgentCatalog {
        return RemoteCatalogRows.agents(data) { item ->
            val defaultInput = item.optJSONObject("defaultInput")
            RemoteAgentCatalogItem(
                id = item.requiredString("agentId"),
                name = item.nullableString("name") ?: "未命名 Agent",
                icon = item.nullableString("icon"),
                kind = item.nullableString("kind") ?: "owned",
                version = item.agentVersionString() ?: error("远程服务响应缺少 version"),
                enabled = item.optBoolean("enabled"),
                workspaceAvailable = item.optBoolean("workspaceAvailable"),
                defaultWorkspaceId = item.nullableString("defaultWorkspaceId"),
                unavailableReason = item.nullableString("unavailableReason"),
                defaultModelLabel = item.nullableString("defaultModelLabel"),
                defaultModelRef = defaultInput?.nullableString("modelRef"),
                defaultModelVersion = defaultInput?.nullableString("modelVersion"),
                defaultThinking = defaultInput?.nullableString("thinkingLevel"),
            )
        }
    }

    private fun parseModels(data: JSONObject): List<RemoteModelCatalogItem> =
        parseModelArray(data.optJSONArray("items"))

    private fun parseInputCapabilities(data: JSONObject): RemoteInputCapabilities {
        val versions = data.optJSONArray("inputSchemaVersions")
        val caps = data.optJSONArray("capabilities")
        val purposes = data.optJSONObject("purposes")
        val create = purposes?.optJSONObject("create_session")
        val send = purposes?.optJSONObject("send_message")
        val features = data.optJSONObject("features")
        val limits = data.optJSONObject("limits")
        updateServerClock(data.nullableString("serverTime"))
        return RemoteInputCapabilities(
            schemaVersions = (0 until (versions?.length() ?: 0)).map { versions?.optInt(it) ?: 0 }.toSet(),
            capabilities = (0 until (caps?.length() ?: 0)).mapNotNull { caps?.optString(it) }.toSet(),
            createSupported = create?.optBoolean("supported") == true,
            createAvailable = create?.optBoolean("available") == true,
            textInput = features?.optBoolean("textInput") == true,
            fileUpload = features?.optBoolean("fileUpload") == true,
            modelSelection = features?.optBoolean("modelSelection") == true,
            maxTextBytes = limits?.optInt("maxTextBytes") ?: 0,
            maxAttachments = limits?.optInt("maxAttachments") ?: 0,
            maxFileBytes = limits?.optJSONObject("attachments")?.optString("maxFileBytes")
                ?.toIntOrNull()?.takeIf { it > 0 },
            models = parseModelArray(data.optJSONArray("models")),
            sendSupported = send?.optBoolean("supported") == true,
            sendAvailable = send?.optBoolean("available") == true,
        )
    }

    private fun parseModelArray(items: JSONArray?): List<RemoteModelCatalogItem> =
        (0 until (items?.length() ?: 0)).mapNotNull { index ->
            items?.optJSONObject(index)?.let { item ->
                val thinking = item.optJSONObject("thinking")
                val options = thinking?.optJSONArray("options")
                RemoteModelCatalogItem(
                    ref = item.requiredString("modelRef"),
                    version = item.requiredString("version"),
                    source = if (item.requiredString("source") == "custom") {
                        RemoteModelSource.CUSTOM
                    } else {
                        RemoteModelSource.SUBSCRIPTION
                    },
                    displayName = item.nullableString("displayName") ?: "未命名模型",
                    providerLabel = item.nullableString("providerLabel"),
                    available = item.optBoolean("available"),
                    supportsImage = item.optJSONObject("inputCapabilities")?.optBoolean("image") == true,
                    supportsToolCalling = item.optJSONObject("inputCapabilities")
                        ?.optBoolean("toolCalling") == true,
                    thinkingOptions = (0 until (options?.length() ?: 0)).mapNotNull { options?.optString(it) },
                    defaultThinking = thinking?.nullableString("default"),
                    modelId = item.nullableString("modelId"),
                    unavailableReason = item.nullableString("unavailableReason"),
                )
            }
        }

    private fun parsePreparation(data: JSONObject) = RemotePreparationReceipt(
        id = data.requiredString("preparationId"),
        status = data.requiredString("status"),
        statusVersion = data.requiredString("statusVersion"),
        inputDigest = data.nullableString("inputDigest"),
        reason = data.nullableString("reason"),
        expiresAt = data.requiredString("expiresAt"),
        serverTime = data.nullableString("serverTime"),
    )

    private fun sessionGet(sessionId: String, suffix: String): JSONObject {
        val token = checkNotNull(accessToken) { "远程登录已失效，请刷新会话" }
        val credential = checkNotNull(deviceCredential) { "手机尚未登记，请刷新会话" }
        val encodedId = java.net.URLEncoder.encode(sessionId, "UTF-8").replace("+", "%20")
        return get("/api/remote/v1/sessions/$encodedId/$suffix", token, credential)
    }

    private fun parseMessagePage(data: JSONObject): RemoteMessagePage {
        val array = data.optJSONArray("items") ?: error("消息列表响应缺少 items")
        val items = (0 until array.length()).map { parseMessage(array.getJSONObject(it)) }
        return RemoteMessagePage(items, data.nullableString("beforeCursor"),
            historySeq = data.nullableString("readSeq"),
            orderChanged = data.optBoolean("orderChanged"),
            tools = parseTools(data.optJSONArray("tools")),
            toolsNextCursor = data.nullableString("toolsNextCursor"))
    }

    private fun parseTools(array: org.json.JSONArray?): List<RemoteToolState> =
        (0 until (array?.length() ?: 0)).mapNotNull { index ->
            array?.optJSONObject(index)?.let { item ->
                val toolId = (item.opt("toolCallId") as? String)?.takeIf(String::isNotBlank) ?: return@let null
                val revision = item.nullableString("revision") ?: return@let null
                if (RemoteSessionReadState.decimal(revision) == null) return@let null
                RemoteToolState(
                    id = toolId,
                    runId = item.nullableString("runId"),
                    revision = revision,
                    name = item.nullableString("name").orEmpty(),
                    status = item.nullableString("status").orEmpty(),
                    summary = item.nullableString("summary").orEmpty(),
                    startedAt = item.nullableString("startedAt"),
                    finishedAt = item.nullableString("finishedAt"),
                    error = item.optJSONObject("error")?.nullableString("message"),
                )
            }
        }

    private fun parseApprovals(array: JSONArray?, legacyCache: Boolean = false): List<RemoteApproval> =
        (0 until (array?.length() ?: 0)).mapNotNull { index -> array?.optJSONObject(index)?.let { item ->
            val resolution = item.optJSONObject("resolution")?.let { value ->
                RemoteApprovalResolution.decode(value, legacyCache)
            }
            RemoteApproval(
                item.requiredString("approvalId"), item.requiredString("runId"),
                item.requiredString("approvalVersion"), item.nullableString("title").orEmpty(),
                item.nullableString("summary").orEmpty(), item.requiredString("operationDigest"),
                item.optBoolean("remoteAllowed"), item.optBoolean("requiresLocalAction"),
                item.nullableString("expiresAt"), item.requiredString("status"), resolution,
                if (item.isNull("summaryTruncated")) false else item.get("summaryTruncated") as? Boolean ?: error("Invalid summaryTruncated"),
            )
        } }

    private fun parseQuestions(array: JSONArray?): List<RemoteQuestion> =
        (0 until (array?.length() ?: 0)).mapNotNull { index -> array?.optJSONObject(index)?.let { item ->
            val rawItems = item.optJSONArray("questions") ?: error("问答响应缺少 questions")
            val resolution = item.optJSONObject("resolution") ?: error("问答响应缺少 resolution")
            val rawAnswers = resolution.optJSONObject("answers")
            RemoteQuestion(
                id = item.requiredString("questionId"), runId = item.requiredString("runId"),
                version = item.requiredString("questionVersion"),
                operationDigest = item.requiredString("operationDigest"),
                title = item.nullableString("title").orEmpty(), status = item.requiredString("status"),
                expiresAt = item.requiredString("expiresAt"), remoteAllowed = item.optBoolean("remoteAllowed"),
                requiresLocalAction = item.optBoolean("requiresLocalAction"),
                allowCancel = item.optBoolean("allowCancel"),
                items = (0 until rawItems.length()).map { itemIndex ->
                    val question = rawItems.getJSONObject(itemIndex)
                    val options = question.optJSONArray("options") ?: JSONArray()
                    RemoteQuestionItem(
                        id = question.requiredString("questionId"),
                        header = question.nullableString("header").orEmpty(),
                        question = question.requiredString("question"),
                        options = (0 until options.length()).map { optionIndex ->
                            val option = options.getJSONObject(optionIndex)
                            RemoteQuestionOption(option.requiredString("label"), option.nullableString("description"))
                        },
                        multiSelect = question.optBoolean("multiSelect"),
                        isOther = question.optBoolean("isOther"), allowSkip = question.optBoolean("allowSkip"),
                    )
                },
                resolution = RemoteQuestionResolution(
                    phase = resolution.requiredString("phase"), source = resolution.nullableString("source"),
                    answeredAt = resolution.nullableString("answeredAt"),
                    answers = rawAnswers?.keys()?.asSequence()?.associateWith { id ->
                        val values = rawAnswers.optJSONArray(id) ?: JSONArray()
                        (0 until values.length()).map { values.getString(it) }
                    },
                ),
            )
        } }

    private fun parseMessage(item: JSONObject): RemoteMessageItem {
        val isReference = item.optString("type") == "reference"
        val preview = item.nullableString("preview").orEmpty()
        val rawBlocks = item.optJSONArray("blocks")
        val blocks = (0 until (rawBlocks?.length() ?: 0)).mapNotNull { index ->
            rawBlocks?.optJSONObject(index)?.let { block ->
                val reference = RemoteReplyContentAssembly.parseReference(block.opt("contentRef"))
                // Quarantine a broken optional reference, not the neighboring final answer.
                if (!block.isNull("contentRef") && reference == null) {
                    return@let RemoteContentBlock("notice", "部分内容暂时无法读取，请刷新重试。", null)
                }
                RemoteContentBlock(
                    type = block.optString("type"),
                    text = block.nullableString("text"),
                    name = block.nullableString("name"),
                    blockId = block.nullableString("blockId"),
                    toolCallId = block.nullableString("toolCallId"),
                    toolName = block.nullableString("toolName"),
                    contentRef = reference,
                    displayKind = block.optJSONObject("display")?.nullableString("kind"),
                    displayStatus = block.optJSONObject("display")?.nullableString("status"),
                    displayMode = block.optJSONObject("display")?.nullableString("mode"),
                    artifactId = block.nullableString("artifactId"),
                    artifactVersion = block.nullableString("artifactVersion"),
                    assetId = block.nullableString("assetId"),
                    assetVersion = block.nullableString("assetVersion"),
                    referenceMode = block.nullableString("referenceMode"),
                    version = block.nullableString("version"),
                    intent = block.nullableString("intent"),
                    mimeType = block.nullableString("mimeType"),
                    sizeBytes = block.nullableString("sizeBytes"),
                    availability = block.nullableString("availability"),
                    reason = block.nullableString("reason"),
                )
            }
        }
        return RemoteMessageItem(
            id = item.requiredString("messageId"),
            ordinal = item.requiredString("ordinal"),
            revision = item.requiredString("revision"),
            role = item.nullableString("role") ?: "unknown",
            turnUsage = if (item.optString("role") == "user") RemoteTaskCredits.turn(item.optJSONObject("turnUsage")) else null,
            body = blocks.mapNotNull { it.text }.joinToString("\n").ifBlank {
                preview.ifBlank { if (isReference) "正文待加载" else "暂无可显示的内容" }
            },
            isReference = isReference,
            blocks = blocks,
            status = item.nullableString("status").orEmpty(),
            contentState = item.nullableString("contentState").orEmpty(),
            runId = item.nullableString("runId"),
            createdAt = item.nullableString("createdAt").orEmpty(),
            preview = preview,
            commandId = item.nullableString("commandId"),
            displayOrdinal = item.nullableString("displayOrdinal"),
            contentUnavailableReason = item.nullableString("contentUnavailableReason"),
            modelDisplayName = item.optJSONObject("inputModel")?.nullableString("displayName")
                ?.trim()?.takeIf { it.isNotEmpty() },
        )
    }

    private fun authenticate(owner: LoginUser, session: AuthSession): String {
        environmentScope.requireCurrent()
        return LoginGateway.businessAccessToken(app, owner, session).also { environmentScope.requireCurrent() }
    }

    private fun parseDesktop(item: JSONObject): RemoteDesktop {
        val grant = item.optJSONObject("grant")
        val permissions = grant?.optJSONArray("permissions")
        val capabilities = item.optJSONArray("capabilities")
        return RemoteDesktop(
            id = item.requiredString("deviceId"),
            name = item.optString("name"),
            hostName = item.nullableString("hostName"),
            instanceLabel = item.nullableString("instanceLabel"),
            connectionStatus = item.optString("connectionStatus", "unknown"),
            blockReason = item.nullableString("connectionBlockReason"),
            remoteEnabled = item.optBoolean("remoteEnabled"),
            grantActive = grant?.optString("status") == "active",
            hasReadAccess = grant?.optString("status") == "active" &&
                (0 until (permissions?.length() ?: 0)).any { permissions?.optString(it) == "sessions:read" },
            hasControlAccess = grant?.optString("status") == "active" &&
                (0 until (permissions?.length() ?: 0)).any { permissions?.optString(it) == "sessions:control" },
            grantId = grant?.nullableString("grantId"),
            grantedPermissions = (0 until (permissions?.length() ?: 0)).mapNotNull {
                permissions?.optString(it)?.takeIf(String::isNotBlank)
            }.toSet(),
            protocolVersion = item.optInt("protocolVersion"),
            capabilities = (0 until (capabilities?.length() ?: 0)).mapNotNull {
                capabilities?.optString(it)?.takeIf(String::isNotBlank)
            }.toSet(),
            syncStatus = item.optString("syncStatus"),
            lastSeenAt = item.nullableString("lastSeenAt"),
            platform = item.nullableString("platform"),
            appVersion = item.nullableString("appVersion"),
            metadataVersion = RemoteSessionReadState.decimal(item.nullableString("metadataVersion")),
            historySummary = RemoteHistorySummary.parse(item.optJSONObject("historySummary"))
                ?.takeIf { item.optString("registrationStatus") == "active" },
        )
    }

    private fun fetchPages(token: String, credential: String): RemoteDesktopSnapshot {
        val items = mutableListOf<RemoteDesktop>()
        val seen = mutableSetOf<String>()
        var cursor: String? = null
        var onlineSlots: Int? = null
        repeat(20) {
            val query = if (cursor == null) "?kind=desktop&limit=100" else
                "?kind=desktop&limit=100&cursor=${java.net.URLEncoder.encode(cursor, "UTF-8")}"
            val coverage = if (historyNegotiated) "&historyCoverage=1" else ""
            val page = get("/api/remote/v1/devices$query$coverage", token, credential)
            val array = page.optJSONArray("items") ?: error("电脑列表响应缺少 items")
            for (index in 0 until array.length()) {
                val item = array.getJSONObject(index)
                items += parseDesktop(item)
            }
            val quota = page.optJSONObject("quota")
            onlineSlots = quota?.optInt("onlineSlotsUsed")?.takeIf { quota.has("onlineSlotsUsed") && !quota.isNull("onlineSlotsUsed") }
            val next = page.nullableString("nextCursor")
            if (next.isNullOrBlank()) return RemoteDesktopSnapshot(
                items, onlineSlots,
                quota?.optInt("registeredDesktops")?.takeIf { quota.has("registeredDesktops") },
                quota?.optInt("maxRegisteredDesktops")?.takeIf { quota.has("maxRegisteredDesktops") },
                quota?.optInt("maxOnlineDesktops")?.takeIf { quota.has("maxOnlineDesktops") },
            )
            check(seen.add(next)) { "电脑列表分页游标重复" }
            cursor = next
        }
        error("电脑列表分页过多，请稍后重试")
    }

    private fun get(path: String, token: String, credential: String? = null) =
        request("GET", path, null, token, credential, null)

    private fun getBytes(path: String, token: String, credential: String, maximumBytes: Int): ByteArray {
        require(path.startsWith("/api/") && !path.contains(".."))
        check(!protocolGate.isBlocked) { "远控环境版本未就绪，请更新服务端和桌面端后重试" }
        environmentScope.requireCurrent()
        val connection = businessUrl(baseUrl, path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Accept", "application/octet-stream")
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("X-Remote-Device-Credential", credential)
            if (projectionVersion > 1) {
                connection.setRequestProperty("X-Remote-Projection-Version", projectionVersion.toString())
            }
            applySyncTargetHeaders(connection)
            val status = connection.responseCode
            environmentScope.requireCurrent()
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    environmentScope.requireCurrent()
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(output.size() + count <= maximumBytes) { "图片预览过大，请在电脑查看" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: ByteArray(0)
            if (status !in 200..299) {
                environmentScope.requireCurrent()
                val envelope = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull()
                throw apiException(status, envelope, "图片预览加载失败（HTTP $status）")
            }
            check(bytes.isNotEmpty()) { "图片预览为空" }
            return bytes
        } finally {
            connection.disconnect()
        }
    }

    private fun downloadProtectedFile(
        cacheIdentity: List<String>, path: String, displayName: String, mimeType: String,
        expectedSize: Long, expectedSha256: String, progress: ((Int) -> Unit)? = null,
    ): RemoteDownloadedFile {
        val token = checkNotNull(accessToken)
        val credential = checkNotNull(deviceCredential)
        check(!protocolGate.isBlocked) { "远控环境版本未就绪，请更新服务端和桌面端后重试" }
        val owner = checkNotNull(activeOwner)
        val root = File(app.cacheDir, "remote-downloads/${environmentScope.environment.name}/${sha256(owner.toByteArray())}").apply { mkdirs() }
        check(root.usableSpace > expectedSize + 5L * 1024 * 1024) { "设备存储空间不足" }
        val key = sha256(cacheIdentity.joinToString("\u0000").toByteArray())
        val extension = displayName.substringAfterLast('.', "").lowercase().takeIf {
            it.matches(Regex("^[a-z0-9]{1,10}$"))
        }?.let { ".$it" }.orEmpty()
        val final = File(root, "$key$extension")
        StorageFileMaintenance.protect(final)
        if (final.isFile && final.length() == expectedSize && sha256(final) == expectedSha256) {
            return RemoteDownloadedFile(final, mimeType, displayName.take(128))
        }
        val part = File(root, "$key.part")
        val etagFile = File(root, "$key.etag")
        if (part.length() > expectedSize) part.delete()
        var offset = part.length()
        var etag = etagFile.takeIf(File::isFile)?.readText()?.takeIf(String::isNotBlank)
        var lastPercent = -1
        while (offset < expectedSize) {
            val end = minOf(expectedSize - 1, offset + 4L * 1024 * 1024 - 1)
            val usesRange = offset > 0 || expectedSize > 4L * 1024 * 1024
            environmentScope.requireCurrent()
            val connection = businessUrl(baseUrl, path).openConnection() as HttpURLConnection
            try {
                connection.requestMethod = "GET"; connection.connectTimeout = 20_000; connection.readTimeout = 30_000
                connection.useCaches = false; connection.instanceFollowRedirects = false
                connection.setRequestProperty("Authorization", "Bearer $token")
                connection.setRequestProperty("X-Remote-Device-Credential", credential)
                connection.setRequestProperty("X-Remote-Projection-Version", projectionVersion.toString())
                applySyncTargetHeaders(connection)
                // Ranges and Content-Length describe the original file bytes.
                connection.setRequestProperty("Accept-Encoding", "identity")
                connection.setRequestProperty("Accept", mimeType)
                if (usesRange) connection.setRequestProperty("Range", "bytes=$offset-$end")
                val status = connection.responseCode
                environmentScope.requireCurrent()
                if (status == 403) { part.delete(); final.delete(); etagFile.delete() }
                if (!((usesRange && status == 206) || (!usesRange && status == 200))) {
                    val errorBytes = connection.errorStream?.use { it.readBytes().take(1_048_576).toByteArray() }
                        ?: ByteArray(0)
                    environmentScope.requireCurrent()
                    val envelope = runCatching { JSONObject(String(errorBytes, Charsets.UTF_8)) }.getOrNull()
                    throw apiException(status, envelope, "文件下载响应无效（HTTP $status）")
                }
                check((usesRange && status == 206) || (!usesRange && status == 200)) { "文件下载响应无效" }
                check(connection.getHeaderField("X-Content-Type-Options")?.equals("nosniff", true) == true) { "文件响应缺少安全标记" }
                check(connection.contentType?.substringBefore(';')?.equals(mimeType, true) == true) { "文件类型校验失败" }
                val responseEtag = connection.getHeaderField("ETag")?.takeIf(String::isNotBlank)
                    ?: error("文件响应缺少 ETag")
                if (etag != null && etag != responseEtag) {
                    part.delete(); etagFile.delete(); offset = 0; etag = null; continue
                }
                if (usesRange) check(connection.getHeaderField("Content-Range") == "bytes $offset-$end/$expectedSize") {
                    "文件分片范围无效"
                }
                val expectedChunk = end - offset + 1
                check(connection.contentLengthLong == expectedChunk) { "文件分片长度无效" }
                FileOutputStream(part, true).use { output ->
                    connection.inputStream.use { input ->
                        val buffer = ByteArray(8192); var received = 0L
                        while (true) {
                            environmentScope.requireCurrent()
                            val count = input.read(buffer); if (count < 0) break
                            received += count; check(received <= expectedChunk) { "文件分片超限" }
                            output.write(buffer, 0, count)
                            if (progress != null) {
                                val percent = ((offset + received) * 100 / expectedSize).toInt().coerceIn(1, 99)
                                if (percent != lastPercent) { lastPercent = percent; progress(percent) }
                            }
                        }
                        check(received == expectedChunk) { "文件分片不完整" }
                    }
                }
                etag = responseEtag; etagFile.writeText(responseEtag); offset = part.length()
            } finally { connection.disconnect() }
        }
        check(part.length() == expectedSize && sha256(part) == expectedSha256) {
            part.delete(); etagFile.delete(); "文件摘要校验失败"
        }
        if (final.exists()) final.delete()
        check(part.renameTo(final)) { "文件保存失败" }
        etagFile.delete()
        return RemoteDownloadedFile(final, mimeType, displayName.take(128))
    }

    private fun post(path: String, body: JSONObject, token: String? = null,
                     credential: String? = null, cookie: String? = null,
                     headers: Map<String, String> = emptyMap(), attribution: TaskAttribution? = null) =
        request("POST", path, body, token, credential, cookie, headers, attribution)

    private fun request(method: String, path: String, body: JSONObject?, token: String?,
                        credential: String?, cookie: String?,
                        headers: Map<String, String> = emptyMap(), attribution: TaskAttribution? = null,
                        pinnedTarget: RemoteSyncTarget? = null, requireReadConnection: (() -> Unit)? = null): JSONObject {
        environmentScope.requireCurrent()
        requireReadConnection?.invoke()
        val owner = authenticationUser
        val session = authenticationSession
        val stamp = identityEpoch
        fun refreshed(rejected: String): String {
            check(owner != null && session != null && identityEpoch == stamp &&
                authenticationUser?.ownerId == owner.ownerId) { "账号已变化，请重新操作" }
            environmentScope.requireCurrent()
            val fresh = LoginGateway.businessAccessToken(app, owner, session, forceRefresh = true, rejectedToken = rejected)
            check(identityEpoch == stamp && authenticationUser?.ownerId == owner.ownerId) { "账号已变化，请重新操作" }
            environmentScope.requireCurrent()
            accessToken = fresh
            return fresh
        }
        // Prepare a usable JWT before mutations; never resend a submitted command or upload.
        var currentToken = if (token != null) accessToken ?: token else null
        if (currentToken != null && businessJWTNeedsRefresh(currentToken)) currentToken = refreshed(currentToken)
        return withBusinessReadRecovery(method, currentToken, idempotentSessionRead = requireReadConnection != null, refresh = { rejected ->
            requireReadConnection?.invoke()
            val fresh = refreshed(rejected)
            Log.i("LobsterRemote", "Business JWT recovered; retrying read once path=${RemoteLogPath.redacted(path)}")
            fresh
        }) { current ->
            val id = if (current != null && identityEpoch == stamp) attribution?.installationId(environmentScope, owner?.ownerId) else null
            val requestHeaders = if (id == null) headers else headers + (AndroidAttribution.INSTALLATION_HEADER to id)
            requireReadConnection?.invoke()
            performRequest(method, path, body, current, credential, cookie, requestHeaders, pinnedTarget)
        }
    }

    private fun performRequest(method: String, path: String, body: JSONObject?, token: String?,
                        credential: String?, cookie: String?,
                        headers: Map<String, String>, pinnedTarget: RemoteSyncTarget?): JSONObject {
        require(path.startsWith("/api/") && !path.contains(".."))
        check(credential == null || !protocolGate.isBlocked) {
            "远控环境版本未就绪，请更新服务端和桌面端后重试"
        }
        environmentScope.requireCurrent()
        val connection = businessUrl(baseUrl, path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = method
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Language", L10n.languageTag)
            headers.forEach(connection::setRequestProperty)
            if (token != null) connection.setRequestProperty("Authorization", "Bearer $token")
            if (credential != null) connection.setRequestProperty("X-Remote-Device-Credential", credential)
            if (path == "/api/remote/v1/capabilities") {
                connection.setRequestProperty("X-Remote-Automation-History", "automation_history_v1")
                connection.setRequestProperty("X-Remote-History", "history_coverage_v1")
            }
            if (cookie != null) connection.setRequestProperty("Cookie", cookie)
            if (projectionVersion > 1 && credential != null) {
                connection.setRequestProperty("X-Remote-Projection-Version", projectionVersion.toString())
            }
            if (credential != null) applySyncTargetHeaders(connection, pinnedTarget ?: syncTarget)
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            environmentScope.requireCurrent()
            FeedbackDiagnostics.record(DiagnosticEvent.REMOTE_RESPONSE, status)
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    environmentScope.requireCurrent()
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(output.size() + count <= 1_048_576) { "远程服务响应过大" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: ByteArray(0)
            environmentScope.requireCurrent()
            val envelopeResult = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }
            val envelope = envelopeResult.getOrElse { error ->
                Log.e(
                    "LobsterRemote",
                    "HTTP payload decoding failed path=${RemoteLogPath.redacted(path)} bytes=${bytes.size} " +
                        "reason=${error.javaClass.simpleName}",
                )
                if (status == 429 || status == 503 || status == 500 && pinnedTarget != null) throw RemoteApiException(status, -1,
                    if (status == 429) "请求频繁，请稍后重试" else "服务尚未就绪，请稍后重试。",
                    retryAfterMs = RemoteRetryAfter.millis(connection.getHeaderField("Retry-After")))
                if (status == 408 || status == 504) {
                    throw RemoteTimeoutResponseException(status, error)
                }
                throw IllegalStateException("远程服务响应格式错误（HTTP $status）", error)
            }
            val code = envelope.optInt("code", -1)
            if (status !in 200..299 || code != 0) {
                Log.w("LobsterRemote", "HTTP request rejected path=${RemoteLogPath.redacted(path)} status=$status code=$code")
                val failure = apiException(status, envelope, "远程服务请求失败（HTTP $status，code $code）")
                if (failure.isReadThrottled || pinnedTarget != null && status in 500..599)
                    throw failure.withRetryAfter(connection.getHeaderField("Retry-After"))
                throw failure
            }
            return envelope.optJSONObject("data") ?: run {
                Log.e(
                    "LobsterRemote",
                    "HTTP payload decoding failed path=${RemoteLogPath.redacted(path)} bytes=${bytes.size} reason=missing_data",
                )
                error("远程服务响应缺少 data")
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun putBytes(
        path: String, body: ByteArray, token: String, credential: String,
        headers: Map<String, String>,
    ): JSONObject {
        require(path.startsWith("/api/") && !path.contains(".."))
        check(!protocolGate.isBlocked) { "远控环境版本未就绪，请更新服务端和桌面端后重试" }
        environmentScope.requireCurrent()
        val connection = businessUrl(baseUrl, path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "PUT"
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(body.size)
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Language", L10n.languageTag)
            connection.setRequestProperty("Content-Type", "application/octet-stream")
            connection.setRequestProperty("Authorization", "Bearer $token")
            connection.setRequestProperty("X-Remote-Device-Credential", credential)
            if (projectionVersion > 1) connection.setRequestProperty("X-Remote-Projection-Version", projectionVersion.toString())
            headers.forEach(connection::setRequestProperty)
            applySyncTargetHeaders(connection)
            connection.outputStream.use { it.write(body) }
            return readEnvelope(connection)
        } finally {
            connection.disconnect()
        }
    }

    private fun readEnvelope(connection: HttpURLConnection): JSONObject {
        val status = connection.responseCode
        environmentScope.requireCurrent()
        val stream = if (status in 200..299) connection.inputStream else connection.errorStream
        val bytes = stream?.use { input ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                environmentScope.requireCurrent()
                val count = input.read(buffer)
                if (count < 0) break
                check(output.size() + count <= 1_048_576) { "远程服务响应过大" }
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        } ?: ByteArray(0)
        val loggedPath = RemoteLogPath.redacted(connection.url.path)
        environmentScope.requireCurrent()
        val envelope = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrElse { error ->
            Log.e(
                "LobsterRemote",
                "HTTP payload decoding failed path=$loggedPath bytes=${bytes.size} " +
                    "reason=${error.javaClass.simpleName}",
            )
            throw IllegalStateException("远程服务响应格式错误（HTTP $status）", error)
        }
        val code = envelope.optInt("code", -1)
        if (status !in 200..299 || code != 0) {
            throw apiException(status, envelope, "远程服务请求失败（HTTP $status，code $code）")
        }
        return envelope.optJSONObject("data") ?: run {
            Log.e(
                "LobsterRemote",
                "HTTP payload decoding failed path=$loggedPath bytes=${bytes.size} reason=missing_data",
            )
            error("远程服务响应缺少 data")
        }
    }

    private fun applySyncTargetHeaders(connection: HttpURLConnection, expected: RemoteSyncTarget? = syncTarget) {
        val target = checkNotNull(expected) { "服务数据身份校验失败，请稍后重试。" }
        RemoteSyncTargetHeaders.protected(emptyMap(), target).forEach(connection::setRequestProperty)
    }

    private fun apiException(status: Int, envelope: JSONObject?, fallback: String): RemoteApiException {
        val code = envelope?.optInt("code", -1) ?: -1
        if (code == 47009) protocolGate.protocolUnsupported()
        if (status == 409 && code == 47039) RemoteSyncTargetEvents.notifyChanged()
        val message = envelope?.optString("message")?.takeIf(String::isNotBlank)?.take(160)
        val details = envelope?.optJSONObject("data")
        return RemoteApiException(
            status,
            code,
            when (code) {
                47009 -> "远控环境版本未就绪，请更新服务端和桌面端后重试"
                47039 -> "服务数据已更新，正在重新连接。"
                else -> RemoteApiErrorPresentation.message(message, fallback)
            },
            details?.nullableString("reasonDetail"),
            details?.optInt("retryAfterMs")?.takeIf {
                details.has("retryAfterMs") && !details.isNull("retryAfterMs")
            },
            reason = details?.nullableString("reason"),
            retryable = details?.optBoolean("retryable")?.takeUnless { details.isNull("retryable") },
            limitKind = details?.nullableString("limitKind"),
        )
    }

    private fun JSONObject.requiredString(name: String): String =
        nullableString(name)?.takeIf(String::isNotBlank) ?: error("远程服务响应缺少 $name")

    // Keep an explicit empty version distinct from a missing one, including in older cached responses.
    private fun JSONObject.agentVersionString(): String? =
        if (isNull("version")) null else optString("version")

    private fun JSONObject.nullableString(name: String): String? =
        if (isNull(name)) null else optString(name).takeIf(String::isNotBlank)

    private fun JSONObject.requiredLongString(name: String): Long =
        requiredString(name).toLongOrNull() ?: error("远程服务响应中的 $name 无效")

    private fun encode(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private fun sha256(value: ByteArray): String = MessageDigest.getInstance("SHA-256")
        .digest(value).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                environmentScope.requireCurrent()
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}

private data class RemoteMobileIdentity(val installationId: String, val deviceKey: String)

/** Account-scoped mobile identity encrypted with Android Keystore before registration. */
private class RemoteMobileIdentityStore(context: Context) {
    private val prefs = context.getSharedPreferences("remote_mobile_identity_v2_${AppConfiguration.environment.name}", Context.MODE_PRIVATE)

    private companion object {
        val identityLock = Any()
    }

    fun getOrCreate(owner: String): RemoteMobileIdentity = synchronized(identityLock) {
        try {
            readOrCreate(owner)
        } catch (failure: Exception) {
            throw IllegalStateException("手机设备身份暂时不可用，请解锁手机后重试。", failure)
        }
    }

    private fun readOrCreate(owner: String): RemoteMobileIdentity {
        val slot = MessageDigest.getInstance("SHA-256").digest(owner.toByteArray()).joinToString("") {
            "%02x".format(it.toInt() and 0xff)
        }
        prefs.getString(slot, null)?.let { encrypted ->
            val json = JSONObject(decrypt(encrypted))
            val id = json.getString("installationId")
            val secret = json.getString("deviceKey")
            require(UUID.fromString(id).toString().equals(id, ignoreCase = true) && secret.isNotBlank())
            return RemoteMobileIdentity(id, secret)
        }
        val randomBytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val identity = RemoteMobileIdentity(
            UUID.randomUUID().toString().lowercase(),
            Base64.encodeToString(randomBytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING),
        )
        val json = JSONObject().put("installationId", identity.installationId)
            .put("deviceKey", identity.deviceKey)
        check(prefs.edit().putString(slot, encrypt(json.toString())).commit()) { "手机设备身份保存失败" }
        return identity
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()), Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12) { "手机设备身份损坏" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }

    private fun key(create: Boolean = true): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("lobster_remote_mobile_v1", null) as? SecretKey)?.let { return it }
        check(create && prefs.all.isEmpty()) { "手机设备身份暂时不可用，请解锁手机后重试。" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("lobster_remote_mobile_v1",
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }
}

/** Keep confirmed removals through missing/failed presence reads until a new version supersedes them. */
internal fun reconcileDisconnectedDevices(
    confirmed: Map<String, String>, snapshot: RemoteDeviceConnectionSnapshot?,
): Map<String, String> = confirmed.toMutableMap().apply {
    snapshot?.connections?.forEach { connection ->
        if (connection.connectionState == "removed") put(connection.deviceId, connection.connectionVersion)
        else if (containsKey(connection.deviceId) && get(connection.deviceId) != connection.connectionVersion)
            remove(connection.deviceId)
    }
}

internal fun RemoteSessionSummary.reflectsPermissionChange(target: RemoteSessionSummary, preset: String): Boolean {
    val before = target.controlVersion?.toLongOrNull() ?: return false
    val after = controlVersion?.toLongOrNull() ?: return false
    return id == target.id && deviceId == target.deviceId && after > before && permissionPreset == preset
}

internal fun desktopPermissionDefault(capabilities: Set<String>): String? {
    val prefix = "permission.default."
    return capabilities.singleOrNull { it.startsWith(prefix) }?.removePrefix(prefix)
        ?.takeIf { it in sessionPermissionLabels }
}

internal val sessionPermissionLabels = mapOf(
    "read-only" to "仅可查看",
    "workspace-write" to "工作区内修改",
    "danger-full-access" to "完全权限",
)
