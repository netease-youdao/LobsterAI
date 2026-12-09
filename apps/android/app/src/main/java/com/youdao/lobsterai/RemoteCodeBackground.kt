package com.youdao.lobsterai

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.text.Layout
import android.text.Spanned
import android.text.TextPaint
import android.text.style.LineBackgroundSpan
import android.widget.TextView
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.MarkwonSpansFactory
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.core.spans.CodeBlockSpan
import io.noties.markwon.core.spans.CodeSpan
import org.commonmark.node.Code
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.IndentedCodeBlock
import java.lang.ref.WeakReference

internal object RemoteCodeBackground {
    const val LIGHT = 0xffeceef3.toInt()
    const val DARK = 0xff2c2e34.toInt()
    const val BLOCK_RADIUS_DP = 10f
    const val INLINE_RADIUS_DP = 5f
}

/** Keep Markwon's metric spans so wrapping, selection and atomic streaming survive. */
internal class RemoteCodeBackgroundPlugin(private val density: Float, private val dark: Boolean) : AbstractMarkwonPlugin() {
    private val background = if (dark) RemoteCodeBackground.DARK else RemoteCodeBackground.LIGHT

    override fun configureTheme(builder: MarkwonTheme.Builder) {
        builder.codeBackgroundColor(background).codeBlockBackgroundColor(background)
    }

    override fun configureSpansFactory(builder: MarkwonSpansFactory.Builder) {
        builder.setFactory(Code::class.java) { config, _ ->
            RemoteInlineCodeSpan(config.theme(), background, RemoteCodeBackground.INLINE_RADIUS_DP * density)
        }
        for (type in listOf(FencedCodeBlock::class.java, IndentedCodeBlock::class.java)) {
            builder.setFactory(type) { config, _ ->
                RemoteCodeBlockSpan(config.theme(), background, RemoteCodeBackground.BLOCK_RADIUS_DP * density)
            }
        }
    }

    override fun beforeSetText(textView: TextView, markdown: Spanned) {
        markdown.getSpans(0, markdown.length, RemoteInlineCodeSpan::class.java).forEach { it.bind(textView) }
    }
}

internal class RemoteCodeBlockSpan(theme: MarkwonTheme, private val background: Int,
                                  private val radius: Float) : CodeBlockSpan(theme) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background }
    override fun drawLeadingMargin(canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int,
                                   baseline: Int, bottom: Int, text: CharSequence, start: Int,
                                   end: Int, first: Boolean, layout: Layout) {
        val spanned = text as? Spanned ?: return
        val from = spanned.getSpanStart(this)
        val to = spanned.getSpanEnd(this)
        if (from < 0 || to <= from) return
        val firstLine = layout.getLineForOffset(from)
        val lastLine = layout.getLineForOffset(to - 1)
        val left = if (dir > 0) x.toFloat() else 0f
        val right = if (dir > 0) layout.width.toFloat() else x.toFloat()
        // Each line paints only its slice of one rounded block. Internal lines
        // stay joined and later backgrounds cannot paint over earlier text.
        val saved = canvas.save()
        try {
            canvas.clipRect(left, top.toFloat(), right, bottom.toFloat())
            canvas.drawRoundRect(left, layout.getLineTop(firstLine).toFloat(), right,
                layout.getLineBottom(lastLine).toFloat(), radius, radius, fill)
        } finally { canvas.restoreToCount(saved) }
    }
}

internal class RemoteInlineCodeSpan(private val theme: MarkwonTheme, background: Int,
                                   private val radius: Float) : CodeSpan(theme), LineBackgroundSpan {
    private var view = WeakReference<TextView>(null)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background }
    private val path = Path()
    private val lineClip = Path()
    private val bounds = RectF()
    private val metricsPaint = TextPaint()
    fun bind(textView: TextView) { view = WeakReference(textView) }

    override fun updateDrawState(paint: TextPaint) {
        super.updateDrawState(paint)
        paint.bgColor = 0 // Draw below text using the layout, instead of square glyph backgrounds.
    }

    override fun drawBackground(canvas: Canvas, paint: Paint, left: Int, right: Int, top: Int,
                                baseline: Int, bottom: Int, text: CharSequence,
                                start: Int, end: Int, lineNumber: Int) {
        val layout = view.get()?.layout ?: return
        val spanned = text as? Spanned ?: return
        val from = maxOf(start, spanned.getSpanStart(this))
        val to = minOf(end, spanned.getSpanEnd(this))
        if (from < 0 || to <= from) return
        path.reset()
        // Selection geometry respects actual glyph widths, wrapping and bidi text.
        layout.getSelectionPath(from, to, path)
        // A selection ending at the next line start includes a zero-width
        // continuation on that line. Clip before taking bounds, otherwise its
        // x=0 can incorrectly color prose preceding this inline code.
        lineClip.reset()
        lineClip.addRect(layout.getLineLeft(lineNumber), top + 0.5f,
            layout.getLineRight(lineNumber), bottom - 0.5f, Path.Direction.CW)
        path.op(lineClip, Path.Op.INTERSECT)
        path.computeBounds(bounds, true)
        if (bounds.isEmpty) return
        metricsPaint.set(paint)
        theme.applyCodeTextStyle(metricsPaint)
        val metrics = metricsPaint.fontMetrics
        val padding = metricsPaint.textSize * 0.12f
        bounds.top = maxOf(top.toFloat(), baseline + metrics.ascent - padding)
        bounds.bottom = minOf(bottom.toFloat(), baseline + metrics.descent + padding)
        canvas.drawRoundRect(bounds, radius, radius, fill)
    }
}
