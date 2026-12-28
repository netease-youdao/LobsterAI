package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.time.Instant

class CloudScheduleAgentTest {
    private fun proposal() = JSONObject("""{
        "action":"review","operation":"create","title":"News","prompt":"Write a summary",
        "rule":{"frequency":"once","date":"2027-05-20","localTime":"10:23","timeZone":"Asia/Shanghai"},
        "nextFireAt":"2027-05-20T02:23:00Z","expiresAt":"2026-12-15T01:51:00Z",
        "model":{"displayName":"Quick"},"warnings":["DUPLICATE"]
    }""")

    private fun tool(schedule: JSONObject? = proposal()) = cloudObject("runId" to "run", "toolCallId" to "call",
        "firstSeq" to "2", "revision" to "2", "name" to "schedule_create", "status" to "succeeded", "schedule" to schedule)

    private fun snapshot(tool: JSONObject) = cloudObject(
        "task" to cloudObject("id" to "thread"),
        "run" to cloudObject("id" to "run", "status" to "succeeded"),
        "tools" to cloudObject("items" to JSONArray().put(tool)),
        "messages" to cloudObject("items" to JSONArray("""[
            {"messageId":"q","firstSeq":"1","runId":"run","role":"user","text":"Daily news"},
            {"messageId":"a","firstSeq":"3","runId":"run","role":"assistant","text":"schedule_create created"},
            {"messageId":"q2","firstSeq":"4","runId":"later","role":"user","text":"Next"}
        ]"""))
    )

    @Test fun taggedDraftRetainsTextAcrossLanguageChanges() {
        val text = "First line\nSecond line"
        assertEquals(text, untagSchedulePrompt(scheduleTaggedPrompt(text)))
        assertEquals(text, untagSchedulePrompt("请创建云端定时任务：\n$text"))
        assertEquals(text, untagSchedulePrompt("Create a cloud schedule:\n$text"))
        assertNull(untagSchedulePrompt("Plain ${scheduleTaggedPrompt(text)}"))
        assertNull(untagSchedulePrompt("Create a cloud schedule:\n"))
    }

    @Test fun onlyBareAssentOnTheCurrentCreationReviewStaysOnTheCard() {
        val ref = requireNotNull(ScheduleCardReference.from("thread", tool()))
        val view = snapshot(tool())
        for (text in listOf("确认", "确认。", " 确认创建。", "确定", "可以", "好", "好的", "就这样", "按这个来", "同意！",
            "YES!", "ok", "Okay.", "Confirm", "Confirmed")) {
            assertTrue(text, ref.matchesCreationConfirmation(view, text, false, false))
        }
        for (text in listOf("", "确认，改成明天", "确认创建并启用", "我确认", "确认？", "不要确认", "okay but change it")) {
            assertFalse(text, ref.matchesCreationConfirmation(view, text, false, false))
        }
        assertFalse(ref.matchesCreationConfirmation(view, "确认", true, false))
        assertFalse(ref.matchesCreationConfirmation(view, "确认", false, true))
        assertFalse(ref.matchesCreationConfirmation(snapshot(tool().put("revision", "3")), "确认", false, false))
        for ((key, value) in listOf("id" to "new", "status" to "running", "status" to "failed")) {
            val changed = snapshot(tool()).apply { getJSONObject("run").put(key, value) }
            assertFalse(ref.matchesCreationConfirmation(changed, "确认", false, false))
        }
        val other = tool(proposal().put("operation", "pause").put("scheduleId", "plan")).put("name", "schedule_pause")
        val created = tool(proposal().put("action", "created").put("scheduleId", "plan"))
        for (item in listOf(other, created, tool(proposal().put("action", "cancelled")))) {
            val card = requireNotNull(ScheduleCardReference.from("thread", item))
            assertFalse(card.matchesCreationConfirmation(snapshot(item), "确认", false, false))
        }
    }

    @Test fun expiredCreationConfirmationCanExplainWhyTheOriginalButtonIsUnavailable() {
        val cutoff = Instant.parse("2026-12-15T01:50:00Z")
        for (field in listOf("nextFireAt", "expiresAt")) {
            val item = tool(proposal().put(field, cutoff.toString()))
            val ref = requireNotNull(ScheduleCardReference.from("thread", item))
            assertTrue(ref.matchesCreationConfirmation(snapshot(item), "确认", false, false))
            assertTrue(ref.card.valid(cutoff.minusMillis(1)))
            assertFalse(ref.card.valid(cutoff))
            assertFalse(ref.card.valid(cutoff.plusSeconds(1)))
        }
    }

    @Test fun cardAppearsOnceAtEndOfTurnOutsideFoldedProcess() {
        val entries = snapshot(tool()).cloudTimelineEntries()
        assertEquals(listOf("messages", "process", "messages", SCHEDULE_CARD_SECTION, "messages"), entries.map { it.section })
        val reference = entries.single { it.scheduleCard != null }.scheduleCard!!
        assertEquals("run", reference.run)
        assertEquals("2027-05-20 10:23", reference.card.plan?.rule?.summary)
        assertEquals("Quick", reference.card.model)
        assertEquals(listOf("DUPLICATE"), reference.card.warnings)
        assertTrue(reference.card.valid(Instant.parse("2026-12-15T01:50:59Z")))
        assertFalse(reference.card.valid(Instant.parse("2026-12-15T01:51:00Z")))
    }

    @Test fun unknownWrongOrIncompleteReceiptsCannotCreateCards() {
        val invalid = listOf(
            tool(null).put("outputSummary", "Schedule created"),
            tool(proposal().put("action", "created")),
            tool(proposal().put("action", "created").put("scheduleId", "../plan")),
            tool(proposal().put("action", "clarify")),
            tool(proposal().put("operation", "pause")),
            tool(proposal().put("expiresAt", "yesterday")),
            tool(proposal().put("nextFireAt", JSONObject.NULL)),
            tool(proposal().put("prompt", 42)),
            tool(proposal().put("warnings", "DUPLICATE")),
            tool(proposal().apply { getJSONObject("rule").remove("date") }),
            tool(proposal().apply { getJSONObject("rule").put("date", "2027-02-29") }),
            tool(proposal().apply { getJSONObject("rule").put("timeZone", "GMT+08:00") }),
            tool().put("revision", "-1"),
            tool().put("revision", "9223372036854775808"),
            tool().put("revision", "+2"),
            tool().put("status", "failed"),
            tool().put("taskId", "other"),
            tool().put("toolCallId", "../other"),
            tool().put("name", "schedule_run")
        )
        for (row in invalid) {
            val entries = snapshot(row).cloudTimelineEntries()
            assertTrue(entries.any { it.key == "messages/a" })
            assertTrue(entries.none { it.scheduleCard != null })
        }
        assertNull(ScheduleCardReference.from("../thread", tool()))
        val created = tool(proposal().put("action", "created").put("scheduleId", "plan")).put("status", "failed")
        assertEquals("plan", ScheduleCardReference.from("thread", created)?.card?.plan?.scheduleId)
    }

    @Test fun onlyCurrentSuccessfulTurnCanSubmitAndReceiveItsDecision() {
        val ref = requireNotNull(ScheduleCardReference.from("thread", tool()))
        val original = snapshot(tool())
        assertTrue(ref.matches(original))
        assertFalse(ref.matches(snapshot(tool().put("revision", "3"))))
        assertFalse(ref.matches(snapshot(tool().put("runId", "other"))))
        assertFalse(ref.matches(snapshot(tool().put("toolCallId", "other"))))
        assertFalse(ref.matches(snapshot(tool()).apply { getJSONObject("task").put("id", "other") }))
        assertFalse(ref.matches(snapshot(tool()).apply { getJSONObject("task").put("latestRunId", "other") }))
        assertFalse(ref.matches(snapshot(tool()).apply { getJSONObject("run").put("taskId", "other") }))
        assertFalse(ref.matches(snapshot(tool()).apply { getJSONObject("run").put("id", "other") }))
        assertFalse(ref.matches(snapshot(tool()).apply { getJSONObject("run").put("status", "running") }))
        assertEquals("tasks/thread/runs/run/tools/call/schedule-confirm", ref.path)
        val request = ref.request(true)
        assertEquals(2, request.length())
        assertEquals("2", request.get("revision"))
        assertEquals(true, request.get("approve"))

        val success = proposal().put("action", "created").put("scheduleId", "plan")
        assertTrue(ref.accepts(success, true))
        assertFalse(ref.accepts(success, false))
        assertTrue(ref.accepts(proposal().put("action", "cancelled"), false))
        assertFalse(ref.accepts(proposal().put("action", "created"), true))
        val updated = original.withScheduleReceipt(ref, success)
        assertFalse(ref.matches(updated))
        assertTrue(ref.matches(original))
        val card = updated.cloudTimelineEntries().mapNotNull { it.scheduleCard }.single()
        assertEquals(ScheduleAgentAction.CREATED, card.card.action)
        assertEquals("2", card.revision)
        assertSame(updated, updated.withScheduleReceipt(ref, proposal().put("action", "cancelled")))
    }

    @Test fun operationsAreBoundToToolAndOriginalPlan() {
        for (operation in listOf("run_now", "delete", "pause", "resume", "update")) {
            val review = proposal().put("operation", operation).put("scheduleId", "plan")
            val name = if (operation == "run_now") "schedule_run" else "schedule_$operation"
            val ref = requireNotNull(ScheduleCardReference.from("thread", tool(review).put("name", name)))
            val applied = review.put("action", "applied")
            assertTrue(ref.accepts(applied, true))
            assertFalse(ref.accepts(applied.put("scheduleId", "other"), true))
        }
        val list = cloudObject("action" to "list", "operation" to "list", "items" to JSONArray())
        assertTrue(ScheduleCardReference.from("thread", tool(list).put("name", "schedule_list"))?.card?.items?.isEmpty() == true)
        val detail = proposal().put("action", "detail").put("operation", "get").put("scheduleId", "plan")
        val ref = requireNotNull(ScheduleCardReference.from("thread", tool(detail).put("name", "schedule_get")))
        assertFalse(ref.card.valid(Instant.EPOCH))
    }

    @Test fun inconsistentEventsRequireSnapshotRefresh() {
        val event = cloudObject("runId" to "run")
        assertTrue(validScheduleToolUpdate(event, tool(), null))
        assertFalse(validScheduleToolUpdate(event, tool().put("runId", "different"), null))
        assertFalse(validScheduleToolUpdate(event, tool(), tool().put("name", "schedule_pause")))
        assertFalse(validScheduleToolUpdate(event, tool(), tool().put("runId", "other")))
    }

    @Test fun networkUncertaintyOnlyAllowsSameDecisionAndBlocksDoubleTaps() = runBlocking {
        val decisions = ScheduleDecisions()
        val key = ScheduleDecisions.Key("owner", "environment", "thread", "run", "call", "2")
        var writes = 0
        decisions.submit(key, true, false) { writes++ }
        decisions.submit(key, true, true) {
            writes++
            decisions.submit(key, true, true) { writes++ }
            throw IOException()
        }
        assertEquals(ScheduleDecisions.Pending(true, submitting = false), decisions[key])
        decisions.submit(key, false, true) { writes++ }
        assertEquals(1, writes)
        decisions.submit(key, true, false) { writes++ }
        assertEquals(2, writes)
        assertNull(decisions[key])
    }
}
