package com.youdao.lobsterai

import kotlin.math.min

/** Geometry in viewport pixels; bitmap memory never grows with zoom. */
internal class RemoteImageTransform {
    var zoom = 1f; private set
    var x = 0f; private set
    var y = 0f; private set
    var fittedWidth = 0f; private set
    var fittedHeight = 0f; private set
    private var width = 0f
    private var height = 0f

    fun layout(viewWidth: Int, viewHeight: Int, imageWidth: Int, imageHeight: Int) {
        width = viewWidth.coerceAtLeast(0).toFloat()
        height = viewHeight.coerceAtLeast(0).toFloat()
        val fit = min(width / imageWidth.coerceAtLeast(1), height / imageHeight.coerceAtLeast(1))
        fittedWidth = imageWidth.coerceAtLeast(1) * fit
        fittedHeight = imageHeight.coerceAtLeast(1) * fit
        zoom = 1f; x = 0f; y = 0f
    }
    fun scale(factor: Float, focusX: Float, focusY: Float) {
        if (!factor.isFinite() || factor <= 0 || !focusX.isFinite() || !focusY.isFinite()) return
        val next = (zoom * factor).coerceIn(1f, 4f)
        val ratio = next / zoom
        x = (focusX - width / 2) * (1 - ratio) + x * ratio
        y = (focusY - height / 2) * (1 - ratio) + y * ratio
        zoom = next
        clamp()
    }
    fun pan(dx: Float, dy: Float) {
        if (!dx.isFinite() || !dy.isFinite()) return
        x += dx; y += dy; clamp()
    }
    fun doubleTap(focusX: Float, focusY: Float) {
        scale((if (zoom > 1.01f) 1f else 2.5f) / zoom, focusX, focusY)
    }
    private fun clamp() {
        val limitX = ((fittedWidth * zoom - width) / 2).coerceAtLeast(0f)
        val limitY = ((fittedHeight * zoom - height) / 2).coerceAtLeast(0f)
        x = x.coerceIn(-limitX, limitX); y = y.coerceIn(-limitY, limitY)
    }
}

internal object RemoteImageDecodePolicy {
    fun playAnimation(resumed: Boolean, attached: Boolean, shown: Boolean, windowVisible: Boolean) =
        resumed && attached && shown && windowVisible

    // At most ~16 MiB ARGB pixels for a single file preview, before GPU overhead.
    fun sampleSize(width: Int, height: Int): Int {
        require(width > 0 && height > 0) { "Invalid image dimensions" }
        var sample = 1
        while (width.toLong() / sample > 4096 || height.toLong() / sample > 4096 ||
            (width.toLong() / sample) * (height.toLong() / sample) > 4_194_304L) sample *= 2
        return sample
    }
}
