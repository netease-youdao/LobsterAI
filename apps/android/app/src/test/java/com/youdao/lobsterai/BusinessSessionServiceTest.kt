package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.net.SocketTimeoutException
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicInteger

class BusinessSessionServiceTest {
    private class Rejected : Exception()
    private class Store : BusinessSessionStoring {
        var owner: String? = null
        var value: BusinessTokens? = null
        var writes = 0
        override fun load(owner: String) = value.takeIf { this.owner == owner }
        override fun save(owner: String, tokens: BusinessTokens) { this.owner = owner; value = tokens; writes++ }
        override fun clear() { owner = null; value = null }
    }
    private fun tokens(value: String) = BusinessTokens("access-$value", "refresh-$value")
    private fun service(store: Store, refresh: (String) -> BusinessTokens = { fail("No refresh expected"); tokens("bad") }, waitMillis: Long = 120_000) =
        BusinessSessionService(store, object : BusinessSessionRefreshing {
            override fun refresh(refreshToken: String) = refresh(refreshToken)
        }, { it is Rejected }, waitMillis = waitMillis)

    @Test fun environmentInvalidationPreservesStoredTokensButDiscardsInflightRefresh() {
        val store = Store(); store.save("owner", tokens("old"))
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        val auth = service(store, refresh = { entered.countDown(); release.await(); tokens("late") })
        val executor = Executors.newSingleThreadExecutor()
        try {
            val pending = executor.submit<String> { auth.accessToken("owner", forceRefresh = true) { tokens("unexpected") } }
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            auth.invalidate()
            release.countDown()
            try { pending.get(3, TimeUnit.SECONDS); fail("Old environment refresh must fail") }
            catch (error: ExecutionException) { assertTrue(error.cause is CancellationException) }
            assertEquals(tokens("old"), store.value)
            assertEquals(1, store.writes)
            assertEquals("access-old", service(store).accessToken("owner") { tokens("unexpected") })
        } finally { release.countDown(); executor.shutdownNow() }
    }

    @Test fun confirmedBrowserSessionReplacesPhoneCacheAndSurvivesRestart() {
        val store = Store()
        val auth = service(store)
        val phone = LoginUser("42", "employee", null, null)
        val employee = phone.copy(browserOrigin = "https://example.com")
        auth.accessToken(phone.ownerId) { tokens("phone") }
        auth.install(employee.ownerId, tokens("employee"))
        assertNotEquals(phone.ownerId, employee.ownerId)
        assertNull(store.load(phone.ownerId))
        assertEquals("access-employee", service(store).accessToken(employee.ownerId) { error("Unexpected phone exchange") })
    }

    @Test fun oldInstallExchangesOnceAndPersistsBothTokens() {
        val store = Store(); val auth = service(store); var exchanges = 0
        assertEquals("access-one", auth.accessToken("owner") { exchanges++; tokens("one") })
        assertEquals("access-one", auth.accessToken("owner") { fail(); tokens("bad") })
        assertEquals(1, exchanges); assertEquals(tokens("one"), store.value)
    }
    @Test fun recreatedServiceReusesStoredTokensWithoutCallbackOrExchange() {
        val store = Store(); store.save("owner", tokens("persisted"))
        assertEquals("access-persisted", service(store).accessToken("owner") { fail(); tokens("bad") })
        assertEquals("access-persisted", service(store).accessToken("owner") { fail(); tokens("bad") })
        assertEquals(1, store.writes)
    }
    @Test fun nearExpiryJWTIsRefreshedBeforeUseWithoutSubmittingARequestWithOldToken() {
        val store = Store(); store.save("owner", tokens("old")); var calls = 0
        val auth = BusinessSessionService(store, object : BusinessSessionRefreshing {
            override fun refresh(refreshToken: String): BusinessTokens { calls++; return tokens("new") }
        }, { it is Rejected }, shouldRefresh = { it == "access-old" })
        assertEquals("access-new", auth.accessToken("owner") { fail(); tokens("bad") })
        assertEquals("access-new", auth.accessToken("owner") { fail(); tokens("bad") })
        assertEquals(1, calls)
    }
    @Test fun rejectedAccessTokenUsesRefreshTokenAndPersistsRotation() {
        val store = Store(); store.save("owner", tokens("old"))
        val auth = service(store, { assertEquals("refresh-old", it); tokens("new") })
        assertEquals("access-new", auth.accessToken("owner", true, "access-old") { fail(); tokens("bad") })
        assertEquals(tokens("new"), store.value)
    }
    @Test fun rejectedRefreshFallsBackToOneAccountExchange() {
        val store = Store(); store.save("owner", tokens("old")); var exchanges = 0
        val auth = service(store, { throw Rejected() })
        assertEquals("access-fallback", auth.accessToken("owner", true, "access-old") { exchanges++; tokens("fallback") })
        assertEquals(1, exchanges)
    }
    @Test fun refreshTimeoutPreservesSessionAndAllowsExplicitRetry() {
        val store = Store(); store.save("owner", tokens("old")); var calls = 0
        val auth = service(store, { if (++calls == 1) throw SocketTimeoutException(); tokens("new") })
        try { auth.accessToken("owner", true) { fail(); tokens("bad") }; fail() } catch (_: SocketTimeoutException) {}
        assertEquals(tokens("old"), store.value)
        assertEquals("access-new", auth.accessToken("owner", true) { fail(); tokens("bad") })
    }
    @Test fun failedInitialExchangeDoesNotPersistOrInventTokens() {
        val store = Store(); val auth = service(store)
        try { auth.accessToken("owner") { throw SocketTimeoutException() }; fail() } catch (_: SocketTimeoutException) {}
        assertNull(store.value); assertEquals(0, store.writes)
        assertEquals("access-retry", auth.accessToken("owner") { tokens("retry") })
    }
    @Test fun concurrentProfileAndRemoteShareInitialExchange() {
        val store = Store(); val auth = service(store); val calls = AtomicInteger()
        val started = CountDownLatch(1); val release = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(5)
        try {
            val futures = (1..5).map { pool.submit<String> { auth.accessToken("owner") {
                calls.incrementAndGet(); started.countDown(); release.await(); tokens("shared")
            } } }
            assertTrue(started.await(2, TimeUnit.SECONDS)); release.countDown()
            assertEquals(List(5) { "access-shared" }, futures.map { it.get(2, TimeUnit.SECONDS) })
            assertEquals(1, calls.get()); assertEquals(1, store.writes)
        } finally { release.countDown(); pool.shutdownNow() }
    }
    @Test fun concurrentUnauthorizedReadsRefreshOnceIncludingLateOld401() {
        val store = Store(); store.save("owner", tokens("old")); val calls = AtomicInteger()
        val auth = service(store, { calls.incrementAndGet(); tokens("new") })
        val pool = Executors.newFixedThreadPool(5)
        try {
            val futures = (1..5).map { pool.submit<String> { auth.accessToken("owner", true, "access-old") { fail(); tokens("bad") } } }
            assertEquals(List(5) { "access-new" }, futures.map { it.get(2, TimeUnit.SECONDS) })
            assertEquals(1, calls.get())
        } finally { pool.shutdownNow() }
    }
    @Test fun logoutRejectsLateExchangeAndDoesNotWriteItBack() {
        val store = Store(); val auth = service(store)
        val started = CountDownLatch(1); val release = CountDownLatch(1); val pool = Executors.newSingleThreadExecutor()
        try {
            val future = pool.submit<String> { auth.accessToken("old") { started.countDown(); release.await(); tokens("late") } }
            assertTrue(started.await(2, TimeUnit.SECONDS)); auth.clear(); release.countDown()
            try { future.get(2, TimeUnit.SECONDS); fail() } catch (error: ExecutionException) { assertTrue(error.cause is CancellationException) }
            assertNull(store.value); assertEquals(0, store.writes)
        } finally { release.countDown(); pool.shutdownNow() }
    }
    @Test fun lateRejectedRefreshCannotClearNewOwnersPersistedJWT() {
        val store = Store(); store.save("old", tokens("old"))
        val started = CountDownLatch(1); val release = CountDownLatch(1)
        val auth = service(store, { started.countDown(); release.await(); throw Rejected() })
        val pool = Executors.newSingleThreadExecutor()
        try {
            val old = pool.submit<String> { auth.accessToken("old", true) { fail(); tokens("bad") } }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            auth.clear()
            assertEquals("access-new", auth.accessToken("new") { tokens("new") })
            release.countDown()
            try { old.get(2, TimeUnit.SECONDS); fail() } catch (error: ExecutionException) { assertTrue(error.cause is CancellationException) }
            assertEquals(tokens("new"), store.value); assertEquals("new", store.owner)
        } finally { release.countDown(); pool.shutdownNow() }
    }
    @Test fun waitingTimeoutReleasesFlightAndLateResultCannotReplaceRetry() {
        val store = Store(); val auth = service(store, waitMillis = 10)
        val started = CountDownLatch(1); val release = CountDownLatch(1)
        val pool = Executors.newSingleThreadExecutor()
        try {
            val old = pool.submit<String> { auth.accessToken("owner") { started.countDown(); release.await(); tokens("late") } }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            try { auth.accessToken("owner") { fail(); tokens("bad") }; fail() } catch (_: TimeoutException) {}
            assertEquals("access-new", auth.accessToken("owner") { tokens("new") })
            release.countDown()
            try { old.get(2, TimeUnit.SECONDS); fail() } catch (error: ExecutionException) { assertTrue(error.cause is TimeoutException) }
            assertEquals(tokens("new"), store.value)
        } finally { release.countDown(); pool.shutdownNow() }
    }
    @Test fun accountChangeCannotReuseOtherOwnersTokens() {
        val store = Store(); store.save("old", tokens("old"))
        assertEquals("access-new", service(store).accessToken("new") { tokens("new") })
        assertEquals("new", store.owner)
    }
    @Test fun storageFailureNeverReturnsUnpersistedRotatedTokenAsSuccess() {
        val store = object : BusinessSessionStoring {
            override fun load(owner: String): BusinessTokens? = null
            override fun clear() {}
            override fun save(owner: String, tokens: BusinessTokens) { throw java.io.IOException() }
        }
        val auth = BusinessSessionService(store, object : BusinessSessionRefreshing {
            override fun refresh(refreshToken: String): BusinessTokens { error("Unexpected") }
        }, { false })
        try { auth.accessToken("owner") { tokens("one") }; fail() } catch (_: java.io.IOException) {}
    }
    @Test fun invalidTokensAndDiagnosticsNeverExposeCredentials() {
        for (value in listOf("", "null", "a\nb", "x".repeat(16_385))) {
            try { BusinessTokens(value, "refresh"); fail() } catch (_: IllegalArgumentException) {}
        }
        assertFalse(tokens("secret").toString().contains("secret"))
    }
    @Test fun readRejectionRefreshesOnceButMutationAndSecondRejectionNeverReplay() {
        var refreshes = 0
        val seen = mutableListOf<String?>()
        assertEquals("read", withBusinessReadRecovery("GET", "old", { refreshes++; "new" }) {
            seen += it
            if (it == "old") throw RemoteApiException(401, 40101, "expired")
            "read"
        })
        assertEquals(listOf("old", "new"), seen); assertEquals(1, refreshes)
        var attempts = 0
        try { withBusinessReadRecovery("POST", "old", { fail(); "new" }) {
            attempts++; throw RemoteApiException(401, 40101, "expired")
        }; fail() } catch (_: RemoteApiException) {}
        assertEquals(1, attempts)
        attempts = 0
        try { withBusinessReadRecovery("GET", "old", { "new" }) {
            attempts++; throw RemoteApiException(401, 40101, "expired")
        }; fail() } catch (_: RemoteApiException) {}
        assertEquals(2, attempts)
    }
    @Test fun idempotentSessionReadPostCanRecoverOnceAfterAuthenticationRejection() {
        val attempts = mutableListOf<String?>()
        val result = withBusinessReadRecovery("POST", "old", { "fresh" }, idempotentSessionRead = true) {
            attempts += it
            if (it == "old") throw RemoteApiException(401, 40101, "expired")
            "accepted"
        }
        assertEquals("accepted", result)
        assertEquals(listOf("old", "fresh"), attempts)
        attempts.clear()
        try {
            withBusinessReadRecovery("POST", "old", { "fresh" }, idempotentSessionRead = true) {
                attempts += it
                throw RemoteApiException(401, 40101, "expired")
            }
        } catch (_: RemoteApiException) { }
        assertEquals(listOf("old", "fresh"), attempts)
    }

    @Test fun serverFailureAndPermissionErrorsNeverTriggerReadRefresh() {
        for (error in listOf(RemoteApiException(500, 500, "server"), RemoteApiException(403, 47000, "denied"), SocketTimeoutException())) {
            try { withBusinessReadRecovery("GET", "token", { fail(); "new" }) { throw error }; fail() }
            catch (actual: Exception) { assertSame(error, actual) }
        }
    }
    @Test fun businessRejectionClassifierExcludesServerFailureAndAccountBusinessErrors() {
        assertTrue(isBusinessAuthenticationRejected(BusinessAuthException(200, 40101, "expired")))
        assertTrue(isBusinessAuthenticationRejected(RemoteApiException(401, 401, "expired")))
        assertFalse(isBusinessAuthenticationRejected(BusinessAuthException(500, 500, "server")))
        assertFalse(isBusinessAuthenticationRejected(BusinessAuthException(200, -1, "未获取到有道用户信息")))
    }
}
