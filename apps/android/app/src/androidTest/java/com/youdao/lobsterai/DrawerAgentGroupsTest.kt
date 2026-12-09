package com.youdao.lobsterai

import android.content.Context
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.content.res.ResourcesCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class DrawerAgentGroupsTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun emptyAgentShowsItsNameAndOnlyOffersCreationWhenAllowed() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val agent = DrawerAgent("custom-1", "自定义1", null, true)
        val selected = mutableStateOf(agent)
        val created = mutableListOf<String>()
        val hint = L10n.source("暂无任务")
        val label = L10n.source("向 %s 发起任务").format(agent.name)
        fun find(text: String, node: AccessibilityNodeInfo? = inst.uiAutomation.rootInActiveWindow): AccessibilityNodeInfo? {
            if (node == null || node.text?.toString() == text) return node
            for (index in 0 until node.childCount) find(text, node.getChild(index))?.let { return it }
            return null
        }
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme { DrawerAgentEmptyState(selected.value) { created += it.id } } }
            }
            inst.uiAutomation.waitForIdle(200, 5000)
            assertNotNull(find(hint))
            var button = requireNotNull(find(label))
            while (!button.isClickable) button = requireNotNull(button.parent)
            assertTrue(button.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            inst.runOnMainSync {
                assertEquals(listOf(agent.id), created)
                selected.value = agent.copy(canCreate = false)
            }
            inst.uiAutomation.waitForIdle(200, 5000)
            assertNotNull(find(hint))
            assertNull(find(label))
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun twoAgentsHaveIndependentCollapsePagingAndCorrectCreateTarget() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val automation = instrumentation.uiAutomation
        val opened = mutableListOf<String>(); val created = mutableListOf<String>()
        fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == label || node.contentDescription?.toString() == label) return node
            for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
            return null
        }
        fun node(label: String) = find(automation.rootInActiveWindow, label)
        fun awaitNode(label: String): AccessibilityNodeInfo? {
            val deadline = SystemClock.uptimeMillis() + 2500
            while (SystemClock.uptimeMillis() < deadline) {
                node(label)?.let { return it }
                instrumentation.waitForIdleSync(); SystemClock.sleep(100)
            }
            return null
        }
        fun click(label: String) {
            var target = node(label) ?: error("Missing $label")
            while (!target.isClickable) target = target.parent ?: error("Not clickable: $label")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync(); SystemClock.sleep(150)
        }
        try {
            for (dark in listOf(false, true)) {
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val config = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides config,
                            LocalDensity provides Density(LocalDensity.current.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                var visible by remember(dark) { mutableIntStateOf(5) }
                                val sessions = (1..6).map { RemoteSessionSummary("$it", "d", "d", "Task $it", "", "", null, agentId = "a") }
                                Column(Modifier.width(320.dp).verticalScroll(rememberScrollState())) {
                                    DrawerAgentSection(DrawerAgent("a", "agentA", "agent-avatar-svg:code", true),
                                        DrawerAgentPage(sessions, visibleCount = visible), null, setOf("1"), { it },
                                        { created += it.id }, { opened += it.id }, { visible += 5 })
                                    DrawerAgentSection(DrawerAgent("b", "agentB", null, false), DrawerAgentPage(loading = true, loaded = true),
                                        null, emptySet(), { it }, { created += it.id }, { opened += it.id }, {})
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync(); SystemClock.sleep(300)
                assertNotNull(node("agentA")); assertNotNull(node("agentB"))
                assertNull(node("Task 6"))
                click("Task 1"); assertEquals("1", opened.last())
                click("展开显示"); assertNotNull("Sixth task after expanding", awaitNode("Task 6"))
                click("agentA"); assertNull(node("Task 1")); assertNotNull(node("agentB"))
                assertTrue(node("新建任务 · agentB")!!.isEnabled)
                assertNull(node("正在同步任务…"))
                click("新建任务 · agentB"); assertEquals("b", created.last())
                click("新建任务 · agentA"); assertEquals("a", created.last())
                click("agentA"); assertNotNull("Expanded rows survive collapse", awaitNode("Task 6"))
            }
            assertEquals(listOf("b", "a", "b", "a"), created)
        } catch (error: Throwable) {
            automation.takeScreenshot()?.let { image ->
                java.io.File(instrumentation.targetContext.cacheDir, "agent-groups-failure.png").outputStream().use {
                    image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
                image.recycle()
            }
            throw error
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun cachedAgentDirectoryAndHistoryStayAccountAndDeviceScopedAndAreDeleted() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val owner = UUID.randomUUID().toString(); val scope = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
        val ownerKey = "${AppConfiguration.apiBaseUrl.host}|$owner"
        val store = RemoteSessionCache(context)
        val device = "d"
        val key = "${scope.length}:$scope|${device.length}:$device|0:|agents"
        try {
            prefs.edit().putString(ownerKey, scope).commit()
            val versions = listOf(7, "", "12")
            val items = versions.mapIndexed { index, version ->
                JSONObject().put("agentId", "a$index").put("version", version)
                    .put("enabled", true).put("workspaceAvailable", true).put("defaultWorkspaceId", "workspace")
            }
            val agents = JSONObject().put("defaultAgentId", "main").put("syncStatus", "ready").put("items", JSONArray(items))
            store.saveCatalog(key, agents)
            val tasks = (1..120).map { id ->
                JSONObject().put("sessionId", "$id").put("deviceId", if (id == 120) "other" else device)
                    .put("title", "task").put("updatedAt", "2026-11-04")
                    .put("agent", JSONObject().put("agentId", "a").put("version", versions[(id - 1) % versions.size]))
            }
            store.saveSearchItems(scope, JSONObject().put("items", JSONArray(tasks)))
            store.saveCatalog("${scope.length}:$scope|1:d|1:a", JSONObject().put("items", JSONArray(tasks.take(2))))
            val client = RemoteDevicesClient(context); client.openCachedScope(owner)
            assertEquals(119, client.cachedDrawerSessions(owner, device).size)
            assertTrue(client.cachedDrawerSessions("another-account", device).isEmpty())
            val expectedVersions = listOf("7", "", "12")
            val sessions = client.cachedDrawerSessions(owner, device).associateBy { it.id }
            assertEquals(expectedVersions, (1..3).map { sessions.getValue(it.toString()).agentVersion })
            val catalog = requireNotNull(client.cachedAgentCatalog(device))
            assertEquals("cached", catalog.syncStatus)
            assertEquals(expectedVersions, catalog.items.map { it.version })
            assertNull(client.cachedAgentCatalog("other"))
            client.deleteCachedSession("1", device)
            assertEquals(listOf("2"), client.cachedSessions(device, "a")!!.items.map { it.id })
            assertFalse(client.cachedDrawerSessions(owner, device).any { it.id == "1" })
            client.deleteCachedDevice(device)
            assertTrue(client.cachedDrawerSessions(owner, device).isEmpty()); assertNull(client.cachedAgentCatalog(device))
            assertEquals(1, client.cachedDrawerSessions(owner, "other").size)
            client.clearCachedProjection()
            assertTrue(client.cachedDrawerSessions(owner, "other").isEmpty())
        } finally { prefs.edit().remove(ownerKey).commit(); store.deleteScope(scope); store.close() }
    }

    @Test fun offlineSidebarSwitchesComputersAndRefreshCannotRestoreDeletedTasks() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val owner = UUID.randomUUID().toString(); val scope = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
        val ownerKey = "${AppConfiguration.apiBaseUrl.host}|$owner"
        val store = RemoteSessionCache(context)
        val selectedDevice = mutableStateOf("d1")
        val selectedOwner = mutableStateOf(owner)
        val revision = mutableIntStateOf(0)
        val activity = foregroundUiTestActivity()
        fun node(label: String): AccessibilityNodeInfo? {
            fun find(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                if (n == null) return null
                if (n.text?.toString() == label) return n
                for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
                return null
            }
            return find(inst.uiAutomation.rootInActiveWindow)
        }
        fun awaitVisible(label: String) {
            val deadline = SystemClock.uptimeMillis() + 3000
            while (node(label) == null && SystemClock.uptimeMillis() < deadline) { inst.waitForIdleSync(); SystemClock.sleep(100) }
            assertNotNull(label, node(label))
        }
        fun awaitAbsent(label: String) {
            val deadline = SystemClock.uptimeMillis() + 3000
            while (node(label) != null && SystemClock.uptimeMillis() < deadline) { inst.waitForIdleSync(); SystemClock.sleep(100) }
            assertNull(label, node(label))
        }
        try {
            prefs.edit().putString(ownerKey, scope).commit()
            val sessions = JSONArray().put(JSONObject().put("sessionId", "one").put("deviceId", "d1")
                .put("title", "Device one task").put("agent", JSONObject().put("agentId", "a").put("name", "agentA")).put("updatedAt", "2026-11-04"))
                .put(JSONObject().put("sessionId", "two").put("deviceId", "d2").put("title", "Device two task")
                    .put("agent", JSONObject().put("agentId", "b").put("name", "agentB")).put("updatedAt", "2026-11-04"))
            store.saveSearchItems(scope, JSONObject().put("items", sessions))
            val client = RemoteDevicesClient(context); client.openCachedScope(owner)
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Column {
                            RemoteDrawerAgentGroups(selectedOwner.value,
                                RemoteDesktop(selectedDevice.value, selectedDevice.value, null, null, "offline", null,
                                    true, true, true, capabilities = emptySet()), client, null, emptyMap(), emptyList(),
                                revision.intValue, false, true, null, emptySet(), { it }, {}, {}, {})
                        }
                    }
                }
            }
            awaitVisible("agentA"); awaitVisible("Device one task"); assertNull(node("agentB"))
            client.deleteCachedSession("one", "d1")
            inst.runOnMainSync { revision.intValue++ }
            assertTrue(client.cachedDrawerSessions(owner, "d1").isEmpty())
            awaitAbsent("Device one task")
            inst.runOnMainSync { selectedDevice.value = "d2" }
            awaitVisible("agentB"); awaitVisible("Device two task"); assertNull(node("agentA"))
            inst.runOnMainSync { selectedOwner.value = "another-account" }
            awaitAbsent("agentB"); awaitAbsent("Device two task")
        } finally {
            inst.runOnMainSync { activity.finish() }
            prefs.edit().remove(ownerKey).commit(); store.deleteScope(scope); store.close()
        }
    }

    @Test fun allThirtyDesktopVectorsInflate() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(30, AgentAvatarResources.icons.size)
        AgentAvatarResources.icons.values.forEach { assertNotNull(ResourcesCompat.getDrawable(context.resources, it, context.theme)) }
    }
}
