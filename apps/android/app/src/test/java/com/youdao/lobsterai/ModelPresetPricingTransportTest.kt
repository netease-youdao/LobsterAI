package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class ModelPresetPricingTransportTest {
    @Test fun selectedEnvironmentAuthCapabilitiesAndOneRefreshArePreserved() = runBlocking {
        val field = AppConfiguration::class.java.getDeclaredField("current").apply { isAccessible = true }
        val original = AppConfiguration.capture()
        try {
            for (env in listOf(AppEnvironment.PRODUCTION, AppEnvironment.TEST, AppEnvironment.PRODUCTION)) {
                val scope = EnvironmentScope(env); field.set(AppConfiguration, scope)
                val requests = mutableListOf<Request>()
                val client = OkHttpClient.Builder().addInterceptor { chain ->
                    val request = chain.request(); requests += request
                    Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("fixture")
                        .code(if (requests.size == 1) 401 else 200)
                        .body((if (requests.size == 1) "" else """{"code":0,"data":[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0.12}]}""").toResponseBody()).build()
                }.build()
                try {
                    val service = ModelPresetPricingService({ force, rejected ->
                        if (force) { assertEquals("old", rejected); "new" } else "old"
                    }, scope, client = client)
                    assertEquals(1, service.load().size)
                    assertEquals(2, requests.size)
                    assertEquals(env.apiBaseUrl.host, requests.last().url.host)
                    assertEquals("/api/models/available", requests.last().url.encodedPath)
                    assertEquals("Bearer new", requests.last().header("Authorization"))
                    assertEquals("virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1", requests.last().header("X-LobsterAI-Client-Capabilities"))
                    assertEquals("GET", requests.last().method)
                } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
            }
        } finally { field.set(AppConfiguration, original) }
    }
    @Test fun staleScopeOrChangedAccountNeverObtainsToken() = runBlocking {
        val stale = ModelPresetPricingService({ _, _ -> error("unexpected token") }, EnvironmentScope(AppEnvironment.TEST))
        assertTrue(runCatching { stale.load() }.exceptionOrNull() is EnvironmentChangedException)
        val oldAccount = ModelPresetPricingService({ _, _ -> error("unexpected token") }, isCurrent = { false })
        assertTrue(runCatching { oldAccount.load() }.exceptionOrNull() is IllegalStateException)
    }
    @Test fun lateAccountResponseIsDiscarded() = runBlocking {
        var current = true
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            current = false
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("fixture").code(200)
                .body("""{"code":0,"data":[]}""".toResponseBody()).build()
        }.build()
        try {
            assertTrue(runCatching { ModelPresetPricingService({ _, _ -> "token" }, isCurrent = { current }, client = client).load() }.isFailure)
        } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
    }

    @Test fun environmentChangesDuringAuthenticationCannotSendOldToken() = runBlocking {
        val field = AppConfiguration::class.java.getDeclaredField("current").apply { isAccessible = true }
        val original = AppConfiguration.capture()
        var requests = 0
        val client = OkHttpClient.Builder().addInterceptor { requests++; error("Must not send") }.build()
        try {
            val service = ModelPresetPricingService({ _, _ ->
                field.set(AppConfiguration, EnvironmentScope(AppEnvironment.TEST))
                "old-token"
            }, original, client = client)
            assertTrue(runCatching { service.load() }.exceptionOrNull() is EnvironmentChangedException)
            assertEquals(0, requests)
        } finally { field.set(AppConfiguration, original); client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
    }

    @Test fun switchAwayAndBackDiscardsBothSuccessAndUnauthorizedResponse() = runBlocking {
        val field = AppConfiguration::class.java.getDeclaredField("current").apply { isAccessible = true }
        val original = AppConfiguration.capture()
        try {
            for (status in listOf(200, 401)) {
                val scope = EnvironmentScope(AppEnvironment.PRODUCTION); field.set(AppConfiguration, scope)
                var tokens = 0; var requests = 0
                val client = OkHttpClient.Builder().addInterceptor { chain ->
                    requests++
                    field.set(AppConfiguration, EnvironmentScope(AppEnvironment.TEST))
                    field.set(AppConfiguration, EnvironmentScope(AppEnvironment.PRODUCTION))
                    Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("fixture").code(status)
                        .body("""{"code":0,"data":[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":99}]}""".toResponseBody()).build()
                }.build()
                try {
                    val service = ModelPresetPricingService({ force, _ -> tokens++; assertFalse(force); "token" }, scope, client = client)
                    assertTrue(runCatching { service.load() }.exceptionOrNull() is EnvironmentChangedException)
                    assertEquals(1, requests); assertEquals(1, tokens)
                } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
            }
        } finally { field.set(AppConfiguration, original) }
    }

    @Test fun forbiddenAndServerErrorsDoNotTriggerAuthenticationRefresh() = runBlocking {
        for (status in listOf(403, 500)) {
            var tokens = 0; var requests = 0
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                requests++
                Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).message("fixture").code(status)
                    .body("""{"code":$status,"message":"fixture"}""".toResponseBody()).build()
            }.build()
            try {
                val service = ModelPresetPricingService({ force, _ -> tokens++; assertFalse(force); "token" }, client = client)
                assertTrue(runCatching { service.load() }.isFailure)
                assertEquals(1, tokens); assertEquals(1, requests)
            } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
        }
    }
}
