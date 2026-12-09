package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DrawerTaskActivityUiTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun labels(node: AccessibilityNodeInfo?): String = if (node == null) "" else
        "${node.text} ${node.contentDescription} " + (0 until node.childCount).joinToString { labels(node.getChild(it)) }

    @Test fun remoteTimelineStopsBothRowsAfterLateReceiptsAndKeepsNewRunVisible() {
        val activity = foregroundUiTestActivity()
        val client = RemoteDevicesClient(inst.targetContext)
        val state = client.backgroundActivity
        val now = java.time.Instant.now().toString()
        val rows = listOf("first", "second").map { id ->
            RemoteSessionSummary(id, "desktop", "Desktop", id, "", now, "running",
                runId = id, runStatusVersion = "1", controlVersion = "1", latestSeq = "1",
                runPresence = RemoteRunPresence.PRESENT)
        }
        fun awaitRows(expectedLoading: Int) {
            val label = L10n.source("执行中")
            val deadline = SystemClock.uptimeMillis() + 10000
            do {
                val visible = labels(inst.uiAutomation.rootInActiveWindow)
                if (rows.all { it.title in visible } && visible.split(label).size - 1 == expectedLoading) return
                SystemClock.sleep(100)
            } while (SystemClock.uptimeMillis() < deadline)
            fail("Expected $expectedLoading loading rows: " + labels(inst.uiAutomation.rootInActiveWindow))
        }
        try {
            rows.forEach { state.submitted(it.id, it.deviceId, it.id, "0") }
            state.observe(rows)
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Column(Modifier.fillMaxSize().padding(top = 60.dp)) {
                            RemoteDrawerTimeline(client, "drawer-test", "desktop", null, true, false, null,
                                rows, emptySet(), null, emptySet(), emptySet(), {}, {})
                        }
                    }
                }
            }
            awaitRows(2)
            val finished = rows.map { it.copy(runStatus = "succeeded", runStatusVersion = "2") }
            state.observe(finished)
            val next = rows.first().copy(runId = "next", controlVersion = "2", latestSeq = "2")
            state.observe(listOf(next))
            rows.forEach { state.command(RemoteCommandResult(it.id, "applied", "2", null, it.id, it.runId)) }
            awaitRows(1)
            assertTrue(state.pendingCommands().isEmpty())
            state.observe(listOf(next.copy(runStatus = "succeeded", runStatusVersion = "2")))
            awaitRows(0)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun mainAgentShowsLegacyCompletionAndExpiresSilentRunWithoutRefresh() {
        val activity = foregroundUiTestActivity()
        val client = RemoteDevicesClient(inst.targetContext)
        val scope = "status-review-" + java.util.UUID.randomUUID()
        val state = client.backgroundActivity
        val reads = client.sessionReads
        val now = java.time.Instant.now()
        val created = RemoteSessionSummary("new", "desktop", "Desktop", "New completion", "", now.toString(), null,
            agentId = "main", controlVersion = "1", latestSeq = "1", localStatus = "completed",
            runPresence = RemoteRunPresence.EXPLICIT_NULL)
        val historical = created.copy(id = "old", title = "Old history", createdAt = now.minusSeconds(3600).toString())
        val silent = created.copy(id = "silent", title = "Silent run", localStatus = "running",
            runStatus = "running", runStatusVersion = "1", runId = "r", runPresence = RemoteRunPresence.PRESENT)
        val rows = listOf(created, historical, silent)
        fun awaitIndicators(loading: Int, unread: Int) {
            val deadline = SystemClock.uptimeMillis() + 15_000L
            do {
                val visible = labels(inst.uiAutomation.rootInActiveWindow)
                if (rows.all { it.title in visible } &&
                    visible.split(L10n.source("执行中")).size - 1 == loading &&
                    visible.split(L10n.source("已完成，未查看")).size - 1 == unread) return
                SystemClock.sleep(100)
            } while (SystemClock.uptimeMillis() < deadline)
            fail("Expected $loading loading and $unread unread: " + labels(inst.uiAutomation.rootInActiveWindow))
        }
        try {
            reads.configure(scope)
            state.submitted("create", "desktop", null, null)
            state.command(RemoteCommandResult("create", "applied", "1", null, created.id, null))
            inst.runOnMainSync {
                activity.setContent {
                    val unread by reads.unreadIDs.collectAsState()
                    LobsterTheme {
                        Column(Modifier.fillMaxSize().padding(top = 60.dp)) {
                            RemoteDrawerTimeline(client, scope, "desktop", DrawerAgent("main", "Main", null, true),
                                true, false, null, rows, emptySet(), null, unread, emptySet(), {}, {})
                        }
                    }
                }
            }
            awaitIndicators(2, 0)
            val expiring = silent.copy(updatedAt = java.time.Instant.now().minusMillis(
                RemoteDrawerActivity.INACTIVITY_TIMEOUT_MS - 6000L).toString())
            val page = listOf(created, historical, expiring)
            reads.observe(scope, page, now.toString(), state.locallyCreatedSessionIds(page))
            state.observe(page)
            awaitIndicators(1, 1)
            awaitIndicators(0, 1)
            assertEquals(setOf(created.id), reads.unreadIDs.value)
            assertTrue(state.hasWork.value)
            reads.markDisplayed(scope, created)
            awaitIndicators(0, 0)
        } finally {
            reads.forget(scope)
            reads.configure(null)
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun loadingFinishesAndUnreadAppearsInBothThemes() {
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            SystemClock.sleep(1000)
            for (dark in listOf(false, true)) {
                val loading = mutableStateOf(true)
                val unread = mutableStateOf(true)
                inst.runOnMainSync {
                    activity.setContent {
                        val config = Configuration(LocalConfiguration.current).apply {
                            uiMode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides config) {
                            LobsterTheme {
                                Column(Modifier.fillMaxSize().background(drawerPalette().iconSurface).padding(top = 60.dp)) {
                                    DrawerRecentTaskRow("执行任务", completedUnread = unread.value, loading = loading.value) { unread.value = false }
                                    DrawerRecentTaskRow("已完成任务", completedUnread = true) {}
                                    DrawerRecentTaskRow("执行失败任务") {}
                                }
                            }
                        }
                    }
                }
                inst.waitForIdleSync()
                val deadline = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < deadline &&
                    !labels(inst.uiAutomation.rootInActiveWindow).contains(L10n.source("执行中"))) SystemClock.sleep(100)
                assertTrue(labels(inst.uiAutomation.rootInActiveWindow), labels(inst.uiAutomation.rootInActiveWindow).contains(L10n.source("执行中")))
                val output = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")
                    ?.let { File(it) } ?: checkNotNull(inst.targetContext.getExternalFilesDir(null))
                output.mkdirs()
                inst.uiAutomation.takeScreenshot()?.let { bitmap ->
                    File(output, "drawer-task-$dark.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                }
                inst.runOnMainSync { loading.value = false }
                inst.waitForIdleSync()
                val stoppedDeadline = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < stoppedDeadline &&
                    labels(inst.uiAutomation.rootInActiveWindow).contains(L10n.source("执行中"))) SystemClock.sleep(100)
                assertFalse(labels(inst.uiAutomation.rootInActiveWindow).contains(L10n.source("执行中")))
                assertTrue(labels(inst.uiAutomation.rootInActiveWindow).contains(L10n.source("已完成，未查看")))
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
