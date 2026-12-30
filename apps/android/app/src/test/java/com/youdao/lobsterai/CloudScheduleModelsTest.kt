package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class CloudScheduleModelsTest {
    private val rule = ScheduleRule(ScheduleFrequency.DAILY, "08:30", "Asia/Shanghai")
    private val plan = CloudSchedule("sch", "News", "7", ScheduleStatus.ACTIVE, rule)
    private val occurrence = ScheduleOccurrence(
        "occ", "sch", "UTC", "scheduled", "2026-12-15T00:30:02Z", "accepted",
        taskId = "task", runId = "run", runStatus = "succeeded", runVersion = "10", resultPreview = "answer",
    )

    @Test fun wireRulesKeepCalendarAndOnlyFieldsOfTheSelectedFrequency() {
        val weekly = rule.copy(frequency = ScheduleFrequency.WEEKLY, weekdays = listOf(1, 3, 7),
            startDate = "2026-12-17", endDate = "2027-05-01")
        assertEquals(weekly, ScheduleRule.fromJson(weekly.toJson()))
        val once = weekly.copy(frequency = ScheduleFrequency.ONCE, dayOfMonth = 9, date = "2027-04-30")
        assertEquals(setOf("frequency", "localTime", "timeZone", "date"), once.toJson().keys().asSequence().toSet())
        assertEquals("2027-04-30", ScheduleRule.fromJson(once.toJson()).date)
        assertEquals(ScheduleFrequency.UNKNOWN, ScheduleRule.fromJson(rule.toJson().put("frequency", "later")).frequency)
        assertFalse(plan.copy(status = ScheduleStatus.UNKNOWN).canRun)
        assertFalse(plan.copy(needsReauthorization = true).canRun)
        assertFalse(plan.copy(needsReview = true).canRun)
        assertFalse(plan.copy(lastOccurrence = occurrence.copy(runStatus = "unknown_status")).canRun)
    }

    @Test fun previewsAreStrictlyFutureOrderedAndBounded() {
        val now = "2026-12-15T00:00:00Z"
        val first = "2026-12-15T00:30:00Z"
        val later = "2026-12-16T00:30:00Z"
        fun preview(vararg values: String) = SchedulePreview(now, values.toList(), emptyList())
        assertTrue(preview(first, later).isValid(rule))
        assertFalse(preview(first, later).isValid(rule.copy(frequency = ScheduleFrequency.ONCE)))
        assertFalse(preview().isValid(rule))
        assertFalse(preview(now).isValid(rule))
        assertFalse(preview(first, first).isValid(rule))
        assertFalse(preview(later, first).isValid(rule))
        assertFalse(preview("not-a-date").isValid(rule))
    }

    @Test fun receiptMustBelongToOriginalWriteTargetAndContainItsRequiredResult() {
        val run = ScheduleIntent.create(ScheduleOperation.RUN_NOW, plan, cloudObject("validUntil" to "2026-12-16T00:00:00Z"))
        assertEquals("schedules/sch/run-now", run.path)
        assertEquals(plan.version, run.command!!.getString("expectedVersion"))
        assertEquals(run.id, run.command.getString("commandId"))
        assertEquals("run_now", run.check.getString("operation"))
        assertEquals(setOf("operation", "scheduleId"), run.check.keys().asSequence().toSet())
        val receipt = ScheduleReceipt("sch", commandId = run.id, status = "active", version = "8", occurrenceId = "occ")
        assertTrue(receipt.matches(run))
        assertFalse(receipt.copy(requestId = run.id).matches(run))
        assertFalse(receipt.copy(scheduleId = "other").matches(run))
        assertFalse(receipt.copy(occurrenceId = "../../task").matches(run))
        assertFalse(receipt.copy(occurrenceId = null).matches(run))
        val delete = ScheduleIntent.create(ScheduleOperation.DELETE, plan, JSONObject())
        assertFalse(receipt.copy(commandId = delete.id).matches(delete))
        assertTrue(receipt.copy(commandId = delete.id, resourceState = "deleted").matches(delete))
        val create = ScheduleIntent.create(ScheduleOperation.CREATE, null, cloudObject("prompt" to "private"))
        assertEquals(create.id, create.command!!.getString("requestId"))
        assertEquals(setOf("operation"), create.check.keys().asSequence().toSet())
        assertNull(create.redacted.command)
        assertEquals(create.redacted, ScheduleIntent.fromJson(create.check.put("id", create.id)))
    }

    @Test fun terminalAndUnavailableResultsCannotBeRevivedByDelayedReads() {
        assertTrue(occurrence.canOpen)
        val older = occurrence.copy(runVersion = "9", resultPreview = "old")
        val active = occurrence.copy(runVersion = "11", runStatus = "running")
        val deleted = occurrence.copy(resultUnavailable = true, taskId = null, runId = null)
        assertEquals("answer", occurrence.merging(older).visibleText)
        assertEquals(occurrence, occurrence.merging(active))
        assertEquals(deleted, occurrence.merging(deleted))
        assertFalse(deleted.merging(occurrence).canOpen)
        assertNull(deleted.visibleText)
        assertNull(occurrence.copy(outcome = "skipped").visibleText)
        assertFalse(occurrence.copy(taskId = "bad/id").canOpen)
        val updated = plan.copy(lastOccurrence = occurrence)
        assertEquals(occurrence, updated.merging(updated.copy(lastOccurrence = older)).lastOccurrence)
        assertTrue(SchedulePageState(items = listOf(occurrence)).reconcile(emptyList()).items.isEmpty())
    }

    @Test fun modelTimeoutOnlySuggestsOpeningAnAccessibleConversation() {
        val timeout = occurrence.copy(runStatus = "failed", runReason = "UPSTREAM_TIMEOUT")
        assertEquals(scheduleText("模型响应超时，可打开会话查看进度。",
            "The model timed out. Open the conversation to check progress."), timeout.statusText(null))
        assertEquals(scheduleText("模型响应超时", "The model timed out."), timeout.copy(runId = null).statusText(null))
        assertEquals(scheduleText("需检查上次结果", "Review the previous result"), timeout.copy(needsReview = true).statusText(null))
        assertEquals(scheduleText("结果已删除", "Result deleted"), timeout.unavailable().statusText(null))
    }

    @Test fun heldResultPageKeepsTailCursorAndUpdatesVisibleRows() {
        val first = occurrence.copy(runStatus = "running", runVersion = "9")
        val old = occurrence.copy(id = "old")
        val newer = occurrence.copy(id = "new")
        var page = SchedulePageState().accept(listOf(first, old), "tail", more = false, holdTop = false)
        page = page.accept(listOf(newer, occurrence), "unused", more = false, holdTop = true)
        assertEquals("tail", page.cursor)
        assertEquals(listOf(newer), page.buffered)
        assertEquals(listOf(occurrence, old), page.items)
        val last = occurrence.copy(id = "last")
        page = page.accept(listOf(old, last, last), "tail", more = true, holdTop = false)
        assertEquals(listOf(occurrence, old, last), page.items)
        assertNull(page.cursor)
    }

    @Test fun nextChecksFollowServerTimesAndBackOffWithoutDispatching() {
        val now = Instant.parse("2026-12-15T00:00:00Z")
        val due = plan.copy(nextFireAt = now.plusSeconds(2).toString())
        val timer = ScheduleRefreshPlan()
        assertEquals(7000L, timer.delayMs(listOf(due), now, subscribed = true))
        assertEquals(10000L, timer.delayMs(listOf(due), now.plusSeconds(7), subscribed = true))
        assertEquals(30000L, timer.delayMs(listOf(due), now.plusSeconds(17), subscribed = true))
        assertEquals(60000L, timer.delayMs(listOf(due), now.plusSeconds(47), subscribed = true))
        val running = plan.copy(inFlight = occurrence.copy(runStatus = "running"))
        assertEquals(5000L, timer.delayMs(listOf(running), now, subscribed = false))
        assertEquals(10000L, timer.delayMs(listOf(running), now, subscribed = false))
        assertEquals(60000L, timer.delayMs(listOf(running), now, subscribed = true))
    }

    @Test fun rejectionCodesDistinguishBillingIdentityAndModelEvenWithSameBusinessCode() {
        assertTrue(CloudFailure(409, 48021, "MODEL_UNAVAILABLE").rejectedScheduleConfiguration)
        assertFalse(CloudFailure(403, 48021, "OWNER_UNAVAILABLE").rejectedScheduleConfiguration)
        assertFalse(CloudFailure(402, 48021, "INSUFFICIENT_CREDITS").rejectedScheduleConfiguration)
        assertFalse(CloudFailure(409, 48021, failure = CloudRunFailure(null, null, 40201)).rejectedScheduleConfiguration)
        assertFalse(CloudFailure(503, 48010).definitiveScheduleRejection)
        assertFalse(CloudFailure(409, -1).definitiveScheduleRejection)
        assertTrue(CloudFailure(409, 48030).definitiveScheduleRejection)
    }
}
