package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DailyCheckInTransportTest {
    @Test fun unauthorizedRetriesSameBodyOnSelectedHost() = runBlocking {
        val requests=mutableListOf<Request>(); val bodies=mutableListOf<String>(); val refreshes=mutableListOf<Boolean>()
        val environment=AppConfiguration.capture()
        val client=OkHttpClient.Builder().addInterceptor { chain ->
            val request=chain.request(); requests+=request
            bodies+=Buffer().also{request.body!!.writeTo(it)}.readUtf8()
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(if(requests.size==1)401 else 200).message("test")
                .body((if(requests.size==1) "" else """{"code":0,"data":{"ok":true}}""").toResponseBody()).build()
        }.build()
        try {
            val service=DailyCheckInService({force,rejected ->
                refreshes+=force
                if(force) {assertEquals("old",rejected); "new"} else "old"
            },environment,client=client)
            val body=JSONObject().put("configRevision",2).put("idempotencyKey","stable-key").put("payload",JSONObject())
            assertTrue(service.request("/api/client-activities/daily-gift/actions/check_in",body=body).getBoolean("ok"))
            assertEquals(listOf(false,true),refreshes)
            assertEquals(bodies[0],bodies[1])
            assertEquals(environment.apiBaseUrl.host,requests[0].url.host)
            assertEquals("Bearer new",requests[1].header("Authorization"))
        } finally {client.dispatcher.executorService.shutdown();client.connectionPool.evictAll()}
    }
    @Test fun permissionDenialIsNotRetriedAsAuthenticationFailure() = runBlocking {
        var requests = 0
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            requests++
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(403).message("Forbidden")
                .body("""{"code":403,"message":"无权限","data":null}""".toResponseBody()).build()
        }.build()
        try {
            val service = DailyCheckInService({ force, _ -> assertFalse(force); "token" }, client = client)
            val error = runCatching { service.request("/api/client-activities/daily-gift/actions/check_in", body = JSONObject()) }.exceptionOrNull()
            assertEquals(403, (error as ProfileHttpException).code)
            assertFalse(checkInNeedsLogin(error))
            assertEquals(1, requests)
        } finally { client.dispatcher.executorService.shutdown(); client.connectionPool.evictAll() }
    }
    @Test fun obsoleteEnvironmentNeverObtainsToken() = runBlocking {
        val service=DailyCheckInService({_,_->error("Must not obtain token")},EnvironmentScope(AppEnvironment.TEST))
        assertTrue(runCatching {service.request("/api/client-activities/slot")}.exceptionOrNull() is EnvironmentChangedException)
    }
}
