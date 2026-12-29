package com.youdao.lobsterai

import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicReference

/** Exercise the real workspace, event projection and card controls with no live schedule writes. */
class CloudScheduleAgentDeviceTest {
    @get:Rule val accepted = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    private val task = cloudObject("id" to "thread", "version" to "1", "title" to "Daily briefing", "canContinue" to true)
    private val run = cloudObject("id" to "turn", "taskId" to "thread", "status" to "succeeded")
    private val proposal = cloudObject("operation" to "create", "action" to "review", "title" to "Daily news",
        "prompt" to "Summarize headlines.\nList sources.\nGroup by topic.\nInclude dates.",
        "model" to scheduleDeviceModel, "expiresAt" to Instant.now().plusSeconds(600).toString(),
        "nextFireAt" to "2099-03-04T08:30:00Z",
        "rule" to cloudObject("frequency" to "daily", "localTime" to "08:30", "timeZone" to "UTC"))
    private val receipt = JSONObject(proposal.toString()).apply {
        remove("expiresAt")
        put("action", "created").put("scheduleId", "plan").put("status", "active").put("version", "1")
    }
    private fun tool(revision: String, result: JSONObject?) = cloudObject("runId" to "turn", "toolCallId" to "call",
        "firstSeq" to "2", "revision" to revision, "name" to "schedule_create", "schedule" to result,
        "status" to if (result == null) "running" else "succeeded")
    private fun event(seq: String, revision: String, result: JSONObject) = cloudObject("taskId" to "thread", "runId" to "turn",
        "eventType" to "tool.upsert", "seq" to seq, "payload" to tool(revision, result))
    private fun snapshot() = cloudObject("task" to task, "run" to run, "snapshotSeq" to "2",
        "tools" to cloudObject("items" to JSONArray().put(tool("1", null))))

    @Test fun composerKeepsLateCreationReviewAcrossRepeatedConfirmations() {
        val confirm = "tasks/thread/runs/turn/tools/call/schedule-confirm"
        val writes = CopyOnWriteArrayList<Pair<String, JSONObject>>()
        withScheduleWorkspace({ path, body ->
            if (body != null && path.startsWith("tasks")) writes.add(path to body)
            when (path) {
                "tasks/thread/snapshot" -> snapshot()
                "tasks/thread/events" -> cloudObject("latestSeq" to "3", "items" to JSONArray())
                confirm -> receipt
                else -> cloudObject()
            }
        }) { activity, ws ->
            @Suppress("UNCHECKED_CAST")
            fun state(name: String) = MainActivity::class.java.getDeclaredField(name + "\$delegate")
                .apply { isAccessible = true }.get(activity) as MutableState<Any?>
            inst.runOnMainSync {
                state("networkAvailable").value = false
                state("showLaunchScreen").value = false
                state("workspace").value = ws
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val home = screen.enumConstants!!.single { (it as Enum<*>).name == "HOME" }
                MainActivity::class.java.getDeclaredMethod("openCloudTask", String::class.java, screen)
                    .apply { isAccessible = true }.invoke(activity, "thread", home)
            }
            // Compose the real follow-up editor before the tool result reaches the same screen.
            val placeholder = L10n.source("分配一个任务或提问任何问题")
            scheduleDeviceLabel("Daily briefing")
            scheduleDeviceLabel(placeholder)
            inst.runOnMainSync { assertTrue(ws.applyEvent(event("3", "2", proposal))) }
            scheduleDeviceLabel(ScheduleOperation.CREATE.label)
            repeat(2) {
                val editor = scheduleDeviceNodes().first { it.isEditable && it.isEnabled }
                assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "确认。")
                }))
                scheduleDeviceLabel(L10n.source("发送"), click = true)
                scheduleDeviceLabel(placeholder)
                scheduleDeviceLabel(scheduleText("请点击下方「创建并启用」完成确认。", "Tap “Create and enable” below to confirm."))
                assertTrue("Unexpected task writes: $writes", writes.isEmpty())
            }
            scheduleDeviceLabel(ScheduleOperation.CREATE.label, click = true)
            scheduleDeviceLabel(scheduleText("任务详情", "Task details"))
            val (path, decision) = writes.single()
            assertEquals(confirm, path)
            assertEquals("2", decision.get("revision"))
            assertEquals(true, decision.get("approve"))
        }
    }

    @Test fun taggedTurnReviewAndPlanLinkUseOneConfirmedToolCall() {
        val turns = CopyOnWriteArrayList<JSONObject>()
        val decisions = CopyOnWriteArrayList<JSONObject>()
        val opened = AtomicReference<String>()
        withScheduleWorkspace({ path, body ->
            when (path) {
                "tasks" -> {
                    val turn = requireNotNull(body)
                    turns.add(turn)
                    cloudObject("requestId" to turn.getString("requestId"), "inputMessageId" to "input", "task" to task, "run" to run)
                }
                "tasks/thread/snapshot" -> snapshot()
                "tasks/thread/runs/turn/tools/call/schedule-confirm" -> {
                    decisions.add(requireNotNull(body))
                    receipt
                }
                else -> error("Unexpected schedule request $path")
            }
        }) { activity, ws ->
            val text = "Daily at 08:30 summarize headlines"
            runBlocking {
                assertTrue(ws.beginScheduleChat(text))
                assertTrue(turns.isEmpty())
                val id = ws.send(scheduleTaggedPrompt(requireNotNull(ws.scheduleDraft)), 0, null) { error("Unexpected file") }
                ws.open(id)
                ws.refresh(id)
            }
            val input = turns.single().getJSONObject("input")
            assertEquals(text, untagSchedulePrompt(input.getString("text")))
            assertEquals(ws.caps.scheduleTimeZone("standard"), input.field("scheduleTimeZone"))
            assertTrue(ws.applyEvent(event("3", "2", proposal)))
            assertTrue(decisions.isEmpty())
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Column(Modifier.safeDrawingPadding().verticalScroll(rememberScrollState())) {
                            ws.snapshot?.cloudTimelineEntries()?.forEach { row ->
                                row.scheduleCard?.let { CloudScheduleAgentCard(ws, it, true, showSchedule = opened::set) }
                            }
                        }
                    }
                }
            }
            scheduleDeviceLabel("Include dates.")
            scheduleDeviceLabel(ScheduleOperation.CREATE.label, click = true)
            scheduleDeviceLabel(scheduleExpandLabel(false), click = true)
            scheduleDeviceLabel(scheduleExpandLabel(true), click = true)
            scheduleDeviceLabel(scheduleText("任务详情", "Task details"), click = true)
            assertEquals("plan", opened.get())
            val decision = decisions.single()
            assertEquals(2, decision.length())
            assertEquals("2", decision.get("revision"))
            assertEquals(true, decision.get("approve"))
            inst.runOnMainSync {
                assertEquals("3", ws.appliedSeq)
                assertTrue(ws.applyEvent(event("4", "3", receipt)))
                assertEquals("4", ws.appliedSeq)
                val card = ws.snapshot!!.cloudTimelineEntries().mapNotNull { it.scheduleCard }.single()
                assertEquals(ScheduleAgentAction.CREATED, card.card.action)
                assertEquals("3", card.revision)
            }
        }
    }
}
