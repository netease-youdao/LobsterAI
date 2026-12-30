package com.youdao.lobsterai

/** Active detail recovery remains independent of catalog pages and WebSocket liveness. */
internal object RemoteDetailRefreshPolicy {
    // Cumulative 2, 7, 17, 37, 77, 137 seconds. A dropped final event must not leave a live spinner.
    val terminalDelays = listOf(2_000L, 5_000L, 10_000L, 20_000L, 40_000L, 60_000L)

    fun needsFinalReply(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): Boolean {
        if (session.runId == null || session.runStatus != "succeeded") return false
        val latestUser = RemoteActivityPresentation.latestUserMessage(messages)
        if (latestUser?.runId != null && latestUser.runId != session.runId) return false
        // A delayed thinking step or model-selection notice must not cover an
        // already displayed answer. Only the current turn can satisfy this wait.
        return messages.none { message ->
            if (message.role != "assistant" || !RemoteConversationTimeline.isVisible(message) ||
                latestUser != null && RemoteMessageMerge.messageOrder.compare(message, latestUser) <= 0 ||
                message.runId != session.runId && !(message.runId == null && latestUser?.runId == session.runId))
                return@none false
            if (message.contentState == "desktop_only" || message.contentUnavailableReason != null) return@none true
            if (message.status == "streaming" || message.isReference) return@none false
            if (message.blocks.isEmpty()) message.body.isNotBlank() || message.preview.isNotBlank()
            else RemoteConversationTimeline.hasTerminalResponseContent(message) ||
                message.blocks.any { it.type == "artifact" || it.type == "image" }
        }
    }

    fun recentTerminal(session: RemoteSessionSummary, now: java.time.Instant): Boolean {
        if (session.runId == null || session.runStatus !in setOf("succeeded", "failed", "cancelled", "interrupted", "timed_out")) return false
        val end = runCatching { java.time.Instant.parse(session.runFinishedAt ?: session.updatedAt) }.getOrNull()
            ?: return false
        return !end.isBefore(now.minusSeconds(180)) && !end.isAfter(now.plusSeconds(60))
    }

    fun intervalMillis(session: RemoteSessionSummary, messages: List<RemoteMessageItem>,
                       awaitingSync: Boolean = false, awaitingCreate: Boolean = false): Long? {
        if (awaitingCreate) return 3_000L
        if (session.runStatus in setOf("cancelling", "reconciling")) return 15_000L
        if (session.runStatus in setOf("starting", "queued", "running")) return 6_000L
        val latestUser = RemoteActivityPresentation.latestUserMessage(messages)
        if (messages.any { !it.isReference && it.role != "user" &&
                RemoteActivityPresentation.showsStreamingIndicator(it, session, latestUser) }) return 6_000L
        return if (awaitingSync) 6_000L else null
    }

    fun catalogIsAhead(summary: RemoteSessionSummary, detail: RemoteSessionSummary, lastAppliedSeq: String?): Boolean {
        if (summary.id != detail.id || summary.deviceId != detail.deviceId) return false
        fun compare(left: String?, right: String?): Int? {
            val lhs = left?.toBigIntegerOrNull() ?: return null
            val rhs = right?.toBigIntegerOrNull() ?: return null
            return lhs.compareTo(rhs)
        }
        val seq = compare(summary.latestSeq, lastAppliedSeq)
        val control = compare(summary.controlVersion, detail.controlVersion)
        if (seq == 1 || control == 1) return true
        if (control != 0 || summary.runId == null) return false
        if (detail.runId == null) return seq != -1
        return summary.runId == detail.runId && compare(summary.runStatusVersion, detail.runStatusVersion) == 1
    }

    // A changed session may be outside the currently filtered/first catalog page.
    fun catalogHintNeedsDetail(deviceId: String?, resource: String?, session: RemoteSessionSummary?, sessionId: String? = null): Boolean {
        if (session == null || session.id.startsWith("pending:")) return false
        if (!deviceId.isNullOrBlank() && deviceId != session.deviceId) return false
        if (!sessionId.isNullOrBlank() && sessionId != session.id && (resource == null || resource == "sessions")) return false
        val plan = RemoteCatalogRefreshPlan.hint(deviceId, resource)
        return plan.full || plan.sessions
    }
}
