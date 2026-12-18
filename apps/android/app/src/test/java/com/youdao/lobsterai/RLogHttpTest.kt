package com.youdao.lobsterai

import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.ForwardingSource
import okio.Timeout
import okio.buffer
import org.junit.Assert.*
import org.junit.Test

class RLogHttpTest {
    private fun call(body: ResponseBody, status: Int = 200): Call {
        val request = Request.Builder().url("https://example.invalid/").build()
        return object : Call {
            override fun request() = request
            override fun execute() = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("test").body(body).build()
            override fun enqueue(responseCallback: Callback) = error("Synchronous fake only")
            override fun cancel() = Unit
            override fun isExecuted() = false
            override fun isCanceled() = false
            override fun timeout() = Timeout.NONE
            override fun clone(): Call = call(body, status)
        }
    }
    @Test fun clientHasNoSharedCredentialsRedirectsRetriesOrCache() {
        val client = rlogHttpClient()
        assertFalse(client.followRedirects); assertFalse(client.followSslRedirects); assertFalse(client.retryOnConnectionFailure)
        assertEquals(10000, client.callTimeoutMillis); assertNull(client.cache)
        assertTrue(client.interceptors.isEmpty()); assertTrue(client.networkInterceptors.isEmpty())
        assertSame(CookieJar.NO_COOKIES, client.cookieJar)
        assertSame(Authenticator.NONE, client.authenticator)
    }
    @Test fun errorAndPartialEnvelopesDoNotBecomeIdentity() {
        assertNull(readRLogIdentity(call("{\"code\":0,\"data\":{\"yid\":\"id\"}}".toResponseBody(), 401)))
        assertNull(readRLogIdentity(call("{\"code\":1,\"data\":{\"yid\":\"id\"}}".toResponseBody())))
        assertNull(readRLogIdentity(call("{\"code\":0}".toResponseBody())))
        assertTrue(runCatching { readRLogIdentity(call("{\"code\":0,\"data\":".toResponseBody())) }.isFailure)
        assertEquals("id", readRLogIdentity(call("{\"code\":0,\"data\":{\"yid\":\"id\"}}".toResponseBody()))?.getString("yid"))
    }
    @Test fun unknownLengthResponseIsBoundedWhileStreamingAndClosed() {
        var bytesRead = 0L; var closed = false
        val source = object : ForwardingSource(Buffer().write(ByteArray(1024 * 1024))) {
            override fun read(sink: Buffer, byteCount: Long): Long = super.read(sink, byteCount).also { if (it > 0) bytesRead += it }
            override fun close() { closed = true; super.close() }
        }.buffer()
        val body = object : ResponseBody() {
            override fun contentType(): MediaType? = null
            override fun contentLength() = -1L
            override fun source(): BufferedSource = source
        }
        assertNull(readRLogIdentity(call(body)))
        assertTrue(bytesRead <= 256 * 1024 + 8192); assertTrue(closed)
    }
    @Test fun oversizedDeclaredBodyIsRejectedBeforeReading() {
        var read = false
        val body = object : ResponseBody() {
            override fun contentType(): MediaType? = null
            override fun contentLength() = 300_000L
            override fun source(): BufferedSource = object : ForwardingSource(Buffer()) {
                override fun read(sink: Buffer, byteCount: Long): Long { read = true; return -1 }
            }.buffer()
        }
        assertNull(readRLogIdentity(call(body))); assertFalse(read)
    }
}
