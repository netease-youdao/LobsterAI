package com.youdao.lobsterai

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.ReplacementSpan
import kotlin.math.ceil

/** An atomic inline run; keep the original text and Markwon click target for selection and accessibility. */
internal class ArtifactLinkChip(private val dark: Boolean, private val target: ConversationLink, private val maxWidth: Int,
    val ready: Boolean = target is ConversationLink.File) : ReplacementSpan() {

    private fun labelPaint(paint: Paint) = TextPaint(paint).apply {
        textSize = paint.textSize * .88f
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        color = if (dark) 0xffe1e5ee.toInt() else if (ready) 0xff1e2235.toInt() else 0xff4b5060.toInt()
    }

    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
        if (fm != null) paint.getFontMetricsInt(fm)
        val label = labelPaint(paint)
        return ceil(label.measureText(text, start, end) + paint.textSize * 2.12f).toInt().coerceAtMost(maxWidth)
    }

    override fun draw(canvas: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
        val em = paint.textSize
        val width = getSize(paint, text, start, end, null)
        val cy = y + (paint.ascent() + paint.descent()) / 2
        val brush = Paint(Paint.ANTI_ALIAS_FLAG)
        brush.color = if (dark) 0xff1e2236.toInt() else if (ready) 0xfff2f4fb.toInt() else 0xfff3f4f8.toInt()
        val r = em * .36f
        val left = x + em * .06f
        val right = x + width - em * .06f
        canvas.drawRoundRect(left, cy - em * .67f, right, cy + em * .67f, r, r, brush)
        brush.style = Paint.Style.STROKE
        brush.strokeWidth = em * .055f
        brush.color = if (ready) 0x404a4dee else 0x240f172a
        canvas.drawRoundRect(left, cy - em * .67f, right, cy + em * .67f, r, r, brush)
        canvas.save()
        canvas.translate(left + em * .37f, cy - em * .40f)
        canvas.scale(em * .8f / 16, em * .8f / 16)
        brush.color = if (dark) 0xff818cf8.toInt() else if (ready) 0xff4a4dee.toInt() else 0xff646a7a.toInt()
        brush.strokeWidth = 1.4f
        brush.strokeJoin = Paint.Join.ROUND
        canvas.drawPath(if (target == ConversationLink.CopyAddress) computerIcon else fileIcon, brush)
        canvas.restore()
        val label = labelPaint(paint)
        val shown = TextUtils.ellipsize(text.subSequence(start, end).toString(), label,
            (width - em * 2.12f).coerceAtLeast(0f), TextUtils.TruncateAt.MIDDLE)
        canvas.drawText(shown.toString(), x + em * 1.57f, cy - (label.ascent() + label.descent()) / 2, label)
    }

    private companion object {
        val computerIcon = Path().apply {
            addRoundRect(1f, 2f, 15f, 12f, 1.5f, 1.5f, Path.Direction.CW)
            moveTo(8f, 12f); lineTo(8f, 15f)
            moveTo(5f, 15f); lineTo(11f, 15f)
        }
        val fileIcon = Path().apply {
            moveTo(3f, 1f); lineTo(9f, 1f); lineTo(13f, 5f); lineTo(13f, 15f); lineTo(3f, 15f); close()
            moveTo(9f, 1f); lineTo(9f, 5f); lineTo(13f, 5f)
        }
    }
}
