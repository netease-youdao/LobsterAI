package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import com.youdao.lobsterai.auth.AuthIdentity
import com.youdao.lobsterai.auth.AuthSession
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.URL
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

@RunWith(AndroidJUnit4::class)
class BusinessAuthTransportTest {
    private class Connection(url: URL, private val body: String, private val status: Int = 200) : HttpURLConnection(url) {
        val sent = ByteArrayOutputStream()
        var closed = false
        override fun connect() {}
        override fun disconnect() { closed = true }
        override fun usingProxy() = false
        override fun getResponseCode() = status
        override fun getInputStream() = ByteArrayInputStream(body.toByteArray())
        override fun getErrorStream() = inputStream
        override fun getOutputStream() = sent
    }
    @Test fun exchangeAndRefreshUseMatchingServerContractWithoutLeakingAccountCookies() {
        val seen = mutableListOf<Connection>()
        val api = BusinessAuthApi(URL("https://example.test"), connection = { url ->
            Connection(url, if (url.path.endsWith("callback")) """{"code":0,"data":{"authCode":"one-use"}}"""
                else """{"code":0,"data":{"accessToken":"access","refreshToken":"refresh"}}""").also { seen += it }
        })
        val user = LoginUser("account", "owner", null, "Name")
        assertEquals(BusinessTokens("access", "refresh"), api.exchange(user,
            AuthSession(AuthIdentity("account", "owner", null, "Name"), "session-cookie", "login-cookie")))
        assertEquals(BusinessTokens("access", "refresh"), api.refresh("refresh-old"))
        assertEquals(listOf("/api/auth/callback", "/api/auth/exchange", "/api/auth/refresh"), seen.map { it.url.path })
        assertEquals("DICT_SESS=session-cookie; DICT_LOGIN=login-cookie", seen[0].getRequestProperty("Cookie"))
        assertEquals("electron", JSONObject(seen[0].sent.toString("UTF-8")).getString("source"))
        assertEquals("one-use", JSONObject(seen[1].sent.toString("UTF-8")).getString("authCode"))
        assertEquals("refresh-old", JSONObject(seen[2].sent.toString("UTF-8")).getString("refreshToken"))
        assertNull(seen[1].getRequestProperty("Cookie")); assertNull(seen[2].getRequestProperty("Cookie"))
        assertTrue(seen.all { it.closed && !it.instanceFollowRedirects && it.readTimeout > 0 && it.connectTimeout > 0 })
    }
    @Test fun expiryHintHandlesClockSkewAndMalformedOrOpaqueTokens() {
        fun jwt(exp: Long): String = "header." + android.util.Base64.encodeToString(
            JSONObject().put("exp", exp).toString().toByteArray(),
            android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP or android.util.Base64.NO_PADDING) + ".signature"
        assertTrue(businessJWTNeedsRefresh(jwt(100), 100))
        assertTrue(businessJWTNeedsRefresh(jwt(130), 100))
        assertFalse(businessJWTNeedsRefresh(jwt(131), 100))
        assertFalse(businessJWTNeedsRefresh(jwt(0), 100))
        assertFalse(businessJWTNeedsRefresh("opaque-token", 100))
        assertFalse(businessJWTNeedsRefresh("invalid.!.payload", 100))
    }
    @Test fun serverErrorAndMalformedTokensDoNotBecomeSuccessfulSessions() {
        val api = BusinessAuthApi(URL("https://example.test"), connection = { Connection(it, """{"code":500,"message":"unavailable"}""", 500) })
        try { api.refresh("old"); fail() }
        catch (error: BusinessAuthException) { assertEquals(500, error.status); assertFalse(isBusinessAuthenticationRejected(error)) }
        val invalid = BusinessAuthApi(URL("https://example.test"), connection = {
            Connection(it, """{"code":0,"data":{"accessToken":null,"refreshToken":"refresh"}}""")
        })
        try { invalid.refresh("old"); fail() } catch (_: Exception) {}
    }
}
