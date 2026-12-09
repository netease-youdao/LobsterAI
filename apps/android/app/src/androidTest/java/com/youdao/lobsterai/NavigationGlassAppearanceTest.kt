package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class NavigationGlassAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun lightScrollingHeader() = render(false)
    @Test fun darkScrollingHeader() = render(true)
    @Test fun productionFontSizePageScrollsUnderHeader() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        NavigationGlassScaffold(modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)).height(480.dp), topBar = {
                            Box(Modifier.fillMaxWidth().height(56.dp), contentAlignment = Alignment.Center) {
                                Text("字体大小", style = LobsterTypography.NavigationTitle)
                            }
                        }) { padding ->
                            CompositionLocalProvider(LocalNavigationContentTop provides padding.calculateTopPadding()) {
                                ProfileFontSizeContent(Modifier.fillMaxSize().padding(bottom = padding.calculateBottomPadding()),
                                    AppLanguage.SIMPLIFIED_CHINESE, false, 2, {}, {})
                            }
                        }
                    }
                }
            }
            instrumentation.waitForIdleSync(); SystemClock.sleep(500)
            fun scrollable(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.isScrollable) return node
                for (i in 0 until node.childCount) scrollable(node.getChild(i))?.let { return it }
                return null
            }
            if (android.os.Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
            var target = scrollable(instrumentation.uiAutomation.rootInActiveWindow)
            repeat(20) {
                if (target == null) {
                    SystemClock.sleep(100)
                    if (android.os.Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
                    target = scrollable(instrumentation.uiAutomation.rootInActiveWindow)
                }
            }
            val node = checkNotNull(target)
            assertTrue(node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_SCROLL_FORWARD))
            instrumentation.waitForIdleSync(); SystemClock.sleep(500)
            val screenshot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(instrumentation.targetContext.getExternalFilesDir(null), "navigation-glass-font-size.png")
                .outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            screenshot.recycle()
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun compactHomeAgentHeader() = render(false, home = true)

    @Test fun homeStatusDotExtendsBeyondGlassRim() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        var origin = androidx.compose.ui.geometry.Offset.Zero
        var pixelsPerDp = 0f
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        NavigationGlassScaffold(containerColor = LobsterColors.Canvas, topBar = {
                            Box(Modifier.padding(16.dp).size(40.dp).onGloballyPositioned {
                                origin = it.localToWindow(androidx.compose.ui.geometry.Offset.Zero)
                                pixelsPerDp = it.size.width / 40f
                            }) { DrawerMenuIcon("Menu", badge = Color(0xFFDC2626)) }
                        }) { padding ->
                            HomeWorkspaceLayout(Modifier.fillMaxSize().padding(bottom = 132.dp),
                                true, "我能为你做什么？", navigationInset = padding.calculateTopPadding()) {
                                HomeCapabilityGrid {}
                            }
                        }
                    }
                }
            }
            inst.waitForIdleSync()
            SystemClock.sleep(450)
            val screenshot = checkNotNull(inst.uiAutomation.takeScreenshot())
            try {
                // The upper-right part of the dot is outside the circular 40dp glass surface.
                val pixel = screenshot.getPixel((origin.x + 36 * pixelsPerDp).toInt(),
                    (origin.y + 4 * pixelsPerDp).toInt())
                assertTrue("Unread dot is clipped by the menu glass", android.graphics.Color.red(pixel) >
                    android.graphics.Color.green(pixel) + 100)
                File(inst.targetContext.getExternalFilesDir(null), "home-status-typography.png")
                    .outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            } finally { screenshot.recycle() }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun stationaryControlTracksChangingBackdrop() = verifyBackdrop(false)
    @Test fun conversationControlsLeavePageVisibleBetweenThem() = verifyBackdrop(true)

    private fun verifyBackdrop(floating: Boolean) {
        org.junit.Assume.assumeTrue(android.os.Build.VERSION.SDK_INT >= 31)
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val color = mutableStateOf(Color.Red)
        var sample = androidx.compose.ui.geometry.Offset.Zero
        var gap = androidx.compose.ui.geometry.Offset.Zero
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        NavigationGlassScaffold(floatingControls = floating, topBar = {
                            Box(Modifier.fillMaxWidth().height(56.dp), contentAlignment = Alignment.Center) {
                                Box(Modifier.size(40.dp).onGloballyPositioned { coordinates ->
                                    gap = coordinates.localToWindow(androidx.compose.ui.geometry.Offset(
                                        -coordinates.size.width * .5f, coordinates.size.height * .5f))
                                    sample = coordinates.localToWindow(androidx.compose.ui.geometry.Offset(
                                        coordinates.size.width * .5f, coordinates.size.height * .25f))
                                }) { DrawerMenuIcon("Menu") }
                            }
                        }) { Box(Modifier.fillMaxSize().background(color.value)) }
                    }
                }
            }
            fun redMinusBlue(): Int {
                inst.waitForIdleSync()
                SystemClock.sleep(450)
                val screenshot = checkNotNull(inst.uiAutomation.takeScreenshot())
                try {
                    if (floating) {
                        val outside = screenshot.getPixel(gap.x.toInt(), gap.y.toInt())
                        val raw = if (color.value == Color.Red) android.graphics.Color.RED else android.graphics.Color.BLUE
                        assertTrue("The gap beside a floating control must soften scrolled content", outside != raw)
                    }
                    val pixel = screenshot.getPixel(sample.x.toInt(), sample.y.toInt())
                    return android.graphics.Color.red(pixel) - android.graphics.Color.blue(pixel)
                } finally { screenshot.recycle() }
            }
            assertTrue("Red page should transmit through the glass", redMinusBlue() > 12)
            inst.runOnMainSync { color.value = Color.Blue }
            assertTrue("The same stationary control should now transmit blue", redMinusBlue() < -12)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun render(dark: Boolean, home: Boolean = false) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val activity = foregroundUiTestActivity()
        val list = LazyListState()
        val scrolled = mutableStateOf(false)
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides configuration) {
                        LobsterTheme {
                            LaunchedEffect(scrolled.value) { if (scrolled.value) list.scrollToItem(8, 22) }
                            NavigationGlassScaffold(floatingControls = !home, modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)), topBar = {
                                if (home) HomeAgentHeader("agentB", "agent-avatar-svg_travel", false, "Menu", {})
                                else Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.Top) {
                                    DrawerMenuIcon("Menu")
                                    ConversationAgentTitle("A long conversation title for navigation", "agent-avatar-svg_code", false)
                                    ConversationMoreIcon("Actions")
                                }
                            }) { padding ->
                                LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = padding) {
                                    items(40) { index ->
                                        Row(Modifier.fillMaxWidth().height(80.dp).padding(12.dp),
                                            verticalAlignment = Alignment.CenterVertically) {
                                            Box(Modifier.size(48.dp).background(if (index % 2 == 0) Color(0xFF58C9E8) else Color(0xFFFF866A)))
                                            Text("Message $index: scrolling below the navigation", Modifier.padding(12.dp))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            instrumentation.waitForIdleSync(); SystemClock.sleep(400)
            instrumentation.runOnMainSync { scrolled.value = true }
            instrumentation.waitForIdleSync(); SystemClock.sleep(400)
            assertTrue(list.firstVisibleItemIndex >= 8)
            val screenshot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(context.getExternalFilesDir(null), "navigation-glass-${if (home) "home" else if (dark) "dark" else "light"}.png")
                .outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            screenshot.recycle()
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
