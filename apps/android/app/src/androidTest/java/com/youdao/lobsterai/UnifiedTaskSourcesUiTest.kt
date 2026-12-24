package com.youdao.lobsterai

import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class UnifiedTaskSourcesUiTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst = InstrumentationRegistry.getInstrumentation()

    private fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.text?.toString()?.lines()?.contains(label) == true || node.contentDescription == label) return node
        for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
        return null
    }

    private fun click(label: String) {
        val end = SystemClock.uptimeMillis() + 5000
        do {
            var node = find(inst.uiAutomation.rootInActiveWindow, label)
            while (node != null && !node.isClickable) node = node.parent
            if (node != null && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                inst.waitForIdleSync()
                return
            }
            SystemClock.sleep(100)
        } while (SystemClock.uptimeMillis() < end)
        error("Missing clickable row: " + label)
    }

    private fun assertRowHidden(label: String) {
        val end = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < end) {
            if (find(inst.uiAutomation.rootInActiveWindow, label) == null) return
            SystemClock.sleep(100)
        }
        fail("Row remained visible after filtering: " + label)
    }

    @Test fun selectedAgentUsesDockOrStandaloneClearAsDirectoryChanges() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val showDock = mutableStateOf(true)
        val agent = mutableStateOf<String?>("Agent A")
        val filter = mutableStateOf(DrawerSourceFilter())
        val clear = L10n.source("清除")
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme {
                    DrawerFilterHeader(filter.value, emptyList(), true, agent.value,
                        if (showDock.value) ({}) else null) {
                        filter.value = it
                        agent.value = null
                    }
                } }
            }
            click(L10n.source("我的 Agent"))
            assertRowHidden("Agent A")
            assertRowHidden(clear)
            inst.runOnMainSync { filter.value = DrawerSourceFilter(TaskSource.DESKTOP) }
            inst.waitForIdleSync()
            assertRowHidden(clear)
            inst.runOnMainSync { showDock.value = false }
            click(clear)
            assertEquals(DrawerSourceFilter(), filter.value)
            assertNull(agent.value)
            assertRowHidden(clear)
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun agentHeaderKeepsDirectoryAndUsesOnlyTheFilterToChooseAComputer() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val desktop = RemoteDesktop("desk", "Office Mac.local", null, null, "online", null, true, true, true,
            capabilities = emptySet())
        val devices = listOf(desktop, desktop.copy(id = "home", name = "Home Mac"))
        val filter = mutableStateOf(DrawerSourceFilter())
        val hasCloud = mutableStateOf(true)
        var openedDirectory = false
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme {
                    Column(Modifier.fillMaxSize()) {
                        DrawerFilterHeader(filter.value, devices, hasCloud.value, null, { openedDirectory = true }) {
                            filter.value = it
                        }
                    }
                } }
            }
            click(L10n.source("我的 Agent"))
            assertTrue(openedDirectory)
            assertRowHidden("Office Mac")
            assertRowHidden("Home Mac")
            for (cloud in listOf(true, false)) {
                inst.runOnMainSync { hasCloud.value = cloud }
                click(L10n.source("筛选任务"))
                click("Home Mac")
                assertEquals(DrawerSourceFilter(TaskSource.DESKTOP, "home"), filter.value)
                assertRowHidden("Home Mac")
                assertRowHidden(L10n.source("清除"))
                click(L10n.source("筛选任务"))
                click(L10n.source(if (cloud) "全部" else "全部电脑"))
                assertEquals(DrawerSourceFilter(), filter.value)
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun drawerFilterPopupDismissesAndCanBeReopenedToSelectAComputer() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val desktop = RemoteDesktop("desk", "Office Mac", null, null, "online", null, true, true, true,
            capabilities = emptySet())
        val filter = mutableStateOf(DrawerSourceFilter())
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme {
                    Column(Modifier.fillMaxSize()) {
                        DrawerFilterHeader(filter.value, listOf(desktop, desktop.copy(id = "home", name = "Home Mac")),
                            true, null, null) { filter.value = it }
                    }
                } }
            }
            val trigger = L10n.source("筛选任务")
            click(trigger)
            val deadline = SystemClock.uptimeMillis() + 5000
            while (find(inst.uiAutomation.rootInActiveWindow, "Home Mac") == null && SystemClock.uptimeMillis() < deadline) {
                SystemClock.sleep(50)
            }
            assertNotNull(find(inst.uiAutomation.rootInActiveWindow, "Home Mac"))
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            assertRowHidden("Home Mac")
            click(trigger)
            click("Office Mac")
            assertEquals(DrawerSourceFilter(TaskSource.DESKTOP, "desk"), filter.value)
            assertRowHidden("Home Mac")
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun showMoreKeepsScrollPositionThroughTwoCachedPages() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val client = RemoteDevicesClient(inst.targetContext)
        val device = RemoteDesktop("desk", "Mac", null, null, "offline", null, true, true, true,
            capabilities = emptySet())
        val start = java.time.Instant.now()
        val rows = List(57) { index ->
            RemoteSessionSummary("d$index", device.id, device.name, "Task $index", "",
                start.minusSeconds(index * 12 * 3600L).toString(), "succeeded")
        }
        val scroll = ScrollState(0)
        fun atBottom() {
            inst.runOnMainSync { scroll.dispatchRawDelta(scroll.maxValue.toFloat()) }
            inst.waitForIdleSync()
        }
        fun rowTop(title: String): Int {
            val deadline = SystemClock.uptimeMillis() + 5000
            do {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                val node = find(inst.uiAutomation.rootInActiveWindow, title)
                if (node != null && node.isVisibleToUser) {
                    return android.graphics.Rect().also { node.getBoundsInScreen(it) }.top
                }
                SystemClock.sleep(50)
            } while (SystemClock.uptimeMillis() < deadline)
            error("Missing $title at scroll offset ${scroll.value} of ${scroll.maxValue}")
        }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Column(Modifier.fillMaxSize().verticalScroll(scroll)) {
                    UnifiedDrawerTasks("paging-fixture", DrawerSourceFilter(), listOf(device), client, null, rows,
                        true, true, false, 0, emptySet(), emptySet(), emptySet(), null, null, false, {}, {}, {})
                }
            } } }
            val more = L10n.source("显示更多")
            for (last in listOf(24, 49)) {
                atBottom()
                val y = rowTop("Task $last")
                val previousMax = scroll.maxValue
                click(more)
                val deadline = SystemClock.uptimeMillis() + 5000
                while (scroll.maxValue == previousMax && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
                assertTrue("Loading more must extend the list", scroll.maxValue > previousMax)
                assertEquals(y, rowTop("Task $last"))
            }
            atBottom()
            rowTop("Task 56")
            assertRowHidden(more)
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun unifiedTimelineExpiresSilentRunWithoutAnotherDataUpdate() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val client = RemoteDevicesClient(inst.targetContext)
        val device = RemoteDesktop("desk", "Mac", null, null, "offline", null, true, true, true,
            capabilities = emptySet())
        try {
            inst.runOnMainSync {
                val stamp = java.time.Instant.now().minusMillis(RemoteDrawerActivity.INACTIVITY_TIMEOUT_MS - 3500)
                val row = RemoteSessionSummary("silent", device.id, device.name, "Silent task", "", stamp.toString(),
                    "running", runId = "r", runStatusVersion = "1", runPresence = RemoteRunPresence.PRESENT)
                activity.setContent { LobsterTheme { Column(Modifier.fillMaxSize()) {
                    UnifiedDrawerTasks("clock-fixture", DrawerSourceFilter(), listOf(device), client, null, listOf(row),
                        true, true, false, 0, emptySet(), emptySet(), emptySet(), null, null, false, {}, {}, {})
                } } }
            }
            val loading = L10n.source("执行中")
            val end = SystemClock.uptimeMillis() + 3000
            while (find(inst.uiAutomation.rootInActiveWindow, loading) == null && SystemClock.uptimeMillis() < end)
                SystemClock.sleep(50)
            assertNotNull(find(inst.uiAutomation.rootInActiveWindow, loading))
            assertRowHidden(loading)
            assertNotNull(find(inst.uiAutomation.rootInActiveWindow, "Silent task"))
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun collidingIdsRouteToCorrectSourceInSearchAndDrawer() {
        val context = inst.targetContext
        val owner = UUID.randomUUID().toString()
        val scope = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
        val cloudPrefs = context.getSharedPreferences("mixed-task-fixture", Context.MODE_PRIVATE)
        val key = "${AppConfiguration.apiBaseUrl.host}|$owner"
        prefs.edit().putString(key, scope).commit()
        val cache = RemoteSessionCache(context)
        val client = RemoteDevicesClient(context)
        val activity = foregroundUiTestActivity(separateTask = true)
        val routes = java.util.concurrent.LinkedBlockingQueue<String>()
        try {
            val updatedAt = "2026-12-09T03:00:00Z"
            val session = RemoteSessionSummary("same", "desktop", "Mac", "Desktop fixture", "", updatedAt, null)
            cache.saveSearchItems(scope, cloudObject("items" to JSONArray().put(cloudObject("sessionId" to session.id,
                "deviceId" to session.deviceId, "deviceName" to session.deviceName, "title" to session.title, "updatedAt" to updatedAt))))
            client.openCachedScope(owner)
            val http = OkHttpClient.Builder().addInterceptor { chain ->
                val data = when (chain.request().url.encodedPath.substringAfter("/api/cloud/v1/")) {
                    "capabilities" -> cloudObject("environmentId" to "fixture", "protocolVersions" to JSONArray(listOf(1)),
                        "features" to cloudObject("activityTaskList" to true), "admission" to cloudObject("available" to true))
                    "task-activity" -> cloudObject("items" to JSONArray().put(cloudObject("id" to session.id,
                        "title" to "Cloud fixture", "version" to "1", "updatedAt" to updatedAt)))
                    else -> cloudObject()
                }
                Response.Builder().request(chain.request()).code(200).message("fixture").protocol(Protocol.HTTP_1_1)
                    .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
            }.build()
            val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http), cloudPrefs, owner)
            runBlocking { ws.discover(true); ws.list() }
            assertEquals("Cloud fixture", ws.tasks.single().getString("title"))
            val state = TaskSearchState()
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                TaskSearchScreen(owner, AppLanguage.ENGLISH, client, state, {}, { routes.add("desktop/" + it.id) },
                    ws, { routes.add("cloud/" + it) })
            } } }
            click("Cloud fixture")
            click("Desktop fixture")
            assertEquals("cloud/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals("desktop/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
            val root = inst.uiAutomation.rootInActiveWindow
            fun bounds(label: String) = android.graphics.Rect().also(requireNotNull(find(root, label)) { label }::getBoundsInScreen)
            val firstFilter = bounds("Filter tasks · All")
            val task = bounds("Desktop fixture")
            val input = bounds("Search tasks")
            val density = activity.resources.displayMetrics.density
            val tablet = activity.resources.configuration.smallestScreenWidthDp >= 600
            val filterOffset = if (tablet) 0f else 4f
            assertEquals("Filter inset relative to task", filterOffset, (task.left - firstFilter.left) / density, 1f)
            // The empty field ends with an 8 dp gap and a 12 dp spacer.
            assertEquals("Search input end inset", 20f - filterOffset, (task.right - input.right) / density, 1f)
            click("Filter tasks · Cloud")
            click("Cloud fixture")
            assertRowHidden("Desktop fixture")
            click("Filter tasks · Computer")
            click("Desktop fixture")
            assertRowHidden("Cloud fixture")
            assertEquals("cloud/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
            assertEquals("desktop/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
            val readable = RemoteDesktop("desktop", "Mac", null, null, "offline", null, true, true, true, capabilities = emptySet())
            inst.runOnMainSync { activity.setContent { LobsterTheme { Column(Modifier.fillMaxSize()) {
                UnifiedDrawerTasks(owner, DrawerSourceFilter(), listOf(readable), client, ws, listOf(session),
                    true, true, false, 0, emptySet(), emptySet(), emptySet(), null, null, false,
                    { routes.add("desktop/" + it.id) }, { routes.add("cloud/" + it) }, {})
            } } } }
            // Both screens contain the same titles. Wait for the search screen to leave before clicking.
            assertRowHidden("Filter tasks · Computer")
            click("Desktop fixture")
            assertEquals("desktop/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
            click("Cloud fixture")
            assertEquals("cloud/same", routes.poll(5, java.util.concurrent.TimeUnit.SECONDS))
        } finally {
            inst.runOnMainSync { activity.finish() }
            prefs.edit().remove(key).commit()
            cloudPrefs.edit().clear().commit()
            cache.deleteScope(scope)
            cache.close()
        }
    }
}
