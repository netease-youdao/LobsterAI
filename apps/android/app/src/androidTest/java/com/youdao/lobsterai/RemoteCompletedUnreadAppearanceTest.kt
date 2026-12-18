package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteCompletedUnreadAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun recentAndHistoryDotsUseBothThemesAndDisappearTogetherWhenRead() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val label = L10n.source("已完成，未查看")
        try {
            for (dark in listOf(false, true)) {
                val unread = mutableStateOf(true)
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        val config = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides config,
                            LocalDensity provides Density(density.density, if (dark) 2f else 1f)) {
                            LobsterTheme {
                                Column(Modifier.fillMaxSize().background(if (dark) LobsterColors.DarkCanvas else LobsterColors.Canvas)
                                    .padding(top = 32.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                    Column(Modifier.width(320.dp)) {
                                        DrawerRecentTaskRow("未读测试任务：很长的标题也要保留蓝点", completedUnread = unread.value) { unread.value = false }
                                        DrawerRecentTaskRow("已读任务", completedUnread = false) {}
                                    }
                                    Column(Modifier.width(if (config.screenWidthDp >= 600) (config.screenWidthDp - 32).dp else 360.dp).padding(horizontal = 16.dp)) {
                                        activity.RemoteSessionCard(RemoteSessionSummary("s", "d", "测试电脑", "已完成的测试任务", "完整回复", "2026-10-27T00:00:00Z", "succeeded"),
                                            completedUnread = unread.value) { unread.value = false }
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync(); SystemClock.sleep(400)
                fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
                    if (node == null || !node.refresh()) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
                fun currentNodes(): List<AccessibilityNodeInfo> {
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    else automation.serviceInfo = automation.serviceInfo
                    return nodes(automation.rootInActiveWindow)
                }
                assertTrue("Unread state must be announced", currentNodes().any { it.contentDescription?.contains(label) == true })
                val screenshot = automation.takeScreenshot()
                val expected = if (dark) 0x0A84FF else 0x007AFF
                var pixels = 0
                for (y in 0 until screenshot.height) for (x in 0 until screenshot.width) {
                    if ((screenshot.getPixel(x, y) and 0xFFFFFF) == expected) pixels++
                }
                assertTrue("Both themes need visible blue pixels", pixels > 10)
                val file = File(instrumentation.targetContext.getExternalFilesDir(null), "unread-${if (dark) "dark-large" else "light"}.png")
                file.outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
                screenshot.recycle()
                var row = currentNodes().firstOrNull { it.text?.contains("未读测试任务") == true }
                while (row != null && !row.isClickable) row = row.parent
                assertNotNull(row)
                assertTrue(row!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                val deadline = SystemClock.uptimeMillis() + 5_000
                do {
                    instrumentation.waitForIdleSync()
                    if (!unread.value && currentNodes().none { it.contentDescription?.contains(label) == true }) break
                    SystemClock.sleep(50)
                } while (SystemClock.uptimeMillis() < deadline)
                assertFalse("Click must mark the task as read", unread.value)
                assertFalse("The read row must lose the unread announcement",
                    currentNodes().any { it.contentDescription?.contains(label) == true })
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
