package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicIntegerArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfileSubpageAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun languageSelectionAndPermissionButtonsKeepTheirCallbacks() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val clicks = AtomicIntegerArray(6)
        try {
            listOf(false, true).forEachIndexed { iteration, dark ->
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                Surface(color = androidx.compose.material3.MaterialTheme.colorScheme.background) {
                                    Column(Modifier.width(320.dp).height(760.dp).padding(top = 48.dp)) {
                                        var selectedLanguage by remember(iteration) { mutableIntStateOf(1) }
                                        ProfileLanguageOptions(Modifier.height(230.dp), listOf("系统语言", "中文", "English"),
                                            selectedLanguage, "已选择") { index ->
                                            selectedLanguage = index
                                            clicks.incrementAndGet(index)
                                        }
                                        ProfilePermissionOptions(Modifier.weight(1f), "Android 系统权限说明",
                                            listOf("相册", "相机", "麦克风"), "去设置") {
                                            clicks.incrementAndGet(3)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync()
                fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                        var target: AccessibilityNodeInfo = node
                        while (!target.isClickable) target = target.parent ?: return null
                        return target
                    }
                    for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
                    return null
                }
                listOf("系统语言", "中文", "English", "相册", "相机", "麦克风").forEach { label ->
                    val deadline = SystemClock.uptimeMillis() + 3000
                    var node: AccessibilityNodeInfo? = null
                    while (node == null && SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        node = find(automation.rootInActiveWindow, label)
                        if (node == null) SystemClock.sleep(50)
                    }
                    assertTrue("Missing profile action: $label", node != null)
                    assertTrue(node!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    instrumentation.waitForIdleSync()
                }
                instrumentation.waitForIdleSync()
                repeat(3) { assertEquals(iteration + 1, clicks.get(it)) }
                assertEquals((iteration + 1) * 3, clicks.get(3))
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
