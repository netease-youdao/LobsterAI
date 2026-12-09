package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import android.util.LruCache
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.File

/** Main-thread presentation state; file access, downloads and bounded decoding run on IO. */
internal class ExpertAvatarStore(
    private val directory: File,
    private val currentScope: () -> EnvironmentScope = AppConfiguration::capture,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
    private val catalogIO: Mutex = Mutex(),
    private val transport: (AppEnvironment) -> ExpertAvatarTransport = { environment ->
        ExpertAvatarHttpClient(File(directory, "${environment.name.lowercase()}/images"))
    },
) {
    companion object {
        private var shared: ExpertAvatarStore? = null
        fun get(context: Context): ExpertAvatarStore = shared ?: ExpertAvatarStore(
            File(context.applicationContext.cacheDir, "expert-avatars")
        ).also { shared = it }
        fun environmentChanged() {
            if (Looper.myLooper() == Looper.getMainLooper()) shared?.synchronizeEnvironment()
            else Handler(Looper.getMainLooper()).post { shared?.synchronizeEnvironment() }
        }

        internal fun decode(bytes: ByteArray): Bitmap? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outMimeType !in setOf("image/png", "image/jpeg", "image/webp") ||
                bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 512) sample *= 2
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size,
                BitmapFactory.Options().apply { inSampleSize = sample }) ?: return null
            val longest = maxOf(bitmap.width, bitmap.height)
            if (longest <= 256) return bitmap
            return Bitmap.createScaledBitmap(bitmap, maxOf(1, bitmap.width * 256 / longest),
                maxOf(1, bitmap.height * 256 / longest), true).also { if (it !== bitmap) bitmap.recycle() }
        }
    }
    var scope by mutableStateOf(currentScope())
        private set
    var catalogRevision by mutableIntStateOf(0)
        private set
    var imageRevision by mutableIntStateOf(0)
        private set
    private val work = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val clients = mutableMapOf<AppEnvironment, ExpertAvatarTransport>()
    private val images = object : LruCache<String, Bitmap>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount
    }
    private var catalog: ExpertAvatarCatalog? = null
    private var ready = false
    private var refreshJob: Job? = null
    private val imageJobs = mutableMapOf<String, Job>()
    private val retryAfter = mutableMapOf<String, Long>()
    private var refreshAfter = 0L
    private var missingRefreshAfter = 0L
    init { restore() }
    private fun file(environment: AppEnvironment) = File(directory, "${environment.name.lowercase()}/catalog.json")
    private fun client() = clients.getOrPut(scope.environment) { transport(scope.environment) }
    private fun isCurrent(expected: EnvironmentScope) = scope === expected && currentScope() === expected
    private fun restore() {
        val expected = scope
        work.launch {
            val restored = withContext(Dispatchers.IO) {
                catalogIO.withLock {
                    ensureActive()
                    runCatching {
                        val file = file(expected.environment)
                        if (file.length() > 3 * 1024 * 1024) null else
                            ExpertAvatarCatalog.restore(AtomicFile(file).readFully())
                    }.getOrNull()
                }
            }
            if (isCurrent(expected)) { catalog = restored; ready = true; catalogRevision++ }
        }
    }
    fun synchronizeEnvironment() {
        check(Looper.myLooper() == Looper.getMainLooper())
        if (scope === currentScope()) return
        work.coroutineContext.cancelChildren()
        clients.values.forEach { it.cancel() }
        refreshJob = null; imageJobs.clear(); images.evictAll(); retryAfter.clear()
        catalog = null; ready = false; refreshAfter = 0; missingRefreshAfter = 0
        scope = currentScope()
        catalogRevision++
        restore()
    }
    fun imageUrl(icon: String): String? = if (isCurrent(scope)) catalog?.images?.get(icon) else null
    fun image(icon: String): Bitmap? = if (imageUrl(icon) != null) images.get(icon) else null
    fun load(icon: String) {
        check(Looper.myLooper() == Looper.getMainLooper())
        synchronizeEnvironment()
        if (!ready || !ExpertAvatarReference.isImage(icon)) return
        if (clock() >= refreshAfter || (imageUrl(icon) == null && clock() >= missingRefreshAfter)) refresh()
        if (image(icon) != null || imageJobs[icon] != null || clock() < (retryAfter[icon] ?: 0)) return
        val url = imageUrl(icon) ?: return
        val expected = scope
        val http = client()
        imageJobs[icon] = work.launch {
            val bitmap = withContext(Dispatchers.IO) {
                val decoded = runCatching { decode(http.get(url, 2 * 1024 * 1024, image = true)) }.getOrNull()
                // A cancelled request must not evict a newer environment generation's disk entry.
                ensureActive()
                if (decoded == null && currentScope() === expected) http.discardImage(url)
                decoded
            }
            if (!isCurrent(expected)) return@launch
            imageJobs.remove(icon)
            if (bitmap != null && imageUrl(icon) == url) {
                images.put(icon, bitmap); retryAfter.remove(icon); imageRevision++
            } else retryAfter[icon] = clock() + 30_000
        }
    }
    private fun refresh() {
        if (refreshJob != null) return
        missingRefreshAfter = clock() + 30_000
        val expected = scope
        val http = client()
        val previous = catalog
        refreshJob = work.launch {
            val updated = withContext(Dispatchers.IO) {
                runCatching {
                    val manifest = ExpertAvatarManifest.parse(http.get(expected.environment.expertAvatarCatalogUrl, 32 * 1024))
                    if (previous?.version == manifest.version && previous.sha256 == manifest.sha256) previous else
                        ExpertAvatarCatalog.parse(http.get(manifest.catalogUrl, 4 * 1024 * 1024), manifest)
                }.getOrNull()
            }
            if (!isCurrent(expected)) return@launch
            refreshJob = null
            refreshAfter = clock() + if (updated == null) 30_000 else 300_000
            missingRefreshAfter = clock() + 30_000
            if (updated != null && updated != catalog) {
                catalog = updated
                retryAfter.keys.retainAll(updated.images.keys)
                catalogRevision++
                withContext(Dispatchers.IO) {
                    // AtomicFile itself does not serialize readers/writers. In-flight IO can
                    // outlive cancellation while an A -> B -> A switch starts another restore.
                    catalogIO.withLock {
                        ensureActive()
                        if (currentScope() === expected) runCatching {
                            val target = file(expected.environment)
                            target.parentFile?.mkdirs()
                            val atomic = AtomicFile(target)
                            val output = atomic.startWrite()
                            try { output.write(updated.encode()); atomic.finishWrite(output) }
                            catch (e: Exception) { atomic.failWrite(output); throw e }
                        }
                    }
                }
            }
        }
    }
    // Does not recycle: visible Compose avatars retain their bitmap after cache eviction.
    internal fun evictImages() { images.evictAll() }
    suspend fun close() {
        val active = withContext(Dispatchers.Main.immediate) {
            work.cancel(); images.evictAll()
            clients.values.toList().also { active -> active.forEach { it.cancel() }; clients.clear() }
        }
        work.coroutineContext[Job]?.join()
        // Closing TLS sockets can write a close-notify record. Never do this on the UI thread.
        withContext(Dispatchers.IO) { active.forEach { it.close() } }
    }
}
