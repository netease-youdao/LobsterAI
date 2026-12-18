package com.youdao.lobsterai

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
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
class SessionListActionsTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val session = RemoteSessionSummary("target", "desktop", "测试电脑", "长按目标任务", "", "", "running")

    @Test fun bothThemesBothPlacementsDismissAndReuseConfirmationWithoutOpeningTask() = withActivity { activity ->
        val opens = AtomicInteger()
        val deletes = AtomicInteger()
        for (dark in listOf(false, true)) for (bottom in listOf(false, true)) {
            mount(activity, dark, bottom, 1f, opens, deletes)
            val original = bounds(find("长按目标任务", longClickable = true))
            // Real touch long-press in the first case, accessibility action in the others.
            if (!dark && !bottom) gesture(original.centerX().toFloat(), original.centerY().toFloat(), hold = 650)
            else assertTrue(find("长按目标任务", longClickable = true).performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK))
            waitFor { has("删除") }
            SystemClock.sleep(350)
            val menu = bounds(find("删除", clickable = true))
            val preview = bounds(find("长按目标任务"))
            val frame = Rect()
            inst.runOnMainSync { activity.window.decorView.getWindowVisibleDisplayFrame(frame) }
            assertTrue("Menu must clear system bars: $menu / $frame", menu.top >= frame.top && menu.bottom <= frame.bottom)
            if (bottom) assertTrue("menu should be above $menu / $preview original=$original", menu.bottom <= preview.top)
            else assertTrue("menu should be below $menu / $preview", menu.top >= preview.bottom)
            assertEquals(0, opens.get())
            capture("list-delete-${if (dark) "dark" else "light"}-${if (bottom) "above" else "below"}")
            gesture(preview.centerX().toFloat(), preview.centerY().toFloat())
            assertTrue("Preview tap must neither navigate nor dismiss", has("删除"))
            assertEquals(0, opens.get())
            // Tap blank space over the underlying page, which must consume this touch.
            gesture(menu.right + 28f, 160f)
            waitFor { !has("删除") }
            assertEquals(0, opens.get())
            openMenu()
            inst.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
            waitFor { !has("删除") }
            openMenu()
            find("删除", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
            waitFor { has("停止并删除任务？") }
            find("取消", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
            waitFor { !has("停止并删除任务？") }
            assertEquals(0, deletes.get())
        }
        openMenu()
        find("删除", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
        waitFor { has("停止并删除任务？") }
        find("停止并删除", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
        waitFor { deletes.get() == 1 }
        assertEquals(0, opens.get())
        find("长按目标任务", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
        waitFor { opens.get() == 1 }
    }

    @Test fun disabledLargeTextAndRemovedSourceCloseSafely() = withActivity { activity ->
        val visible = mutableStateOf(true)
        val deletes = AtomicInteger()
        mount(activity, true, true, 2f, AtomicInteger(), deletes, disabled = true, visible = visible)
        openMenu()
        val node = find("删除", clickable = true)
        assertFalse(node.isEnabled)
        val rect = bounds(node)
        gesture(rect.centerX().toFloat(), rect.centerY().toFloat())
        assertTrue(has("删除"))
        assertFalse(has("停止并删除任务？"))
        assertEquals(0, deletes.get())
        capture("list-delete-dark-large-disabled")
        inst.runOnMainSync { visible.value = false }
        waitFor { !has("删除") }
    }

    @Test fun scrollCancelsLongPressAndHistoryCardKeepsItsClick() = withActivity { activity ->
        val opens = AtomicInteger()
        inst.runOnMainSync { activity.setContent {
            LobsterTheme {
                CompositionLocalProvider(LocalSessionListDeletionActions provides SessionListDeletionActions("test", { null }, {})) {
                    Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)
                        .verticalScroll(rememberScrollState())) {
                        repeat(20) { index ->
                            activity.RemoteSessionCard(session.copy(id = "history-$index", title = "历史任务$index"), false) { opens.incrementAndGet() }
                        }
                    }
                }
            }
        } }
        waitFor { has("历史任务0") }
        val original = bounds(find("历史任务0", longClickable = true))
        gesture(original.centerX().toFloat(), original.centerY().toFloat(), dy = -120f)
        SystemClock.sleep(650)
        assertFalse(has("删除"))
        assertEquals(0, opens.get())
        find("历史任务2", clickable = true).performAction(AccessibilityNodeInfo.ACTION_CLICK)
        waitFor { opens.get() == 1 }
        find("历史任务2", longClickable = true).performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)
        waitFor { has("删除") }
        assertEquals(1, opens.get())
        capture("history-delete")
    }

    private fun mount(activity: MainActivity, dark: Boolean, bottom: Boolean, scale: Float,
        opens: AtomicInteger, deletes: AtomicInteger, disabled: Boolean = false,
        visible: MutableState<Boolean> = mutableStateOf(true)) {
        inst.runOnMainSync { activity.setContent {
            val configuration = Configuration(LocalConfiguration.current).apply {
                uiMode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            }
            CompositionLocalProvider(LocalConfiguration provides configuration,
                LocalDensity provides Density(LocalDensity.current.density, scale)) {
                LobsterTheme {
                    CompositionLocalProvider(LocalSessionListDeletionActions provides SessionListDeletionActions(
                        "$dark-$bottom-$scale", { if (disabled) "设备离线，暂时无法删除" else null },
                        { assertEquals(session.id, it.id); deletes.incrementAndGet() })) {
                        Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)
                            .windowInsetsPadding(WindowInsets.safeDrawing)) {
                            Spacer(Modifier.height(32.dp))
                            DrawerMenuRow("新建任务", LobsterIconName.Compose) { opens.incrementAndGet() }
                            Column(Modifier.width(320.dp).weight(1f)) {
                                if (bottom) Spacer(Modifier.weight(1f)) else Spacer(Modifier.height(48.dp))
                                DrawerRecentTaskRow("正常选中任务", selected = true) { opens.incrementAndGet() }
                                Spacer(Modifier.height(8.dp))
                                if (visible.value) DrawerRecentTaskRow(session.title, session = session) { opens.incrementAndGet() }
                                if (!bottom) Spacer(Modifier.weight(1f))
                            }
                            Spacer(Modifier.height(16.dp))
                        }
                    }
                }
            }
        } }
        waitFor { has("长按目标任务") && !has("删除") }
    }

    private fun openMenu() {
        assertTrue(find("长按目标任务", longClickable = true).performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK))
        waitFor { has("删除") }
        SystemClock.sleep(350)
    }
    private fun withActivity(block: (MainActivity) -> Unit) {
        val activity = foregroundUiTestActivity()
        try { SystemClock.sleep(800); block(activity) }
        finally { inst.runOnMainSync { activity.finish() } }
    }
    private fun allNodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { allNodes(node.getChild(it)) }
    private fun nodes(): List<AccessibilityNodeInfo> {
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        return allNodes(inst.uiAutomation.rootInActiveWindow)
    }
    private fun has(text: String) = nodes().any { it.text?.toString() == text }
    private fun find(text: String, clickable: Boolean = false, longClickable: Boolean = false): AccessibilityNodeInfo {
        waitFor { has(text) }
        var node = nodes().first { it.text?.toString() == text }
        while ((clickable && !node.isClickable) || (longClickable && !node.isLongClickable))
            node = node.parent ?: error("No action for $text")
        return node
    }
    private fun bounds(node: AccessibilityNodeInfo) = Rect().also { node.getBoundsInScreen(it) }
    private fun waitFor(condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (!condition() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(60)
        assertTrue("Timed out. UI: ${nodes().map { it.text ?: it.contentDescription }}", condition())
    }
    private fun gesture(x: Float, y: Float, hold: Long = 60, dy: Float = 0f) {
        val start = SystemClock.uptimeMillis()
        fun send(action: Int, py: Float) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, x, py, 0)
            event.source = InputDevice.SOURCE_TOUCHSCREEN
            inst.uiAutomation.injectInputEvent(event, true)
            event.recycle()
        }
        send(MotionEvent.ACTION_DOWN, y)
        if (dy != 0f) repeat(8) { SystemClock.sleep(15); send(MotionEvent.ACTION_MOVE, y + dy * (it + 1) / 8) }
        SystemClock.sleep(hold)
        send(MotionEvent.ACTION_UP, y + dy)
        inst.waitForIdleSync()
        SystemClock.sleep(150)
    }
    private fun capture(name: String) {
        val file = File(inst.targetContext.getExternalFilesDir(null), "$name.png")
        inst.uiAutomation.takeScreenshot()?.let { bitmap ->
            file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
    }
}
