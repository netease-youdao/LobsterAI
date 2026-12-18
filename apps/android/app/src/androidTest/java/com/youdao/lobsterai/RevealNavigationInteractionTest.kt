package com.youdao.lobsterai

import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.launch
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class RevealNavigationInteractionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun launch() = foregroundUiTestActivity()
    private fun settle() { SystemClock.sleep(650); inst.waitForIdleSync() }
    private fun drag(activity: MainActivity, start: Float, end: Float, y: Float = 0.5f, during: (() -> Unit)? = null,
        steps: Int = 20, stepDelay: Long = 16, endY: Float = y) {
        val width = activity.resources.displayMetrics.widthPixels.toFloat()
        val height = activity.resources.displayMetrics.heightPixels.toFloat()
        val downTime = SystemClock.uptimeMillis()
        fun event(action: Int, x: Float, positionY: Float) {
            val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, x * width, positionY * height, 0)
            // Do not wait for every rendered frame: that turns a 72ms test flick
            // into a slow drag on a busy device. settle() waits after release.
            inst.uiAutomation.injectInputEvent(event, false); event.recycle()
        }
        event(MotionEvent.ACTION_DOWN, start, y)
        for (i in 1..steps) {
            SystemClock.sleep(stepDelay)
            event(MotionEvent.ACTION_MOVE, start + (end - start) * i / steps, y + (endY - y) * i / steps)
        }
        during?.invoke()
        event(MotionEvent.ACTION_UP, end, endY)
        settle()
    }
    @Test fun realHomeOpensWithShortFlickStartingOnRecommendation() {
        val activity = launch()
        fun awaitLabel(label: String): android.view.accessibility.AccessibilityNodeInfo {
            fun find(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.isVisibleToUser && (node.text?.lines()?.any { it.trim() == label } == true || node.contentDescription?.toString() == label)) return node
                for (index in 0 until node.childCount) find(node.getChild(index))?.let { return it }
                return null
            }
            repeat(50) {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                find(inst.uiAutomation.rootInActiveWindow)?.let { return it }
                SystemClock.sleep(100)
            }
            error("Missing real home control: $label")
        }
        try {
            val recommendation = awaitLabel(L10n.source("数据分析"))
            val bounds = android.graphics.Rect().also(recommendation::getBoundsInScreen)
            val metrics = activity.resources.displayMetrics
            val start = bounds.centerX().toFloat() / metrics.widthPixels
            val y = bounds.centerY().toFloat() / metrics.heightPixels
            settle()
            drag(activity, start, start + 0.22f, y = y, steps = 6, stepDelay = 12)
            awaitLabel(L10n.source("新建任务"))
            drag(activity, 0.7f, 0.48f, steps = 6, stepDelay = 12)
            awaitLabel(L10n.source("数据分析"))
            awaitLabel(L10n.source("打开菜单"))
        } finally { inst.runOnMainSync { activity.finish() } }
    }
    @Test fun shortFlickOpensDrawerWithoutStealingScrollsOrClicks() {
        val activity = launch()
        val state = RevealDrawerState()
        val vertical = ScrollState(0)
        val horizontal = ScrollState(600)
        val clicks = AtomicInteger()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        AppRevealDrawer(state, true, {}, { Text("Drawer", Modifier.fillMaxSize()) }) {
                            Column(Modifier.fillMaxSize().background(Color.White).windowInsetsPadding(WindowInsets.safeDrawing)) {
                                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(vertical)) {
                                    repeat(30) { Text("Row $it", Modifier.fillMaxWidth().height(72.dp)
                                        .homeClickable { clicks.incrementAndGet() }) }
                                }
                                Row(Modifier.fillMaxWidth().height(96.dp).horizontalScroll(horizontal)) {
                                    repeat(20) { Text("Attachment $it", Modifier.width(160.dp)) }
                                }
                            }
                        }
                    }
                }
            }
            settle()
            drag(activity, 0.15f, 0.37f, stepDelay = 32)
            assertTrue("A slow short drag should return closed", state.fraction < 0.01f)
            drag(activity, 0.15f, 0.37f, steps = 6, stepDelay = 12, endY = 0.52f)
            assertTrue("A quick short diagonal swipe should open", state.fraction > 0.99f)
            drag(activity, 0.7f, 0.48f, steps = 6, stepDelay = 12)
            assertTrue("A quick short left swipe should close", state.fraction < 0.01f)
            drag(activity, 0.3f, 0.32f, y = 0.65f, endY = 0.3f)
            assertTrue("Vertical content must still scroll", vertical.value > 0)
            assertTrue("Vertical scrolling must not open the drawer", state.fraction < 0.01f)
            val before = horizontal.value
            drag(activity, 0.2f, 0.42f, y = 0.88f, steps = 6, stepDelay = 12)
            assertTrue("Horizontal attachments retain their swipe", horizontal.value < before)
            assertTrue("Horizontal child scrolling must not open the drawer", state.fraction < 0.01f)
            assertEquals("Swiping must never activate a row", 0, clicks.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }
    @Test fun drawerMovesRetainedPageAndCancelsRowClick() {
        val activity = launch()
        val state = RevealDrawerState()
        val clicks = AtomicInteger()
        val mounts = AtomicInteger()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        val scope = rememberCoroutineScope()
                        AppRevealDrawer(state, true, {}, {
                            Text("Drawer", Modifier.fillMaxSize())
                        }) {
                            DisposableEffect(Unit) { mounts.incrementAndGet(); onDispose {} }
                            Column(Modifier.fillMaxSize().background(Color.White)) {
                                Button(onClick = { scope.launch { state.open() } }) { Text("Menu") }
                                Box(Modifier.fillMaxSize().homeClickable { clicks.incrementAndGet() }) { Text("Page") }
                            }
                        }
                    }
                }
            }
            settle()
            drag(activity, 0.15f, 0.86f)
            assertTrue("Content drag opens drawer", state.fraction > 0.99f)
            assertEquals("Dragging a row must cancel its click", 0, clicks.get())
            drag(activity, 0.75f, 0.1f)
            assertTrue("Reverse drag closes drawer", state.fraction < 0.01f)
            assertEquals("Drawer must not recreate business content", 1, mounts.get())
            drag(activity, 0.15f, 0.22f)
            assertTrue("Short opening drag cancels", state.fraction < 0.01f)
        } finally { inst.runOnMainSync { activity.finish() } }
    }
    @Test fun searchBackRetainsOriginalDrawingAcrossDetailAndCancelsWithoutSelection() {
        val activity = launch()
        val route = mutableStateOf("HOME")
        val pageState = PageTransitionState()
        var enterSearch: (() -> Unit)? = null
        val clicks = AtomicInteger()
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        val scope = rememberCoroutineScope()
                        SideEffect { enterSearch = { scope.launch { pageState.captureSearchSource(); route.value = "TASK_SEARCH" } } }
                        PageTransitionHost(route.value, "fixture", state = pageState,
                            searchDetail = route.value == "SESSION_DETAIL",
                            onSearchBack = if (route.value == "TASK_SEARCH") ({ route.value = "HOME" }) else null) {
                            Box(Modifier.fillMaxSize().background(if (route.value == "HOME") Color.Blue else Color.White)
                                .clickable { clicks.incrementAndGet() }) { Text(route.value) }
                        }
                    }
                }
            }
            settle()
            inst.runOnMainSync { enterSearch!!() }; settle()
            listOf("SESSION_DETAIL", "TASK_SEARCH").forEach {
                inst.runOnMainSync { route.value = it }; settle()
            }
            // Start beyond Android's system edge, inside the app's 28dp back region.
            val start = 24f * activity.resources.displayMetrics.density / activity.resources.displayMetrics.widthPixels
            drag(activity, start, 0.12f)
            assertEquals("TASK_SEARCH", route.value)
            assertEquals(0, clicks.get())
            drag(activity, start, 0.6f, during = {
                SystemClock.sleep(80)
                val bitmap = inst.uiAutomation.takeScreenshot()
                java.io.File(inst.targetContext.getExternalFilesDir(null), "search-back-preview.png").outputStream().use {
                    bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
                val color = bitmap.getPixel(bitmap.width / 10, bitmap.height / 2)
                assertTrue("Back preview must show original blue source, not a blank page: $color", android.graphics.Color.blue(color) > 200 && android.graphics.Color.red(color) < 50)
                bitmap.recycle()
            })
            assertEquals("HOME", route.value)
            assertEquals(0, clicks.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
