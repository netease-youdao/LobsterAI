package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteSessionDeletionLoadingTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    @Test fun sharedLoadingIsModalWithoutActionsInBothThemesAndLargeText() {
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            SystemClock.sleep(1000)
            for ((dark, scale) in listOf(false to 1f, true to 1f, true to 2f)) {
                inst.runOnMainSync {
                    activity.setContent {
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        val density = Density(LocalDensity.current.density, scale)
                        CompositionLocalProvider(LocalConfiguration provides configuration, LocalDensity provides density) {
                            LobsterTheme {
                                Text("会话详情")
                                RemoteSessionDeletionLoadingDialog("任务正在删除")
                            }
                        }
                    }
                }
                val deadline = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < deadline && nodes(inst.uiAutomation.rootInActiveWindow).none { it.text?.toString() == "任务正在删除" }) {
                    SystemClock.sleep(100)
                }
                assertTrue(nodes(inst.uiAutomation.rootInActiveWindow).joinToString { "${it.text}/${it.contentDescription}" },
                    nodes(inst.uiAutomation.rootInActiveWindow).any { it.text?.toString() == "任务正在删除" })
                assertFalse(nodes(inst.uiAutomation.rootInActiveWindow).any { it.text?.toString() in listOf("撤回申请", "确认删除") })
                inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
                SystemClock.sleep(200)
                assertTrue("Back must not dismiss in-flight deletion", nodes(inst.uiAutomation.rootInActiveWindow).any { it.text?.toString() == "任务正在删除" })
                val output = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")
                    ?.let { File(it) } ?: checkNotNull(inst.targetContext.getExternalFilesDir(null))
                output.mkdirs()
                val file = File(output, "deletion-loading-$dark-$scale.png")
                inst.uiAutomation.takeScreenshot()?.let { bitmap ->
                    file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                }
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> {
        if (node == null) return emptyList()
        return listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    }
}
