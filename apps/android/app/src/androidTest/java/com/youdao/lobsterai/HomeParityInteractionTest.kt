package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.geometry.Rect as ComposeRect
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicIntegerArray
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Render real home components without submitting work to a connected desktop. */
@RunWith(AndroidJUnit4::class)
class HomeParityInteractionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    @Test fun compactRecommendationAcceptsTapOutsidePaintedBounds() {
        val activity = foregroundUiTestActivity()
        val bounds = AtomicReference<ComposeRect>()
        val clicks = AtomicInteger()
        val density = activity.resources.displayMetrics.density
        try {
            inst.runOnMainSync { activity.setContent {
                LobsterTheme {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Box(Modifier.onGloballyPositioned { bounds.set(it.boundsInWindow()) }) {
                            HomeOptionButton("处理日常工作", LobsterIconName.Briefcase, { clicks.incrementAndGet() })
                        }
                    }
                }
            } }
            inst.waitForIdleSync()
            SystemClock.sleep(300)
            val rect = bounds.get()
            assertEquals("Touch target height", 48f * density, rect.height, 1f)
            // The first 4dp are transparent padding above the painted 40dp chip.
            val down = SystemClock.uptimeMillis()
            listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).forEach { action ->
                val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    rect.center.x, rect.top + density, 0)
                inst.uiAutomation.injectInputEvent(event, true)
                event.recycle()
                SystemClock.sleep(80)
            }
            inst.waitForIdleSync()
            assertEquals("Shrinking the surface must not shrink the touch target", 1, clicks.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun headerAndRecommendationsRemainReachableAcrossViewports() {
        val activity = foregroundUiTestActivity()
        val clicks = AtomicIntegerArray(4)
        data class Viewport(val name: String, val width: Int, val height: Int, val font: Float, val dark: Boolean)
        val cases = listOf(
            Viewport("light", 360, 690, 1f, false),
            Viewport("dark-large-text", 320, 690, 1.6f, true),
            Viewport("short-window", 640, 430, 1f, false),
            Viewport("accessibility", 320, 690, 2f, false),
        )
        try {
            cases.forEachIndexed { iteration, viewport ->
                val density = minOf(activity.resources.displayMetrics.density,
                    activity.resources.displayMetrics.widthPixels.toFloat() / viewport.width)
                inst.runOnMainSync { activity.setContent {
                    val config = Configuration(LocalConfiguration.current).apply {
                        screenWidthDp = viewport.width
                        screenHeightDp = viewport.height
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (viewport.dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides config,
                        LocalDensity provides Density(density, viewport.font)) {
                        key(viewport.name) { LobsterTheme {
                            NavigationGlassScaffold(Modifier.requiredSize(viewport.width.dp, viewport.height.dp),
                                topBar = {
                                    HomeAgentHeader("Agent with a long display name", null,
                                        menuDescription = "打开菜单", openDrawer = { clicks.incrementAndGet(0) },
                                        openAgent = { clicks.incrementAndGet(1) })
                                },
                                bottomBar = {
                                    Column(Modifier.padding(horizontal = 16.dp)) {
                                        HomeDeviceModelBar(null, "DeepSeek-V4-Pro", AppLanguage.SIMPLIFIED_CHINESE,
                                            false, null, {}, {})
                                        TaskComposerField(text = "", onTextChange = {}, placeholder = "输入任务或按住说话",
                                            compactHomeLayout = true, onAttachment = {}, onVoice = {}, onSend = {})
                                        ComposerGenerationNotice()
                                    }
                                }) { padding ->
                                HomeWorkspaceLayout(Modifier.padding(bottom = padding.calculateBottomPadding()),
                                    true, "今天有什么工作要处理?", navigationInset = padding.calculateTopPadding(), isActive = false) {
                                    listOf("处理日常工作", "内容创作", "完成调研分析", "设计与创意").forEachIndexed { index, label ->
                                        HomeOptionButton(label, LobsterIconName.Briefcase,
                                            onClick = { if (index == 0) clicks.incrementAndGet(2) else if (index == 3) clicks.incrementAndGet(3) })
                                    }
                                }
                            }
                        } }
                    }
                } }
                inst.waitForIdleSync()
                SystemClock.sleep(350)
                capture("home-parity-${viewport.name}")
                val menu = awaitNode("打开菜单")
                val agent = awaitNode("Agent with a long display name")
                val menuBounds = Rect().also(menu::getBoundsInScreen)
                val agentBounds = Rect().also(agent::getBoundsInScreen)
                assertTrue("Header targets must remain separate", menuBounds.right <= agentBounds.left)
                assertTrue("Agent touch target must stay at least 48dp", agentBounds.height() >= 48 * density - 1)
                assertTrue(menu.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                assertTrue(agent.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                listOf("处理日常工作", "设计与创意").forEach { label ->
                    assertTrue(awaitNode(label, scroll = true).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                }
                inst.waitForIdleSync()
                repeat(4) { assertEquals("Callbacks in ${viewport.name}", iteration + 1, clicks.get(it)) }
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun awaitNode(label: String, scroll: Boolean = false): AccessibilityNodeInfo {
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                var target = node
                while (!target!!.isClickable) target = target.parent ?: return null
                if (target.isVisibleToUser) return target
            }
            for (index in 0 until node.childCount) find(node.getChild(index))?.let { return it }
            return null
        }
        fun scrollForward(node: AccessibilityNodeInfo?): Boolean {
            if (node == null) return false
            if (node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
            for (index in 0 until node.childCount) if (scrollForward(node.getChild(index))) return true
            return false
        }
        repeat(20) {
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            find(inst.uiAutomation.rootInActiveWindow)?.let { return it }
            if (scroll) scrollForward(inst.uiAutomation.rootInActiveWindow)
            SystemClock.sleep(100)
        }
        error("Missing reachable home control: $label")
    }

    private fun capture(name: String) {
        val bitmap = inst.uiAutomation.takeScreenshot()
        try {
            File(inst.targetContext.getExternalFilesDir(null), "$name.png").outputStream().use {
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        } finally { bitmap.recycle() }
    }
}
