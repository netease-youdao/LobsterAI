package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class ExpertAvatarHttpClientTest {
    private fun withServer(reply: (String) -> String, test: (String, AtomicInteger) -> Unit) {
        val server = ServerSocket(0)
        val count = AtomicInteger()
        val worker = thread(isDaemon = true) {
            while (!server.isClosed) runCatching {
                server.accept().use { socket ->
                    socket.soTimeout = 3000
                    val reader = socket.getInputStream().bufferedReader()
                    val headers = buildString {
                        while (true) { val line = reader.readLine() ?: break; if (line.isEmpty()) break; appendLine(line) }
                    }
                    count.incrementAndGet()
                    socket.getOutputStream().write(reply(headers).toByteArray())
                }
            }
        }
        try { test("http://127.0.0.1:${server.localPort}/image.png", count) }
        finally { server.close(); worker.join(2000) }
    }
    @Test fun diskCacheReusesImageAndCorruptEntryCanBeEvicted() {
        val dir = kotlin.io.path.createTempDirectory("avatar-http").toFile()
        withServer({ headers ->
            assertFalse(headers.contains("Cookie:", true)); assertFalse(headers.contains("Authorization:", true))
            "HTTP/1.1 200 OK\r\nCache-Control: public, max-age=86400\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc"
        }) { url, requests ->
            ExpertAvatarHttpClient(dir).use { client ->
                assertArrayEquals("abc".toByteArray(), client.get(url, 3, true))
                assertArrayEquals("abc".toByteArray(), client.get(url, 3, true))
                assertEquals(1, requests.get())
            }
            ExpertAvatarHttpClient(dir).use { restored ->
                assertArrayEquals("abc".toByteArray(), restored.get(url, 3, true))
                assertEquals(1, requests.get())
                restored.discardImage(url)
                restored.get(url, 3, true)
                assertEquals(2, requests.get())
            }
        }
        dir.deleteRecursively()
    }
    @Test fun redirectsAndOversizedResponsesAreRejected() {
        val dir = kotlin.io.path.createTempDirectory("avatar-http").toFile()
        listOf(
            "HTTP/1.1 302 Found\r\nLocation: /other\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nabc",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n4\r\nabcd\r\n0\r\n\r\n"
        ).forEach { response -> withServer({ response }) { url, requests ->
            ExpertAvatarHttpClient(dir).use { client ->
                assertTrue(runCatching { client.get(url, 3) }.isFailure)
                assertEquals(1, requests.get())
            }
        } }
        dir.deleteRecursively()
    }
}
