package com.youdao.lobsterai

import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.Charset

/** Only local, seekable FileProvider downloads reach the preview activity. */
internal data class TextPreviewPage(val text: String, val index: Int, val count: Int, val renderMarkdown: Boolean) {
    companion object {
        const val FULL_LIMIT = 2_000_000
        const val PAGE_BYTES = 32 * 1024
        private const val LOOKBACK = 1024

        fun read(file: FileChannel, index: Int, kind: RemoteFilePreviewKind): TextPreviewPage {
            val size = file.size()
            if (size <= FULL_LIMIT) {
                require(index == 0)
                val text = file.bytes(0, size.toInt()).toString(Charsets.UTF_8)
                return TextPreviewPage(text, 0, 1, kind == RemoteFilePreviewKind.MARKDOWN && size <= 1_048_576)
            }
            // Never render a partial HTML document as an active page.
            require(kind == RemoteFilePreviewKind.TEXT || kind == RemoteFilePreviewKind.MARKDOWN)
            val count = ((size - 1) / PAGE_BYTES + 1).toInt()
            require(index in 0 until count)
            val encoding = when (ByteBuffer.wrap(file.bytes(0, 2)).short.toInt() and 0xffff) {
                0xfffe -> Charsets.UTF_16LE
                0xfeff -> Charsets.UTF_16BE
                else -> Charsets.UTF_8
            }
            val start = index.toLong() * PAGE_BYTES
            val base = maxOf(0L, start - LOOKBACK)
            val end = minOf(size, start + PAGE_BYTES)
            val bytes = file.bytes(base, (minOf(size, end + 1) - base).toInt())
            val from = if (index == 0) {
                if (encoding == Charsets.UTF_8) 0 else 2
            } else boundary(bytes, LOOKBACK, encoding)
            val until = if (end == size) bytes.size else boundary(bytes, (end - base).toInt(), encoding)
            return TextPreviewPage(String(bytes, from, until - from, encoding), index, count, false)
        }

        // Both adjacent pages compute the same split, even when opened out of order.
        private fun boundary(bytes: ByteArray, offset: Int, encoding: Charset): Int {
            if (encoding != Charsets.UTF_8) {
                val high = if (encoding == Charsets.UTF_16LE) offset - 1 else offset - 2
                return if ((bytes[high].toInt() and 0xfc) == 0xd8) offset - 2 else offset
            }
            for (i in offset - 1 downTo offset - LOOKBACK) {
                if (bytes[i] == 10.toByte()) return i + 1
            }
            var split = offset
            while (split > offset - 3 && (bytes[split].toInt() and 0xc0) == 0x80) split--
            return split
        }

        private fun FileChannel.bytes(offset: Long, length: Int): ByteArray {
            position(offset)
            val buffer = ByteBuffer.allocate(length)
            while (buffer.hasRemaining()) check(read(buffer) > 0)
            return buffer.array()
        }
    }
}
