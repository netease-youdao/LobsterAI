package com.youdao.lobsterai

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.Closeable
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32
import java.util.zip.ZipFile
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID


/** Serve only validated members from a private archive, without retaining expanded resources in RAM. */
internal class WebsitePreview private constructor(private val entry: String, private val archive: ZipFile) : Closeable {
    override fun close() = archive.close()

    companion object {
        const val limit = 100L * 1024 * 1024
        private val types = mapOf("css" to "text/css", "js" to "text/javascript", "mjs" to "text/javascript",
            "json" to "application/json", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg",
            "webp" to "image/webp", "gif" to "image/gif", "svg" to "image/svg+xml", "bmp" to "image/bmp",
            "avif" to "image/avif", "woff" to "font/woff", "woff2" to "font/woff2", "ttf" to "font/ttf", "otf" to "font/otf")
        private fun validPath(name: String) = name.length in 1..4096 && name.none { it.isISOControl() || it in "\\:" } &&
            name.split('/').all { it.isNotEmpty() && it != "." && it != ".." }
        fun validEntry(name: String) = validPath(name) && '/' !in name && name.substringAfterLast('.').lowercase() in setOf("html", "htm")

        // java.util.zip does not expose Unix file types. Inspect the classic central directory
        // before ZipFile builds its index, rejecting links, special files and oversized entry counts.
        private fun validateDirectory(file: File): Int = RandomAccessFile(file, "r").use { input ->
            val tail = ByteArray(minOf(input.length(), 65557L).toInt())
            input.seek(input.length() - tail.size)
            input.readFully(tail)
            val end = ByteBuffer.wrap(tail).order(ByteOrder.LITTLE_ENDIAN)
            val offset = (tail.size - 22 downTo 0).first { end.getInt(it) == 0x06054b50 &&
                it + 22 + (end.getShort(it + 20).toInt() and 65535) == tail.size }
            require(end.getInt(offset + 4) == 0)
            val count = end.getShort(offset + 10).toInt()
            require(count in 2..500 && end.getShort(offset + 8).toInt() == count)
            val start = end.getInt(offset + 16).toLong()
            val directoryEnd = input.length() - tail.size + offset
            require(start >= 0 && start + end.getInt(offset + 12) == directoryEnd)
            input.seek(start)
            val header = ByteBuffer.allocate(46).order(ByteOrder.LITTLE_ENDIAN)
            repeat(count) {
                input.readFully(header.array())
                require(header.getInt(0) == 0x02014b50)
                val type = header.getInt(38).ushr(28)
                require(type == 0 || type == 4 || type == 8)
                val extra = listOf(28, 30, 32).sumOf { header.getShort(it).toInt() and 65535 }
                input.seek(input.filePointer + extra)
            }
            require(input.filePointer == directoryEnd)
            count
        }

        fun read(input: InputStream, expected: WebsiteEntry, directory: File? = null): WebsitePreview {
            require(validEntry(expected.name) && expected.size in 1..limit)
            val file = File.createTempFile("website-", ".zip", directory)
            try {
                val buffer = ByteArray(32768)
                file.outputStream().use { output ->
                    var size = 0L
                    while (true) {
                        val n = input.read(buffer)
                        if (n < 0) break
                        size += n
                        require(size <= limit)
                        output.write(buffer, 0, n)
                    }
                }
                return open(file, expected)
            } finally {
                // Android keeps the open descriptor readable until the preview closes.
                file.delete()
            }
        }

        fun open(file: File, expected: WebsiteEntry): WebsitePreview {
            require(file.length() in 1..limit && validEntry(expected.name) && expected.size in 1..limit)
            val buffer = ByteArray(32768)
            val count = validateDirectory(file)
            val zip = ZipFile(file)
            try {
                require(zip.size() == count)
                val files = mutableSetOf<String>()
                var total = 0L
                var previousParts = emptyList<String>()
                var previousDirectory = true
                // A directory and all its descendants are adjacent in this order. Comparing
                // neighbouring components avoids retaining every prefix of a deeply nested name.
                val members = zip.entries().asSequence().sortedBy { it.name.removeSuffix("/").lowercase() + "/" }
                for (member in members) {
                    val path = member.name.removeSuffix("/")
                    require(validPath(path))
                    val parts = path.split('/')
                    var common = 0
                    while (common < minOf(previousParts.size, parts.size) &&
                        previousParts[common].lowercase() == parts[common].lowercase()) {
                        require(previousParts[common] == parts[common])
                        common++
                    }
                    if (common == previousParts.size) require(previousDirectory && common < parts.size)
                    previousParts = parts
                    previousDirectory = member.isDirectory
                    require(member.size in 0..limit - total)
                    if (member.isDirectory) {
                        require(member.size == 0L)
                        continue
                    }
                    require(path == expected.name || path.substringAfterLast('.').lowercase() in types)
                    files.add(path)
                    val digest = if (path == expected.name) MessageDigest.getInstance("SHA-256") else null
                    val crc = CRC32()
                    var size = 0L
                    zip.getInputStream(member).use { stream ->
                        while (true) {
                            val n = stream.read(buffer)
                            if (n < 0) break
                            size += n
                            require(size <= member.size)
                            crc.update(buffer, 0, n)
                            digest?.update(buffer, 0, n)
                        }
                    }
                    total += size
                    require(size == member.size && crc.value == member.crc)
                    if (digest != null) require(size == expected.size &&
                        digest.digest().joinToString("") { "%02x".format(it) }.equals(expected.sha256, true))
                }
                require(files.size >= 2 && expected.name in files)
                return WebsitePreview(expected.name, zip)
            } catch (error: Throwable) {
                zip.close()
                throw error
            }
        }
    }

    fun webView(context: Context): WebView {
        val host = "${UUID.randomUUID()}.preview.invalid"
        val entryUrl = Uri.Builder().scheme("https").authority(host).appendPath(entry).build()
        return WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.url.buildUpon().fragment(null).build() != entryUrl

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                    val url = request.url
                    val path = url.path.orEmpty().removePrefix("/")
                    val data = runCatching { archive.getEntry(path) }.getOrNull()
                    if (request.method != "GET" || url.scheme != "https" || url.authority != host || data == null || data.isDirectory ||
                        request.isForMainFrame != (path == entry)) {
                        return WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), null)
                    }
                    val mime = if (path == entry) "text/html" else types.getValue(path.substringAfterLast('.').lowercase())
                    val headers = mapOf("Content-Security-Policy" to
                        "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
                        "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-src 'none'; " +
                        "worker-src 'none'; base-uri 'none'; form-action 'none'", "X-Content-Type-Options" to "nosniff")
                    return WebResourceResponse(mime, if (mime.startsWith("image/") || mime.startsWith("font/")) null else "UTF-8",
                        200, "OK", headers, runCatching { archive.getInputStream(data) }.getOrNull())
                }
            }
            loadUrl(entryUrl.toString())
        }
    }
}
