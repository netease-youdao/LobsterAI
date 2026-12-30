package com.youdao.lobsterai

internal data class RemoteControllableRun(val id: String, val status: String)

internal object RemoteRunControlResolver {

    fun currentRun(session: RemoteSessionSummary, pending: RemotePendingSend?,
                   createRunId: String? = null): RemoteControllableRun? {
        if (session.runId != null && !RemoteActivityPresentation.isTerminal(session.runStatus)) {
            return RemoteControllableRun(session.runId, session.runStatus ?: "queued")
        }
        if (createRunId != null && !RemoteActivityPresentation.isTerminal(session.runStatus)) return RemoteControllableRun(createRunId, "queued")
        if (pending == null || pending.sessionId != session.id || pending.isFailure || pending.runId == null) return null
        if (session.runId == pending.runId) return null
        return RemoteControllableRun(pending.runId, "queued")
    }

    fun commandRunIsNewerThanProjection(
        pending: RemotePendingSend,
        commandMessage: RemoteMessageItem,
        projectedSession: RemoteSessionSummary,
        messages: List<RemoteMessageItem>,
    ): Boolean {
        if (commandMessage.isReference || commandMessage.commandId != pending.id ||
            commandMessage.runId != null && pending.runId != null && commandMessage.runId != pending.runId) return true
        val commandRunId = pending.runId ?: commandMessage.runId ?: return projectedSession.runId != null ||
            projectedSession.localStatus !in setOf("completed", "error")
        if (projectedSession.runId == commandRunId) return false
        val projectedRunId = projectedSession.runId ?: return true
        val projectedOrdinal = messages.asSequence()
            .filter { it.role == "user" && it.runId == projectedRunId }
            .map { it.displayOrdinal ?: it.ordinal }
            .maxWithOrNull { left, right -> compareDecimal(left, right) }
            ?: return true
        return compareDecimal(projectedOrdinal, commandMessage.displayOrdinal ?: commandMessage.ordinal) < 0
    }

    private fun compareDecimal(left: String, right: String): Int {
        val lhs = left.toBigIntegerOrNull()
        val rhs = right.toBigIntegerOrNull()
        return if (lhs != null && rhs != null) lhs.compareTo(rhs) else left.compareTo(right)
    }
}

internal object RemoteSendPolicy {

    /** Input schema v2 is available on projection v2 and every newer negotiated projection. */
    fun usesCreateInputV2(
        capabilities: RemoteControlCapabilities,
        input: RemoteInputCapabilities?,
    ): Boolean = capabilities.projectionVersion >= 2 && input != null &&
        2 in input.schemaVersions && input.textInput && input.modelSelection &&
        input.createSupported && input.createAvailable

    fun supportsMessageInputV2(
        capabilities: RemoteControlCapabilities,
        input: RemoteInputCapabilities?,
    ): Boolean = capabilities.projectionVersion >= 2 && input != null &&
        2 in input.schemaVersions && input.textInput && input.modelSelection &&
        input.sendSupported

    fun usesMessageInputV2(
        capabilities: RemoteControlCapabilities,
        input: RemoteInputCapabilities?,
    ): Boolean = supportsMessageInputV2(capabilities, input) && input?.sendAvailable == true

    /** A null reason means the iOS-equivalent control preconditions are met. */
    fun unavailableReason(
        session: RemoteSessionSummary,
        device: RemoteDesktop?,
        capabilities: RemoteControlCapabilities?,
        pending: RemotePendingSend?,
        effectiveRunStatus: String? = session.runStatus,
    ): String? = when {
        capabilities == null -> "正在确认远程控制能力"
        !capabilities.canSendText || capabilities.maxTextBytes <= 0 -> "当前服务不支持文字续聊"
        device == null -> "电脑状态尚未同步"
        device.id != session.deviceId -> "当前会话暂不可控制"
        device.blockReason == "DEVICE_RETIRED" -> "电脑已移除"
        !device.remoteEnabled || device.blockReason == "REMOTE_DISABLED" -> "电脑端已关闭远控，无法继续对话"
        device.blockReason != null || device.protocolVersion != 1 -> "当前电脑暂不可用"
        device.connectionStatus == "offline" -> "电脑离线，草稿会保留"
        !device.isOnline -> "连接状态未知"
        !device.grantActive || !device.hasReadAccess || !device.hasControlAccess ||
            "session.continue" !in device.capabilities -> "当前会话暂不可控制"
        session.controlVersion?.toBigIntegerOrNull()?.signum() == -1 ||
            session.controlVersion?.toBigIntegerOrNull() == null -> "会话控制状态尚未同步"
        pending != null && !pending.isFailure && (pending.status != "applied" ||
            pending.runId == null || pending.runId != session.runId) -> "上一条消息仍在确认中"
        effectiveRunStatus == "waiting_approval" -> "任务正在等待确认"
        effectiveRunStatus == "waiting_local" -> "等待电脑确认"
        effectiveRunStatus == "reconciling" -> "正在核对任务状态，请稍候。"
        effectiveRunStatus == "cancelling" -> "正在停止当前任务，草稿会保留"
        effectiveRunStatus != null && !RemoteActivityPresentation.isTerminal(effectiveRunStatus) -> "当前任务执行中，可先输入下一步"
        else -> null
    }
}
