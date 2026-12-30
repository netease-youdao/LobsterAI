package com.youdao.lobsterai

import org.json.JSONObject

/** Server counts are optional. A missing summary proves neither completion nor failure. */
internal data class RemoteHistorySummary(val syncing: Int, val partial: Int, val blocked: Int) {
    companion object {
        fun parse(value: JSONObject?): RemoteHistorySummary? {
            if (value == null) return null
            fun count(key: String) = value.optString(key).toIntOrNull()?.takeIf { it >= 0 }
            return RemoteHistorySummary(count("syncing") ?: return null, count("partial") ?: return null,
                count("blocked") ?: return null).takeIf { it.syncing > 0 || it.partial > 0 || it.blocked > 0 }
        }
    }
}

internal fun RemoteSessionSummary.historyNotice(): String? = when (historyState) {
    "syncing" -> if (historyReason == "CHANGES_SINCE_CHECK") "记录有更新，正在重新核对。"
        else "历史仍在同步，可先查看已加载的内容。"
    "partial" -> "部分历史尚未同步，请在电脑检查原会话。"
    "blocked" -> when (historyReason) {
        "CONTROL_BASELINE_REQUIRED" -> "会话状态尚未就绪，请在电脑检查同步进度。"
        "REVIEW_REQUIRED" -> "历史记录需要核对，请在电脑检查原会话。"
        else -> "此会话历史同步受限，请检查原电脑的同步设置。"
    }
    else -> when (syncStatus) {
        "error" -> "此任务的历史同步异常，请在电脑检查原会话。"
        "stale" -> "此任务的历史同步延迟，最新记录可能稍后更新。"
        "syncing" -> "历史仍在同步，可先查看已加载的内容。"
        else -> null
    }
}

internal data class RemoteHistoryCoverage(val seq: String, val manifest: String, val count: Int) {
    companion object {
        fun parse(value: JSONObject?): RemoteHistoryCoverage? {
            if (value == null || value.optString("state") != "verified" ||
                value.opt("inventoryComplete") != true || value.optString("verifiedThrough").isBlank()) return null
            val seq = value.opt("readSeq") as? String ?: return null
            val manifest = value.opt("manifestVersion") as? String ?: return null
            val count = value.optString("messages").toIntOrNull() ?: return null
            if (manifest.isBlank() || count < 0 || RemoteMessageMerge.numericOrder(seq, "0") == null) return null
            return RemoteHistoryCoverage(seq, manifest, count)
        }
    }
}

/** Message-history progress for one detail lifetime. All calls are on the main thread. */
internal class RemoteHistoryPagination {
    var cursor: String? = null
        private set
    var checkpoint: RemoteHistoryCheckpoint? = null
        private set
    var blocked = false
        private set
    private val visited = mutableSetOf<String>()
    private var failures = 0
    private var retryAt = 0L
    private var recoveries = 0
    private var baseline: Pair<String, String>? = null
    private var displayedSeq: String? = null
    private var displayedSummary: RemoteSessionSummary? = null
    private var headSeq: String? = null
    private var scanSeq: String? = null
    private var checkedManifest: String? = null
    private val observed = hashSetOf<String>()
    private var recheck = false
    private var lastScanAt: Long? = null

    private fun identity(version: RemoteReadViewVersion?) =
        version?.let { it.readerGeneration to it.activeSnapshotVersion }

    fun changed(version: RemoteReadViewVersion?) = baseline != identity(version)

    // Both endpoints expose the session's last_seq. Changing route or refreshing a cursor
    // invalidates history, but must not lower the displayed watermark of the same detail.
    fun acceptHead(page: RemoteMessagePage, version: RemoteReadViewVersion?): Boolean {
        val seq = RemoteSessionReadState.decimal(page.historySeq ?: version?.readSeq ?: page.snapshotSeq)
            ?: return false
        if (version != null && RemoteSessionReadState.compare(version.readSeq, seq) != 0) return false
        if (displayedSeq != null && (RemoteSessionReadState.compare(seq, displayedSeq) ?: -1) < 0) return false
        val prior = displayedSummary
        val incoming = page.session
        if (prior != null && incoming != null) {
            if (prior.id != incoming.id || prior.deviceId != incoming.deviceId) return false
            val control = RemoteSessionReadState.compare(incoming.controlVersion, prior.controlVersion)
            if (control != null && control < 0) return false
            if (prior.runId != null && prior.runId == incoming.runId) {
                val status = RemoteSessionReadState.compare(incoming.runStatusVersion, prior.runStatusVersion)
                if (status != null && status < 0) return false
                if (RemoteActivityPresentation.isTerminal(prior.runStatus) &&
                    !RemoteActivityPresentation.isTerminal(incoming.runStatus)) return false
            } else if (prior.runId != null && control == 0 &&
                RemoteSessionReadState.compare(seq, displayedSeq) == 0) return false
        }
        displayedSeq = seq
        if (incoming != null) displayedSummary = incoming
        return true
    }

    // A cursor from a replaced branch may still resolve on an older reader. Reject
    // that response before advancing the cursor or merging its messages and tools.
    fun acceptsPage(page: RemoteMessagePage, version: RemoteReadViewVersion?): Boolean {
        if (changed(version)) return false
        val seq = page.historySeq ?: version?.readSeq ?: return true // Legacy unversioned history
        if (version != null && RemoteSessionReadState.compare(version.readSeq, seq) != 0) return false
        return (RemoteSessionReadState.compare(seq, displayedSeq ?: headSeq ?: "0") ?: -1) >= 0
    }

    fun requestRecheck() { recheck = true }

    /** A null cursor covers only the last scan. Do not discard progress during hot writes. */
    fun refresh(page: RemoteMessagePage, version: RemoteReadViewVersion?, continuous: Boolean,
                previous: List<RemoteMessageItem>, retainedCount: Int, now: Long): Boolean {
        val seq = page.historySeq
        val coverage = page.session?.historyCoverage?.takeIf { it.seq == seq }
        val mismatch = coverage != null && coverage.count != retainedCount && coverage.manifest != checkedManifest
        val advanced = headSeq != seq || page.orderChanged
        val pureAppend = advanced && previous.isNotEmpty() && page.items.any {
            RemoteMessageMerge.messageOrder.compare(it, previous.last()) > 0
        }
        if (advanced && !pureAppend) recheck = true
        if (scanSeq != seq) scanSeq = null
        // A steady stream of appends must not keep restarting a long scan.
        val due = lastScanAt?.let { now - it >= 60_000L } == true && seq != null && seq != lastCheckedSeq
        val previousCheckpoint = checkpoint
        val changedCheckpoint = previousCheckpoint != null && (page.checkpoint == null ||
            previousCheckpoint.key != page.checkpoint.key || previousCheckpoint.epoch != page.checkpoint.epoch ||
            previousCheckpoint.generation != page.checkpoint.generation)
        val pendingValidation = previousCheckpoint?.restored?.isNotEmpty() == true
        val requiresFreshHead = changedCheckpoint && (pendingValidation || previousCheckpoint?.seq == seq)
        val retain = (continuous || pendingValidation) && !changed(version) && !requiresFreshHead &&
            (cursor != null || !(recheck || mismatch || due))
        // Keep walking in memory on hot appends, but never extend a persisted chain across sequences.
        if (retain && changedCheckpoint) checkpoint = null
        if (!retain) {
            baseline = identity(version)
            recheck = false
            scanSeq = seq
            checkedManifest = coverage?.manifest
            observed.clear()
            page.items.mapTo(observed) { it.id }
            lastScanAt = now
            if (page.beforeCursor.isNullOrBlank()) lastCheckedSeq = seq
        }
        headSeq = seq
        if (!retain) checkpoint = page.checkpoint
        snapshot(checkpoint?.next ?: page.beforeCursor, retain)
        if (!retain) checkpoint?.restored?.mapNotNullTo(visited) { it.beforeCursor }
        return retain
    }

    private var lastCheckedSeq: String? = null

    /** Remove missing rows only after a complete walk at one read sequence and reader baseline. */
    fun mergePage(current: List<RemoteMessageItem>, page: RemoteMessagePage): List<RemoteMessageItem> {
        checkpoint = page.checkpoint
        if (scanSeq != page.historySeq || page.orderChanged) {
            scanSeq = null
            recheck = true
        }
        page.items.mapTo(observed) { it.id }
        val merged = if (scanSeq != null) RemoteMessageMerge.readView(current, page)
            else RemoteMessageMerge.history(current, page)
        if (cursor != null || scanSeq == null) return merged
        lastCheckedSeq = scanSeq
        return merged.filter { it.id in observed }
    }

    fun snapshot(beforeCursor: String?, retainCursor: Boolean) {
        if (retainCursor) return
        cursor = beforeCursor?.takeIf(String::isNotBlank)
        visited.clear()
        // A complete snapshot is authoritative; nonterminal snapshots cannot replenish budgets.
        if (cursor == null) retry()
    }

    /** False means a cursor cycle, not the beginning of history. Keep the pending cursor. */
    fun page(requestedCursor: String, beforeCursor: String?): Boolean {
        if (requestedCursor != cursor) return false
        val next = beforeCursor?.takeIf(String::isNotBlank)
        visited.add(requestedCursor)
        if (next != null && next in visited) return false
        cursor = next
        failures = 0
        retryAt = 0
        if (next == null) recoveries = 0
        return true
    }

    fun failed(now: Long, retryAfterMs: Int? = null) {
        failures++
        blocked = failures > 3
        if (!blocked) retryAt = now + maxOf((1L shl failures) * 1_000L, retryAfterMs?.toLong() ?: 0)
    }

    fun remainingDelay(now: Long): Long = (retryAt - now).coerceAtLeast(0)

    fun recoverBaseline(now: Long): Boolean {
        if (blocked || recoveries >= 3) {
            blocked = true
            return false
        }
        recoveries++
        // Back off even when the server instantly repeats an invalid cursor.
        retryAt = maxOf(retryAt, now + (1L shl recoveries) * 1_000L)
        return true
    }

    fun resetBaseline() {
        baseline = null
        checkpoint = null
        headSeq = null
        scanSeq = null
        checkedManifest = null
        lastCheckedSeq = null
        lastScanAt = null
        observed.clear()
        recheck = false
        cursor = null
        visited.clear()
    }

    fun retry() {
        blocked = false
        failures = 0
        retryAt = 0
        recoveries = 0
        visited.clear()
    }

    fun reset() {
        displayedSeq = null
        displayedSummary = null
        resetBaseline()
        retry()
    }
}
