package com.youdao.lobsterai

import java.util.ArrayDeque
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

internal data class RLogResponse(val status: Int, val retryAfterMillis: Long = 0)
internal interface RLogTransport {
    fun send(url: String, permitted: () -> Boolean): RLogResponse
    fun cancel()
}

/** One worker, one scheduled wakeup, one request, at most 500 events including in-flight.
 * No disk/network work is performed by track/configure or while holding the queue lock. */
internal class RLogReporter(
    private val transport: RLogTransport,
    private val installation: () -> RLogInstallation,
    private val channel: String,
    private val diagnostic: (String) -> Unit = {},
    private val clock: () -> Long = System::currentTimeMillis,
    private val retryDelay: (Int) -> Long = { attempt -> (if (attempt == 1) 2_000L else 10_000L) + (Math.random() * 501).toLong() },
    private val executor: ScheduledThreadPoolExecutor = ScheduledThreadPoolExecutor(1) { task ->
        Thread(task, "lobster-rlog").apply { isDaemon = true }
    },
) : AutoCloseable {
    private data class Pending(val event: RLogEvent, var url: String? = null, var attempts: Int = 0, var due: Long = 0)
    private val lock = Any()
    private val queue = ArrayDeque<Pending>()
    private var enabled = false
    private var foreground = false
    private var revision = 0L
    private var wake: ScheduledFuture<*>? = null
    private var wakeGeneration = 0L
    private var running = false
    private var inFlight: Pending? = null
    private var identity: RLogInstallation? = null
    private var storageFailed = false
    private var closed = false
    private val lastDiagnostic = mutableMapOf<String, Long>()
    init { executor.removeOnCancelPolicy = true }

    fun configure(allowed: Boolean, active: Boolean, epoch: Long) = synchronized(lock) {
        if (closed) return@synchronized
        if (revision != epoch || !allowed) {
            queue.clear(); transport.cancel()
        }
        enabled = allowed; foreground = active; revision = epoch
        wake?.cancel(false); wake = null; wakeGeneration++
        if (!active) transport.cancel()
        scheduleLocked()
    }
    fun track(event: RLogEvent) = synchronized(lock) {
        if (closed || !enabled || storageFailed || event.context.revision != revision || !event.valid()) return@synchronized
        if (queue.size + (if (inFlight == null) 0 else 1) >= 500) { queue.pollFirst(); logLocked("overflow") }
        queue.addLast(Pending(event)); scheduleLocked()
    }
    private fun scheduleLocked() {
        if (closed || !enabled || !foreground || storageFailed || running || wake != null || queue.isEmpty()) return
        val delay = (queue.first.due - clock()).coerceAtLeast(0)
        val generation = ++wakeGeneration
        wake = executor.schedule({ drainOne(generation) }, delay, TimeUnit.MILLISECONDS)
    }
    private fun drainOne(generation: Long) {
        val item = synchronized(lock) {
            // A cancelled runnable may already be entering this lock. It must not steal a new wakeup.
            if (generation != wakeGeneration) return
            wake = null
            if (closed || !enabled || !foreground || storageFailed || running) return
            val next = queue.pollFirst() ?: return
            if (clock() - next.event.createdAt !in 0..86_400_000) { logLocked("expired"); scheduleLocked(); return }
            running = true; inFlight = next; next
        }
        var response: RLogResponse? = null
        var validUrl = true
        try {
            if (identity == null) {
                try { identity = installation() } catch (_: Exception) {
                    synchronized(lock) { storageFailed = true; queue.clear(); logLocked("storage_unavailable") }
                }
            }
            val store = identity
            if (store != null) {
                item.url = item.url ?: item.event.url(store, channel)
                validUrl = item.url != null
                // configure can invalidate an item during installation I/O.
                val permitted = synchronized(lock) { enabled && foreground && !closed && item.event.context.revision == revision }
                if (permitted && item.url != null) { item.attempts++; response = transport.send(checkNotNull(item.url)) { synchronized(lock) { enabled && foreground && !closed && item.event.context.revision == revision } } }
            }
        } catch (_: Exception) { /* Never deliver an analytics exception to business code. */ }
        finally {
            synchronized(lock) {
                running = false; inFlight = null
                if (!closed && enabled && !storageFailed && item.event.context.revision == revision && validUrl) {
                    val status = response?.status
                    val retryable = status == null || status == 408 || status == 429 || status in 500..599
                    if (retryable && item.attempts < 3 && clock() - item.event.createdAt in 0..86_400_000) {
                        item.due = clock() + maxOf(if (item.attempts == 0) 0 else retryDelay(item.attempts),
                            response?.retryAfterMillis?.coerceIn(0, 300_000) ?: 0)
                        queue.addFirst(item)
                        if (item.attempts > 0) logLocked("retry")
                    } else if (status !in 200..299) logLocked("dropped")
                }
                scheduleLocked()
            }
        }
    }
    private fun logLocked(reason: String) {
        val now = clock()
        val last = lastDiagnostic[reason]
        if (last == null || now - last >= 60_000) {
            lastDiagnostic[reason] = now
            try { diagnostic(reason) } catch (_: Exception) { }
        }
    }
    override fun close() = synchronized(lock) {
        closed = true; queue.clear(); wake?.cancel(false); wake = null; transport.cancel(); executor.shutdownNow(); Unit
    }
    internal fun pendingCount(): Int = synchronized(lock) { queue.size + if (inFlight == null) 0 else 1 }
}
