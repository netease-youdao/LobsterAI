package com.youdao.lobsterai

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject
import java.time.Instant

/** Process-local receipt metadata only. No drafts, settings text, or write requests. */
internal class RemoteSettingsConversation(
    private val fetch: suspend (String, String, String, String?) -> JSONObject,
    private val intervalMs: Long = 3_000,
    private val lifetimeMs: Long = 60_000,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
    data class Revisions(val device: String? = null, val agent: String? = null, val values: Map<String, String> = emptyMap())
    private data class Target(val device: String, val agent: String)
    private data class Location(val device: String, val agent: String, val session: String?)
    private data class Command(val session: String?, val run: String? = null, val rejected: Boolean = false)
    private data class Receipt(val id: String, val command: String, val section: String, val status: String,
        val version: String, val revision: String?, val updated: Instant) {
        val terminal get() = status in setOf("applied", "rejected", "expired", "conflict", "failed")
    }
    private val mutableRevisions = MutableStateFlow(Revisions())
    val revisions = mutableRevisions.asStateFlow()
    private var target: Target? = null
    private var location: Location? = null
    private var session: String? = null
    private var generation = 0
    private var foreground = true
    private var job: Job? = null
    private val commands = linkedMapOf<String, Command>()
    private val receipts = linkedMapOf<String, Receipt>()
    private val endedRuns = mutableSetOf<String>()

    @Synchronized fun begin(device: String, agent: String, sourceSession: String?) {
        if (target == Target(device, agent) && (sourceSession == null || session == sourceSession)) return
        clear()
        target = Target(device, agent); session = sourceSession
        mutableRevisions.value = Revisions(device, agent)
    }
    @Synchronized fun clear() {
        generation++; job?.cancel(); job = null
        target = null; session = null; commands.clear(); receipts.clear(); endedRuns.clear()
        mutableRevisions.value = Revisions()
    }
    @Synchronized fun navigate(device: String, agent: String, sessionId: String?) {
        location = Location(device, agent, sessionId)
        if (target != null && (target != Target(device, agent) || (session != null && session != sessionId))) clear()
    }
    @Synchronized fun setForeground(value: Boolean) {
        foreground = value
        if (value) refresh() else { generation++; job?.cancel(); job = null }
    }
    @Synchronized fun submitted(request: JSONObject) {
        val target = target ?: return
        val current = location ?: return
        if (current.device != target.device || current.agent != target.agent || request.optString("deviceId") != target.device) return
        val type = request.optString("type")
        val requestSession = request.optString("sessionId").takeIf { it.isNotBlank() && it != "null" }
        if (type !in setOf("send_message", "create_session") || requestSession != current.session || (session != null && session != requestSession)) return
        val id = request.optString("commandId").takeIf(String::isNotBlank) ?: return
        if (commands.containsKey(id)) return
        session = requestSession
        commands[id] = Command(requestSession)
        refresh()
    }
    @Synchronized fun observe(result: RemoteCommandResult) {
        val previous = commands[result.id] ?: return
        if (result.executionTarget?.agentId?.let { it != target?.agent } == true ||
            (session != null && result.sessionId != null && session != result.sessionId)) return
        val changed = Command(result.sessionId ?: previous.session, result.runId ?: previous.run,
            result.status in setOf("rejected", "expired"))
        if (changed == previous) return
        session = changed.session; commands[result.id] = changed
        refresh()
    }
    @Synchronized fun observeRun(value: RemoteSessionSummary) {
        if (target != Target(value.deviceId, value.agentId ?: "main") || session != value.id) return
        val run = value.runId ?: return
        if (value.runStatus in setOf("succeeded", "failed", "cancelled", "interrupted") && endedRuns.add(run)) refresh()
    }
    @Synchronized fun refresh() {
        val target = target ?: return
        if (!foreground || commands.isEmpty()) return
        generation++; job?.cancel()
        val version = generation
        job = scope.launch {
            try {
                withTimeout(lifetimeMs) {
                    while (isActive) {
                        val (snapshot, ended) = synchronized(this@RemoteSettingsConversation) {
                            if (generation != version) return@withTimeout
                            commands.toMap() to endedRuns.toSet()
                        }
                        val collected = mutableListOf<Receipt>()
                        for ((id, command) in snapshot) {
                            if (command.rejected || command.session == null) continue
                            var cursor: String? = null
                            val cursors = mutableSetOf<String>()
                            var pages = 0
                            do {
                                val page = withTimeout(30_000) { fetch(target.device, target.agent, id, cursor) }
                                ensureActive()
                                val items = page.getJSONArray("items")
                                val seen = mutableSetOf<String>()
                                repeat(items.length()) { index ->
                                    val item = items.getJSONObject(index)
                                    check(item.getString("commandId") == id && item.getString("sessionId") == command.session &&
                                        (command.run == null || item.getString("runId") == command.run) &&
                                        item.getString("source") == "conversation" && item.getString("type") == "conversation_update")
                                    val op = item.getString("operationId")
                                    val section = item.getString("section")
                                    val statusVersion = item.getString("statusVersion")
                                    check(op.isNotBlank() && seen.add(op) && section in setOf("identity", "memory", "userProfile") &&
                                        statusVersion.isNotEmpty() && statusVersion.all { it in '0'..'9' })
                                    val status = item.getString("status")
                                    val result = item.optJSONObject("result")
                                    val revision = if (status == "applied") {
                                        check(result?.optString("effect") == "future_safe_boundary")
                                        result!!.getString("revision").also { check(it.isNotBlank()) }
                                    } else null
                                    collected += Receipt(op, id, section, status, statusVersion, revision, Instant.parse(item.getString("updatedAt")))
                                }
                                pages++
                                cursor = if (page.isNull("nextCursor")) null else page.getString("nextCursor").also {
                                    check(it.isNotEmpty() && it.length <= 4096 && pages < 10 && cursors.add(it))
                                }
                            } while (cursor != null)
                        }
                        val complete = synchronized(this@RemoteSettingsConversation) {
                            if (generation != version) return@withTimeout
                            for (receipt in collected) {
                                val old = receipts[receipt.id]
                                check(old == null || old.command == receipt.command)
                                if (old == null || compareVersion(receipt.version, old.version) >= 0) receipts[receipt.id] = receipt
                            }
                            val values = receipts.values.filter { it.revision != null }.groupBy { it.section }
                                .mapValues { (_, items) -> items.maxBy { it.updated }.revision!! }
                            mutableRevisions.value = Revisions(target.device, target.agent, values)
                            snapshot.values.all { it.rejected || it.run in ended } && receipts.values.all { it.terminal }
                        }
                        if (complete) break
                        delay(intervalMs)
                    }
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { /* Keep evidence; a later foreground/read/command can retry. */ }
        }
    }
    private fun compareVersion(a: String, b: String): Int {
        val left = a.trimStart('0'); val right = b.trimStart('0')
        return if (left.length == right.length) left.compareTo(right) else left.length.compareTo(right.length)
    }
}
