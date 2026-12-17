package com.youdao.lobsterai

import java.io.Closeable
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.io.OutputStream

/** Private to one composer item. Upload attempts and recovery records never own this file. */
internal class RemoteDraftFile(private val cacheDir: File) : Closeable {
    private data class Snapshot(
        val file: File, val name: String, val mime: String, val image: Boolean, val size: Int,
    ) {
        fun read(): RemoteUploadInput {
            if (!image && name.endsWith(".zip", ignoreCase = true)) {
                return RemoteUploadInput(name, mime, file, size)
            }
            val bytes = ByteArray(size)
            try {
                DataInputStream(file.inputStream()).use {
                    it.readFully(bytes)
                    check(it.read() == -1) { UNREADABLE }
                }
            } catch (failure: IOException) {
                throw IllegalStateException(UNREADABLE, failure)
            }
            return RemoteUploadInput(name, mime, bytes, image)
        }
    }

    private var snapshot: Snapshot? = null
    private var readers = 0
    @Volatile private var closed = false

    fun importDocument(name: String, mime: String, input: InputStream, maxFileBytes: Int? = null) {
        val limit = if (name.endsWith(".zip", ignoreCase = true)) maxFileBytes ?: MAX_BYTES else MAX_BYTES
        save(name, mime, false) { output ->
            var size = 0
            val buffer = ByteArray(64 * 1024)
            while (true) {
                if (closed || Thread.currentThread().isInterrupted) throw InterruptedIOException()
                val count = input.read(buffer)
                if (count < 0) break
                if (count > limit - size) throw TooLarge()
                output.write(buffer, 0, count)
                size += count
            }
            require(size > 0) { UNREADABLE }
            size
        }
    }

    // Album imports keep their existing lazy image conversion and video reads.
    // Retain the prepared bytes for retries without holding a second byte array.
    fun upload(prepareMedia: () -> RemoteUploadInput): RemoteUploadInput {
        val saved = synchronized(this) {
            check(!closed) { UNREADABLE }
            snapshot
        }
        if (saved != null) return saved.read()
        val media = prepareMedia()
        try {
            save(media.fileName, media.mimeType, media.image) { output ->
                output.write(media.bytes)
                media.bytes.size
            }
        } catch (_: IOException) {
            // Low cache space must not block an already prepared media upload.
            check(!closed) { UNREADABLE }
        }
        return media
    }

    private fun save(name: String, mime: String, image: Boolean, write: (OutputStream) -> Int) {
        // Provider names are metadata only, never paths in the app cache.
        val file = File.createTempFile("draft-input-", ".tmp", cacheDir)
        try {
            val size = file.outputStream().use(write)
            // Never hold the lock across provider I/O. A cancelled read may still finish late.
            synchronized(this) {
                check(!closed && snapshot == null) { UNREADABLE }
                snapshot = Snapshot(file, name, mime, image, size)
            }
        } catch (failure: Throwable) {
            file.delete()
            throw failure
        }
    }

    // A submitted ZIP still needs its file if the composer is cleared between parts.
    @Synchronized
    private fun retainZip(): Boolean {
        if (closed || snapshot?.name?.endsWith(".zip", ignoreCase = true) != true) return false
        readers++
        return true
    }

    private fun release(reader: Boolean) {
        val saved = synchronized(this) {
            if (reader) readers-- else closed = true
            if (!closed || readers > 0) return
            snapshot.also { snapshot = null }
        }
        saved?.file?.delete()
    }

    override fun close() = release(reader = false)

    class TooLarge : Exception()

    companion object {
        suspend fun <T> withUploadFiles(drafts: List<RemoteDraftFile>, upload: suspend () -> T): T {
            val retained = drafts.filter { it.retainZip() }
            try {
                return upload()
            } finally {
                retained.forEach { it.release(reader = true) }
            }
        }

        const val MAX_BYTES = 64 * 1024 * 1024
        const val UNREADABLE = "无法读取所选附件，请重新选择。"
    }
}

/** Only the matching send can release its draft items, including after a lost POST response. */
internal class RemoteDraftSubmission {
    private var commandId: String? = null
    private var submittedIds: Set<String> = emptySet()

    fun bind(id: String, attachmentIds: Set<String>) {
        commandId = id
        submittedIds = attachmentIds
    }

    fun clear() {
        commandId = null
        submittedIds = emptySet()
    }

    fun takeConfirmed(pending: RemotePendingSend, messageVisible: Boolean = false): Set<String> {
        if (commandId != pending.id) return emptySet()
        if (pending.isFailure) {
            clear()
            return emptySet()
        }
        if (!messageVisible && pending.status !in setOf("accepted", "received", "applied")) return emptySet()
        return submittedIds.also { clear() }
    }
}
