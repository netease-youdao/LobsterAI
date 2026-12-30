package com.youdao.lobsterai

import java.time.Instant

internal data class RemoteApprovalResolution(
    val phase: String,
    val source: String?,
    val confirmedDecision: String?,
    val confirmedAt: String?,
) {
    val isStructurallyValid: Boolean get() =
        phase.isNotBlank() &&
            (confirmedDecision == null) == (confirmedAt == null) &&
            (confirmedDecision == null || confirmedDecision in setOf("approve", "deny")) &&
            (confirmedAt == null || runCatching { Instant.parse(confirmedAt) }.isSuccess)

    companion object {
        fun decode(json: org.json.JSONObject, legacyCache: Boolean = false): RemoteApprovalResolution {
            fun optional(name: String): String? {
                require(legacyCache || json.has(name)) { "Missing approval resolution field: $name" }
                return if (json.isNull(name)) null else json.get(name) as? String ?: error("Invalid approval resolution field: $name")
            }
            val phase = json.opt("phase") as? String ?: error("Missing approval resolution phase")
            return RemoteApprovalResolution(phase, optional("source"), optional("confirmedDecision"), optional("confirmedAt"))
                .also { require(it.isStructurallyValid) { "Invalid approval resolution" } }
        }
    }
}

internal data class RemoteApproval(
    val id: String,
    val runId: String,
    val version: String,
    val title: String,
    val summary: String,
    val operationDigest: String,
    val remoteAllowed: Boolean,
    val requiresLocalAction: Boolean,
    val expiresAt: String?,
    val status: String,
    val resolution: RemoteApprovalResolution?,
    val summaryTruncated: Boolean = false,
) {
    val pendingForDisplay: Boolean get() = status == "pending" && resolution?.phase != "finished"
}

internal object RemoteApprovalPolicy {
    fun canRespond(
        approval: RemoteApproval,
        serverCapabilities: Set<String>,
        desktop: RemoteDesktop,
        sessionControlEnabled: Boolean,
        remoteApprovalEnabled: Boolean,
        currentRunId: String?,
        hasPendingLocalCommand: Boolean,
        now: Instant = Instant.now(),
    ): Boolean =
        "approval_dual_control_v1" in serverCapabilities &&
            "approval_dual_control_v1" in desktop.capabilities && "approval.respond" in desktop.capabilities &&
            sessionControlEnabled && remoteApprovalEnabled && desktop.isOnline && desktop.remoteEnabled &&
            desktop.hasControlAccess && approval.status == "pending" && approval.resolution?.phase == "idle" &&
            approval.resolution?.isStructurallyValid == true && approval.remoteAllowed && !approval.requiresLocalAction && !approval.summaryTruncated &&
            approval.runId == currentRunId && !hasPendingLocalCommand &&
            approval.expiresAt?.let { runCatching { Instant.parse(it).isAfter(now) }.getOrDefault(false) } == true

    fun merge(current: List<RemoteApproval>, incoming: List<RemoteApproval>, completeSnapshot: Boolean = false): List<RemoteApproval> {
        val values = current.associateBy { it.id }.toMutableMap()
        if (completeSnapshot) {
            // Only a fully paginated snapshot can close an absent pending request.
            // Keep terminal versions so a late partial update cannot reopen one.
            val incomingIds = incoming.mapTo(mutableSetOf()) { it.id }
            values.entries.removeAll { (id, approval) -> approval.pendingForDisplay && id !in incomingIds }
        }
        incoming.forEach { candidate ->
            val existing = values[candidate.id]
            if (existing == null) values[candidate.id] = candidate
            else {
                val oldVersion = existing.version.toBigIntegerOrNull()
                val newVersion = candidate.version.toBigIntegerOrNull()
                val decisionsConflict = existing.resolution?.confirmedDecision != null &&
                    candidate.resolution?.confirmedDecision != null &&
                    existing.resolution.confirmedDecision != candidate.resolution.confirmedDecision
                if ((existing.status == "pending" || candidate.status != "pending") &&
                    oldVersion != null && newVersion != null && newVersion > oldVersion && !decisionsConflict) {
                    values[candidate.id] = candidate
                }
            }
        }
        return values.values.sortedBy { it.id }
    }

    fun statusLabel(approval: RemoteApproval, currentRunId: String? = approval.runId, now: Instant = Instant.now()): String = when (approval.resolution?.phase) {
        "submitting" -> "正在提交"
        "unknown" -> "正在核对处理结果"
        "finished" -> if (approval.resolution.confirmedDecision == "approve") "已允许" else "已拒绝"
        "idle" -> when {
            approval.requiresLocalAction -> "请在电脑处理"
            approval.runId != currentRunId -> "审批已失效"
            approval.expiresAt?.let { runCatching { Instant.parse(it).isAfter(now) }.getOrNull() } == false ->
                "已过期，等待电脑更新"
            approval.expiresAt == null || runCatching { Instant.parse(approval.expiresAt) }.isFailure -> "审批已失效"
            else -> "当前环境暂不支持手机审批"
        }
        else -> "当前环境暂不支持手机审批"
    }
}
