package com.youdao.lobsterai

import android.content.Context
import android.graphics.*
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import java.io.File
import kotlin.math.*

/** Region decoding keeps a 32,000-pixel image sharp without uploading a huge GPU texture. */
@Suppress("DEPRECATION")
internal class ConversationShareImageView(context: Context, file: File) : View(context) {
    private val decoder = BitmapRegionDecoder.newInstance(file.path, false)!!
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private var zoom = 1f
    private var offsetX = 0f; private var offsetY = 0f
    private var region: Bitmap? = null
    private var lastRect = Rect()
    private var lastSample = 0
    private val density = resources.displayMetrics.density
    private val side = 20f * density
    private val top = 4f * density
    private val bottom = 20f * density
    private val paperPath = Path()
    private val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(30, 0, 0, 0); style = Paint.Style.STROKE; strokeWidth = density
    }
    private val fit get() = (width - 2 * side).coerceAtLeast(1f) / decoder.width
    private val scale get() = fit * zoom
    private fun bound() {
        offsetX = offsetX.coerceIn(minOf(0f, width - 2 * side - decoder.width * scale), 0f)
        offsetY = offsetY.coerceIn(minOf(0f, height - top - bottom - decoder.height * scale), 0f)
    }
    private fun changeZoom(next: Float, x: Float, y: Float) {
        val old = zoom; zoom = next.coerceIn(1f,4f)
        offsetX = x - side - (x - side - offsetX) * zoom/old; offsetY = y - top - (y - top - offsetY) * zoom/old
        bound(); invalidate()
    }
    private val pinch = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean { changeZoom(zoom*detector.scaleFactor,detector.focusX,detector.focusY);return true }
    })
    private val gesture = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent) = true
        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
            if (!pinch.isInProgress) { offsetX -= distanceX; offsetY -= distanceY; bound(); invalidate() }; return true
        }
        override fun onDoubleTap(e: MotionEvent): Boolean { changeZoom(if (zoom>1.1f) 1f else 2.5f,e.x,e.y);return true }
        override fun onSingleTapUp(e: MotionEvent): Boolean { performClick();return true }
    })
    init {
        contentDescription = shareText("分享图片", "Shared image")
        isFocusable = true; isClickable = true
        setBackgroundColor(Color.TRANSPARENT)
    }
    override fun performClick(): Boolean { super.performClick();return true }
    override fun onTouchEvent(event: MotionEvent): Boolean {
        pinch.onTouchEvent(event); gesture.onTouchEvent(event); return true
    }
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) { bound() }
    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (decoder.isRecycled || width==0 || height==0) return
        val left = side + offsetX
        val upper = top + offsetY
        val paper = RectF(left, upper, left + decoder.width * scale, upper + decoder.height * scale)
        paperPath.reset()
        paperPath.addRoundRect(paper, 16f * density * zoom, 16f * density * zoom, Path.Direction.CW)
        canvas.save()
        canvas.clipRect(0, 0, width, height)
        canvas.clipPath(paperPath)
        canvas.drawColor(Color.WHITE)
        val rect = Rect(
            floor(-left / scale).toInt().coerceIn(0, decoder.width - 1),
            floor(-upper / scale).toInt().coerceIn(0, decoder.height - 1),
            ceil((width - left) / scale).toInt().coerceIn(1, decoder.width),
            ceil((height - upper) / scale).toInt().coerceIn(1, decoder.height))
        var sample = 1
        while (rect.width().toLong()/sample*(rect.height()/sample)>4_000_000) sample*=2
        if (rect!=lastRect || sample!=lastSample) {
            region?.recycle(); region = decoder.decodeRegion(rect,BitmapFactory.Options().apply { inSampleSize=sample })
            lastRect=rect;lastSample=sample
        }
        region?.let { canvas.drawBitmap(it,null,RectF(left+rect.left*scale,upper+rect.top*scale,left+rect.right*scale,upper+rect.bottom*scale),paint) }
        canvas.drawPath(paperPath, border)
        canvas.restore()
    }
    override fun onDetachedFromWindow() { region?.recycle();region=null;decoder.recycle();super.onDetachedFromWindow() }
}
