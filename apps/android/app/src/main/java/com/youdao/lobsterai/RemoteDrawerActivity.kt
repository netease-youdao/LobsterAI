package com.youdao.lobsterai

/** Display-only timeout. Never cancels a remote run or creates an unread completion. */
internal data class RemoteDrawerActivity(val session: RemoteSessionSummary, val lastProgressMs: Long?) {
    fun isLoading(nowMs: Long): Boolean {
        if (session.runPresence != RemoteRunPresence.PRESENT || session.runId.isNullOrBlank() ||
            RemoteSessionReadState.compare(session.runStatusVersion, "0") == null ||
            session.runStatus !in active || session.runFinishedAt != null) return false
        val progress = lastProgressMs ?: return false
        return nowMs - progress in -60_000L until INACTIVITY_TIMEOUT_MS
    }
    companion object {
        const val INACTIVITY_TIMEOUT_MS = 600_000L
        val active = setOf("starting", "queued", "running", "cancelling", "reconciling")
        fun initial(session: RemoteSessionSummary) = RemoteDrawerActivity(session,
            RemoteSessionReadState.instant(session.updatedAt)?.toEpochMilli())
        fun isPendingLoading(pendingUpdatedAtMs: Long?, nowMs: Long): Boolean {
            val progress = pendingUpdatedAtMs ?: return false
            return nowMs - progress in -60_000L until INACTIVITY_TIMEOUT_MS
        }
    }
}
