package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteImageTransformTest {
    @Test fun doubleTapMatchesIOSAndResetsOffsets() {
        val state = RemoteImageTransform()
        state.layout(400, 800, 1200, 800)
        state.doubleTap(300f, 400f)
        assertEquals(2.5f, state.zoom, 0.001f)
        assertEquals(-150f, state.x, 0.001f)
        assertEquals(0f, state.y, 0.001f)
        state.doubleTap(10f, 10f)
        assertEquals(1f, state.zoom, 0.001f)
        assertEquals(0f, state.x, 0.001f)
    }
    @Test fun pinchAndPanClampToVisibleImageBounds() {
        val state = RemoteImageTransform()
        state.layout(400, 800, 1000, 1000)
        state.scale(100f, 200f, 400f)
        assertEquals(4f, state.zoom, 0.001f)
        state.pan(10000f, -10000f)
        assertEquals(600f, state.x, 0.001f)
        assertEquals(-400f, state.y, 0.001f)
        state.scale(0.001f, 200f, 400f)
        assertEquals(1f, state.zoom, 0.001f)
        assertEquals(0f, state.x, 0.001f)
        assertEquals(0f, state.y, 0.001f)
    }
    @Test fun layoutChangeResetsZoomForPortraitLandscapeAndSmallScreen() {
        val state = RemoteImageTransform()
        listOf(320 to 480, 1080 to 1920, 1920 to 1080, 1600 to 2560).forEach { (w, h) ->
            state.layout(w, h, 4000, 2000)
            assertTrue(state.fittedWidth <= w && state.fittedHeight <= h)
            assertEquals(1f, state.zoom, 0.001f)
            state.doubleTap(w / 2f, h / 2f)
        }
    }
    @Test fun invalidGesturesAndLargeImagesAreBounded() {
        val state = RemoteImageTransform()
        state.layout(0, 0, 0, 0)
        state.scale(Float.NaN, 0f, 0f)
        state.pan(Float.POSITIVE_INFINITY, 1f)
        assertTrue(state.x.isFinite() && state.zoom.isFinite())
        listOf(8000 to 8000, Int.MAX_VALUE to 1, 40000 to 1000).forEach { (w, h) ->
            val sample = RemoteImageDecodePolicy.sampleSize(w, h)
            assertTrue(w.toLong() / sample * (h.toLong() / sample) <= 4_194_304)
            assertTrue(w / sample <= 4096 && h / sample <= 4096)
        }
    }
}
