package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class RemoteHistoricalStatusAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun historicalCardsKeepThemeLargeTextAndClickBehavior() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        inst.waitForIdleSync()
        try {
            for ((variant, dark, scale) in listOf(Triple("light", false, 1f), Triple("dark", true, 1f), Triple("large", true, 2f))) {
                for ((status, title) in listOf("completed" to "已完成", "error" to "执行失败", "idle" to "空闲", "running" to "状态待确认")) {
                    var clicks = 0
                    inst.runOnMainSync {
                        activity.setContent {
                            val config = Configuration(LocalConfiguration.current).apply {
                                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                    if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                            }
                            val density = LocalDensity.current
                            CompositionLocalProvider(LocalConfiguration provides config, LocalDensity provides Density(density.density, scale)) {
                                LobsterTheme {
                                    Column(Modifier.fillMaxSize().background(if (dark) LobsterColors.DarkCanvas else LobsterColors.Canvas)
                                        .verticalScroll(rememberScrollState()).padding(top = 32.dp)) {
                                        Column(Modifier.widthIn(max = 375.dp).padding(16.dp)) {
                                            activity.RemoteSessionCard(RemoteSessionSummary("s", "d", "测试电脑", "历史状态测试", "原有任务内容", "2026-10-30T00:00:00Z", null,
                                                localStatus = status, runPresence = RemoteRunPresence.EXPLICIT_NULL), completedUnread = false) { clicks++ }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    inst.waitForIdleSync(); SystemClock.sleep(250)
                    if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                    fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
                        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
                    fun currentNodes(): List<AccessibilityNodeInfo> {
                        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                        return nodes(inst.uiAutomation.rootInActiveWindow)
                    }
                    var all = currentNodes()
                    val deadline = SystemClock.uptimeMillis() + 5_000
                    while (all.none { it.text?.contains(L10n.source(title)) == true } && SystemClock.uptimeMillis() < deadline) {
                        SystemClock.sleep(100); all = currentNodes()
                    }
                    val diagnostic = inst.uiAutomation.takeScreenshot()
                    val diagnosticDir = File(inst.targetContext.getExternalFilesDir(null), "contract-review").apply { mkdirs() }
                    File(diagnosticDir, "historical-$status-$variant.png").outputStream().use { diagnostic.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    diagnostic.recycle()
                    assertTrue("$status/$variant status missing: ${all.map { it.text ?: it.contentDescription }}", all.any { it.text?.contains(L10n.source(title)) == true })
                    var row = all.firstOrNull { it.text?.contains("历史状态测试") == true }
                    while (row != null && !row.isClickable) row = row.parent
                    assertNotNull(row)
                    assertTrue(row!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    inst.waitForIdleSync()
                    assertEquals(1, clicks)
                    val bitmap = inst.uiAutomation.takeScreenshot()
                    val dir = File(inst.targetContext.getExternalFilesDir(null), "contract-review").apply { mkdirs() }
                    File(dir, "historical-$status-$variant.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                }
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
