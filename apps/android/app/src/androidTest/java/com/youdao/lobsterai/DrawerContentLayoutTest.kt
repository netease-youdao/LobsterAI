package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DrawerContentLayoutTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val automation get() = inst.uiAutomation

    private fun settle() { inst.waitForIdleSync(); SystemClock.sleep(250) }
    private fun find(node: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (node == null) return null
        if (predicate(node)) return node
        for (i in 0 until node.childCount) find(node.getChild(i), predicate)?.let { return it }
        return null
    }
    private fun root(): AccessibilityNodeInfo? {
        // Older Android versions cache pre-scroll bounds until the service info is reset.
        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
        else automation.serviceInfo = automation.serviceInfo
        return automation.rootInActiveWindow?.takeIf { it.refresh() }
    }
    private fun node(label: String) = find(root()) { it.text?.toString() == label || it.contentDescription?.toString() == label }
    private fun bounds(label: String): Rect = Rect().also { node(label)?.getBoundsInScreen(it) ?: error("Missing $label") }
    private fun click(label: String) {
        var target = node(label) ?: error("Missing $label")
        while (!target.isClickable) target = target.parent ?: error("Not clickable: $label")
        assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK)); settle()
    }
    private fun scroll(forward: Boolean): Boolean {
        val target = find(root()) { it.isScrollable } ?: return false
        val changed = target.performAction(if (forward) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
        settle(); return changed
    }
    private fun screenshot(name: String) {
        val image = automation.takeScreenshot() ?: return
        try { File(inst.targetContext.cacheDir, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) } }
        finally { image.recycle() }
    }

    @Test fun directoryPinMovesRowWithoutDismissingAndSettingsOpensDirectly() {
        val activity = foregroundUiTestActivity()
        val settings = java.util.concurrent.atomic.AtomicReference<String>()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    val agents = remember { List(6) { DrawerAgent("a$it", "Agent $it", null, true) } }
                    var pinned by remember { mutableStateOf(emptyList<String>()) }
                    LobsterTheme {
                        DrawerAgentDirectorySheet(agents, null, AgentPins(pinned) { id ->
                            pinned = if (id in pinned) pinned - id else pinned + id
                        }, emptySet(), emptySet(), setOf("a0"), close = {}, open = {}, settings = { settings.set(it.id) })
                    }
                }
            }
            settle()
            val heading = L10n.source("我的 Agent")
            val deadline = SystemClock.uptimeMillis() + 5000
            while (node(heading) == null && SystemClock.uptimeMillis() < deadline) settle()
            val medium = bounds(heading)
            screenshot("directory-medium")
            val screen = activity.resources.displayMetrics
            val x = screen.widthPixels / 2
            automation.executeShellCommand("input swipe $x ${medium.centerY()} $x ${screen.heightPixels / 8} 350").close()
            val expandedDeadline = SystemClock.uptimeMillis() + 3000
            while ((node(heading) == null || bounds(heading).top >= medium.top / 2) &&
                SystemClock.uptimeMillis() < expandedDeadline) settle()
            assertTrue("Dragging the header expands the directory", bounds(heading).top < medium.top / 2)
            screenshot("directory-expanded")
            assertNotNull(node(L10n.source("搜索 Agent")))
            assertNull(node(L10n.source("其他 Agent")))
            click(L10n.source("置顶 Agent"))
            assertNotNull(node(L10n.source("已置顶")))
            assertNotNull(node(L10n.source("其他 Agent")))
            click(L10n.source("取消置顶"))
            assertNull(node(L10n.source("已置顶")))
            click(L10n.source("Agent 设置"))
            assertEquals("a0", settings.get())
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    private class Fixture {
        val height = mutableStateOf(620.dp)
        val font = mutableFloatStateOf(1f)
        val dark = mutableStateOf(false)
        val signedIn = mutableStateOf(true)
        val menuClicks = AtomicInteger()
        val accountClicks = AtomicInteger()
        val taskClicks = AtomicInteger()
    }
    private fun fixture(block: (Fixture) -> Unit) {
        val activity = foregroundUiTestActivity()
        val fixture = Fixture()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    val config = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (fixture.dark.value) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides config,
                        LocalDensity provides Density(LocalDensity.current.density, fixture.font.floatValue)) {
                        LobsterTheme {
                            val colors = drawerPalette()
                            Box(Modifier.fillMaxSize().background(if (fixture.dark.value) LobsterColors.DarkCanvas else LobsterColors.Canvas)
                                .windowInsetsPadding(WindowInsets.safeDrawing)) {
                                DrawerContentLayout(fixture.signedIn.value, Modifier.width(320.dp).height(fixture.height.value),
                                    menu = {
                                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            DrawerMenuRow("新建任务", LobsterIconName.Compose) { fixture.menuClicks.incrementAndGet() }
                                            DrawerMenuRow("搜索任务", LobsterIconName.Search) { fixture.menuClicks.incrementAndGet() }
                                            DrawerMenuRow("设备管理", LobsterIconName.Devices) { fixture.menuClicks.incrementAndGet() }
                                        }
                                        if (fixture.signedIn.value) {
                                            HorizontalDivider(Modifier.padding(horizontal = 24.dp, vertical = 16.dp),
                                                thickness = 0.5.dp, color = colors.separator)
                                        }
                                    },
                                    account = { DrawerAccountRow(if (fixture.signedIn.value) "测试用户" else "登录", "账户入口") { fixture.accountClicks.incrementAndGet() } },
                                ) {
                                    if (fixture.signedIn.value) {
                                        val sessions = (1..24).map { RemoteSessionSummary("$it", "d", "d", "Task $it", "", "", null, agentId = "main") }
                                        DrawerAgentSection(DrawerAgent("main", "Lobster", null, true),
                                            DrawerAgentPage(sessions, visibleCount = 24), null, emptySet(), { it }, {},
                                            { fixture.taskClicks.incrementAndGet() }, {})
                                    }
                                }
                            }
                        }
                    }
                }
            }
            settle(); block(fixture)
        } finally { inst.runOnMainSync { activity.finish() }; settle() }
    }

    @Test fun menuAndAccountStayFixedWhileTasksScrollAndResizeKeepsExpansion() = fixture { f ->
        for (dark in listOf(false, true)) {
            inst.runOnMainSync { f.dark.value = dark }; settle()
            val menuTop = bounds("搜索任务").top
            val accountTop = bounds("测试用户").top
            val firstTop = bounds("Task 1").top
            assertTrue(scroll(true))
            assertEquals(menuTop, bounds("搜索任务").top)
            assertEquals(accountTop, bounds("测试用户").top)
            assertTrue(node("Task 1") == null || bounds("Task 1").top < firstTop)
            click("搜索任务")
            val task = find(root()) { it.isVisibleToUser && it.text?.toString()?.startsWith("Task ") == true }
            assertNotNull("A task remains reachable after scrolling", task)
            click(task!!.text.toString())
            screenshot("drawer-fixed-${if (dark) "dark" else "light"}")
            repeat(8) { scroll(false) }
            click("Lobster")
            assertNull(node("Task 1"))
            inst.runOnMainSync { f.height.value = 300.dp }; settle()
            inst.runOnMainSync { f.height.value = 620.dp }; settle()
            assertNull("Resize must preserve collapsed Agents", node("Task 1"))
            click("Lobster")
            assertNotNull(node("Task 1"))
        }
        assertEquals(2, f.menuClicks.get()); assertEquals(2, f.taskClicks.get())
        click("测试用户"); assertEquals(1, f.accountClicks.get())
    }

    @Test fun shortHeightAndLargeFontsKeepTasksAndAccountReachable() = fixture { f ->
        for ((height, scale) in listOf(300.dp to 1f, 560.dp to 2f)) {
            inst.runOnMainSync { f.height.value = height; f.font.floatValue = scale; f.dark.value = scale > 1f }; settle()
            repeat(8) { scroll(false) }
            val menuTop = bounds("新建任务").top
            val accountTop = bounds("测试用户").top
            assertTrue(scroll(true))
            assertTrue(node("新建任务") == null || bounds("新建任务").top < menuTop)
            assertEquals(accountTop, bounds("测试用户").top)
            assertNotNull(find(root()) { it.isVisibleToUser && it.text?.toString()?.startsWith("Task ") == true })
            click("测试用户")
            screenshot("drawer-small-$scale")
        }
        assertEquals(2, f.accountClicks.get())
    }

    @Test fun guestKeepsMenuAndLoginActions() = fixture { f ->
        inst.runOnMainSync { f.signedIn.value = false }; settle()
        assertNull(node("Lobster"))
        listOf("新建任务", "搜索任务", "设备管理").forEach(::click)
        click("登录")
        assertEquals(3, f.menuClicks.get()); assertEquals(1, f.accountClicks.get())
    }
}
