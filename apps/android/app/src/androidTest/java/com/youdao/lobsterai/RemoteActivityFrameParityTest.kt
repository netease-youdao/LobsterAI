package com.youdao.lobsterai

import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Fixed logical viewport and a color index for aligning native screen recordings. */
@RunWith(AndroidJUnit4::class)
class RemoteActivityFrameParityTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun playbackMatchesIosStateSequence() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val state = mutableIntStateOf(0)
        val labels = listOf("正在创建会话…", "已提交，等待电脑接收", "电脑已接收，正在同步进度", "正在核对任务状态")
        val previousLanguage = L10n.languageTag
        try {
            inst.runOnMainSync {
                L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                activity.setContent {
                    LobsterTheme {
                        val index = state.intValue
                        Box(Modifier.fillMaxSize().background(Color.White), contentAlignment = Alignment.Center) {
                            Column(Modifier.size(260.dp, 180.dp)) {
                                Spacer(Modifier.fillMaxWidth().height(4.dp).background(Color(255, index * 20, 255)))
                                Row(Modifier.height(40.dp), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    DrawerAccountAvatar(null)
                                    ExecutionLocationIndicator(index % 4 == 0,
                                        when (index % 4) { 2 -> true; 3 -> false; else -> null },
                                        14.dp, supportingIconColor())
                                }
                                when (index) {
                                    in 0..3 -> RemoteActiveProcessIndicator(labels[index])
                                    4 -> RemoteConversationStatusNotice("已中断", "")
                                    5 -> RemoteConversationStatusNotice("执行失败", "尚未获取错误详情，请在电脑查看。")
                                    else -> {
                                        val body = when (index) {
                                            6 -> ""
                                            7 -> "检查布局"
                                            else -> "持续分析页面与文字布局。".repeat(35)
                                        }
                                        if (body.isNotEmpty()) LiveThinkingPreview(body, Modifier.fillMaxWidth())
                                        RemoteActiveProcessIndicator("正在思考")
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for (index in 0..8) {
                inst.runOnMainSync { state.intValue = index }
                SystemClock.sleep(1250)
                val label = labels.getOrNull(index) ?: when (index) { 4 -> "已中断"; 5 -> "执行失败"; else -> "正在思考" }
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                fun hasLabel(node: android.view.accessibility.AccessibilityNodeInfo?): Boolean {
                    if (node == null || !node.refresh()) return false
                    return node.text?.toString() == label || node.contentDescription?.toString() == label ||
                        (0 until node.childCount).any { hasLabel(node.getChild(it)) }
                }
                val deadline = SystemClock.uptimeMillis() + 2500
                var found = hasLabel(inst.uiAutomation.rootInActiveWindow)
                while (!found && SystemClock.uptimeMillis() < deadline) {
                    SystemClock.sleep(50)
                    found = hasLabel(inst.uiAutomation.rootInActiveWindow)
                }
                assertTrue(label, found)
            }
        } finally {
            inst.runOnMainSync {
                L10n.configure(if (previousLanguage == AppLanguage.ENGLISH.languageTag) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE)
                activity.finish()
            }
        }
    }
}
