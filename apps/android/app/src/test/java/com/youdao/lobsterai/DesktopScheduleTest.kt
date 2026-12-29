package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID

class DesktopScheduleTest {
    private val now = Instant.parse("2027-04-01T01:00:00.000Z")
    private val shanghai = ZoneId.of("Asia/Shanghai")
    private val tasks = listOf("list", "get", "runs", "preview", "create", "update", "setEnabled", "runNow", "stopRun", "delete")
    private val binding = UUID.randomUUID().toString()
    private val agent = RemoteAgentCatalogItem("main", "Main", null, "default", "3", true, true,
        "home", null, null, null, null, null)

    private fun permissions(mode: String? = "manage", active: Boolean = true, allowed: List<String> = tasks) =
        DesktopAccess(JSONObject().put("online", active).put("supported", true).put("timeZone", shanghai.id)
            .put("serverTime", now.toString()).put("actions", JSONArray(allowed))
            .put("binding", mode?.let { JSONObject().put("bindingId", binding).put("bindingVersion", "3")
                .put("accountEpoch", "9007199254740993").put("mode", it) }))

    private fun row(id: String = UUID.randomUUID().toString()) = JSONObject()
        .put("scheduleId", id).put("name", "Paused").put("revision", "r9")
        .put("message", "original").put("enabled", false).put("scheduleState", "paused")
        .put("activityRevision", "a5").put("timeZone", shanghai.id)
        .put("allowedActions", JSONArray(listOf("get", "runs", "resume", "runNow", "update", "delete")))
        .put("schedule", JSONObject().put("kind", "every").put("everyMs", 3600000).put("anchorMs", 1798419600000L))

    @Test fun managementRequiresBindingModeAndSpecificActions() {
        val plan = DesktopPlan(row())
        assertFalse(permissions(null).readable)
        assertFalse(permissions(active = false).readable)
        assertTrue(plan.allows(permissions("view"), "get"))
        assertFalse(plan.allows(permissions("view"), "runNow"))
        assertFalse(permissions("view").allows("preview"))
        assertFalse(plan.allows(permissions(allowed = listOf("list", "update")), "delete"))
        assertFalse(plan.allows(permissions(), "pause"))
        assertTrue(plan.allows(permissions(), "resume"))
        assertTrue(plan.allows(permissions(), "delete"))
        assertFalse(DesktopPlan(row().put("runningRunId", "old")).allows(permissions(), "delete"))
    }

    @Test fun requestScopeAndExpiryAreBoundToSelectedDevice() {
        val read = DesktopScheduleWire.request(permissions(), JSONObject().put("type", "list").put("stateFilter", "paused"))
        val write = DesktopScheduleWire.request(permissions(), DesktopPlan(row()).intent("delete"))
        for ((payload, ttl) in listOf(read to 30L, write to 60L)) {
            assertEquals(1, payload.getInt("schemaVersion"))
            assertEquals(binding, payload.getString("bindingId"))
            assertEquals("3", payload.get("bindingVersion"))
            assertEquals("9007199254740993", payload.get("accountEpoch"))
            assertEquals(ttl, Duration.between(Instant.parse(payload.getString("issuedAt")),
                Instant.parse(payload.getString("expiresAt"))).seconds)
            assertTrue(payload.getString("expiresAt").matches(Regex(".*\\.\\d{3}Z")))
            assertFalse(payload.has("deviceId"))
        }
        assertEquals("paused", read.getString("stateFilter"))
        assertEquals("r9", write.getString("expectedRevision"))
        assertEquals("a5", write.getString("expectedActivityRevision"))
        assertTrue(write.getBoolean("confirmDelete"))
        assertFalse(write.has("deleteSessions"))
    }

    @Test fun singleRunRemainsSingleAcrossTimeZonesAndPreview() {
        val at = "2027-05-20T02:23:00.000Z"
        val original = DesktopTiming.from(null, shanghai, now)
        val once = original.copy(period = DesktopPeriod.ONCE,
            once = DesktopMoment(LocalDate.of(2027, 5, 20), LocalTime.of(10, 23)))
        val rule = once.json(now)
        assertEquals(setOf("at", "kind"), rule.keySet())
        assertEquals("at", rule.getString("kind"))
        assertEquals(at, rule.getString("at"))
        assertEquals(LocalTime.of(11, 23), Instant.parse(at).atZone(ZoneId.of("Asia/Tokyo")).toLocalTime())
        val intent = JSONObject().put("type", "create").put("value", JSONObject().put("schedule", rule).put("enabled", true))
        val preview = JSONObject().put("previewId", "p").put("validUntil", now.plusSeconds(120).toString())
            .put("schedule", rule).put("timeZone", shanghai.id).put("enabled", true)
            .put("nextRunTimes", JSONArray(listOf(at)))
        val reviewed = DesktopPreview(intent, preview)
        assertEquals("p", reviewed.confirm(now).getString("previewId"))
        assertFalse(intent.has("previewId"))
        assertThrows(IllegalArgumentException::class.java) { reviewed.confirm(now.plusSeconds(121)) }
        assertThrows(IllegalArgumentException::class.java) {
            DesktopPreview(intent, preview.put("schedule", original.json(now)))
        }
        assertThrows(IllegalArgumentException::class.java) { once.json(Instant.parse(at)) }
    }

    @Test fun previewMustPreserveTimingAndEnabledStateAndNotCrossFirstOccurrence() {
        val every = row().getJSONObject("schedule")
        val cron = DesktopTiming.from(null, shanghai, now).json(now)
        val preview = JSONObject().put("previewId", "p").put("validUntil", now.plusSeconds(120).toString())
            .put("timeZone", shanghai.id).put("enabled", false)
            .put("nextRunTimes", JSONArray(listOf(now.plusSeconds(30).toString())))
        for ((rule, field, replacement) in listOf(
            Triple(every, "everyMs", 60000L), Triple(every, "anchorMs", 1L),
            Triple(cron, "expr", "1 2 * * *"), Triple(cron, "tz", "UTC")
        )) {
            val intent = JSONObject().put("type", "create").put("value",
                JSONObject().put("schedule", rule).put("enabled", false))
            preview.put("schedule", rule).put("enabled", false)
            val reviewed = DesktopPreview(intent, preview)
            assertThrows(IllegalArgumentException::class.java) { reviewed.confirm(now.plusSeconds(30)) }
            assertThrows(IllegalArgumentException::class.java) { DesktopPreview(intent, preview.put("enabled", true)) }
            preview.put("enabled", false).put("schedule", JSONObject(rule.toString()).put(field, replacement))
            assertThrows(IllegalArgumentException::class.java) { DesktopPreview(intent, preview) }
        }
    }

    @Test fun overlapAndGapRequireExplicitResolution() {
        val zone = ZoneId.of("America/New_York")
        val missing = DesktopMoment(LocalDate.of(2027, 3, 14), LocalTime.of(2, 30))
        val doubled = DesktopMoment(LocalDate.of(2027, 11, 7), LocalTime.of(1, 30))
        assertThrows(IllegalArgumentException::class.java) { missing.instant(zone) }
        assertThrows(IllegalArgumentException::class.java) { doubled.instant(zone) }
        val first = doubled.copy(offset = ZoneOffset.ofHours(-4)).instant(zone)
        val last = doubled.copy(offset = ZoneOffset.ofHours(-5)).instant(zone)
        assertEquals(3600L, Duration.between(first, last).seconds)
    }

    @Test fun separateTimingBranchesProduceOnlyTheirOwnFields() {
        val weekly = DesktopTiming.from(null, shanghai, now).copy(repeat = DesktopRepeat.WEEKLY)
        assertEquals("0 9 * * 1-5", weekly.json(now).getString("expr"))
        assertEquals("0 9 * * 0,6", weekly.copy(days = setOf(6, 7)).json(now).getString("expr"))
        assertEquals("0 9 31 * *", weekly.copy(repeat = DesktopRepeat.MONTHLY, monthDay = 31).json(now).getString("expr"))
        assertThrows(IllegalArgumentException::class.java) { weekly.copy(days = emptySet()).json(now) }
        val every = weekly.copy(period = DesktopPeriod.INTERVAL, minutes = "525600")
        assertEquals(setOf("kind", "everyMs", "anchorMs"), every.json(now).keySet())
        assertEquals(31536000000L, every.json(now).getLong("everyMs"))
        assertThrows(IllegalArgumentException::class.java) { every.copy(minutes = "525601").json(now) }
        assertThrows(IllegalArgumentException::class.java) {
            weekly.copy(repeat = DesktopRepeat.CUSTOM, expression = "* * * * * *").json(now)
        }
    }

    @Test fun editsKeepPausedStateAndAnchorAndNeverReplaceAgent() {
        val plan = DesktopPlan(row())
        val initial = DesktopDraft.initial(plan, permissions(), listOf(agent))
        assertFalse(initial.enabled)
        val form = DesktopEditor(plan, initial, listOf(agent), emptyList())
        val request = form.intent(initial.copy(name = " Changed ", enabled = true, agentId = "other"), now)
        assertEquals("r9", request.getString("expectedRevision"))
        assertEquals(setOf("name"), request.getJSONObject("patch").keySet())
        assertEquals("Changed", request.getJSONObject("patch").getString("name"))
        assertThrows(IllegalArgumentException::class.java) { form.intent(initial, now) }
        val control = DesktopPlan(row().put("runningRunId", "r2")).intent("stopRun")
        assertEquals("r2", control.getString("expectedRunId"))
        assertFalse(control.has("enabled"))
        assertEquals("a5", plan.intent("runNow").getString("expectedActivityRevision"))
    }

    @Test fun newTaskKeepsBindingAndLimitsUnicodeSafely() {
        val initial = DesktopDraft.initial(null, permissions(), listOf(agent))
        val draft = initial.copy(name = "🍎".repeat(100), message = "a".repeat(16384))
        val editor = DesktopEditor(null, initial, listOf(agent), emptyList())
        val created = editor.intent(draft, now).getJSONObject("value")
        assertEquals("inherit", created.getJSONObject("model").getString("mode"))
        assertEquals(setOf("agentId", "version", "defaultWorkspaceId"), created.getJSONObject("agent").keySet())
        assertFalse(draft.copy(name = draft.name + "x").validName)
        assertFalse(draft.copy(message = "中".repeat(5500)).validMessage)
        assertThrows(NoSuchElementException::class.java) { editor.intent(draft.copy(modelRef = "stale"), now) }
    }

    @Test fun wrongReceiptsCannotSucceed() {
        fun receipt(status: String, read: Boolean = false, id: String = "a") = DesktopReceipt(
            JSONObject().put("operationId", id).put("statusVersion", "99999999999999999999").put("status", status),
            "a", read)
        for (status in listOf("accepted", "claimed", "applying", "reconciling", "succeeded")) {
            assertFalse(receipt(status).success)
        }
        assertTrue(receipt("applied").success)
        assertTrue(receipt("succeeded", read = true).success)
        assertTrue(receipt("rejected").final)
        assertFalse(receipt("rejected").success)
        assertThrows(IllegalArgumentException::class.java) { receipt("applied", id = "b") }
    }

    @Test fun redactsOperationAndHistoryObjectIds() {
        assertEquals("/api/remote/v1/desktop-schedule-operations/:id",
            RemoteLogPath.redacted("/api/remote/v1/desktop-schedule-operations/op-secret"))
        assertEquals("/api/remote/v1/devices/:id/desktop-schedules/operations",
            RemoteLogPath.redacted("/api/remote/v1/devices/device-secret/desktop-schedules/operations?cursor=private"))
        assertEquals("/api/remote/v1/automation-history/:id",
            RemoteLogPath.redacted("/api/remote/v1/automation-history/item-secret?sourceId=private&deviceId=secret"))
    }
}
