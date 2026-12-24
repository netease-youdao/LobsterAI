package com.youdao.lobsterai

import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.ui.Modifier
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class CloudScheduleScreenDeviceTest {
    @get:Rule val accepted = ComposerAcceptedInstallationRule()
    private val now = "2026-12-17T00:00:00Z"
    private val first = "2026-12-17T08:30:00Z"
    private val rule = cloudObject("frequency" to "daily", "localTime" to "08:30", "timeZone" to "UTC")

    private fun click(text: String) = scheduleDeviceLabel(text, click = true)

    private fun show(activity: MainActivity, ws: CloudWorkspace, open: (ScheduleOccurrence) -> Unit = {}) {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            activity.setContent {
                LobsterTheme {
                    Box(Modifier.navigationBarsPadding().imePadding()) {
                        CloudScheduleScreen(ws, foreground = true, drawerOpen = false, online = true,
                            openDrawer = {}, onHome = {}, rediscover = { ws.discover(false) },
                            compose = {}, open = open)
                    }
                }
            }
        }
    }

    @Test fun listSwitchStaysVisibleAndRowsStayPutDuringPauseAndResume() {
        val requests = LinkedBlockingQueue<String>()
        val release = Semaphore(0)
        fun hold(step: String) {
            requests.add(step)
            release.acquire()
        }
        val version = AtomicInteger(1)
        val writes = CopyOnWriteArrayList<JSONObject>()
        val zone = ZoneId.systemDefault()
        fun plan(other: Boolean = false): JSONObject {
            val revision = if (other) 1 else version.get()
            val next = Instant.parse(first).plusSeconds(if (other) 3600L else 0L)
            val localRule = cloudObject("frequency" to "daily", "timeZone" to zone.id,
                "localTime" to next.atZone(zone).toLocalTime().toString())
            return cloudObject("id" to if (other) "other" else "plan", "title" to if (other) "Second" else "First",
                "version" to revision.toString(), "serverNow" to now, "rule" to localRule,
                "status" to if (revision == 2) "paused" else "active", "nextFireAt" to next.toString().takeIf { revision != 2 })
        }
        withScheduleWorkspace({ path, body ->
            when (path) {
                "schedules" -> {
                    if (version.get() == 2) hold("refresh")
                    cloudObject("serverNow" to now, "items" to JSONArray().put(plan()).put(plan(other = true)))
                }
                "schedule-occurrences" -> cloudObject("items" to JSONArray())
                "schedules/plan" -> plan()
                "schedules/preview" -> {
                    hold("preview")
                    cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(first), "warnings" to JSONArray())
                }
                "schedules/plan/pause", "schedules/plan/resume" -> {
                    val command = requireNotNull(body)
                    writes.add(command)
                    hold(path.substringAfterLast('/'))
                    version.incrementAndGet()
                    plan().put("scheduleId", "plan").put("commandId", command.getString("commandId"))
                }
                else -> error("Unexpected schedule request $path")
            }
        }) { activity, ws ->
            fun AccessibilityNodeInfo.bounds() = Rect().also { getBoundsInScreen(it) }
            val positions = mutableMapOf<String, Rect>()
            var initialIndicators: List<Rect>? = null
            fun checkRows(checked: Boolean, busy: Boolean): AccessibilityNodeInfo {
                val nodes = scheduleDeviceNodes().filter { it.isVisibleToUser }.toList()
                fun control(title: String): AccessibilityNodeInfo {
                    val node = checkNotNull(nodes.singleOrNull { it.isCheckable && it.contentDescription?.startsWith(title) == true }) {
                        "Expected a visible switch for $title"
                    }
                    assertEquals(title, positions.getOrPut(title) { node.bounds() }, node.bounds())
                    return node
                }
                val target = control("First")
                @Suppress("DEPRECATION")
                val isOn = if (Build.VERSION.SDK_INT >= 36) target.checked == AccessibilityNodeInfo.CHECKED_STATE_TRUE else target.isChecked
                assertEquals(checked, isOn)
                assertEquals(!busy, target.isEnabled)
                assertTrue(control("Second").isEnabled)
                // PullToRefreshBox can expose its idle indicator even before the first tap.
                val indicators = nodes.filter {
                    (it.className == "android.widget.ProgressBar" || it.contentDescription == L10n.source("正在加载")) &&
                        !target.bounds().contains(it.bounds())
                }.map { it.bounds() }
                if (initialIndicators == null) initialIndicators = indicators
                assertEquals("Global loading indicators changed", initialIndicators, indicators)
                return target
            }
            fun checkRequest(step: String, checked: Boolean) {
                assertEquals(step, requests.poll(10, TimeUnit.SECONDS))
                SystemClock.sleep(500) // Keep the request pending past the delayed progress indicator.
                val target = checkRows(checked, busy = step != "refresh")
                if (step != "refresh") target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                release.release()
            }
            try {
                show(activity, ws)
                scheduleDeviceLabel("Second")
                assertTrue(checkRows(checked = true, busy = false).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                checkRequest("pause", checked = true)
                checkRequest("refresh", checked = false)
                assertTrue(checkRows(checked = false, busy = false).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                checkRequest("preview", checked = false)
                val confirm = scheduleText("确认恢复", "Confirm resume")
                scheduleDeviceLabel(confirm)
                assertEquals("1", writes.single().getString("expectedVersion"))
                click(confirm)
                checkRequest("resume", checked = false)
                scheduleDeviceLabel(ScheduleStatus.ACTIVE.label + " 2")
                checkRows(checked = true, busy = false)
                assertEquals(2, writes.size)
                assertEquals("2", writes.last().getString("expectedVersion"))
                assertEquals(first, writes.last().getString("confirmedNextFireAt"))
            } finally {
                release.release(4)
            }
        }
    }

    @Test fun manualRunAndDeleteEachRequireAnExplicitConfirmation() {
        val writes = CopyOnWriteArrayList<JSONObject>()
        fun plan() = cloudObject("id" to "plan", "version" to (writes.size + 1).toString(), "title" to "Report",
            "status" to "active", "serverNow" to now, "rule" to rule, "nextFireAt" to first)
        val result = cloudObject("id" to "manual", "scheduleId" to "plan", "kind" to "manual", "createdAt" to now,
            "timeZone" to "UTC", "outcome" to "accepted", "runId" to "run_sch_once", "taskId" to "thread",
            "runStatus" to "succeeded", "resultPreview" to "Manual run completed")
        withScheduleWorkspace({ path, body ->
            when (path) {
                "schedules" -> cloudObject("serverNow" to now, "items" to JSONArray().apply { if (writes.size < 2) put(plan()) })
                "schedules/plan" -> plan()
                "schedule-occurrences", "schedules/plan/occurrences" ->
                    cloudObject("items" to JSONArray().apply { if (writes.size == 1) put(result) })
                "schedules/plan/run-now", "schedules/plan/delete" -> {
                    val command = requireNotNull(body)
                    writes.add(command)
                    val receipt = cloudObject("scheduleId" to "plan", "commandId" to command.getString("commandId"))
                    if (path.endsWith("/delete")) receipt.put("resourceState", "deleted")
                    else receipt.put("version", "2").put("status", "active").put("occurrenceId", "manual")
                }
                else -> error("Unexpected request $path")
            }
        }) { activity, ws ->
            show(activity, ws)
            click("Report")
            click(ScheduleOperation.RUN_NOW.label)
            scheduleDeviceLabel(scheduleRunMessage)
            assertTrue(writes.isEmpty())
            click(scheduleText("取消", "Cancel"))
            click(ScheduleOperation.RUN_NOW.label)
            click(scheduleText("运行一次", "Run once"))
            scheduleDeviceLabel("Manual run completed")
            assertEquals("1", writes.single().getString("expectedVersion"))
            val expiry = Instant.parse(writes.single().getString("validUntil"))
            assertTrue(Duration.between(Instant.parse(now), expiry).seconds in 120L..135L)
            click(scheduleText("更多操作", "More actions"))
            click(ScheduleOperation.DELETE.label)
            scheduleDeviceLabel(scheduleDeleteMessage)
            assertEquals(1, writes.size)
            click(ScheduleOperation.DELETE.label)
            scheduleDeviceLabel(scheduleText("让云端按时帮你做事", "Let the cloud run tasks on schedule"))
            assertEquals(2, writes.size)
            assertEquals("2", writes.last().getString("expectedVersion"))
        }
    }

    @Test fun inspectResultsPauseAndResumeThenOpenCustomEditor() {
        val version = AtomicInteger(1)
        val reads = AtomicInteger()
        val writes = CopyOnWriteArrayList<JSONObject>()
        val opened = AtomicReference<ScheduleOccurrence>()
        val record = cloudObject("id" to "occurrence", "scheduleId" to "plan", "scheduleTitle" to "Morning bulletin",
            "kind" to "scheduled", "scheduledAt" to "2026-12-16T08:30:00Z", "createdAt" to "2026-12-16T08:30:00Z",
            "outcome" to "accepted", "runId" to "run_sch_first", "taskId" to "thread", "timeZone" to "UTC",
            "runStatus" to "succeeded", "runVersion" to "7", "resultPreview" to "Three headlines from yesterday",
            "resultTruncated" to true)
        fun plan(detail: Boolean): JSONObject {
            val revision = version.get()
            val active = revision != 2
            return cloudObject("id" to "plan", "version" to revision.toString(), "title" to "Morning bulletin",
                "promptPreview" to "Collect headlines", "status" to if (active) "active" else "paused",
                "nextFireAt" to first.takeIf { active }, "rule" to rule).apply {
                if (detail) {
                    put("serverNow", now).put("prompt", "Collect headlines with links")
                    put("model", scheduleDeviceModel).put("catalogVersion", "1")
                }
            }
        }
        withScheduleWorkspace({ path, body ->
            when (path) {
                "schedules" -> cloudObject("serverNow" to now, "items" to JSONArray().put(plan(false)))
                "schedules/plan" -> plan(true)
                "schedule-occurrences", "schedules/plan/occurrences" -> cloudObject("items" to JSONArray().put(record))
                "schedule-occurrences/occurrence/result" -> if (reads.incrementAndGet() == 1)
                    cloudObject("text" to "First paragraph", "nextCursor" to "next")
                else cloudObject("text" to " and final paragraph")
                "schedules/preview" -> cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(first), "warnings" to JSONArray())
                "schedules/plan/pause", "schedules/plan/resume" -> {
                    val command = requireNotNull(body)
                    val resume = path.endsWith("/resume")
                    check(version.compareAndSet(if (resume) 2 else 1, if (resume) 3 else 2))
                    writes.add(command)
                    cloudObject("scheduleId" to "plan", "commandId" to command.getString("commandId"),
                        "version" to version.get().toString(), "status" to if (resume) "active" else "paused",
                        "nextFireAt" to first.takeIf { resume })
                }
                else -> error("Unexpected schedule request $path")
            }
        }) { activity, ws ->
            show(activity, ws, opened::set)
            scheduleDeviceLabel("Collect headlines")
            click(scheduleText("结果", "Results"))
            scheduleDeviceLabel("Three headlines from yesterday")
            click(scheduleExpandLabel(false))
            click(scheduleText("继续阅读", "Read more"))
            scheduleDeviceLabel("First paragraph and final paragraph")
            click(scheduleExpandLabel(true))
            assertEquals(2, reads.get())
            click(scheduleText("打开会话", "Open conversation"))
            assertEquals("thread", opened.get()?.taskId)
            assertEquals("run_sch_first", opened.get()?.runId)
            click(scheduleText("任务", "Tasks"))
            click("Collect headlines")
            scheduleDeviceLabel("Collect headlines with links")
            click(scheduleText("暂停任务", "Pause task"))
            click(scheduleText("恢复任务", "Resume task"))
            scheduleDeviceLabel(scheduleText("确认恢复", "Confirm resume"))
            assertEquals("1", writes.single().getString("expectedVersion"))
            click(scheduleText("确认恢复", "Confirm resume"))
            scheduleDeviceLabel(scheduleText("暂停任务", "Pause task"))
            assertEquals(2, writes.size)
            assertEquals("2", writes.last().getString("expectedVersion"))
            assertEquals(first, writes.last().getString("confirmedNextFireAt"))
            assertNotEquals(writes.first().getString("commandId"), writes.last().getString("commandId"))
            click(scheduleText("返回", "Back"))
            click(scheduleText("新建定时任务", "New scheduled task"))
            click(scheduleText("自定义创建", "Custom setup"))
            scheduleDeviceLabel(scheduleText("任务名称", "Name"))
            scheduleDeviceLabel(scheduleText("任务指令", "Instructions"))
            assertEquals(2, writes.size)
        }
    }
}
