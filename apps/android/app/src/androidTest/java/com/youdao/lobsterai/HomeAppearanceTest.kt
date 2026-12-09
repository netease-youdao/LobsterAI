package com.youdao.lobsterai

import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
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
class HomeAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun narrowHomeOptionsAndComposerKeepTheirCallbacks() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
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
                                Surface {
                                    Column(Modifier.width(320.dp).height(520.dp).padding(top = 48.dp)) {
                                        HomeWorkspaceLayout(Modifier.weight(1f), true, "今天有什么工作要处理?") {
                                            repeat(4) { index ->
                                                HomeOptionButton("推荐选项${index + 1}", LobsterIconName.Briefcase,
                                                    onClick = { clicks.incrementAndGet(index) })
                                            }
                                        }
                                        HomeOptionButton("测试 Agent", LobsterIconName.Cpu,
                                            emphasized = true, onClick = { clicks.incrementAndGet(4) })
                                        TaskComposerField(text = "", onTextChange = {}, placeholder = "输入任务或按住说话",
                                            onAttachment = { clicks.incrementAndGet(5) }, onVoice = {},
                                            onSend = {})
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
                listOf("推荐选项1", "推荐选项2", "推荐选项3", "推荐选项4", "测试 Agent", L10n.source("添加附件")).forEach { label ->
                    val deadline = SystemClock.uptimeMillis() + 3000
                    var node: AccessibilityNodeInfo? = null
                    while (node == null && SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        node = find(automation.rootInActiveWindow, label)
                        if (node == null) SystemClock.sleep(50)
                    }
                    assertTrue("Missing home action: $label", node != null)
                    assertTrue(node!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                }
                instrumentation.waitForIdleSync()
                repeat(6) { assertEquals(iteration + 1, clicks.get(it)) }
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
