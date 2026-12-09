package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Path
import android.graphics.RectF
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.View
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class RemoteCodeBackgroundTest {
    @Test fun roundedBackgroundPixelsMatchIOSInBothThemesAndAtLargeTextSizes() {
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.runOnMainSync {
            val context = inst.targetContext
            val density = context.resources.displayMetrics.density
            for (dark in listOf(false, true)) for (size in listOf(17f, 30f)) {
                val view = TextView(context)
                view.includeFontPadding = false
                view.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, size)
                view.setTextColor(if (dark) Color.WHITE else Color.BLACK)
                view.setBackgroundColor(if (dark) 0xff191919.toInt() else Color.WHITE)
                val renderer = remoteMarkdownRenderer(context, view.textSize, RemoteMarkdownTone.Primary, Color.BLUE, dark)
                val source = "行内 `stats` 和 `a very long inline code value that wraps across multiple lines`。\n\n```js\n// 中文注释\nconst value = 42;\nconsole.log(value);\n```\n\n    indented code\n    another line\n\n正文恢复。"
                renderer.setMarkdown(view, source)
                view.measure(View.MeasureSpec.makeMeasureSpec((343 * density).toInt(), View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
                view.layout(0, 0, view.measuredWidth, view.measuredHeight)
                val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
                view.draw(Canvas(bitmap))
                val expected = if (dark) RemoteCodeBackground.DARK else RemoteCodeBackground.LIGHT
                val text = view.text as Spanned
                val blocks = text.getSpans(0, text.length, RemoteCodeBlockSpan::class.java)
                assertEquals(2, blocks.size)
                for (block in blocks) {
                    val first = view.layout.getLineForOffset(text.getSpanStart(block))
                    val last = view.layout.getLineForOffset(text.getSpanEnd(block) - 1)
                    val top = view.layout.getLineTop(first)
                    val bottom = view.layout.getLineBottom(last)
                    assertEquals(expected, bitmap.getPixel(view.width / 2, top + 1))
                    assertNotEquals("Block must have a rounded top corner", expected, bitmap.getPixel(0, top))
                    assertNotEquals("Block must have a rounded bottom corner", expected, bitmap.getPixel(0, bottom - 1))
                    assertEquals("Internal lines must join", expected, bitmap.getPixel(1, (top + bottom) / 2))
                }
                // Neither wrapped inline spans nor their selection geometry may
                // paint the ordinary prose at the start of the first line.
                val proseLineMiddle = (view.layout.getLineTop(0) + view.layout.getLineBottom(0)) / 2
                assertNotEquals(expected, bitmap.getPixel(0, proseLineMiddle))
                val inline = text.getSpans(0, text.length, RemoteInlineCodeSpan::class.java).first()
                val from = text.getSpanStart(inline)
                val to = text.getSpanEnd(inline)
                val path = Path()
                val bounds = RectF()
                view.layout.getSelectionPath(from, to, path)
                path.computeBounds(bounds, true)
                val left = bounds.left.toInt().coerceAtLeast(0)
                val right = bounds.right.toInt().coerceAtMost(view.width - 1)
                var firstPaintedRow = -1
                for (y in bounds.top.toInt() until bounds.bottom.toInt().coerceAtMost(view.height)) {
                    if ((left..right).any { bitmap.getPixel(it, y) == expected }) {
                        firstPaintedRow = y; break
                    }
                }
                assertTrue("Inline code background missing", firstPaintedRow >= 0)
                assertNotEquals("Inline corner must be rounded", expected, bitmap.getPixel(left, firstPaintedRow))
                assertTrue(text.getSpans(0, text.length, ForegroundColorSpan::class.java).isNotEmpty())
                assertTrue(text.toString().contains("a very long inline code value that wraps across multiple lines"))
                File(context.filesDir, "code-background-${if (dark) "dark" else "light"}-${size.toInt()}.png")
                    .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                bitmap.recycle()
            }
        }
    }
}
