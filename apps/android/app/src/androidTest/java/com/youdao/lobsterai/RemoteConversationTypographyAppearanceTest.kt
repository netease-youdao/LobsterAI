package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import android.text.Spanned
import android.text.TextPaint
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.LocalDensity
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteConversationTypographyAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun views(view: View): List<View> = listOf(view) + if (view is ViewGroup)
        (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
    private fun await(label: String, check: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 6000
        while (SystemClock.uptimeMillis() < end) {
            var result = false
            inst.runOnMainSync { result = check() }
            if (result) return
            SystemClock.sleep(50)
        }
        inst.runOnMainSync { assertTrue("Timed out waiting for $label", check()) }
    }
    private fun find(node: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.text?.toString()?.contains(text) == true) return node
        for (i in 0 until node.childCount) find(node.getChild(i), text)?.let { return it }
        return null
    }
    private fun disclosure(): AccessibilityNodeInfo {
        val end = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < end) {
            inst.uiAutomation.clearCache()
            var node = find(inst.uiAutomation.rootInActiveWindow, "数据口径说明")
            if (node != null) {
                while (node?.isClickable == false) node = node.parent
                if (node != null) return node
            }
            SystemClock.sleep(100)
        }
        error("Disclosure accessibility node did not settle")
    }
    @Test fun bodyEmphasisTableAndDisclosureMatchIosHierarchy() {
        val activity = foregroundUiTestActivity()
        val appearance = AppAppearanceStore(activity.getSharedPreferences("conversation-style-test", Context.MODE_PRIVATE))
        val source = mutableStateOf("")
        val fixture = """
            结论：月平均工资为 **12,116 元**，普通正文保持常规字重。

            ### **2025 年北京平均工资**

            | 统计标准 | 年平均工资 | 月均 |
            | --- | --- | --- |
            | 全口径城镇单位就业人员 | 145,391 元 | 12,116 元 |

            <details><summary>数据口径说明</summary>

            税前工资，包含奖金。

            </details>
        """.trimIndent()
        try {
            // Include a narrow content region and scaled text, using the real native renderer.
            for (dark in listOf(false, true)) {
                val expectedInk = if (dark) 0xFFEEF0F6.toInt() else 0xFF151821.toInt()
                var expectedTextSize = 0f
                var expectedProcessSize = 0f
                var appliedTheme = false
                inst.runOnMainSync {
                    appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                    appearance.saveFont(false, if (dark) 4 else 1)
                    source.value = fixture
                    activity.setContent { LobsterTheme(appearance) { Surface {
                        val fontPixels = with(LocalDensity.current) { 16.sp.toPx() }
                        val processPixels = with(LocalDensity.current) { 14.sp.toPx() }
                        val activeDark = isLobsterInDarkTheme()
                        androidx.compose.runtime.SideEffect {
                            expectedTextSize = fontPixels
                            expectedProcessSize = processPixels
                            appliedTheme = activeDark == dark
                        }
                        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)
                            .verticalScroll(rememberScrollState()).padding(16.dp)) {
                            RemoteMarkdownText(source.value, Modifier.widthIn(max = 343.dp))
                            RemoteMarkdownText("过程记录：**读取文件**", tone = RemoteMarkdownTone.Process)
                        }
                    } } }
                }
                await("rendered Markdown paragraph and table") {
                    appliedTheme && views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().isNotEmpty() &&
                        views(activity.window.decorView).filterIsInstance<RemoteStreamingTextView>()
                            .any { it.text.contains("结论") }
                }
                inst.runOnMainSync {
                    val text = views(activity.window.decorView).filterIsInstance<RemoteStreamingTextView>()
                        .first { it.text.contains("结论") }
                    if (Build.VERSION.SDK_INT >= 28) assertEquals(400, text.typeface.weight)
                    assertEquals(expectedInk, text.currentTextColor)
                    assertEquals(expectedTextSize, text.textSize, 1f)
                    assertEquals(text.textSize * 1.62f, text.paint.fontSpacing + text.lineSpacingExtra, 1f)
                    val rich = text.text as Spanned
                    val span = rich.getSpans(0, rich.length, RemoteMarkdownEmphasisSpan::class.java).first()
                    val paint = TextPaint(text.paint)
                    span.updateDrawState(paint)
                    if (Build.VERSION.SDK_INT >= 28) assertEquals(600, paint.typeface.weight)
                    assertFalse(paint.isFakeBoldText)
                    val process = views(activity.window.decorView).filterIsInstance<RemoteStreamingTextView>()
                        .first { it.text.contains("过程记录") }
                    assertEquals(if (dark) 0xFF9AA1B4.toInt() else 0xFF5C6170.toInt(), process.currentTextColor)
                    assertEquals(expectedProcessSize, process.textSize, 1f)
                    assertEquals(process.textSize * 1.56f, process.paint.fontSpacing + process.lineSpacingExtra, 1f)
                    val processRich = process.text as Spanned
                    val processPaint = TextPaint(process.paint)
                    processRich.getSpans(0, processRich.length, RemoteMarkdownEmphasisSpan::class.java).single().updateDrawState(processPaint)
                    if (Build.VERSION.SDK_INT >= 28) assertEquals(500, processPaint.typeface.weight)
                    val grid = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().first().getChildAt(0) as TableLayout
                    val header = (grid.getChildAt(0) as TableRow).getChildAt(1) as TextView
                    assertEquals(expectedTextSize * 0.875f, header.textSize, 1f)
                    assertEquals(1, header.lineCount)
                    val amount = (grid.getChildAt(1) as TableRow).getChildAt(1) as TextView
                    assertEquals(amount.layout.getLineForOffset(0), amount.layout.getLineForOffset(6))
                    val monthly = (grid.getChildAt(1) as TableRow).getChildAt(2) as TextView
                    assertEquals(1, monthly.lineCount)
                }
                inst.waitForIdleSync()
                var disclosure = disclosure()
                val collapsed = inst.uiAutomation.takeScreenshot()
                java.io.File(activity.cacheDir, if (dark) "conversation-collapsed-dark-large.png" else "conversation-collapsed-light.png")
                    .outputStream().use { collapsed.compress(Bitmap.CompressFormat.PNG, 100, it) }
                collapsed.recycle()
                val bounds = android.graphics.Rect().also { disclosure!!.getBoundsInScreen(it) }
                assertTrue(bounds.height() >= (44 * activity.resources.displayMetrics.density).toInt() - 1)
                assertTrue(disclosure!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                await("expanded disclosure body") { views(activity.window.decorView).filterIsInstance<RemoteStreamingTextView>().any { it.text.contains("税前工资") } }
                inst.runOnMainSync { source.value = fixture.replace("包含奖金", "包含奖金和津贴") }
                await("updated disclosure body") { views(activity.window.decorView).filterIsInstance<RemoteStreamingTextView>().any { it.text.contains("奖金和津贴") } }
                val image = inst.uiAutomation.takeScreenshot()
                java.io.File(activity.cacheDir, if (dark) "conversation-style-dark-large.png" else "conversation-style-light.png")
                    .outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
                image.recycle()
                // Collapse again before switching appearance; state persistence is intentional.
                disclosure = disclosure()
                disclosure!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                inst.waitForIdleSync()
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
