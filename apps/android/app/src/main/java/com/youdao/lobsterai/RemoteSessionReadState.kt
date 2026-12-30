package com.youdao.lobsterai

import java.time.Instant

internal data class RemoteReadReceipt(val deviceId: String, val sessionId: String, val runId: String)

internal val RemoteSessionSummary.hasVersionedRun: Boolean
    get() = runPresence == RemoteRunPresence.PRESENT && !runId.isNullOrBlank() && !runStatus.isNullOrBlank() &&
        RemoteSessionReadState.decimal(runStatusVersion) != null && RemoteSessionReadState.decimal(controlVersion) != null &&
        RemoteSessionReadState.decimal(latestSeq) != null

/** Per-account read watermarks. A catalog page is never a deletion signal. */
internal class RemoteSessionReadState(
    var baseline: Instant? = null,
    val entries: MutableMap<String, Entry> = mutableMapOf(),
) {
    data class Entry(
        val sessionId: String, val deviceId: String, val runId: String?,
        val statusVersion: String, val controlVersion: String, val latestSeq: String,
        val completed: Boolean, val unread: Boolean, val failed: Boolean = false, val failedUnread: Boolean = false,
        val pendingRead: Boolean = false,
    ) {
        val receipt: RemoteReadReceipt? get() = if (completed && runId != null)
            RemoteReadReceipt(deviceId, sessionId, runId) else null
    }

    // A socket receipt can arrive before the corresponding completion or even the first catalog.
    private val earlyReads = linkedSetOf<RemoteReadReceipt>()

    fun forgetReceipts(sessionId: String?, deviceId: String?) {
        earlyReads.removeAll { (sessionId == null || it.sessionId == sessionId) &&
            (deviceId == null || it.deviceId == deviceId) }
    }

    fun receive(receipt: RemoteReadReceipt, allowEarly: Boolean = false): Entry? {
        val entry = entries[receipt.sessionId]
        if (entry == null || entry.receipt != receipt) {
            if (allowEarly && earlyReads.add(receipt) && earlyReads.size > 256) earlyReads.remove(earlyReads.first())
            return null
        }
        if (!entry.unread && !entry.pendingRead) return null
        return entry.copy(unread = false, pendingRead = false).also { entries[it.sessionId] = it }
    }

    val unreadIDs: Set<String> get() = entries.values.filter { it.unread }.mapTo(mutableSetOf()) { it.sessionId }

    val failedUnreadIDs: Set<String> get() = entries.values.filter { it.failedUnread }.mapTo(mutableSetOf()) { it.sessionId }

    fun observe(session: RemoteSessionSummary, read: Boolean = false, locallyCreated: Boolean = false,
                queueRead: Boolean = true): Entry? {
        val receipt = session.runId?.let { RemoteReadReceipt(session.deviceId, session.id, it) }
        val observed = update(session, read, locallyCreated, queueRead)
        // A slow catalog may carry a valid receipt but older versions. Never roll back the watermark.
        if (receipt != null && (session.lastReadRunId == receipt.runId || receipt in earlyReads) &&
            entries[session.id]?.receipt == receipt) {
            earlyReads.remove(receipt)
            return receive(receipt) ?: observed
        }
        return observed
    }

    private fun update(session: RemoteSessionSummary, read: Boolean, locallyCreated: Boolean, queueRead: Boolean): Entry? {
        val since = baseline ?: return null
        if (session.runStatus != null && session.runId == null) return null
        val control = decimal(session.controlVersion) ?: return null
        val seq = decimal(session.latestSeq) ?: return null
        val status = if (session.runId != null) decimal(session.runStatusVersion) ?: return null else "0"
        if (session.id.isBlank() || session.deviceId.isBlank() || session.runId?.isBlank() == true) return null
        val completed = if (session.runId != null) session.runStatus == "succeeded" else session.localStatus == "completed"
        val failed = isFailed(session)
        val old = entries[session.id]
        val fillsLegacyRun = old != null && old.runId == null && session.hasVersionedRun &&
            control == old.controlVersion && seq == old.latestSeq
        if (old != null) {
            if (old.runId != null && session.runPresence == RemoteRunPresence.MISSING && session.runId == null) return null
            if (old.deviceId != session.deviceId || (compare(control, old.controlVersion) ?: return null) < 0 ||
                (compare(seq, old.latestSeq) ?: return null) < 0) return null
            if (old.runId == session.runId) {
                if ((compare(status, old.statusVersion) ?: return null) < 0) return null
                // A repaired or delayed projection cannot reopen a terminal run or drop its receipt.
                if ((old.completed || old.failed) && !completed && !failed &&
                    (old.runId != null || status == old.statusVersion && control == old.controlVersion)) return null
            } else if (control == old.controlVersion && seq == old.latestSeq && !fillsLegacyRun) return null
        }
        // A cached/open detail may acknowledge an observed completion, never create one.
        if (read && (old == null || old.runId != session.runId || !(old.completed && completed || old.failed && failed))) return null
        val unread = completed && !read && when {
            old?.completed == true && (old.runId == session.runId || fillsLegacyRun) -> old.unread
            old != null -> true
            else -> locallyCreated || (instant(session.runFinishedAt) ?: instant(session.runStartedAt)
                ?: instant(session.createdAt))?.isAfter(since) == true
        }
        val failedUnread = failed && !read && when {
            old?.failed == true && (old.runId == session.runId || fillsLegacyRun) -> old.failedUnread
            old != null -> old.runId != session.runId || old.statusVersion != status || old.controlVersion != control
            else -> instant(session.runFinishedAt)?.isAfter(since) == true
        }
        val sameState = old != null && old.runId == session.runId && old.statusVersion == status &&
            old.controlVersion == control && old.completed == completed && old.failed == failed
        val pendingRead = completed && session.runId != null && old?.runId == session.runId &&
            (old.pendingRead || (queueRead && read && old.unread))
        val next = Entry(session.id, session.deviceId, session.runId, status, control,
            if (sameState) old!!.latestSeq else seq, completed, unread, failed, failedUnread, pendingRead)
        if (next == old) return null // Message deltas alone must not cause disk writes.
        entries[session.id] = next
        return next
    }

    companion object {
        private fun isFailed(session: RemoteSessionSummary): Boolean = if (session.runId == null) session.localStatus == "error"
            else session.runStatus in setOf("failed", "interrupted", "timed_out")

        fun decimal(value: String?): String? = value?.takeIf { it.isNotEmpty() && it.all { c -> c in '0'..'9' } }
            ?.trimStart('0')?.ifEmpty { "0" }
        fun compare(a: String?, b: String?): Int? {
            val left = decimal(a) ?: return null
            val right = decimal(b) ?: return null
            return if (left.length != right.length) left.length.compareTo(right.length) else left.compareTo(right)
        }
        fun instant(value: String?): Instant? = value?.let { runCatching { Instant.parse(it) }.getOrNull() }

        // Only use the freshly returned page. A later reference or user turn blocks acknowledgement.
        fun latestReplyOnPage(messages: List<RemoteMessageItem>): RemoteMessageItem? =
            messages.lastOrNull { it.isReference || (it.role != "tool" && it.role != "notice") }
                ?.takeIf { !it.isReference && it.role == "assistant" }

        fun canMarkDisplayed(
            session: RemoteSessionSummary, messages: List<RemoteMessageItem>, appliedSeq: String?,
            visible: Boolean, foreground: Boolean, partial: Boolean,
            verifiedPartialReply: RemoteMessageItem? = null,
            contentIsLoaded: (RemoteContentBlock) -> Boolean = { false },
        ): Boolean {
            if (!visible || !foreground || (partial && verifiedPartialReply == null) || (compare(appliedSeq, session.latestSeq) ?: -1) < 0) return false
            if (isFailed(session)) return !partial
            if (messages.any { decimal(it.displayOrdinal ?: it.ordinal) == null }) return false
            val order = RemoteMessageMerge.messageOrder
            val latestUser = messages.filter { it.role == "user" }.maxWithOrNull(order)
            val response = messages.filter {
                !it.isReference && it.role == "assistant" && RemoteConversationTimeline.isVisible(it) &&
                    (it.blocks.isEmpty() || it.blocks.any { block ->
                        block.type !in setOf("thinking", "tool", "tool_input", "tool_output", "notice")
                    }) &&
                    (session.runId == null || it.runId == null || session.runId == it.runId) &&
                    (latestUser == null || order.compare(it, latestUser) > 0)
            }.maxWithOrNull(order) ?: return false
            if (partial) {
                if (response != verifiedPartialReply) return false
                if (session.runId == null) {
                    if (session.runPresence != RemoteRunPresence.EXPLICIT_NULL || session.localStatus != "completed") return false
                } else if (session.runStatus != "succeeded") return false
            }
            // A full page can still end at a legacy reply from the preceding run while final delivery lags.
            if (session.runId != null && response.runId == null && latestUser?.runId != session.runId) {
                val started = instant(session.runStartedAt) ?: return false
                val created = instant(response.createdAt) ?: return false
                if (created < started) return false
            }
            if (response.status != "complete" || response.contentState != "complete") return false
            if (messages.any { it.isReference && order.compare(it, response) > 0 }) return false
            if (response.blocks.any { it.contentRef != null && !contentIsLoaded(it) }) return false
            if (response.blocks.isEmpty()) return response.body.isNotBlank() || response.preview.isNotBlank()
            return response.blocks.any {
                when (it.type) {
                    "text", "markdown" -> it.contentRef != null || !it.text.isNullOrBlank()
                    "artifact" -> !it.artifactId.isNullOrBlank()
                    else -> false
                }
            }
        }
    }
}
