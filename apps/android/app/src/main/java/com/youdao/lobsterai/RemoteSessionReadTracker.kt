package com.youdao.lobsterai

import android.content.Context
import android.util.Log
import java.time.Instant
import java.util.WeakHashMap
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

internal interface RemoteSessionReadStoring {
    fun load(scope: String): RemoteSessionReadState
    fun save(scope: String, baseline: Instant, entries: List<RemoteSessionReadState.Entry>)
    fun delete(scope: String, sessionId: String? = null, deviceId: String? = null)
}

/** A client-scoped subscription; replacement clients share one canonical state per namespace. */
internal class RemoteSessionReadTracker private constructor(private val repository: Repository) {
    constructor(store: RemoteSessionReadStoring, executor: Executor, reportEvent: (String) -> Unit = {},
                reportDiagnostic: (BadgeDiagnostic) -> Unit = {}, reportFailure: (Throwable) -> Unit = {}) :
        this(Repository(store, executor, reportEvent, reportDiagnostic, reportFailure))

    private val mutableUnreadIDs = MutableStateFlow<Set<String>>(emptySet())
    val unreadIDs: StateFlow<Set<String>> = mutableUnreadIDs
    private val mutableFailedUnreadIDs = MutableStateFlow<Set<String>>(emptySet())
    val failedUnreadIDs: StateFlow<Set<String>> = mutableFailedUnreadIDs
    private var requestedScope: String? = null
    private var sync: RemoteSessionReadSync? = null
    @Volatile var reconciliationVersion: Long = 0
        private set

    init { repository.executor.execute { repository.subscribers[this] = Unit } }

    @Synchronized fun configure(scope: String?, post: RemoteReadPost? = null) {
        val refreshing = sync != null && requestedScope == scope
        sync?.cancel()
        sync = if (scope != null && post != null) RemoteSessionReadSync(repository.executor, post,
            entries = { repository.records[scope]?.state?.entries.orEmpty() },
            apply = { receipts -> applyReads(scope, receipts) }) else null
        if (requestedScope == scope) {
            // A refreshed registration can reuse a socket that is already subscribed.
            if (scope != null && sync != null) resumeSync(scope, reconcile = refreshing)
            return
        }
        requestedScope = scope
        val previous = mutableUnreadIDs.value.size
        mutableUnreadIDs.value = emptySet()
        mutableFailedUnreadIDs.value = emptySet()
        repository.reportDiagnostic(BadgeDiagnostic(BadgeDiagnostic.Event.UNREAD_CHANGED, 0,
            BadgeDiagnostic.Reason.SCOPE_CHANGED, previous = previous))
        repository.executor.execute {
            if (scope != null) { repository.load(scope, retry = true); repository.publish(scope, BadgeDiagnostic.Reason.LOADED) }
            repository.trimInactive()
        }
    }

    @Synchronized fun observe(scope: String, sessions: List<RemoteSessionSummary>, serverTime: String?,
                              locallyCreatedIds: Set<String> = emptySet(), catalogVersion: Long? = reconciliationVersion) {
        if (scope != requestedScope) return
        // Details carry no read marker. A catalog started before the last reconciliation can also
        // introduce completions that were missing from the reconciliation snapshot.
        val checkNewCompletions = sync != null && catalogVersion != reconciliationVersion
        repository.executor.execute {
            val record = repository.load(scope) ?: return@execute
            if (record.state.baseline == null) {
                record.state.baseline = RemoteSessionReadState.instant(serverTime) ?: return@execute
                record.baselineDirty = true
                repository.reportEvent("baseline_created")
            }
            var changed = 0
            val checkReads = mutableListOf<RemoteReadReceipt>()
            sessions.forEach { session ->
                val previous = if (checkNewCompletions) record.state.entries[session.id] else null
                record.state.observe(session, locallyCreated = session.id in locallyCreatedIds)?.let { entry ->
                    record.dirty[entry.sessionId] = entry
                    if (checkNewCompletions && entry.unread && previous?.receipt != entry.receipt) {
                        entry.receipt?.let(checkReads::add)
                    }
                    changed++
                }
            }
            if (changed > 0) {
                repository.publish(scope, BadgeDiagnostic.Reason.COMPLETION_OBSERVED)
                repository.reportEvent("observed changed=$changed")
            }
            repository.persist(scope)
            if (checkReads.isNotEmpty()) synchronized(this) {
                if (requestedScope == scope) sync?.reconcile(checkReads)
            }
        }
    }

    @Synchronized fun markDisplayed(scope: String, session: RemoteSessionSummary, queueRead: Boolean = true) {
        if (scope != requestedScope) return
        repository.executor.execute {
            val record = repository.load(scope) ?: return@execute
            val changed = record.state.observe(session, read = true, queueRead = queueRead)
            changed?.let {
                record.dirty[it.sessionId] = it
                repository.publish(scope, BadgeDiagnostic.Reason.MARKED_READ)
                repository.reportEvent("marked_read")
            }
            repository.persist(scope)
            if (changed?.pendingRead == true) changed.receipt?.let { receipt ->
                synchronized(this) { if (scope == requestedScope) sync?.upload(receipt) }
            }
        }
    }

    @Synchronized fun resumeSync(scope: String, reconcile: Boolean) {
        if (requestedScope != scope) return
        val current = sync ?: return
        if (reconcile) reconciliationVersion++
        repository.executor.execute {
            if (scope !in repository.records) {
                repository.load(scope, retry = true) ?: return@execute
                repository.publish(scope, BadgeDiagnostic.Reason.LOADED)
            }
            current.flush()
            if (reconcile) current.reconcile()
        }
    }

    @Synchronized fun receive(scope: String, receipt: RemoteReadReceipt) {
        if (requestedScope != scope || sync == null) return
        repository.executor.execute { applyReads(scope, listOf(receipt), allowEarly = true) }
    }

    private fun applyReads(scope: String, receipts: List<RemoteReadReceipt>, allowEarly: Boolean = false) {
        val record = repository.records[scope] ?: return
        val changes = receipts.mapNotNull { record.state.receive(it, allowEarly) }
        if (changes.isEmpty()) return
        changes.forEach { record.dirty[it.sessionId] = it }
        repository.publish(scope, BadgeDiagnostic.Reason.MARKED_READ)
        repository.persist(scope)
    }

    internal fun afterPending(action: () -> Unit) { repository.executor.execute(action) }

    @Synchronized fun retryPersistence() {
        val scope = requestedScope
        repository.executor.execute {
            repository.retryDeletes()
            if (scope != null) {
                repository.load(scope, retry = true)
                repository.persist(scope)
                repository.publish(scope, BadgeDiagnostic.Reason.RETRY)
            }
        }
    }

    @Synchronized fun forget(scope: String, sessionId: String? = null, deviceId: String? = null) {
        repository.executor.execute {
            val record = repository.records[scope]
            record?.state?.forgetReceipts(sessionId, deviceId)
            val removed = record?.state?.entries?.values.orEmpty().filter {
                (sessionId == null || it.sessionId == sessionId) && (deviceId == null || it.deviceId == deviceId)
            }.map { it.sessionId }
            removed.forEach { record?.state?.entries?.remove(it); record?.dirty?.remove(it) }
            if (sessionId == null && deviceId == null) repository.records.remove(scope)
            repository.deletes += Deletion(scope, sessionId, deviceId)
            if (removed.isNotEmpty() || sessionId == null && deviceId == null) {
                repository.reportEvent("forgotten kind=${if (sessionId != null) "session" else if (deviceId != null) "device" else "scope"} count=${removed.size}")
            }
            repository.publish(scope, BadgeDiagnostic.Reason.FORGOTTEN)
            repository.retryDeletes()
        }
    }

    /** Shares the same serial repository, including dirty writes, with a replacement client. */
    internal fun newClient(): RemoteSessionReadTracker = RemoteSessionReadTracker(repository)

    @Synchronized private fun currentScope(): String? = requestedScope

    @Synchronized private fun publish(scope: String, ids: Set<String>, failedIds: Set<String>, reason: BadgeDiagnostic.Reason) {
        if (requestedScope == scope) {
            val previous = mutableUnreadIDs.value.size
            if (mutableUnreadIDs.value != ids || reason == BadgeDiagnostic.Reason.MARKED_READ) {
                repository.reportDiagnostic(BadgeDiagnostic(BadgeDiagnostic.Event.UNREAD_CHANGED, ids.size, reason, previous = previous))
            }
            mutableUnreadIDs.value = ids
            mutableFailedUnreadIDs.value = failedIds
        }
    }

    private data class Record(val state: RemoteSessionReadState,
                              val dirty: MutableMap<String, RemoteSessionReadState.Entry> = mutableMapOf(),
                              var baselineDirty: Boolean = false)
    private data class Deletion(val scope: String, val session: String?, val device: String?)

    // All repository access, encoding and SQLite work occurs on the serial executor.
    private class Repository(val store: RemoteSessionReadStoring, val executor: Executor, val reportEvent: (String) -> Unit, val reportDiagnostic: (BadgeDiagnostic) -> Unit, val reportFailure: (Throwable) -> Unit) {
        val subscribers = WeakHashMap<RemoteSessionReadTracker, Unit>()
        val records = linkedMapOf<String, Record>()
        val deletes = mutableSetOf<Deletion>()
        private val failedLoads = mutableSetOf<String>()

        fun load(scope: String, retry: Boolean = false): Record? {
            records.remove(scope)?.let { records[scope] = it; return it }
            if (retry) { failedLoads.remove(scope); retryDeletes() }
            if (scope in failedLoads || deletes.any { it.scope == scope }) return null
            val started = System.nanoTime()
            return runCatching { Record(store.load(scope)) }
                .onSuccess {
                    records[scope] = it
                    reportEvent("loaded entries=${it.state.entries.size} elapsed_ms=${(System.nanoTime() - started) / 1_000_000}")
                }
                .onFailure { failedLoads += scope; reportEvent("load_failed"); reportFailure(it) }.getOrNull()
        }
        fun publish(scope: String, reason: BadgeDiagnostic.Reason) {
            val ids = records[scope]?.state?.unreadIDs.orEmpty()
            val failedIds = records[scope]?.state?.failedUnreadIDs.orEmpty()
            subscribers.keys.toList().forEach { it.publish(scope, ids, failedIds, reason) }
        }
        fun persist(scope: String) {
            retryDeletes()
            val record = records[scope] ?: return
            val baseline = record.state.baseline ?: return
            if (deletes.any { it.scope == scope } || !record.baselineDirty && record.dirty.isEmpty()) return
            val started = System.nanoTime()
            val count = record.dirty.size
            runCatching { store.save(scope, baseline, record.dirty.values.toList()) }
                .onSuccess {
                    record.dirty.clear(); record.baselineDirty = false
                    reportEvent("saved entries=$count elapsed_ms=${(System.nanoTime() - started) / 1_000_000}")
                }.onFailure { reportEvent("save_failed pending=${record.dirty.size}"); reportFailure(it) }
        }
        // Keep active/unsaved state, but bound clean caches across account/target switches.
        fun trimInactive() {
            val active = subscribers.keys.mapNotNull { it.currentScope() }.toSet()
            val removable = records.keys.filter { it !in active && records[it]?.let { record ->
                record.dirty.isEmpty() && !record.baselineDirty
            } == true }
            val excess = (records.size - 4).coerceAtLeast(0)
            val evicted = removable.take(excess)
            evicted.forEach(records::remove)
            failedLoads.retainAll(active)
            if (evicted.isNotEmpty()) reportEvent("cache_evicted count=${evicted.size} retained=${records.size}")
        }
        fun retryDeletes() {
            deletes.toList().forEach { deletion ->
                runCatching { store.delete(deletion.scope, deletion.session, deletion.device) }
                    .onSuccess { deletes.remove(deletion) }
                    .onFailure { reportEvent("delete_failed"); reportFailure(it) }
            }
        }
    }

    companion object {
        private val worker = Executors.newSingleThreadExecutor { task -> Thread(task, "session-read-store").apply { isDaemon = true } }
        private var shared: RemoteSessionReadTracker? = null
        @Synchronized fun create(context: Context): RemoteSessionReadTracker {
            val root = shared ?: RemoteSessionReadTracker(RemoteSessionReadStore.shared(context), worker,
                reportEvent = { Log.i("LobsterRenderer", "session_read $it") },
                reportDiagnostic = { FeedbackDiagnostics.record(it) }) {
                Log.w("LobsterRenderer", "Session read state unavailable type=${it.javaClass.simpleName}")
            }.also { shared = it }
            return root.newClient()
        }
    }
}
