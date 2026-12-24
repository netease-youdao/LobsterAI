package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigDecimal
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.time.LocalDate

class UsageFeatureTest {
    private val date=LocalDate.parse("2026-10-23")
    private val cn=AppLanguage.SIMPLIFIED_CHINESE
    @Test fun trialShowsOnlySpendableCampaignCredits() {
        val balance = UsageParser.balance(JSONObject("""
            {"totalCreditsRemaining":1000,"creditItems":[
                {"type":"subscription","label":"标准","creditsRemaining":0.00,"expiresAt":"2026-12-30T11:07:00"},
                {"type":"campaign","label":"新订阅用户活动","creditsRemaining":1000,"expiresAt":"2026-12-30T11:07:00"}
            ]}
        """))
        assertEquals(BigDecimal("1000"), balance.total)
        assertEquals(2, balance.credits.size)
        val item = balance.availableCredits.single()
        assertEquals("新订阅用户活动", item.label)
        assertEquals(BigDecimal("1000"), item.remaining)
        assertEquals("2026-12-30T11:07:00", item.expires)
    }
    @Test fun availableCreditsKeepPaidItemsInOrderAndHandleExhaustion() {
        val balance = UsageParser.balance(JSONObject("""
            {"totalCreditsRemaining":7700.01,"creditItems":[
                {"type":"campaign","label":"新订阅用户活动","creditsRemaining":0},
                {"type":"bonus","label":"限时赠送","creditsRemaining":700},
                {"type":"subscription","label":"标准","creditsRemaining":7000},
                {"type":"boost","label":"加油包","creditsRemaining":0.01}
            ]}
        """))
        assertEquals(listOf("限时赠送", "标准", "加油包"), balance.availableCredits.map { it.label })
        assertTrue(UsageBalance(BigDecimal.ZERO, balance.credits.take(1)).availableCredits.isEmpty())
    }
    @Test fun yearWindowPadsMissingDaysAndExcludesExtraDay() {
        val days=UsageCalendar.window(listOf(UsageDay(date.minusDays(365),99),UsageDay(date,12),UsageDay(date,20)),date)
        assertEquals(365,days.size); assertEquals(20L,days.sumOf { it.tokens }); assertEquals(date.minusDays(364),days.first().date)
    }
    @Test fun weeklyUsesMondayAndLeavesInactiveDaysEmpty() {
        val days=UsageCalendar.window(listOf(UsageDay(date.minusDays(4),20),UsageDay(date,30)),date)
        val cells=UsageCalendar.cells(days,UsageMode.WEEKLY)
        assertEquals(50L,cells.last().value); assertEquals(date.minusDays(4),cells.last().monday)
        assertEquals(0L,cells[cells.lastIndex-1].colorValue)
        assertTrue(cells.last().description(UsageMode.WEEKLY,cn).contains("2026年10月19日"))
    }
    @Test fun dailyAndCumulativeHaveDifferentGridAndSameMetrics() {
        val days=UsageCalendar.window(listOf(UsageDay(date.minusDays(2),20),UsageDay(date,30)),date)
        assertEquals(30L,UsageCalendar.cells(days,UsageMode.DAILY).last().value)
        assertEquals(50L,UsageCalendar.cells(days,UsageMode.CUMULATIVE).last().value)
        assertEquals(UsageMetrics(50,30,1,1),UsageMetrics.from(days))
    }
    @Test fun streaksEndOnTodayAndResetAtGaps() {
        val days=(0..5).map { UsageDay(date.minusDays((5-it).toLong()),if(it in listOf(0,1,2,4)) 10 else 0) }
        assertEquals(UsageMetrics(40,10,0,3),UsageMetrics.from(days))
    }
    @Test fun unitsMatchPortal() {
        assertEquals("174.3K",UsageFormat.today(174321)); assertEquals("3663.2万",UsageFormat.compact(36632321,cn))
        assertEquals("1.2亿",UsageFormat.compact(120000000,cn)); assertEquals("36.6M",UsageFormat.compact(36632321,AppLanguage.ENGLISH))
        assertEquals("4,380.23",UsageFormat.credits(BigDecimal("4380.234")))
    }
    @Test fun recentWindowIncludesSevenCalendarDays() { assertEquals(mapOf("startDate" to "2026-10-17","endDate" to "2026-10-23"),UsageCalendar.recent(date)) }
    @Test fun filenamesRemainSessionTitlesAndMissingTurnTextIsSafe() {
        val item=UsageParser.records(JSONObject(records())).sessions.items.first()
        assertEquals("image-test.png",item.title(cn)); assertEquals("模型调用",item.turnTitle(cn))
    }
    @Test fun authenticationAndNetworkFailuresAreDistinct() {
        assertTrue(UsageFailure.from(ProfileHttpException(200,"未登录",-1)).login)
        assertFalse(UsageFailure.from(ProfileHttpException(500,"bad",-1)).login)
        assertEquals("network",UsageFailure.from(UnknownHostException()).key)
        assertEquals("timeout",UsageFailure.from(SocketTimeoutException()).key)
    }
    @Test fun retryOnlyRequestsFailedRegionAndKeepsGoodData() = runBlocking {
        val requests=mutableListOf<String>(); var fail=true
        val state=UsageState(UsageApi { path,_ -> requests+=path; if(path.endsWith("usage-stats") && fail) throw UnknownHostException(); fixture(path) },today={date})
        state.refresh(); assertEquals(4,requests.size); assertNotNull(state.balance); assertEquals(365,state.days.size)
        assertEquals(setOf(UsageSection.STATS),state.errors.keys)
        fail=false; requests.clear(); state.retry(UsageSection.STATS)
        assertEquals(listOf("/api/user/usage-stats"),requests); assertTrue(state.errors.isEmpty()); assertNotNull(state.stats)
    }
    @Test fun refreshFailureKeepsOldValuesAndClearsBusyState() = runBlocking {
        var fail=false
        val state=UsageState(UsageApi { path,_ -> if(fail) throw SocketTimeoutException(); fixture(path) },today={date})
        state.refresh(); val balance=state.balance; val sessions=state.sessions
        fail=true; state.refresh()
        assertEquals(balance,state.balance); assertEquals(sessions,state.sessions); assertEquals(4,state.errors.size)
        assertFalse(state.refreshing); assertTrue(state.pending.isEmpty())
    }
    @Test fun failedPageRetriesSamePageAndUsesSnapshot() = runBlocking {
        var fail=true; val queries=mutableListOf<Map<String,String>>()
        val state=UsageState(UsageApi { path,q ->
            if(q.containsKey("snapshotId")) { queries+=q; if(fail) throw SocketTimeoutException(); JSONObject(records(2,"s2")) }
            else fixture(path)
        },today={date})
        state.refresh(); state.more(false); assertEquals(1,state.sessions.size); assertEquals(1,state.records!!.sessions.page)
        assertNotNull(state.pageErrors[false]); assertNull(state.errors[UsageSection.RECORDS])
        fail=false; state.more(false)
        assertTrue(state.pageErrors.isEmpty())
        assertEquals(queries[0],queries[1]); assertEquals("snapshot",queries[1]["snapshotId"])
        assertEquals("2",queries[1]["sessionPage"]); assertEquals("1",queries[1]["legacyPage"]); assertEquals(2,state.sessions.size)
    }
    @Test fun duplicateRequestsAndPagesAfterEndAreIgnored() = runBlocking {
        val started=CompletableDeferred<Unit>(); val finish=CompletableDeferred<Unit>(); var requests=0
        val state=UsageState(UsageApi { path,q ->
            if(q.containsKey("snapshotId")) {
                requests++; started.complete(Unit); finish.await(); JSONObject(records(2,"s2"))
            } else fixture(path)
        },today={date})
        state.refresh()
        val pending=launch { state.more(false) }; started.await()
        state.more(false); finish.complete(Unit); pending.join()
        state.more(false); state.more(true)
        assertEquals(1,requests); assertFalse(state.records!!.sessions.hasMore)
        assertEquals(2,state.sessions.size); assertNull(state.pagingUnlinked)
    }
    @Test fun invalidPagesKeepExistingRowsAndExposeRetry() = runBlocking {
        for(kind in listOf("repeatedPage","emptyPage","duplicateItems","wrongSnapshot")) {
            val state=UsageState(UsageApi { path,q ->
                if(!q.containsKey("snapshotId")) fixture(path)
                else JSONObject(records(if(kind=="repeatedPage") 1 else 2,if(kind=="duplicateItems") "s1" else "next")).apply {
                    if(kind=="wrongSnapshot") put("snapshotId","different")
                    if(kind=="emptyPage") getJSONObject("sessions").put("total",30).put("items",org.json.JSONArray())
                }
            },today={date})
            state.refresh(); state.more(false)
            assertEquals(kind,listOf("s1:"),state.sessions.map { it.id })
            assertEquals(kind,1,state.records!!.sessions.page)
            assertNotNull(kind,state.pageErrors[false]); assertFalse(state.paging)
        }
    }
    @Test fun oldPageCannotOverwriteRefresh() = runBlocking {
        val started=CompletableDeferred<Unit>(); val finish=CompletableDeferred<Unit>()
        val state=UsageState(UsageApi { path,q -> if(q.containsKey("snapshotId")) { started.complete(Unit); finish.await(); JSONObject(records(2,"stale")) } else fixture(path) },today={date})
        state.refresh(); val page=launch { state.more(false) }; started.await(); state.refresh(); finish.complete(Unit); page.join()
        assertEquals(listOf("s1:"),state.sessions.map { it.id }); assertFalse(state.paging)
    }
    @Test fun cancellationDoesNotBecomeNetworkError() = runBlocking {
        val state=UsageState(UsageApi { _,_ -> delay(10000); JSONObject() },today={date})
        val job=launch { state.refresh() }; yield(); job.cancelAndJoin()
        assertTrue(state.errors.isEmpty()); assertFalse(state.refreshing); assertTrue(state.pending.isEmpty())
    }
    private fun fixture(path:String):JSONObject=JSONObject(when {
        path.endsWith("profile-summary") -> """{"totalCreditsRemaining":4380.23,"creditItems":[]}"""
        path.endsWith("usage-stats") -> """{"summary":{"todayTokensUsed":174321,"todayCreditsUsed":18.6}}"""
        path.endsWith("token-activity") -> """{"daily":[{"date":"2026-10-23","totalTokens":174321}]}"""
        else -> records()
    })
    private fun records(page:Int=1,id:String="s1")="""{"snapshotId":"snapshot","sessions":{"total":20,"page":$page,"pageSize":10,"items":[{"sessionId":"$id","sessionTitle":"image-test.png","userMessage":null,"requestCount":2,"displayCreditsUsed":6.3}]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
}
