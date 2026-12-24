package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class DailyCheckInTest {
    private class Api : DailyCheckInApi {
        var claimed = false
        var day = "2026-11-03"
        var error: Int? = null
        var failRead = false
        var gate: CompletableDeferred<Unit>? = null
        var readGate: CompletableDeferred<Unit>? = null
        val keys = mutableListOf<String>()
        var query = emptyMap<String, String>()
        fun context() = JSONObject("""{"activityCode":"daily-gift","configRevision":2,"lifecycleState":"active","authenticated":true,"serverTime":"${day}T00:00:00Z","state":{"rewardCredits":100,"claimedToday":$claimed,"completed":false,"timezone":"Asia/Shanghai"},"actions":["check_in"]}""")
        override suspend fun request(path: String, query: Map<String,String>, body: JSONObject?): JSONObject {
            if (body != null) {
                keys += body.getString("idempotencyKey")
                assertEquals(2, body.getInt("configRevision"))
                assertEquals(0, body.getJSONObject("payload").length())
                gate?.await()
                error?.let { throw ProfileHttpException(400, "failed", it) }
                claimed = true
                return JSONObject().put("context", context()).put("result", JSONObject("""{"creditsGranted":100,"claimedAt":"2026-11-03T00:00:00Z","expiresAt":"2026-12-03T00:00:00Z"}"""))
            }
            readGate?.await()
            if (failRead) throw IOException("offline")
            if (path.endsWith("slot")) {
                this.query = query
                return JSONObject("""{"slotState":"available","activity":{"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1","activityCode":"daily-gift","configRevision":2}}""")
            }
            return context()
        }
    }
    @Test fun homeBannerWaitsForInitialStatusAndStaysHiddenIfClaimed() = runBlocking {
        for (claimed in listOf(false, true)) {
            val api = Api().apply { this.claimed = claimed; readGate = CompletableDeferred() }
            val state = DailyCheckInState(api)
            assertFalse(state.showsHomeBanner)
            val request = launch { state.refresh() }
            yield()
            assertTrue(state.loading)
            assertTrue(state.showsLoadingIndicator)
            assertFalse(state.showsHomeBanner)
            api.readGate!!.complete(Unit)
            request.join()
            assertEquals(!claimed, state.showsHomeBanner)
        }
    }
    @Test fun homeBannerAllowsRetryOnLoadFailureAndHidesOnInvalidation() = runBlocking {
        val api = Api().apply { failRead = true }
        val state = DailyCheckInState(api)
        state.refresh()
        assertTrue(state.loadFailed)
        assertTrue(state.showsHomeBanner)
        api.failRead = false
        api.readGate = CompletableDeferred()
        val retry = launch { state.refresh() }
        yield()
        assertTrue(state.loading)
        assertTrue(state.showsHomeBanner)
        api.readGate!!.complete(Unit)
        retry.join()
        assertFalse(state.loadFailed)
        assertTrue(state.showsHomeBanner)
        state.invalidate()
        assertFalse(state.showsHomeBanner)
    }
    @Test fun homeBannerKeepsConfirmedEligibilityDuringRefreshThenHidesAfterClaim() = runBlocking {
        val api = Api()
        val state = DailyCheckInState(api)
        state.refresh()
        api.readGate = CompletableDeferred()
        val request = launch { state.refresh() }
        yield()
        assertTrue(state.loading)
        assertFalse(state.showsLoadingIndicator)
        assertTrue(state.showsHomeBanner)
        api.readGate!!.complete(Unit)
        request.join()
        assertEquals(CheckInOutcome.BALANCE_CHANGED, state.claim())
        assertFalse(state.showsHomeBanner)
    }
    @Test fun failedRefreshDoesNotResurfaceClaimedGiftOrBlockNextDay() = runBlocking {
        val api = Api()
        val state = DailyCheckInState(api)
        state.refresh()
        assertEquals(CheckInOutcome.BALANCE_CHANGED, state.claim("home"))
        api.failRead = true
        state.refresh()
        assertFalse(state.showsHomeBanner)
        assertEquals(CheckInOutcome.NONE, state.claim())
        assertEquals(1, api.keys.size)
        api.failRead = false
        api.day = "2026-11-04"
        api.claimed = false
        state.refresh()
        assertTrue(state.showsHomeBanner)
    }
    @Test fun successUsesDesktopParametersAndDisablesSecondClaim() = runBlocking {
        val api=Api(); val state=DailyCheckInState(api)
        state.refresh()
        assertEquals(mapOf("placement" to "desktop_sidebar", "clientVersion" to "2026.10.23", "containerApiVersion" to "2", "platform" to "darwin"),api.query)
        assertEquals(CheckInOutcome.BALANCE_CHANGED,state.claim())
        assertEquals(30L,state.feedback?.days)
        assertEquals("100",checkInCredits(state.feedback!!.credits!!))
        state.showAlreadyClaimed(); assertEquals("already_claimed", state.feedback?.key)
        assertEquals(CheckInOutcome.NONE,state.claim()); assertEquals(1,api.keys.size)
    }
    @Test fun failedReconciliationPreservesKeyButNewServerDayResetsIt() = runBlocking {
        val api=Api(); val state=DailyCheckInState(api); state.refresh()
        api.error=50000; api.failRead=true; state.claim()
        assertEquals("failed",state.feedback?.key); assertTrue(state.loadFailed)
        api.failRead=false; state.refresh(); state.claim()
        assertEquals(api.keys[0],api.keys[1])
        api.day="2026-11-04"; state.refresh(); state.claim()
        assertNotEquals(api.keys[1],api.keys[2])
    }
    @Test fun duplicateTapAndStaleAccountResponseAreIgnored() = runBlocking {
        val api=Api(); var current=true; val state=DailyCheckInState(api){current}; state.refresh()
        api.gate=CompletableDeferred()
        val pending=async { state.claim() }; yield()
        state.showAlreadyClaimed(); assertNull(state.feedback)
        assertEquals(CheckInOutcome.NONE,state.claim()); assertEquals(1,api.keys.size)
        current=false; state.invalidate(); api.gate!!.complete(Unit)
        assertEquals(CheckInOutcome.NONE,pending.await()); assertNull(state.feedback); assertNull(state.context)
    }
    @Test fun cancelledClaimDoesNotRemainBusyOrChangeRetryKey() = runBlocking {
        val api = Api(); val state = DailyCheckInState(api); state.refresh()
        api.gate = CompletableDeferred()
        val pending = launch { state.claim() }; yield()
        assertTrue(state.claiming)
        pending.cancelAndJoin()
        assertFalse(state.claiming); assertNull(state.feedback)
        api.gate = null
        state.refresh()
        assertEquals(CheckInOutcome.BALANCE_CHANGED, state.claim())
        assertEquals(api.keys[0], api.keys[1])
    }
    @Test fun lateRefreshCannotRestorePreviousAccountState() = runBlocking {
        val api = Api(); val state = DailyCheckInState(api)
        api.readGate = CompletableDeferred()
        val pending = launch { state.refresh() }; yield()
        assertTrue(state.loading)
        state.invalidate(); api.readGate!!.complete(Unit); pending.join()
        assertNull(state.context); assertNull(state.feedback); assertFalse(state.loading)
    }
    @Test fun businessFailuresMatchDesktop() = runBlocking {
        for (code in listOf(51102,51104,51100,51101,51106,50000,403)) {
            val api=Api(); val state=DailyCheckInState(api); state.refresh(); api.error=code
            val result=state.claim()
            when(code) {
                51102 -> { assertEquals(CheckInOutcome.LOGIN,result); assertTrue(state.needsLogin) }
                51104 -> { assertEquals(CheckInOutcome.BALANCE_CHANGED,result); assertEquals("received",state.feedback?.key); assertNull(state.feedback?.days) }
                51100,51101 -> assertNull(state.feedback)
                else -> assertEquals("failed",state.feedback?.key)
            }
        }
    }
    @Test fun invalidAndPartialValidityMatchesDesktopRounding() {
        assertNull(checkInValidityDays("bad","bad"))
        assertNull(checkInValidityDays("2026-11-03T00:00:00Z","2026-11-02T00:00:00Z"))
        assertEquals(1L,checkInValidityDays("2026-11-03T00:00:00Z","2026-11-03T00:01:00Z"))
        assertEquals(2L,checkInValidityDays("2026-11-03T00:00:00Z","2026-11-04T12:00:00Z"))
        assertEquals("领取失败，请重试",checkInText("failed",AppLanguage.SIMPLIFIED_CHINESE))
    }
}
