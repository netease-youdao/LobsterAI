package com.youdao.lobsterai

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException

class CloudScheduleStoreTest {
    private val now = "2026-12-15T01:00:00Z"
    private val next = "2026-12-16T01:00:00Z"
    private val rule = ScheduleRule(ScheduleFrequency.DAILY, "09:00", "Asia/Shanghai")
    private val plan = cloudObject("id" to "sch", "version" to "4", "status" to "active", "title" to "Report",
        "serverNow" to now, "nextFireAt" to next, "rule" to rule.toJson())
    private val policy = cloudObject("version" to 1, "canActivate" to true, "dispatchEnabled" to true,
        "supportsResultFeed" to true, "recoveryPolicy" to cloudObject("failureNoticeThreshold" to 3))
    private fun page(id: String, next: String? = null) = cloudObject("nextCursor" to next, "items" to JSONArray().put(
        cloudObject("id" to id, "scheduleId" to "sch", "kind" to "scheduled", "timeZone" to "UTC", "createdAt" to now,
            "outcome" to "accepted", "runId" to "run_$id", "taskId" to "task_$id", "runStatus" to "succeeded",
            "resultPreview" to "preview")))

    private inner class Fixture : ScheduleSource, ScheduleJournal {
        val writes = mutableMapOf<Pair<String, String>, ScheduleIntent>()
        val requests = mutableListOf<String>()
        override var identity = "account"
        override val enterprise = false
        override val caps = cloudObject("features" to cloudObject("scheduledTasks" to true, "mainAgent" to true), "schedulePolicy" to policy)
        override val catalog = cloudObject("catalogVersion" to "cat", "executionModes" to JSONArray().put(
            cloudObject("executionMode" to "standard", "models" to JSONArray().put(
                cloudObject("modelRef" to "fast", "version" to "1", "displayName" to "Fast")))))
        override val ready = true
        override fun load(identity: String) = writes.filterKeys { it.first == identity }.values.toList()
        override fun destroy() { writes.clear() }
        override suspend fun record(identity: String, intent: ScheduleIntent, remove: Boolean) {
            if (remove) writes.remove(identity to intent.id)
            else writes[identity to intent.id] = ScheduleIntent.fromJson(intent.check.put("id", intent.id))
        }
        var handler: suspend (String, JSONObject?, String?) -> JSONObject? = { _, _, _ -> null }
        override suspend fun json(path: String, body: JSONObject?, query: Map<String, String>): JSONObject {
            requests += (if (body == null) "GET " else "POST ") + path
            handler(path, body, query["cursor"])?.let { return it }
            return when (requests.last()) {
                "GET schedules" -> cloudObject("items" to JSONArray().put(plan), "serverNow" to now)
                "GET schedules/sch" -> plan
                "GET schedule-occurrences", "GET schedules/sch/occurrences" -> page("recent", "older")
                else -> throw AssertionError("Unexpected request $path")
            }
        }
        suspend fun open() = CloudScheduleStore(this, this).also { it.enter() }
    }

    @Test fun olderServerAndDisabledActivationNeverSubmitNewSchedules() = runBlocking {
        val api = Fixture()
        api.caps.getJSONObject("features").remove("scheduledTasks")
        val store = api.open()
        assertTrue(api.requests.isEmpty())
        assertFalse(store.canManage)
        api.caps.getJSONObject("features").put("scheduledTasks", true)
        policy.put("version", 2).put("supportsResultFeed", false)
        store.enter()
        assertTrue(store.canManage)
        assertFalse(store.allowsActivation)
        assertEquals(3, store.policy?.failureNoticeThreshold)
        assertTrue(runCatching { store.send(ScheduleOperation.CREATE) }.isFailure)
        assertEquals(listOf("GET schedules"), api.requests)
        api.handler = { path, body, _ ->
            assertEquals("schedules/sch/pause", path)
            cloudObject("commandId" to body!!.getString("commandId"), "scheduleId" to "sch", "status" to "paused", "version" to "5")
        }
        store.send(ScheduleOperation.PAUSE, store.plans.single())
        assertEquals(ScheduleStatus.PAUSED, store.plans.single().status)
    }

    @Test fun togglesAreImmediateAndStaleReadsCannotUndoNewerReceipt() = runBlocking {
        val api = Fixture()
        val store = api.open()
        store.showDetail("sch")
        api.handler = { path, body, _ ->
            if (path != "schedules/sch/pause") null else {
                assertEquals(setOf("commandId", "expectedVersion"), body!!.keys().asSequence().toSet())
                assertEquals("4", body.getString("expectedVersion"))
                cloudObject("commandId" to body.getString("commandId"), "scheduleId" to "sch", "status" to "paused", "version" to "5")
            }
        }
        store.send(ScheduleOperation.PAUSE, store.detail)
        assertEquals(ScheduleStatus.PAUSED, store.detail?.status)
        assertNull(store.detail?.nextFireAt)
        store.refresh()
        assertEquals("5", store.detail?.version)
        store.closeDetail()
        store.refresh()
        assertEquals(ScheduleStatus.PAUSED, store.plans.single().status)
        assertTrue(api.writes.isEmpty())
    }

    @Test fun leavingWhilePreviewLoadsDiscardsTheResumeConfirmation() = runBlocking {
        plan.put("status", "paused")
        val api = Fixture()
        val store = api.open()
        val preview = CompletableDeferred<JSONObject>()
        api.handler = { path, _, _ -> if (path == "schedules/preview") preview.await() else null }
        val actions = ScheduleActions(store, ScheduleNavigation(), this) {}
        actions.toggle(store.plans.single())
        yield()
        assertEquals("POST schedules/preview", api.requests.last())
        actions.dismiss()
        store.selectTab(true)
        preview.complete(cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(next), "warnings" to JSONArray()))
        yield()
        assertNull(actions.confirmation)
        assertNull(actions.fetching)
        assertFalse(api.requests.contains("POST schedules/sch/resume"))
    }

    @Test fun onlyUncertainTogglesShowARecoveryCardAndItStaysWhileChecking() = runBlocking {
        val api = Fixture()
        val store = api.open()
        api.handler = { path, _, _ ->
            assertEquals("schedules/sch/pause", path)
            assertTrue(store.locked("sch"))
            assertTrue(store.pendingNotices.isEmpty())
            throw IOException("Response lost")
        }
        val failure = runCatching { store.send(ScheduleOperation.PAUSE, store.plans.single()) }.exceptionOrNull()
        assertTrue(failure is IOException)
        val intent = store.pendingNotices.single()
        assertEquals(ScheduleStatus.ACTIVE, store.plans.single().status)
        api.handler = { path, _, _ ->
            assertEquals("schedule-requests/${intent.id}/resolve", path)
            assertEquals(intent, store.pendingNotices.single())
            assertTrue(intent.id in store.submitting)
            cloudObject("resolution" to "applied", "receipt" to cloudObject("commandId" to intent.id,
                "scheduleId" to "sch", "status" to "paused", "version" to "5"))
        }
        store.resolve(intent)
        assertEquals(ScheduleStatus.PAUSED, store.plans.single().status)
        assertFalse(store.locked("sch"))
        assertTrue(store.pendingNotices.isEmpty())
        assertEquals(1, api.requests.count { it == "POST schedules/sch/pause" })
    }

    @Test fun choosingAnotherRowDiscardsAnOlderResumePreview() = runBlocking {
        plan.put("status", "paused")
        val api = Fixture()
        val store = api.open()
        val first = store.plans.single()
        val second = first.copy(id = "second", title = "Second")
        val preview = CompletableDeferred<JSONObject>()
        api.handler = { path, _, _ -> if (path == "schedules/preview") preview.await() else null }
        val actions = ScheduleActions(store, ScheduleNavigation(), this) {}
        actions.toggle(first)
        yield()
        assertFalse(actions.enabled(first))
        assertTrue(actions.enabled(second))
        actions.delete(second)
        preview.complete(cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(next), "warnings" to JSONArray()))
        yield()
        assertEquals(second.title, actions.confirmation?.title)
        assertTrue(actions.confirmation?.destructive == true)
        assertTrue(actions.enabled(first))
        assertTrue(api.writes.isEmpty())
    }

    @Test fun resumingWithReviewAndReauthorizationRequiresBothConfirmations() = runBlocking {
        plan.put("status", "blocked").put("needsReview", true).put("needsReauthorization", true)
        val api = Fixture()
        val store = api.open()
        val actions = ScheduleActions(store, ScheduleNavigation(), this) {}
        var submitted: JSONObject? = null
        api.handler = { path, body, _ ->
            when (path) {
                "schedules/sch" -> JSONObject(plan.toString()).put("reauthorizationToken", "fixture")
                "schedules/preview" -> cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(next), "warnings" to JSONArray())
                "schedules/sch/resume" -> {
                    submitted = body
                    cloudObject("commandId" to body!!.getString("commandId"), "scheduleId" to "sch",
                        "status" to "active", "version" to "5", "nextFireAt" to next)
                }
                else -> null
            }
        }
        actions.toggle(store.plans.single())
        yield()
        val review = checkNotNull(actions.confirmation)
        assertTrue(review.message.contains(scheduleReviewMessage))
        assertNull(submitted)
        review.confirm()
        yield()
        assertNull(submitted)
        val authorize = checkNotNull(actions.confirmation)
        assertNotSame(review, authorize)
        authorize.confirm()
        yield()
        val body = checkNotNull(submitted)
        assertTrue(body.getBoolean("reviewAcknowledged"))
        assertEquals("fixture", body.getString("reauthorizationToken"))
        assertEquals(next, body.getString("confirmedNextFireAt"))
        assertEquals("4", body.getString("expectedVersion"))
        assertEquals(ScheduleStatus.ACTIVE, store.plans.single().status)
    }

    @Test fun unknownManualRunIsOnlyResolvedUnderOriginalAccountAfterRestart() = runBlocking {
        val api = Fixture()
        val store = api.open()
        api.handler = { path, body, _ ->
            if (path == "schedules/sch/run-now") {
                assertTrue(store.locked("sch"))
                assertEquals(body!!.getString("commandId"), api.writes.values.single().id)
                assertEquals("4", body.getString("expectedVersion"))
                throw IOException()
            }
            null
        }
        assertTrue(runCatching {
            store.send(ScheduleOperation.RUN_NOW, store.plans.single(), cloudObject("validUntil" to "2026-12-15T01:02:00Z"))
        }.isFailure)
        val original = store.pending.single()
        assertTrue(store.locked("sch"))
        assertTrue(runCatching { store.send(ScheduleOperation.RUN_NOW, store.plans.single()) }.isFailure)
        api.identity = "other"
        store.enter()
        assertTrue(store.pending.isEmpty())
        assertTrue(runCatching { store.resolve(original) }.isFailure)
        api.identity = "account"
        val reopened = api.open()
        assertEquals(original.redacted, reopened.pending.single())
        api.handler = { path, body, _ ->
            assertEquals("schedule-requests/${original.id}/resolve", path)
            assertEquals("run_now", body!!.getString("operation"))
            assertEquals("sch", body.getString("scheduleId"))
            assertEquals(2, body.length())
            cloudObject("resolution" to "applied", "receipt" to cloudObject("commandId" to original.id, "scheduleId" to "sch",
                "version" to "5", "status" to "active", "occurrenceId" to "manual"))
        }
        assertEquals("manual", reopened.resolve(reopened.pending.single())?.occurrenceId)
        assertTrue(reopened.pending.isEmpty())
        assertEquals(1, api.requests.count { it == "POST schedules/sch/run-now" })
    }

    @Test fun mismatchedCreationReceiptRemainsLockedUntilClosedAndRecoversOnlyInMemoryDraft() = runBlocking {
        val api = Fixture()
        val store = api.open()
        api.handler = { _, _, _ -> cloudObject("requestId" to "wrong", "scheduleId" to "sch", "version" to "1", "status" to "active") }
        assertTrue(runCatching { store.send(ScheduleOperation.CREATE, command = cloudObject("prompt" to "private")) }.isFailure)
        assertNull(api.writes.values.single().command)
        assertNull(store.receipt)
        assertTrue(store.locked(null))
        val intent = store.pending.single()
        api.handler = { _, body, _ ->
            assertEquals("create", body!!.getString("operation"))
            assertFalse(body.has("scheduleId"))
            cloudObject("resolution" to "closed", "receipt" to JSONObject.NULL)
        }
        assertNull(store.resolve(intent))
        assertFalse(store.locked(null))
        assertEquals("private", store.closedDraft?.command?.field("prompt"))
        store.reset()
        assertNull(store.closedDraft)
    }

    @Test fun lateListReadDoesNotResurrectDeletedSchedule() = runBlocking {
        val api = Fixture()
        val store = api.open()
        val gate = CompletableDeferred<Unit>()
        api.handler = { path, body, _ ->
            if (path == "schedules") {
                gate.await()
                cloudObject("items" to JSONArray().put(plan), "serverNow" to now)
            } else {
                assertEquals("schedules/sch/delete", path)
                cloudObject("scheduleId" to "sch", "resourceState" to "deleted", "commandId" to body!!.getString("commandId"))
            }
        }
        val lateRead = async(start = CoroutineStart.UNDISPATCHED) { store.refresh() }
        store.send(ScheduleOperation.DELETE, store.plans.single())
        gate.complete(Unit)
        lateRead.await()
        assertTrue(store.plans.isEmpty())
        assertTrue(store.feed.items.isEmpty())
    }

    @Test fun feedRetriesOnlyFailedCursorAndRestartsAfterExpiry() = runBlocking {
        val api = Fixture()
        val store = api.open()
        val cursors = mutableListOf<String?>()
        api.handler = { path, _, cursor ->
            assertEquals("schedule-occurrences", path)
            cursors += cursor
            when (cursors.size) {
                1 -> throw IOException()
                2 -> page("older", "last")
                3 -> throw CloudFailure(410, 48017, "CURSOR_EXPIRED")
                else -> page("fresh")
            }
        }
        store.loadPage(history = false, more = true)
        assertNotNull(store.feed.failure)
        store.retryPage(history = false)
        assertEquals(listOf("recent", "older"), store.feed.items.map { it.id })
        store.loadPage(history = false, more = true)
        assertEquals(listOf("older", "older", "last", null), cursors)
        assertEquals("fresh", store.feed.items.single().id)
        store.removeTask("task_fresh")
        assertTrue(store.feed.items.isEmpty())
    }

    @Test fun missingResultRemovesItsPreviewAndCannotBeRestoredByOlderReads() = runBlocking {
        val api = Fixture()
        val store = api.open()
        api.handler = { path, _, cursor ->
            assertEquals("schedule-occurrences/recent/result", path)
            if (cursor == null) cloudObject("text" to "first", "nextCursor" to "next")
            else throw CloudFailure(404, 48012)
        }
        val result = store.readText("recent", null)
        assertEquals("first", result.text)
        assertTrue(runCatching { store.readText("recent", result.nextCursor) }.isFailure)
        api.handler = { _, _, _ -> null }
        store.loadPage(history = false)
        assertNull(store.feed.items.single().resultPreview)
        assertFalse(store.feed.items.single().canOpen)
    }

    @Test fun lateDetailCannotReopenAfterNavigatingBack() = runBlocking {
        val api = Fixture()
        val store = api.open()
        val gate = CompletableDeferred<Unit>()
        api.handler = { path, _, _ ->
            assertEquals("schedules/sch", path)
            gate.await()
            plan
        }
        val open = async(start = CoroutineStart.UNDISPATCHED) { store.showDetail("sch") }
        store.closeDetail()
        gate.complete(Unit)
        open.await()
        assertNull(store.detail)
        assertNull(store.detailId)
        assertTrue(store.canManage)
    }

    @Test fun privacyRevalidatesListAndForbiddenHistoryClearsPreviouslyReadableResults() = runBlocking {
        val api = Fixture()
        val store = api.open()
        store.showDetail("sch")
        assertTrue(store.history.loaded)
        store.leave(privacy = true)
        assertFalse(store.canShowList)
        assertTrue(store.history.items.isEmpty())
        assertEquals("sch", store.detailId)
        api.handler = { path, _, _ ->
            if (path == "schedules/sch/occurrences") throw CloudFailure(403, 48021, "OWNER_UNAVAILABLE")
            null
        }
        store.enter()
        assertFalse(store.canManage)
        assertNull(store.detail)
        assertNull(store.detailId)
        assertNotNull(store.failure)
        assertTrue(store.feed.items.isEmpty())
        store.refresh()
        assertTrue(store.canManage)
    }

    @Test fun previewHasNoCommandAndInterpretationLimitsDoNotDisableScheduling() = runBlocking {
        val api = Fixture()
        policy.put("supportsDialogInterpretation", true)
        val store = api.open()
        api.handler = { path, body, _ ->
            if (path == "schedules/interpret") throw CloudFailure(429, 48019, retryAfterMs = 60_000L)
            assertEquals("schedules/preview", path)
            assertEquals(1, body!!.length())
            assertEquals(rule, ScheduleRule.fromJson(body.getJSONObject("rule")))
            cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(next), "warnings" to JSONArray())
        }
        assertTrue(runCatching { store.interpret(cloudObject("text" to "news")) }.isFailure)
        assertEquals(next, store.preview(rule).fireTimes.single())
        assertTrue(store.allowsActivation)
        api.handler = { _, _, _ -> throw CloudFailure(429, 48019, retryAfterMs = 60_000L) }
        assertTrue(runCatching { store.preview(rule) }.isFailure)
        assertFalse(store.canManage)
        assertTrue(api.writes.isEmpty())
    }
}
