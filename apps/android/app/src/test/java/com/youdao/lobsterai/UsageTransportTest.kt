package com.youdao.lobsterai

import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import org.junit.Assert.*
import org.junit.Test
import java.net.ServerSocket
import java.net.URL
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class UsageTransportTest {
    @Test fun rejectedJWTIsRefreshedOnceAndAuthorizationIsNotLogged() = runBlocking {
        val server=ServerSocket(0); val auth=mutableListOf<String>(); val refresh=mutableListOf<Boolean>(); val logs=mutableListOf<String>()
        val worker=thread(isDaemon=true) {
            repeat(2) { index -> server.accept().use { socket ->
                val reader=socket.getInputStream().bufferedReader()
                var line=reader.readLine()
                while(!line.isNullOrEmpty()) { if(line.startsWith("Authorization:")) auth+=line; line=reader.readLine() }
                val body=if(index==0) """{"code":-1,"message":"未登录"}""" else """{"code":0,"data":{"ok":true}}"""
                val bytes=body.toByteArray()
                socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray()+bytes)
            } }
        }
        try {
            val service=UsageService({ force,rejected -> refresh+=force; if(force) { assertEquals("old-secret",rejected); "fresh-secret" } else "old-secret" },URL("http://127.0.0.1:${server.localPort}"),{logs+=it})
            assertTrue(service.get("/api/user/token-activity",emptyMap()).getBoolean("ok"))
            assertEquals(listOf(false,true),refresh); assertEquals(listOf("Authorization: Bearer old-secret","Authorization: Bearer fresh-secret"),auth)
            assertFalse(logs.joinToString().contains("secret"))
        } finally { server.close(); worker.join(1000) }
    }
    @Test fun stalledResponseTimesOutAndCanBeRetried() = runBlocking {
        val server=ServerSocket(0)
        val worker=thread(isDaemon=true) { runCatching { server.accept().use { Thread.sleep(600) } } }
        val client=OkHttpClient.Builder().readTimeout(100,TimeUnit.MILLISECONDS).callTimeout(300,TimeUnit.MILLISECONDS).build()
        try {
            val service=UsageService({_,_->"test"},URL("http://127.0.0.1:${server.localPort}"),client=client)
            val error=runCatching { service.get("/api/user/token-activity",emptyMap()) }.exceptionOrNull()
            assertTrue("Expected socket timeout, got $error",error is SocketTimeoutException)
            assertEquals("timeout",UsageFailure.from(error!!).key)
        } finally { server.close(); worker.join(1000); client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
    }
    @Test fun leavingScreenCancelsPendingTransport() = runBlocking {
        val server=ServerSocket(0); val accepted=CompletableDeferred<Unit>()
        val worker=thread(isDaemon=true) { runCatching { server.accept().use { accepted.complete(Unit); while(it.getInputStream().read()!=-1) {} } } }
        val client=OkHttpClient()
        try {
            val service=UsageService({_,_->"test"},URL("http://127.0.0.1:${server.localPort}"),client=client)
            val request=launch { service.get("/api/user/token-activity",emptyMap()) }
            withTimeout(3000) { accepted.await(); request.cancelAndJoin() }
            worker.join(1000); assertFalse("Cancelled connection should be closed",worker.isAlive)
        } finally { server.close(); client.connectionPool.evictAll(); client.dispatcher.executorService.shutdown() }
    }
}
