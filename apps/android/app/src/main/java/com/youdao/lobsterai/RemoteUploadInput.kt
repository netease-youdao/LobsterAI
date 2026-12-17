package com.youdao.lobsterai

import java.io.File
import java.io.OutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest

/** ZIP drafts and recovery copies stay on disk. Their owners manage the files' lifetime. */
internal class RemoteUploadInput private constructor(
    val fileName: String,
    val mimeType: String,
    val image: Boolean,
    val size: Int,
    private val memory: ByteArray?,
    private val file: File?,
) {
    constructor(fileName: String, mimeType: String, bytes: ByteArray, image: Boolean) :
        this(fileName, mimeType, image, bytes.size, bytes, null)

    constructor(fileName: String, mimeType: String, file: File, size: Int) :
        this(fileName, mimeType, false, size, null, file) {
        check(file.isFile && file.length() == size.toLong() && size > 0) { RemoteDraftFile.UNREADABLE }
    }

    // Only the existing in-memory media and cloud paths use this accessor.
    val bytes: ByteArray get() = checkNotNull(memory)

    val sha256: String by lazy {
        val digest = MessageDigest.getInstance("SHA-256")
        if (file == null) digest.update(bytes)
        else file.inputStream().use { stream ->
            val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
                total += count
            }
            check(total == size.toLong()) { RemoteDraftFile.UNREADABLE }
        }
        digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    fun writeTo(output: OutputStream) {
        if (file == null) output.write(bytes)
        else file.inputStream().use { check(it.copyTo(output) == size.toLong()) { RemoteDraftFile.UNREADABLE } }
    }

    fun part(offset: Int, count: Int): ByteArray {
        require(count in 1..size && offset in 0..size - count)
        if (file == null) return bytes.copyOfRange(offset, offset + count)
        return RandomAccessFile(file, "r").use {
            it.seek(offset.toLong())
            ByteArray(count).also(it::readFully)
        }
    }
}
