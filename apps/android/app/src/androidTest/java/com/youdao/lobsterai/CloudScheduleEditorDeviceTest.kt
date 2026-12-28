package com.youdao.lobsterai

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.ui.Modifier
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class CloudScheduleEditorDeviceTest {
    @get:Rule val accepted = ComposerAcceptedInstallationRule()
    private val first = "2026-12-18T17:00:00Z"
    private val writes = CopyOnWriteArrayList<JSONObject>()
    private val saved = CountDownLatch(1)

    private fun click(text: String) = scheduleDeviceLabel(text, click = true)

    private fun withEditor(plan: CloudSchedule? = null, verify: () -> Unit) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val now = "2026-12-17T00:00:00Z"
        withScheduleWorkspace({ path, body ->
            when {
                path == "schedules" && body == null -> cloudObject("serverNow" to now, "items" to JSONArray())
                path == "schedule-occurrences" -> cloudObject("items" to JSONArray())
                path == "schedules/preview" -> cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(first),
                    "warnings" to JSONArray())
                path == "schedules" || path == "schedules/plan/update" -> {
                    val command = requireNotNull(body)
                    writes.add(command)
                    cloudObject("scheduleId" to "plan", "requestId" to command.field("requestId"),
                        "commandId" to command.field("commandId"), "version" to "2", "status" to "active", "nextFireAt" to first)
                }
                else -> error("Unexpected editor request $path")
            }
        }) { activity, ws ->
            runBlocking { ws.schedules.enter() }
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Box(Modifier.navigationBarsPadding().imePadding()) {
                            CloudScheduleEditor(ws.schedules, initial = plan, copy = false, conversational = false,
                                onBack = {}, onSaved = { if (it == "plan") saved.countDown() })
                        }
                    }
                }
            }
            verify()
        }
    }

    @Test fun exampleAndFormHelperNeverWriteUntilUserSubmitsThePreviewedRule() {
        withEditor {
            click(scheduleText("请选择可用模型", "Choose an available model"))
            click("Quick")
            click(scheduleText("对话创建", "Create in chat"))
            click(scheduleExamples[1])
            scheduleDeviceLabel(L10n.source("发送"))
            assertTrue(writes.isEmpty())
            click(L10n.source("发送"))
            scheduleDeviceLabel(scheduleText("使用这份草稿？", "Use this draft?"))
            assertTrue(writes.isEmpty())
            click(scheduleText("使用草稿", "Use draft"))
            scheduleDeviceLabel(scheduleText("每周", "Weekly"))
            assertTrue(writes.isEmpty())
            click(ScheduleOperation.CREATE.label)
            assertTrue(saved.await(10, TimeUnit.SECONDS))
            val sent = writes.single()
            assertEquals("quick", sent.getJSONObject("model").getString("modelRef"))
            assertEquals(first, sent.getString("confirmedNextFireAt"))
            assertEquals(scheduleText("推荐三部适合周末看的科幻电影", "suggest three sci-fi films for the weekend"), sent.getString("prompt"))
            assertEquals("17:00", sent.getJSONObject("rule").getString("localTime"))
            assertEquals("[5]", sent.getJSONObject("rule").getJSONArray("weekdays").toString())
        }
    }

    @Test fun openingDateAndTimePickersPreservesOnceAndWallClockUntilConfirmed() {
        val rule = ScheduleRule(ScheduleFrequency.ONCE, "17:00", "UTC", date = "2026-12-18")
        val plan = CloudSchedule("plan", "News", "1", ScheduleStatus.ACTIVE, rule, prompt = "Report", model = scheduleDeviceModel)
        withEditor(plan) {
            click("2026-12-18")
            click(scheduleText("确定", "OK"))
            click("17:00")
            click(scheduleText("确定", "OK"))
            assertTrue(writes.isEmpty())
            click(scheduleText("保存修改", "Save changes"))
            assertTrue(saved.await(10, TimeUnit.SECONDS))
            val sent = writes.single()
            assertEquals("1", sent.getString("expectedVersion"))
            assertEquals(rule, ScheduleRule.fromJson(sent.getJSONObject("rule")))
            assertEquals(first, sent.getString("confirmedNextFireAt"))
        }
    }
}
