package com.youdao.lobsterai

import java.io.ByteArrayOutputStream
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertTrue
import org.junit.Test

class WebsitePreviewTest {
    private val html = "<p>Local website</p>".toByteArray()
    private val entry = WebsiteEntry("index.html", html.size.toLong(),
        MessageDigest.getInstance("SHA-256").digest(html).joinToString("") { "%02x".format(it) })

    private fun archive(vararg resources: String): ByteArray = ByteArrayOutputStream().also { buffer ->
        ZipOutputStream(buffer).use { zip ->
            for ((name, data) in (listOf("index.html" to html) + resources.map { it to "p{color:green}".toByteArray() })) {
                zip.putNextEntry(ZipEntry(name))
                zip.write(data)
                zip.closeEntry()
            }
        }
    }.toByteArray()

    @Test fun supportsWebFontsModulesAndLargeResourcesWithinTheExpandedLimit() {
        for (ext in listOf("woff", "woff2", "ttf", "otf", "svg", "bmp", "avif", "mjs")) {
            WebsitePreview.read(archive("assets/file.$ext").inputStream(), entry).close()
        }
        fun largeZip(mebibytes: Int) = ByteArrayOutputStream().also { bytes ->
            ZipOutputStream(bytes).use { zip ->
                zip.putNextEntry(ZipEntry(entry.name))
                zip.write(html)
                zip.closeEntry()
                zip.putNextEntry(ZipEntry("photo.bmp"))
                val block = ByteArray(1024 * 1024)
                repeat(mebibytes) { zip.write(block) }
                zip.closeEntry()
            }
        }.toByteArray()
        WebsitePreview.read(largeZip(31).inputStream(), entry).close()
        assertTrue(runCatching { WebsitePreview.read(largeZip(100).inputStream(), entry) }.isFailure)
    }

    @Test fun rejectsConflictingPathsInAnyOrder() {
        for ((first, second) in listOf("img/a.svg" to "IMG/b.svg", "logo.svg" to "logo.svg/icon.svg", "a.css" to "A.css")) {
            assertTrue(runCatching { WebsitePreview.read(archive(first, second).inputStream(), entry) }.isFailure)
            assertTrue(runCatching { WebsitePreview.read(archive(second, first).inputStream(), entry) }.isFailure)
        }
    }

    @Test fun rejectsUnixSymlinkInCentralDirectory() {
        val bytes = archive("assets/icon.svg")
        val signature = byteArrayOf(0x50, 0x4b, 1, 2)
        val header = (0..bytes.size - 46).last { i -> signature.indices.all { bytes[i + it] == signature[it] } }
        bytes[header + 5] = 3
        bytes[header + 41] = 0xa1.toByte()
        assertTrue(runCatching { WebsitePreview.read(bytes.inputStream(), entry) }.isFailure)
    }

    @Test fun validatesEntryAndResourceNames() {
        val zip = archive("assets/site.css")
        WebsitePreview.read(zip.inputStream(), entry).close()
        assertTrue(runCatching { WebsitePreview.read(zip.inputStream(), entry.copy(sha256 = "0".repeat(64))) }.isFailure)
        assertTrue(runCatching { WebsitePreview.read(archive("../other.css").inputStream(), entry) }.isFailure)
        assertTrue(runCatching { WebsitePreview.read(archive("second.html").inputStream(), entry) }.isFailure)
    }
}
