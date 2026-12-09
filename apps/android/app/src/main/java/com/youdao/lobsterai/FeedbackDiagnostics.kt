package com.youdao.lobsterai

import android.content.Context
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Serial disk IO; logging failures must never interrupt authentication or remote control. */
internal object FeedbackDiagnostics {
    private val executor = Executors.newSingleThreadExecutor { Thread(it, "feedback-diagnostics").apply { isDaemon = true } }
    private val pending = AtomicInteger()
    private val lock = Any()
    private var generation = 0L
    private var owner: String? = null
    private var configured = false
    private var store: FeedbackLogStore? = null // accessed only on executor
    fun configure(context: Context, newOwner: String?) = synchronized(lock) {
        if (configured && newOwner == owner) return@synchronized
        configured = true; owner = newOwner; generation++
        val app = context.applicationContext
        executor.execute {
            try {
                val current = store ?: FeedbackLogStore(File(app.noBackupFilesDir, "feedback-diagnostics"),
                    File(app.cacheDir, "feedback-logs")).also { store = it }
                current.configure(newOwner)
                current.record(DiagnosticEvent.ACCOUNT_READY)
            } catch (_: Exception) { store = null }
        }
    }
    fun record(event: DiagnosticEvent, status: Int? = null, code: Int? = null) {
        synchronized(lock) {
            if (!configured || owner == null || pending.get() >= 256) return
            val stamp = generation; pending.incrementAndGet()
            executor.execute {
                try {
                    val valid = synchronized(lock) { stamp == generation }
                    if (valid) runCatching { store?.record(event, status, code) }
                } finally { pending.decrementAndGet() }
            }
        }
    }
    fun record(event: RemoteArtifactDiagnostic) {
        synchronized(lock) {
            if (!configured || owner == null || pending.get() >= 256) return
            val stamp = generation; pending.incrementAndGet()
            try {
                executor.execute {
                    try {
                        val valid = synchronized(lock) { stamp == generation }
                        if (valid) runCatching { store?.record(event) }
                    } finally { pending.decrementAndGet() }
                }
            } catch (_: Exception) { pending.decrementAndGet() }
        }
    }
    fun record(event: BadgeDiagnostic) {
        synchronized(lock) {
            if (!configured || owner == null || pending.get() >= 256) return
            val stamp = generation; pending.incrementAndGet()
            try {
                executor.execute {
                    try {
                        val valid = synchronized(lock) { stamp == generation }
                        if (valid) runCatching { store?.record(event) }
                    } finally { pending.decrementAndGet() }
                }
            } catch (_: Exception) { pending.decrementAndGet() }
        }
    }
    /** Call off-main; serialized with log writes and archive creation. Exported ZIPs remain intact. */
    fun maintain(remove: Boolean): Long {
        val result = synchronized(lock) {
            val stamp = generation
            executor.submit<Long> {
                check(synchronized(lock) { stamp == generation })
                checkNotNull(store).maintain(remove)
            }
        }
        return result.get(30, TimeUnit.SECONDS)
    }

    fun export(expectedOwner: String): File {
        val stamp: Long
        val cleanupLock = Any()
        var abandoned = false
        var produced: File? = null
        val result = synchronized(lock) {
            if (owner != expectedOwner) throw FeedbackException(FeedbackError.ACCOUNT)
            stamp = generation
            executor.submit<File> {
                if (synchronized(lock) { stamp != generation }) throw FeedbackException(FeedbackError.ACCOUNT)
                val zip = store?.export(BuildConfig.VERSION_NAME, android.os.Build.VERSION.SDK_INT)
                    ?: throw FeedbackException(FeedbackError.LOG_FAILED)
                if (synchronized(lock) { stamp != generation }) { zip.delete(); throw FeedbackException(FeedbackError.ACCOUNT) }
                synchronized(cleanupLock) {
                    if (abandoned) { zip.delete(); throw FeedbackException(FeedbackError.LOG_FAILED) }
                    produced = zip
                }
                zip
            }
        }
        // Export is small and bounded; it runs off the main thread and is always cleaned by the caller.
        try { return result.get(30, TimeUnit.SECONDS) }
        catch (error: Exception) {
            synchronized(cleanupLock) { abandoned = true; produced?.delete() }
            result.cancel(false)
            if (error is InterruptedException) Thread.currentThread().interrupt()
            throw (error.cause as? FeedbackException ?: FeedbackException(FeedbackError.LOG_FAILED))
        }
    }
}
