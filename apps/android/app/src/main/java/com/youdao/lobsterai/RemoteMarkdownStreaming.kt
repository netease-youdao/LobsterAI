package com.youdao.lobsterai

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Path
import android.graphics.Region
import android.icu.text.BreakIterator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ClickableSpan
import android.text.style.ReplacementSpan
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.widget.TextView
import io.noties.markwon.Markwon
import io.noties.markwon.core.spans.CodeBlockSpan
import io.noties.markwon.core.spans.CodeSpan
import io.noties.markwon.ext.tables.TableSpan
import java.util.Locale
import kotlin.math.max
import kotlin.math.min

/** Boundaries belong to parsed text, never to the Markdown source. */
internal object RemoteMarkdownReveal {
    fun ends(text: Spanned): IntArray {
        val ranges = text.getSpans(0, text.length, Any::class.java).filter {
            it is ReplacementSpan || it is ClickableSpan || it is CodeSpan ||
                it is CodeBlockSpan || it is TableSpan
        }.map { text.getSpanStart(it) to text.getSpanEnd(it) }
            .filter { it.first >= 0 && it.second > it.first }.sortedBy { it.first }
        val merged = mutableListOf<Pair<Int, Int>>()
        ranges.forEach { range ->
            val last = merged.lastOrNull()
            if (last != null && range.first < last.second) {
                merged[merged.lastIndex] = last.first to max(last.second, range.second)
            } else merged += range
        }
        val source = text.toString()
        val iterator = BreakIterator.getCharacterInstance(Locale.ROOT).apply { setText(source) }
        val result = mutableListOf(0)
        var rangeIndex = 0
        var boundary = iterator.next()
        while (boundary != BreakIterator.DONE) {
            while (rangeIndex < merged.size && merged[rangeIndex].second <= boundary) rangeIndex++
            val insideSpan = merged.getOrNull(rangeIndex)?.let { boundary > it.first && boundary < it.second } == true
            // Older Android ICU versions may split newer emoji sequences. Be conservative.
            val before = source.codePointBefore(boundary)
            val after = if (boundary < source.length) source.codePointAt(boundary) else -1
            val joinsEmoji = after == 0x200D || before == 0x200D || after in 0x1F3FB..0x1F3FF ||
                after in 0xFE00..0xFE0F || after in 0xE0020..0xE007F
            val joinsMark = after >= 0 && Character.getType(after) in setOf(
                Character.NON_SPACING_MARK.toInt(), Character.COMBINING_SPACING_MARK.toInt(),
                Character.ENCLOSING_MARK.toInt())
            if (!insideSpan && (boundary == source.length || (!joinsEmoji && !joinsMark))) result += boundary
            boundary = iterator.next()
        }
        return result.toIntArray()
    }
}

internal class RemoteStreamingTextView(context: Context) : TextView(context) {
    internal var conversationLinkHandler: ((String) -> Boolean)? = null
    internal val streaming = RemoteMarkdownStream(this)
    internal var appliedStyleKey: Any? = null

    // Keep native selection and scrolling. Activate a span only for a tap within its text.
    private val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        private var pressedLink: ClickableSpan? = null
        override fun onDown(e: MotionEvent): Boolean {
            pressedLink = if (hasSelection()) null else linkAt(e)
            return true
        }
        override fun onSingleTapUp(e: MotionEvent): Boolean {
            val link = pressedLink ?: return false
            if (hasSelection() || linkAt(e) !== link) return false
            link.onClick(this@RemoteStreamingTextView)
            return true
        }
    })

    private fun linkAt(event: MotionEvent): ClickableSpan? {
        val content = text as? Spanned ?: return null
        val layout = layout ?: return null
        val x = event.x - totalPaddingLeft + scrollX
        val y = event.y - totalPaddingTop + scrollY
        if (y < 0 || y >= layout.height) return null
        val line = layout.getLineForVertical(y.toInt())
        if (x < layout.getLineLeft(line) || x >= layout.getLineRight(line)) return null
        val offset = layout.getOffsetForHorizontal(line, x)
        // The nearest cursor can touch both the last linked glyph and the next plain glyph.
        return content.getSpans(offset, offset, ClickableSpan::class.java).firstOrNull { span ->
            val start = content.getSpanStart(span)
            val end = content.getSpanEnd(span)
            if (offset in (start + 1) until end) return@firstOrNull true
            val path = Path()
            layout.getSelectionPath(start, end, path)
            val hit = Region()
            hit.setPath(path, Region(0, 0, layout.width, layout.height))
            hit.contains(x.toInt(), y.toInt())
        }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        taps.onTouchEvent(event)
        return super.onTouchEvent(event)
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); streaming.attach() }
    override fun onDetachedFromWindow() { streaming.detach(); super.onDetachedFromWindow() }
    override fun onSelectionChanged(start: Int, end: Int) {
        super.onSelectionChanged(start, end)
        // TextView's constructor can invoke this before the controller is initialized.
        @Suppress("UNNECESSARY_SAFE_CALL")
        streaming?.selectionChanged()
    }
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        @Suppress("UNNECESSARY_SAFE_CALL")
        if (visibility != View.VISIBLE) streaming?.finish()
    }
}

/** Main-thread presentation state; persistence, message revisions and copy-all use the original source. */
internal class RemoteMarkdownStream(private val view: TextView) {
    private data class Request(val source: String, val style: Any, val renderer: Markwon,
                               val streaming: Boolean, val allowAnimation: Boolean)
    private val handler = Handler(Looper.getMainLooper())
    private var pending: Request? = null
    private var applied: Request? = null
    private var requested: Request? = null
    private var observedLive = false
    private var active = true
    private var disposed = false
    private var resumeWithoutAnimation = false
    private var renderScheduled = false
    private var full: Spanned = SpannableStringBuilder()
    private var ends = intArrayOf(0)
    private var progress = 0.0
    private var displayedEnd = 0
    private var rate = 45.0
    private var lastTick = 0L
    private var publishing = false
    private var publishedFull: Spanned? = null

    fun submit(source: String, style: Any, renderer: Markwon, streaming: Boolean, allowAnimation: Boolean = true,
               showInitialSnapshot: Boolean = false) {
        if (disposed) return
        val request = Request(source, style, renderer, streaming, allowAnimation)
        if (requested == request) return
        // A newly composed cloud row receives the entire accumulated reply, including
        // deltas received offscreen. Reveal only revisions following that snapshot.
        val initialSnapshot = requested == null && streaming && showInitialSnapshot
        if (initialSnapshot) resumeWithoutAnimation = true
        requested = request
        pending = request
        observedLive = observedLive || streaming
        if ((initialSnapshot || !streaming && !observedLive && applied?.streaming != true && progress >= ends.lastIndex) &&
            active && !view.hasSelection()) {
            handler.removeCallbacks(render); renderScheduled = false
            applyPending()
        } else scheduleRender()
    }

    private fun scheduleRender() {
        if (!active || renderScheduled || pending == null || view.hasSelection()) return
        renderScheduled = true
        handler.postDelayed(render, 80)
    }
    private val render = Runnable { renderScheduled = false; applyPending() }

    private fun applyPending() {
        if (!active || view.hasSelection()) return
        val next = pending ?: return
        pending = null
        handler.removeCallbacks(tick)
        val previous = applied
        val animate = !resumeWithoutAnimation && animationsEnabled(next) &&
            (next.streaming || observedLive || previous?.streaming == true) &&
            (previous == null || next.source.startsWith(previous.source))
        resumeWithoutAnimation = false
        observedLive = false
        applied = next
        try {
            val markdown = RemoteMarkdown.normalize(next.source)
            val document = RemoteMarkdownQuotedStrong.parse(markdown, next.renderer::parse)
            full = next.renderer.render(document).ifEmpty { android.text.SpannedString(markdown) }
            // History and reduced-motion content need no per-character scan.
            ends = if (animate) RemoteMarkdownReveal.ends(full) else intArrayOf(0, full.length)
            progress = if (animate) {
                // An already visible code/table span can grow across the old offset.
                // Round forward to its new end instead of hiding the whole block again.
                ends.indexOfFirst { it >= displayedEnd.coerceAtMost(full.length) }.coerceAtLeast(0).toDouble()
            } else ends.lastIndex.toDouble()
            rate = max(45.0, (ends.lastIndex - progress) / if (next.streaming) 0.8 else 0.3)
            lastTick = SystemClock.uptimeMillis()
            publish(ends[progress.toInt()])
            if (progress < ends.lastIndex) handler.postDelayed(tick, 32)
        } catch (_: RuntimeException) {
            showFallback(next.source)
        }
    }

    private val tick = object : Runnable {
        override fun run() {
            if (!active || view.hasSelection()) return
            val request = applied ?: return
            if (!animationsEnabled(request)) { finish(); return }
            val now = SystemClock.uptimeMillis()
            progress = min(ends.lastIndex.toDouble(), progress + (now - lastTick).coerceIn(1, 100) * rate / 1000)
            lastTick = now
            publish(ends[progress.toInt()])
            if (progress < ends.lastIndex) handler.postDelayed(this, 32)
        }
    }

    private fun publish(end: Int) {
        val renderer = applied?.renderer ?: return
        if (publishing || (publishedFull === full && displayedEnd == end)) return
        publishing = true
        try {
            // subSequence preserves parsed spans; atomic span ranges are never cut.
            renderer.setParsedMarkdown(view, SpannableStringBuilder(full, 0, end))
            displayedEnd = end
            publishedFull = full
        } catch (_: RuntimeException) {
            // Plugins also run for later animation frames, outside applyPending's
            // parser guard. Never let a failed frame crash or leave a partial reply.
            showFallback(applied?.source.orEmpty())
        } finally { publishing = false }
    }

    private fun showFallback(source: String) {
        handler.removeCallbacks(tick)
        full = SpannableStringBuilder(source)
        ends = intArrayOf(0, full.length)
        progress = ends.lastIndex.toDouble()
        displayedEnd = full.length
        publishedFull = null
        publishing = true
        try {
            view.text = full
        } finally { publishing = false }
    }

    fun selectionChanged() {
        if (publishing || !active || view.hasSelection()) return
        if (pending != null) scheduleRender()
        else if (progress < ends.lastIndex) {
            lastTick = SystemClock.uptimeMillis()
            handler.removeCallbacks(tick)
            handler.postDelayed(tick, 32)
        }
    }
    fun finish() {
        if (!active) return
        handler.removeCallbacks(tick)
        if (!view.hasSelection() && progress < ends.lastIndex) {
            progress = ends.lastIndex.toDouble()
            publish(full.length)
        }
    }
    fun detach() {
        active = false
        handler.removeCallbacks(render); handler.removeCallbacks(tick)
        renderScheduled = false
    }
    fun attach() {
        if (disposed || active) return
        active = true
        resumeWithoutAnimation = true
        pending = pending ?: applied
        scheduleRender()
    }
    fun dispose() {
        disposed = true
        detach()
        pending = null; requested = null; applied = null
        full = SpannableStringBuilder(); publishedFull = null
        ends = intArrayOf(0); progress = 0.0; displayedEnd = 0
    }

    private fun animationsEnabled(request: Request): Boolean {
        val accessibility = view.context.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
        val systemEnabled = if (Build.VERSION.SDK_INT >= 26) ValueAnimator.areAnimatorsEnabled()
            else Settings.Global.getFloat(view.context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f
        return request.allowAnimation && systemEnabled && accessibility?.isTouchExplorationEnabled != true &&
            view.windowVisibility == View.VISIBLE
    }
}
