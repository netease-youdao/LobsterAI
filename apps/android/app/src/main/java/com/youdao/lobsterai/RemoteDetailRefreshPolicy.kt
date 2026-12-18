package com.youdao.lobsterai

/** Active detail recovery remains independent of catalog pages and WebSocket liveness. */
internal object RemoteDetailRefreshPolicy {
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
