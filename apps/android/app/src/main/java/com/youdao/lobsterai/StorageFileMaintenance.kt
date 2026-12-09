package com.youdao.lobsterai

import java.io.File

/** An allowlist, never a recursive cacheDir wipe. Composer/camera/recovery inputs are excluded. */
internal object StorageFileMaintenance {
    private val lock = Any()
    private val protected = mutableSetOf<String>()
    fun protect(file: File) = synchronized(lock) { protected.add(file.canonicalPath); Unit }
    data class Report(val bytes: Long, val failures: Int)
    fun maintain(cacheRoot: File, temporary: Boolean, remove: Boolean, now: Long = System.currentTimeMillis()): Report = synchronized(lock) {
        var bytes = 0L
        var failures = 0
        val root = cacheRoot.canonicalFile
        fun regular(file: File) = file.isFile && file.canonicalPath == file.absolutePath
        fun directory(file: File) = file.isDirectory && file.canonicalPath == file.absolutePath
        fun clean(file: File) {
            try {
                if (!regular(file) || file.canonicalPath in protected) return
                val size = file.length()
                if (remove) check(file.delete())
                bytes += size
            } catch (_: Exception) { failures++ }
        }
        try {
            if (temporary) {
                val uuid = "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}"
                val temporaryFiles = mapOf(
                    "usage-shares" to Regex("token-activity-$uuid\\.png"),
                    "feedback-logs" to Regex("diagnostics-$uuid\\.zip"))
                for ((folder, pattern) in temporaryFiles) {
                    val folderRoot = File(root, folder)
                    if (directory(folderRoot)) checkNotNull(folderRoot.listFiles()).forEach { file ->
                        if (file.name.matches(pattern) && now - file.lastModified() > 86_400_000L) clean(file)
                    }
                }
            } else {
                val downloads = File(root, "remote-downloads")
                if (directory(downloads)) checkNotNull(downloads.listFiles()).filter(::directory).forEach { environment ->
                    checkNotNull(environment.listFiles()).filter { directory(it) && it.name.matches(Regex("[a-f0-9]{64}")) }.forEach { owner ->
                        checkNotNull(owner.listFiles()).forEach { file ->
                            val key = file.name.substringBefore('.')
                            // Partials and ETags are resumable transfer state, not disposable cache.
                            if (file.name.matches(Regex("[a-f0-9]{64}(\\.[a-z0-9]{1,10})?")) &&
                                file.extension !in setOf("part", "etag") &&
                                !File(owner, "$key.part").exists() && !File(owner, "$key.etag").exists()) clean(file)
                        }
                    }
                }
            }
        } catch (_: Exception) { failures++ }
        Report(bytes, failures)
    }
}
