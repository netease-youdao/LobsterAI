package com.youdao.lobsterai

import okhttp3.Request
import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteRealtimeUrlTest {
    @Test fun okhttpAcceptsTicketWssUrl() {
        val request = Request.Builder()
            .url("wss://example.com/api/remote/v1/ws?ticket=one-time")
            .build()
        assertEquals("https", request.url.scheme)
        assertEquals("/api/remote/v1/ws", request.url.encodedPath)
    }
}
