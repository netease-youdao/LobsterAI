package com.youdao.lobsterai

/** Tracks authoritative observations across pages; a missing page is never task completion. */
internal class RemoteBackgroundActivity {
    data class Command(val id: String, val deviceId: String, val sessionId: String?,
        val expectedControlVersion: String?, val result: RemoteCommandResult? = null,
        val updatedAtMs: Long = System.currentTimeMillis(),
        val createsSession: Boolean = sessionId == null && expectedControlVersion == null)
    private var preparing = false
    @Synchronized fun preparing(value: Boolean) { preparing = value; publish() }
    @Synchronized fun abandon(id: String) { commands.remove(id); publish() }
    private val commands = mutableMapOf<String, Command>()
    private val mutableHasWork = kotlinx.coroutines.flow.MutableStateFlow(false)
    val hasWork: kotlinx.coroutines.flow.StateFlow<Boolean> = mutableHasWork
    private val mutablePendingExecutionUpdatedAt = kotlinx.coroutines.flow.MutableStateFlow<Map<String, Long>>(emptyMap())
    val pendingExecutionUpdatedAt: kotlinx.coroutines.flow.StateFlow<Map<String, Long>> = mutablePendingExecutionUpdatedAt
    @Synchronized fun submitted(id: String, deviceId: String, sessionId: String?, control: String?) {
        commands.putIfAbsent(id, Command(id, deviceId, sessionId, control))
        publish()
    }
    @Synchronized fun command(result: RemoteCommandResult, nowMs: Long = System.currentTimeMillis()) {
        val old = commands[result.id] ?: return
        val previous = old.result ?: RemoteCommandResult(old.id, "submitting", "0", null, old.sessionId)
        val receipt = RemoteCommandSubmissionPolicy.merge(previous, result) ?: return
        if (receipt.statusVersion == previous.statusVersion && receipt.status == previous.status &&
            receipt.sessionId == previous.sessionId && receipt.runId == previous.runId) return
        commands[result.id] = old.copy(result = receipt, sessionId = receipt.sessionId,
            updatedAtMs = nowMs)
        publish()
    }
    @Synchronized fun pendingCommands(): List<Command> = commands.values.toList()
    @Synchronized fun locallyCreatedSessionIds(sessions: List<RemoteSessionSummary>): Set<String> {
        if (commands.isEmpty()) return emptySet()
        val creates = commands.values.filter { it.createsSession && it.sessionId != null }
            .associate { it.sessionId to it.deviceId }
        return sessions.filter { creates[it.id] == it.deviceId }.mapTo(mutableSetOf()) { it.id }
    }
    private fun publish() {
        commands.entries.removeAll { (_, command) ->
            val result = command.result
            val session = sessions[command.sessionId]
            when {
                result == null -> false
                result.status in setOf("rejected", "expired") -> true
                session == null || session.deviceId != command.deviceId -> false
                result.runId != null -> observedRuns[session.id]?.contains(result.runId) == true
                result.status != "applied" -> false
                command.createsSession -> !observedRuns[session.id].isNullOrEmpty() || session.hasLegacyTerminalStatus
                else -> (session.hasVersionedRun || session.hasLegacyTerminalStatus) &&
                    (RemoteSessionReadState.compare(session.controlVersion, command.expectedControlVersion) ?: 0) > 0
            }
        }
        val pendingBySession = mutableMapOf<String, Long>()
        commands.values.forEach { command ->
            val sid = command.sessionId ?: return@forEach
            val existing = pendingBySession[sid]
            if (existing == null || command.updatedAtMs > existing) pendingBySession[sid] = command.updatedAtMs
        }
        mutablePendingExecutionUpdatedAt.value = pendingBySession
        mutableHasWork.value = preparing || commands.isNotEmpty() || sessions.values.any { it.runStatus in active }
    }
    private val mutableDrawerActivity = kotlinx.coroutines.flow.MutableStateFlow<Map<String, RemoteDrawerActivity>>(emptyMap())
    val drawerActivity: kotlinx.coroutines.flow.StateFlow<Map<String, RemoteDrawerActivity>> = mutableDrawerActivity
    private val progressSequences = mutableMapOf<String, String>()

    @Synchronized fun recordProgress(sessionId: String, seq: String, nowMs: Long = System.currentTimeMillis()) {
        val previous = mutableDrawerActivity.value[sessionId] ?: return
        if ((RemoteSessionReadState.compare(seq, progressSequences[sessionId] ?: "0") ?: 0) <= 0) return
        progressSequences[sessionId] = seq
        if (previous.session.runStatus in RemoteDrawerActivity.active && previous.session.runFinishedAt == null) {
            mutableDrawerActivity.value = mutableDrawerActivity.value + (sessionId to previous.copy(lastProgressMs = nowMs))
        }
    }

    private val RemoteSessionSummary.hasLegacyTerminalStatus: Boolean
        get() = runId == null && runStatus == null && localStatus in setOf("completed", "error") &&
            RemoteSessionReadState.decimal(controlVersion) != null && RemoteSessionReadState.decimal(latestSeq) != null

    private val observedRuns = mutableMapOf<String, MutableSet<String>>()
    private val sessions = mutableMapOf<String, RemoteSessionSummary>()
    @Synchronized fun observe(items: List<RemoteSessionSummary>, nowMs: Long = System.currentTimeMillis()) {
        val display = mutableDrawerActivity.value.toMutableMap()
        items.forEach { next ->
            val old = sessions[next.id]
            // Omitted run data cannot displace a known run. A legacy new session
            // may only have a versioned local completion, even on the final page.
            if (next.runPresence == RemoteRunPresence.MISSING &&
                (old?.runId != null || !next.hasLegacyTerminalStatus)) return@forEach
            if (old != null) {
                val versions = listOf(next.controlVersion to old.controlVersion,
                    next.latestSeq to old.latestSeq,
                    if (next.runId == old.runId) next.runStatusVersion to old.runStatusVersion else null to null)
                if (next.deviceId != old.deviceId || versions.any { (a, b) -> b != null &&
                    (RemoteSessionReadState.compare(a, b) ?: -1) < 0 }) return@forEach
                if (next.runId != old.runId && next.controlVersion == old.controlVersion &&
                    next.latestSeq == old.latestSeq) {
                    // A repair can enrich a null run at the same sequence, never swap known runs.
                    if (old.runId != null || !next.hasVersionedRun ||
                        !old.hasLegacyTerminalStatus && old.runPresence != RemoteRunPresence.EXPLICIT_NULL) return@forEach
                    val expected = commands.values.filter { it.sessionId == next.id && it.deviceId == next.deviceId }
                        .mapNotNull { it.result?.runId }
                    if (expected.isNotEmpty() && next.runId !in expected) return@forEach
                }
                if (next.runId == old.runId && old.runStatus in terminal && next.runStatus in active) return@forEach
            }
            val newerTime = RemoteSessionReadState.instant(next.updatedAt)?.let { date ->
                RemoteSessionReadState.instant(old?.updatedAt)?.let { date > it } ?: (old != null)
            } == true
            val progressed = old != null && (old.runId != next.runId || old.runStatusVersion != next.runStatusVersion ||
                (RemoteSessionReadState.compare(next.latestSeq, old.latestSeq) ?: 0) > 0 || newerTime)
            display[next.id] = RemoteDrawerActivity(next, when {
                next.runFinishedAt != null || next.runStatus !in RemoteDrawerActivity.active -> RemoteSessionReadState.instant(next.updatedAt)?.toEpochMilli()
                progressed -> nowMs
                old != null -> display[next.id]?.lastProgressMs
                else -> RemoteSessionReadState.instant(next.updatedAt)?.toEpochMilli()
            })
            if ((RemoteSessionReadState.compare(next.latestSeq, progressSequences[next.id] ?: "0") ?: 0) > 0) {
                progressSequences[next.id] = next.latestSeq!!
            }
            next.runId?.let { observedRuns.getOrPut(next.id) { mutableSetOf() }.add(it) }
            sessions[next.id] = next
        }
        mutableDrawerActivity.value = display
        publish()
    }
    @Synchronized fun observeProjectedCommands(session: RemoteSessionSummary, messages: List<RemoteMessageItem>) {
        if (commands.isEmpty()) return
        var changed = false
        for (message in messages) {
            if (message.isReference || message.role != "user") continue
            val command = commands[message.commandId] ?: continue
            val run = message.runId ?: command.result?.runId ?: continue
            if (command.deviceId != session.deviceId || command.sessionId != null && command.sessionId != session.id ||
                command.result?.runId?.let { it != run } == true || observedRuns[session.id]?.contains(run) != true) continue
            commands.remove(command.id)
            changed = true
        }
        if (changed) publish()
    }

    @Synchronized fun running(): List<RemoteSessionSummary> = sessions.values.filter { it.runStatus in active }
    @Synchronized fun forget(sessionId: String? = null, deviceId: String? = null) {
        if (sessionId == null && deviceId == null) preparing = false
        commands.entries.removeAll { (sessionId == null || it.value.sessionId == sessionId) &&
            (deviceId == null || it.value.deviceId == deviceId) }
        sessions.entries.removeAll { (sessionId == null || it.key == sessionId) &&
            (deviceId == null || it.value.deviceId == deviceId) }
        observedRuns.keys.retainAll(sessions.keys)
        progressSequences.keys.retainAll(sessions.keys)
        mutableDrawerActivity.value = mutableDrawerActivity.value.filterKeys { it in sessions }
        publish()
    }
    companion object {
        const val TIMEOUT_MS = 30_000L
        private val active = setOf("starting", "queued", "running", "cancelling", "reconciling", "waiting_approval", "waiting_local")
        private val terminal = setOf("succeeded", "failed", "cancelled", "interrupted", "timed_out")
    }
}
