package com.youdao.lobsterai

import android.graphics.Bitmap
import android.view.MotionEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteZoomImageViewTest {
    @Test fun legacyOpaqueFramesDecodeAndDetachWithoutStartingPlayback() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val bytes = "GIF89a".toByteArray() + byteArrayOf(1, 0, 1, 0, -128, 0, 0, 0, 0, 0, -1, -1, -1,
            44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0,
            44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 76, 1, 0, 59)
        val animation = checkNotNull(RemoteLegacyGif.decode(context.resources, bytes.inputStream()))
        assertEquals(2, animation.numberOfFrames)
        fun pixel(index: Int) = (animation.getFrame(index) as android.graphics.drawable.BitmapDrawable)
            .bitmap.getPixel(0, 0)
        assertEquals(android.graphics.Color.BLACK, pixel(0))
        assertEquals(android.graphics.Color.WHITE, pixel(1))
        assertNull(RemoteLegacyGif.decode(context.resources, bytes.copyOf(19).inputStream()))
        var checks = 0
        val cancelled = runCatching {
            RemoteLegacyGif.decode(context.resources, bytes.inputStream()) {
                if (++checks == 4) throw kotlinx.coroutines.CancellationException()
            }
        }
        assertTrue(cancelled.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        instrumentation.runOnMainSync {
            val view = RemoteZoomImageView(context)
            view.showDrawable(animation)
            assertFalse(animation.isRunning)
            view.releaseBitmap()
            assertFalse(animation.isRunning)
            assertNull(view.drawable)
        }
    }

    @Test fun realTouchDoubleTapPinchResizeAndRelease() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            val view = RemoteZoomImageView(instrumentation.targetContext)
            val bitmap = Bitmap.createBitmap(800, 600, Bitmap.Config.ARGB_8888)
            view.showBitmap(bitmap)
            view.layout(0, 0, 400, 800)
            val start = android.os.SystemClock.uptimeMillis()
            fun tap(time: Long) {
                listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).forEachIndexed { i, action ->
                    val event = MotionEvent.obtain(time, time + i * 20, action, 200f, 400f, 0)
                    view.dispatchTouchEvent(event); event.recycle()
                }
            }
            tap(start); tap(start + 100)
            assertEquals(2.5f, view.transform.zoom, 0.01f)
            view.layout(0, 0, 800, 400)
            assertEquals(1f, view.transform.zoom, 0.01f)
            fun pointers(action: Int, time: Long, distance: Float) {
                val properties = Array(2) { i -> MotionEvent.PointerProperties().apply {
                    id = i; toolType = MotionEvent.TOOL_TYPE_FINGER
                } }
                val coords = Array(2) { i -> MotionEvent.PointerCoords().apply {
                    x = 400f + (if (i == 0) -distance else distance)
                    y = 200f; pressure = 1f; size = 1f
                } }
                val event = MotionEvent.obtain(start + 1000, time, action, 2, properties, coords,
                    0, 0, 1f, 1f, 0, 0, android.view.InputDevice.SOURCE_TOUCHSCREEN, 0)
                view.dispatchTouchEvent(event); event.recycle()
            }
            val down = MotionEvent.obtain(start + 1000, start + 1000,
                MotionEvent.ACTION_DOWN, 350f, 200f, 0)
            view.dispatchTouchEvent(down); down.recycle()
            pointers(MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), start + 1010, 50f)
            pointers(MotionEvent.ACTION_MOVE, start + 1040, 300f)
            pointers(MotionEvent.ACTION_MOVE, start + 1070, 360f)
            pointers(MotionEvent.ACTION_MOVE, start + 1100, 380f)
            assertTrue("Pinch should exceed platform minimum span", view.transform.zoom > 1f)
            assertTrue(view.transform.zoom <= 4f)
            view.releaseBitmap()
            assertNull(view.drawable)
            assertFalse(bitmap.isRecycled)
            bitmap.recycle()
        }
    }
}
