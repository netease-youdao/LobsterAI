package com.youdao.lobsterai

import com.youdao.lobsterai.auth.AuthSessionExpired
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test

class SessionRefreshCoordinatorTest {
    @Test fun concurrentRequestsShareOneRefreshAndReuseItsResult() {
        val coordinator = SessionRefreshCoordinator<String>()
        val starts = AtomicInteger()
        val pool = Executors.newFixedThreadPool(6)
        val release = CountDownLatch(1)
        try {
            val futures = (1..6).map { pool.submit<String> {
                release.await()
                coordinator.refresh("owner/stale") { done -> starts.incrementAndGet(); done(Result.success("fresh")) }
            } }
            release.countDown()
            assertEquals(List(6) { "fresh" }, futures.map { it.get(2, TimeUnit.SECONDS) })
            assertEquals(1, starts.get())
        } finally { pool.shutdownNow() }
    }
    @Test fun transientFailureIsPreservedAndLaterManualRetryIsAllowed() {
        val coordinator = SessionRefreshCoordinator<String>()
        val network = java.net.SocketTimeoutException()
        try { coordinator.refresh("owner/stale") { it(Result.failure(network)) }; fail() }
        catch (error: java.net.SocketTimeoutException) { assertSame(network, error) }
        assertEquals("fresh", coordinator.refresh("owner/stale") { it(Result.success("fresh")) })
    }
    @Test fun authoritativeExpiryRemainsTypedInsteadOfBecomingANetworkError() {
        val coordinator = SessionRefreshCoordinator<String>()
        try { coordinator.refresh("owner/stale") { it(Result.failure(AuthSessionExpired())) }; fail() }
        catch (_: AuthSessionExpired) { }
    }
    @Test fun logoutCancelsOldFlightAndRejectsLateCallbacks() {
        val coordinator = SessionRefreshCoordinator<String>()
        val started = CountDownLatch(1)
        lateinit var complete: (Result<String>) -> Unit
        val pool = Executors.newSingleThreadExecutor()
        try {
            val future = pool.submit<String> { coordinator.refresh("old") { complete = it; started.countDown() } }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            coordinator.invalidate()
            complete(Result.failure(AuthSessionExpired()))
            try { future.get(2, TimeUnit.SECONDS); fail() }
            catch (error: ExecutionException) { assertTrue(error.cause is CancellationException) }
            assertEquals("new", coordinator.refresh("new") { it(Result.success("new")) })
        } finally { pool.shutdownNow() }
    }
    @Test fun timedOutRefreshAllowsRetryAndRejectsLateResult() {
        val coordinator = SessionRefreshCoordinator<String>(timeoutMillis = 10)
        lateinit var late: (Result<String>) -> Unit
        try { coordinator.refresh("same") { late = it }; fail() }
        catch (_: TimeoutException) { }
        assertEquals("fresh", coordinator.refresh("same") { it(Result.success("fresh")) })
        late(Result.failure(AuthSessionExpired()))
        assertEquals("fresh", coordinator.refresh("same") { fail("Must reuse current result") })
    }
    @Test fun changingCredentialReleasesPreviousWaitersWithoutWaitingForCallback() {
        val coordinator = SessionRefreshCoordinator<String>()
        val started = CountDownLatch(1)
        val pool = Executors.newSingleThreadExecutor()
        try {
            val old = pool.submit<String> { coordinator.refresh("old") { started.countDown() } }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            assertEquals("new", coordinator.refresh("new") { it(Result.success("new")) })
            try { old.get(2, TimeUnit.SECONDS); fail() }
            catch (error: ExecutionException) { assertTrue(error.cause is CancellationException) }
        } finally { pool.shutdownNow() }
    }
    @Test fun onlyAuthenticationFailuresTriggerRecovery() {
        assertTrue(needsSessionRefresh(RemoteApiException(200, -1, "未获取到有道用户信息")))
        assertTrue(needsSessionRefresh(ProfileHttpException(401, "Expired")))
        assertFalse(needsSessionRefresh(ProfileHttpException(500, "Server error")))
        assertFalse(needsSessionRefresh(RemoteApiException(200, -1, "Different business failure")))
        assertFalse(needsSessionRefresh(java.net.SocketTimeoutException()))
        assertFalse(needsSessionRefresh(RemoteApiException(403, 47000, "Access denied")))
    }
    @Test fun successfulRefreshRetriesOriginalAuthenticationExactlyOnce() {
        val seen = mutableListOf<String>()
        var refreshes = 0
        val result = authenticateWithSingleRefresh("stale", { refreshes++; "fresh" }) { token ->
            seen += token
            if (token == "stale") throw ProfileHttpException(200, "未获取到有道用户信息", -1)
            "access-token"
        }
        assertEquals("access-token", result)
        assertEquals(listOf("stale", "fresh"), seen)
        assertEquals(1, refreshes)
    }
    @Test fun repeatedRejectionStopsAfterOneRefresh() {
        var calls = 0
        var refreshes = 0
        try {
            authenticateWithSingleRefresh("stale", { refreshes++; "fresh" }) { _ ->
                calls++; throw ProfileHttpException(401, "Rejected")
            }
            fail()
        } catch (_: ProfileHttpException) { }
        assertEquals(2, calls)
        assertEquals(1, refreshes)
    }
    @Test fun networkFailureDoesNotRefreshOrInvalidateTheSession() {
        var refreshes = 0
        try {
            authenticateWithSingleRefresh("stale", { refreshes++; "fresh" }) { _ -> throw java.net.SocketTimeoutException() }
            fail()
        } catch (_: java.net.SocketTimeoutException) { }
        assertEquals(0, refreshes)
    }
}
