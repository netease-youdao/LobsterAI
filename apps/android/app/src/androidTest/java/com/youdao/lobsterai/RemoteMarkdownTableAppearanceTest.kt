package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.text.Selection
import android.text.Spannable
import android.view.View
import android.view.ViewGroup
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
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteMarkdownTableAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun views(view: View): List<View> = listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
    private fun await(check: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < end) {
            var result = false
            inst.runOnMainSync { result = check() }
            if (result) return
            SystemClock.sleep(50)
        }
        inst.runOnMainSync { assertTrue("Table did not settle", check()) }
    }
    @Test fun fileLinkUpdatesWhenOnlyItsReadabilityChanges() {
        val activity = foregroundUiTestActivity()
        val name = "report.pdf"
        val readable = mutableStateOf(emptySet<String>())
        try {
            inst.runOnMainSync {
                activity.setContent {
                    androidx.compose.runtime.CompositionLocalProvider(
                        LocalConversationFileNames provides listOf(name),
                        LocalRemoteReadableFileNames provides readable.value,
                    ) {
                        RemoteMarkdownText("| File | Version |\n| --- | --- |\n| [Report](file:///tmp/report.pdf) | 1 |")
                    }
                }
            }
            fun chip(): ArtifactLinkChip? {
                val table = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return null
                val label = views(table).filterIsInstance<TextView>().firstOrNull { it.text.toString() == "Report" } ?: return null
                val text = label.text as? android.text.Spanned ?: return null
                return text.getSpans(0, text.length, ArtifactLinkChip::class.java).singleOrNull()
            }
            await { chip()?.ready == false }
            inst.runOnMainSync { readable.value = setOf(name) }
            await { chip()?.ready == true }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun threeColumnSalaryTableScrollsFromSelectableCellsInsideConversationList() {
        val activity = foregroundUiTestActivity()
        val prefs = activity.getSharedPreferences("table-scroll-test", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val source = """
            | 统计标准 | 年平均工资 | 月均 |
            | --- | --- | --- |
            | 全口径城镇单位就业人员 | 145,391 元 | 12,116 元 |
            | 城镇非私营单位就业人员 | 232,740 元 | 约 19,395 元 |
        """.trimIndent()
        try {
            inst.runOnMainSync {
                appearance.selectTheme(AppThemePreference.LIGHT)
                appearance.saveFont(false, 1)
                activity.setContent { LobsterTheme(appearance) { Surface {
                    androidx.compose.foundation.lazy.LazyColumn(Modifier.fillMaxSize()
                        .windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 16.dp)) {
                        item { androidx.compose.material3.Text("表格前的正文") }
                        // Constrain the viewport so these three columns overflow at the current 14sp table size.
                        item { RemoteMarkdownText(source, Modifier.widthIn(max = 270.dp)) }
                        items(25) { androidx.compose.material3.Text("表格后的正文 $it", Modifier.padding(vertical = 8.dp)) }
                    }
                } } }
            }
            lateinit var native: NativeMarkdownTable
            await {
                native = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return@await false
                native.height > 0 && native.getChildAt(0).width > native.width
            }
            val rect = android.graphics.Rect()
            var rowY = 0f
            inst.runOnMainSync {
                val grid = native.getChildAt(0) as TableLayout
                val cell = (grid.getChildAt(1) as TableRow).getChildAt(0) as TextView
                assertTrue(cell.isTextSelectable)
                assertTrue(native.getGlobalVisibleRect(rect))
                val location = IntArray(2).also(cell::getLocationOnScreen)
                rowY = location[1] + cell.height / 2f
                assertTrue(rowY > rect.top && rowY < rect.bottom)
                assertEquals(0, native.scrollX)
            }
            // Actual touch input over selectable text, with a Compose LazyColumn parent.
            // Calling scrollTo() would miss interception/selection regressions.
            fun drag(left: Boolean) {
                val down = SystemClock.uptimeMillis()
                for (step in 0..12) {
                    val action = when (step) {
                        0 -> android.view.MotionEvent.ACTION_DOWN
                        12 -> android.view.MotionEvent.ACTION_UP
                        else -> android.view.MotionEvent.ACTION_MOVE
                    }
                    val fraction = if (left) 0.9f - 0.8f * step / 12 else 0.1f + 0.8f * step / 12
                    val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                        rect.left + rect.width() * fraction, rowY, 0)
                    inst.uiAutomation.injectInputEvent(event, true)
                    event.recycle()
                    SystemClock.sleep(20)
                }
            }
            // Wait until the system launch transition is gone before injecting touches.
            inst.waitForIdleSync()
            SystemClock.sleep(400)
            drag(true)
            await { native.scrollX > 0 }
            drag(false)
            await { native.scrollX == 0 }
        } finally { inst.runOnMainSync { activity.finish(); prefs.edit().clear().commit() } }
    }

    @Test fun weatherTableMatchesIosStylesAndKeepsRealSelectableCells() {
        val activity = foregroundUiTestActivity()
        val prefs = activity.getSharedPreferences("table-appearance-test", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val title = mutableStateOf("天津 vs 北京：过去一周天气对比")
        val markdown = mutableStateOf("")
        val streaming = mutableStateOf(false)
        val table = "| 日期 | 北京 最高/最低 | 北京 天气 | 天津 最高/最低 | 天津 天气 |\n" +
            "| --- | --- | --- | --- | --- |\n" + (22..28).joinToString("\n") { day ->
                "| 10/$day | **15.6** / 4.0°C | 阴 | 16.0 / 5.8°C | 晴间多云 |"
            }
        try {
            for (dark in listOf(false, true)) {
                inst.runOnMainSync {
                    appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                    appearance.saveFont(false, if (dark) 4 else 1)
                    markdown.value = table
                    activity.setContent { LobsterTheme(appearance) { Surface { Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).verticalScroll(rememberScrollState()).padding(16.dp)) {
                        androidx.compose.material3.Text(title.value)
                        RemoteMarkdownText(markdown.value, isStreaming = streaming.value)
                        androidx.compose.material3.Text("表格后的完整正文")
                    } } } }
                }
                lateinit var native: NativeMarkdownTable
                await {
                    native = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return@await false
                    native.height > 0
                }
                val grid = native.getChildAt(0) as TableLayout
                inst.runOnMainSync {
                    assertEquals(8, grid.childCount)
                    val header = grid.getChildAt(0) as TableRow
                    assertEquals("日期", (header.getChildAt(0) as TextView).text.toString())
                    assertTrue(header.getChildAt(0).width < header.getChildAt(1).width)
                    val body = grid.getChildAt(1) as TableRow
                    val date = body.getChildAt(0) as TextView
                    assertEquals("10/22", date.text.toString())
                    assertTrue(date.isTextSelectable)
                    Selection.setSelection(date.text as Spannable, 0, 2)
                    title.value = "标题更新，保留表格选择"
                }
                SystemClock.sleep(250)
                inst.runOnMainSync {
                    val date = (grid.getChildAt(1) as TableRow).getChildAt(0) as TextView
                    assertEquals(0, date.selectionStart)
                    assertEquals(2, date.selectionEnd)
                    Selection.removeSelection(date.text as Spannable)
                }
                inst.runOnMainSync { title.value = "天津 vs 北京：过去一周天气对比" }
                SystemClock.sleep(100)
                val image = inst.uiAutomation.takeScreenshot()
                java.io.File(activity.cacheDir, if (dark) "markdown-table-dark-large.png" else "markdown-table-light.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
                image.recycle()
            }
            inst.runOnMainSync { markdown.value = "| A | B |\n| --- | --- |\n| [说明][weather] | **重点** `code` \$x^2\$ |\n\n[weather]: https://example.com/weather" }
            await {
                val native = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return@await false
                val grid = native.getChildAt(0) as TableLayout
                grid.childCount == 2 && ((grid.getChildAt(1) as TableRow).getChildAt(0) as TextView).text.toString().contains("说明")
            }
            inst.runOnMainSync {
                val grid = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().first().getChildAt(0) as TableLayout
                val row = grid.getChildAt(1) as TableRow
                val link = (row.getChildAt(0) as TextView).text as android.text.Spanned
                assertEquals("https://example.com/weather", link.getSpans(0, link.length, android.text.style.URLSpan::class.java).single().url)
                val rich = (row.getChildAt(1) as TextView).text as android.text.Spanned
                assertTrue(rich.getSpans(0, rich.length, android.text.style.ReplacementSpan::class.java).isNotEmpty())
            }
            inst.runOnMainSync {
                streaming.value = true
                for (index in 0..30) markdown.value = "| A | B |\n| --- | --- |\n| 行$index | 完整内容 |"
            }
            await {
                views(activity.window.decorView).filterIsInstance<TextView>().any { it.text.toString() == "行30" }
            }
            inst.runOnMainSync {
                markdown.value = "| A | B |\n| --- | --- |\n| 最终行 | 完整内容 |"
                streaming.value = false
            }
            await { views(activity.window.decorView).filterIsInstance<TextView>().any { it.text.toString() == "最终行" } }
            inst.runOnMainSync { markdown.value = (0..25).joinToString("|", prefix = "|", postfix = "|\n") { "列$it" } +
                (0..25).joinToString("|", prefix = "|", postfix = "|\n") { "---" } +
                (0..25).joinToString("|", prefix = "|", postfix = "|") { "内容$it" } }
            await {
                val native = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return@await false
                native.getChildAt(0).width > native.width
            }
            lateinit var wide: NativeMarkdownTable
            val rect = android.graphics.Rect()
            inst.runOnMainSync {
                wide = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().first()
                wide.scrollTo(0, 0)
                assertTrue(wide.getGlobalVisibleRect(rect))
            }
            val down = SystemClock.uptimeMillis()
            for (step in 0..12) {
                val action = when (step) {
                    0 -> android.view.MotionEvent.ACTION_DOWN
                    12 -> android.view.MotionEvent.ACTION_UP
                    else -> android.view.MotionEvent.ACTION_MOVE
                }
                val x = rect.right - rect.width() * (0.1f + 0.8f * step / 12f)
                val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, rect.exactCenterY(), 0)
                inst.uiAutomation.injectInputEvent(event, true)
                event.recycle()
                SystemClock.sleep(15)
            }
            await { wide.scrollX > 0 }
        } finally { inst.runOnMainSync { activity.finish(); prefs.edit().clear().commit() } }
    }
}
