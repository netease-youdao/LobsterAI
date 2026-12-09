package com.youdao.lobsterai

/** Keep phases and precedence in parity with iOS RemoteAgentActivityPhase. */
internal enum class RemoteAgentActivityPhase(val label: String) {
    IDLE("就绪"), QUEUED("等待执行"), THINKING("思考中…"), EXECUTING("执行中…"),
    RESPONDING("正在回复"), WAITING("等待同步或确认"), STOPPING("正在停止"),
    SUCCEEDED("已完成"), FAILED("执行失败"), INTERRUPTED("已中断"), CANCELLED("已停止");
    val moving get() = this in setOf(QUEUED, THINKING, EXECUTING, RESPONDING)
    val inFlight get() = moving || this == WAITING || this == STOPPING
    val period get() = when (this) { EXECUTING -> 1.4; RESPONDING -> 2.2; else -> 3.0 }

    companion object {
        fun resolve(status: String?, pendingProjection: Boolean, interrupted: Boolean,
                    latestBlock: String?, toolStatuses: List<String>, streaming: Boolean): RemoteAgentActivityPhase {
            if (pendingProjection) return if (interrupted) WAITING else QUEUED
            when (status) {
                "succeeded" -> return SUCCEEDED
                "interrupted" -> return INTERRUPTED
                "failed", "timed_out" -> return FAILED
                "cancelled" -> return CANCELLED
                "cancelling" -> return STOPPING
            }
            val active = status in setOf("starting", "queued", "running") || streaming
            if (status == "reconciling" || (interrupted && active)) return WAITING
            if (status in setOf("waiting_user", "waiting_approval", "waiting_local")) return WAITING
            if (!active) return IDLE
            if (toolStatuses.any { it in setOf("waiting_user", "waiting_approval") }) return WAITING
            if (status in setOf("starting", "queued")) return QUEUED
            if (latestBlock == "thinking" && streaming) return THINKING
            if (toolStatuses.any { it in setOf("pending", "queued", "starting", "running") }) return EXECUTING
            if (latestBlock == "thinking") return THINKING
            if (latestBlock == "text" && streaming) return RESPONDING
            return EXECUTING
        }
    }
}
internal data class RemoteAgentActivitySnapshot(val runId: String?, val phase: RemoteAgentActivityPhase, val detailLabel: String? = null)
internal class RemoteAgentActivityTransition {
    private var previous: RemoteAgentActivitySnapshot? = null
    private var observedRunId: String? = null
    data class Event(val start: Boolean, val complete: Boolean)
    fun update(next: RemoteAgentActivitySnapshot): Event {
        val old = previous
        val start = next.phase.moving && old != null && (!old.phase.inFlight ||
            (old.runId != null && next.runId != null && old.runId != next.runId))
        val complete = next.phase == RemoteAgentActivityPhase.SUCCEEDED && next.runId != null &&
            next.runId == observedRunId && old?.phase != RemoteAgentActivityPhase.SUCCEEDED
        observedRunId = if (next.phase.inFlight) next.runId else null
        previous = next
        return Event(start, complete)
    }
}

internal fun remoteAgentActivitySnapshot(
    session: RemoteSessionSummary, messages: List<RemoteMessageItem>, tools: List<RemoteToolState>,
    continuation: RemoteOptimisticContinuation?, pendingProjection: Boolean,
    interrupted: Boolean, stopping: Boolean, deliveryLabel: String? = null,
): RemoteAgentActivitySnapshot {
    val latestUser = RemoteActivityPresentation.latestUserMessage(messages)
    val replies = messages.filter { it.role == "assistant" && !it.isReference &&
        !RemoteActivityPresentation.isSuperseded(it, latestUser) && continuation?.isPreviousResponse(it) != true &&
        (it.runId == null || it.runId == session.runId) }
        .sortedWith(compareBy<RemoteMessageItem> { (it.displayOrdinal ?: it.ordinal).trimStart('0').length }
            .thenBy { (it.displayOrdinal ?: it.ordinal).trimStart('0') })
    val blocks = replies.flatMap { it.blocks }
    val toolIds = blocks.mapNotNull { it.toolCallId }.toSet()
    val currentTools = tools.filter { (session.runId != null && it.runId == session.runId) ||
        (it.runId == null && it.id in toolIds) }
    val status = if (stopping && session.runStatus in setOf("starting", "queued", "running")) "cancelling"
        else session.runStatus ?: if (session.localStatus == "error") "failed" else null
    val phase = RemoteAgentActivityPhase.resolve(status, pendingProjection, interrupted,
        blocks.lastOrNull { it.type in setOf("thinking", "text", "tool_input", "tool_output") }?.type,
        currentTools.map { it.status }, replies.any {
            RemoteActivityPresentation.showsStreamingIndicator(it, session, latestUser, continuation)
        })
    val detail = when (phase) {
        RemoteAgentActivityPhase.EXECUTING -> currentTools.lastOrNull { it.status == "running" }?.let { tool ->
            RemoteActivityPresentation.toolLabel(tool.name, blocks.lastOrNull { it.toolCallId == tool.id }?.text.orEmpty(), true)
        }
        RemoteAgentActivityPhase.WAITING -> when {
            status == "waiting_user" || currentTools.any { it.status == "waiting_user" } -> "待回答"
            status in setOf("waiting_local", "waiting_approval") || currentTools.any { it.status == "waiting_approval" } -> "等待确认"
            else -> null
        }
        else -> null
    }
    return RemoteAgentActivitySnapshot(if (pendingProjection) null else session.runId, phase, if (!interrupted && deliveryLabel != null) deliveryLabel else detail)
}
