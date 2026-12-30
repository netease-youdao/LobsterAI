package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.util.Log
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.ImageView
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.findViewTreeLifecycleOwner

@Composable
internal fun RemoteZoomableImage(bitmap: Bitmap, description: String, modifier: Modifier = Modifier) {
    AndroidView(
        factory = { RemoteZoomImageView(it) },
        modifier = modifier,
        update = { it.contentDescription = description; it.showBitmap(bitmap) },
        onRelease = { it.releaseBitmap() },
    )
}

@Composable
internal fun RemoteZoomableDrawable(image: Drawable, description: String, modifier: Modifier = Modifier,
                                   navigate: ((Int) -> Unit)? = null) {
    AndroidView(
        factory = { RemoteZoomImageView(it) },
        modifier = modifier,
        update = {
            it.contentDescription = description
            it.navigate = navigate
            it.showDrawable(image)
        },
        onRelease = { it.releaseBitmap() },
    )
}

internal class RemoteZoomImageView(context: Context) : ImageView(context), DefaultLifecycleObserver {
    private var owner: LifecycleOwner? = null
    private var resumed = false
    var navigate: ((Int) -> Unit)? = null
    internal val transform = RemoteImageTransform()
    private var currentBitmap: Bitmap? = null
    private val imageTransform = Matrix()
    private val scaleDetector = ScaleGestureDetector(context,
        object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
            override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
                Log.d("LobsterRenderer", "Image preview pinch started")
                return true
            }
            override fun onScale(detector: ScaleGestureDetector): Boolean {
                transform.scale(detector.scaleFactor, detector.focusX, detector.focusY)
                applyTransform()
                return true
            }
        })
    private val tapDetector = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(event: MotionEvent) = true
        override fun onSingleTapConfirmed(event: MotionEvent): Boolean = performClick()
        override fun onDoubleTap(event: MotionEvent): Boolean {
            transform.doubleTap(event.x, event.y)
            applyTransform()
            Log.d("LobsterRenderer", "Image preview double tap zoom=${transform.zoom}")
            return true
        }
        override fun onFling(first: MotionEvent?, current: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
            val step = navigate ?: return false
            if (first == null || scaleDetector.isInProgress || transform.zoom > 1.01f ||
                kotlin.math.abs(velocityX) <= kotlin.math.abs(velocityY) ||
                kotlin.math.abs(current.x - first.x) < width * .15f) return false
            step(if (velocityX < 0) 1 else -1)
            return true
        }
        override fun onScroll(first: MotionEvent?, current: MotionEvent, dx: Float, dy: Float): Boolean {
            if (!scaleDetector.isInProgress && current.pointerCount == 1) {
                transform.pan(-dx, -dy)
                applyTransform()
            }
            return true
        }
    })
    init { scaleType = ScaleType.MATRIX; isClickable = true; isFocusable = true }

    fun showBitmap(bitmap: Bitmap) {
        if (currentBitmap === bitmap) return
        (drawable as? Animatable)?.stop()
        currentBitmap = bitmap
        setImageBitmap(bitmap)
        resetTransform()
        Log.i("LobsterRenderer", "Image zoom preview ready width=${bitmap.width} height=${bitmap.height}")
    }
    fun showDrawable(image: Drawable) {
        if (drawable === image) return
        (drawable as? Animatable)?.stop()
        currentBitmap = null
        setImageDrawable(image)
        resetTransform()
        updatePlayback()
    }
    private fun updatePlayback() {
        val animation = drawable as? Animatable ?: return
        val play = RemoteImageDecodePolicy.playAnimation(resumed, isAttachedToWindow, isShown,
            windowVisibility == VISIBLE)
        if (play && !animation.isRunning) animation.start()
        else if (!play) animation.stop()
    }
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        owner = findViewTreeLifecycleOwner()
        owner?.lifecycle?.addObserver(this)
        updatePlayback()
    }
    override fun onDetachedFromWindow() {
        owner?.lifecycle?.removeObserver(this)
        owner = null
        resumed = false
        updatePlayback()
        super.onDetachedFromWindow()
    }
    override fun onResume(owner: LifecycleOwner) {
        resumed = true
        updatePlayback()
    }
    override fun onPause(owner: LifecycleOwner) {
        resumed = false
        updatePlayback()
    }
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (!isVisible) (drawable as? Animatable)?.stop() else updatePlayback()
    }
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        if (visibility == VISIBLE) updatePlayback() else (drawable as? Animatable)?.stop()
    }
    fun releaseBitmap() {
        navigate = null
        (drawable as? Animatable)?.stop()
        // The message cache may own this bitmap. Drop our reference, never recycle it.
        currentBitmap = null
        setImageDrawable(null)
    }
    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        resetTransform()
    }
    private fun resetTransform() {
        val image = drawable ?: return
        transform.layout(width, height, image.intrinsicWidth, image.intrinsicHeight)
        applyTransform()
    }
    private fun applyTransform() {
        val image = drawable ?: return
        val scale = transform.fittedWidth / image.intrinsicWidth.coerceAtLeast(1) * transform.zoom
        imageTransform.setScale(scale, scale)
        imageTransform.postTranslate(
            (width - transform.fittedWidth * transform.zoom) / 2 + transform.x,
            (height - transform.fittedHeight * transform.zoom) / 2 + transform.y)
        imageMatrix = imageTransform
    }
    // GestureDetector calls performClick only after distinguishing a single tap.
    @android.annotation.SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        parent?.requestDisallowInterceptTouchEvent(true)
        scaleDetector.onTouchEvent(event)
        tapDetector.onTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL)
            parent?.requestDisallowInterceptTouchEvent(false)
        return true
    }
    override fun performClick(): Boolean { super.performClick(); return true }
}
