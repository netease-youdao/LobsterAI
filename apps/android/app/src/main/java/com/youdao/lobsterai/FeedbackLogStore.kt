package com.youdao.lobsterai

import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Only typed events and bounded protocol fields enter this store. Never accepts arbitrary log messages. */
internal enum class DiagnosticEvent {
    APP_STARTED, ACCOUNT_READY, PROFILE_RESPONSE, REMOTE_RESPONSE, SOCKET_FAILED, SOCKET_CLOSED,
    AUTH_READY, AUTH_FAILED, FEEDBACK_OPENED, IMAGE_IMPORT_OK, IMAGE_IMPORT_FAILED, FEEDBACK_RESPONSE, FEEDBACK_FAILED,
    REMOTE_DELETION_AVAILABLE,
    REMOTE_DELETION_NETWORK_UNAVAILABLE,
    REMOTE_DELETION_SERVICE_LOADING,
    REMOTE_DELETION_SERVICE_UNSUPPORTED,
    REMOTE_DELETION_SERVICE_DISABLED,
    REMOTE_DELETION_DEVICE_UNAVAILABLE,
    REMOTE_DELETION_DEVICE_UNSUPPORTED,
    REMOTE_DELETION_CONTROL_DENIED,
    REMOTE_DELETION_BASELINE_UNAVAILABLE,
    REMOTE_DELETION_CONTROL_VERSION_UNAVAILABLE
}
internal class FeedbackLogStore(directory: File, exports: File,
    private val fileBytes: Int = 512 * 1024, private val now: () -> Long = System::currentTimeMillis) {
    // Android may alias /data/user/0 to /data/data. Normalize trusted roots so
    // file-level link checks don't reject ordinary logs or the exported archive.
    private val directory = directory.canonicalFile
    private val exports = exports.canonicalFile
    private var ready = false
    fun configure(owner: String?) {
        ready = false
        check(directory.mkdirs() || directory.isDirectory)
        val marker = File(directory, "scope")
        val parts = runCatching { marker.readText().split('\n') }.getOrDefault(emptyList())
        val salt = parts.getOrNull(0)?.takeIf { runCatching { UUID.fromString(it) }.isSuccess } ?: UUID.randomUUID().toString()
        val fingerprint = owner?.let { sha256("$salt|$it") }
        if (fingerprint == null || parts.getOrNull(1) != fingerprint) {
            directory.listFiles()?.forEach { check(it.deleteRecursively()) }
            exports.listFiles()?.filter { it.name.matches(Regex("diagnostics-[a-f0-9-]+\\.zip")) }?.forEach { it.delete() }
        }
        if (fingerprint != null) {
            val temp = File(directory, "scope.tmp"); temp.writeText("$salt\n$fingerprint")
            check(temp.renameTo(marker)); ready = true
        }
    }
    fun record(event: DiagnosticEvent, status: Int? = null, code: Int? = null) {
        append("${now()} event=${event.name.lowercase()}" +
            (status?.let { " status=$it" } ?: "") + (code?.let { " code=$it" } ?: "") + "\n")
    }
    fun record(event: RemoteArtifactDiagnostic) {
        append("${now()} ${event.fields}\n")
    }
    fun record(event: BadgeDiagnostic) {
        append("${event.occurredAt} ${event.fields}\n")
    }
    private fun append(line: String) {
        if (!ready || line.toByteArray().size > fileBytes) return
        prune()
        val active = File(directory, "events-0.log")
        if (active.length() + line.toByteArray().size > fileBytes) {
            File(directory, "events-3.log").delete()
            for (i in 2 downTo 0) {
                val source = File(directory, "events-$i.log")
                if (source.exists()) check(source.renameTo(File(directory, "events-${i+1}.log")))
            }
        }
        active.appendText(line)
    }
    fun export(version: String, sdk: Int): File {
        if (!ready) throw FeedbackException(FeedbackError.LOG_FAILED)
        prune()
        check(exports.mkdirs() || exports.isDirectory)
        exports.listFiles()?.filter { it.name.matches(Regex("diagnostics-[a-f0-9-]+\\.zip")) && now() - it.lastModified() > 86_400_000 }?.forEach { it.delete() }
        val zip = File(exports, "diagnostics-${UUID.randomUUID()}.zip")
        try {
            ZipOutputStream(zip.outputStream()).use { output ->
                output.putNextEntry(ZipEntry("manifest.txt"))
                val safeVersion = version.take(64).replace(Regex("[^a-zA-Z0-9.+_-]"), "_")
                output.write("platform=android\nversion=$safeVersion\nsdk=$sdk\nformat=1\n".toByteArray())
                output.closeEntry()
                for (i in 0..3) {
                    val file = File(directory, "events-$i.log")
                    if (!file.isFile || file.canonicalPath != file.absolutePath) continue
                    check(file.length() <= fileBytes)
                    output.putNextEntry(ZipEntry(file.name))
                    file.inputStream().use { it.copyTo(output, 8192) }
                    output.closeEntry()
                }
            }
            if (zip.length() > FeedbackLimits.LOG_BYTES) throw FeedbackException(FeedbackError.LOG_SIZE)
            StorageFileMaintenance.protect(zip)
            return zip
        } catch (error: Exception) { zip.delete(); throw error }
    }
    fun maintain(remove: Boolean): Long {
        check(ready)
        var bytes = 0L
        for (i in 0..3) {
            val file = File(directory, "events-$i.log")
            if (!file.exists()) continue
            check(file.isFile && file.canonicalPath == file.absolutePath)
            val size = file.length()
            if (remove) check(file.delete())
            bytes += size
        }
        return bytes
    }

    private fun prune() {
        for (i in 0..3) File(directory, "events-$i.log").let {
            if (it.exists() && now() - it.lastModified() > 7L * 86_400_000) it.delete()
        }
    }
    private fun sha256(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
}
