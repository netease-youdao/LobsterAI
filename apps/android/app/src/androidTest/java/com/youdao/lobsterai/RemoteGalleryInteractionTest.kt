package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.drawable.Animatable
import android.graphics.drawable.BitmapDrawable
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import androidx.activity.compose.setContent
import androidx.compose.runtime.MutableState
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@SdkSuppress(minSdkVersion = 29)
class RemoteGalleryInteractionTest {
    @get:Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun main(block: () -> Unit) = inst.runOnMainSync(block)

    private fun zoom(view: View): RemoteZoomImageView? {
        if (view is RemoteZoomImageView) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) zoom(view.getChildAt(i))?.let { return it }
        return null
    }

    private fun await(predicate: () -> Boolean) {
        val until = SystemClock.uptimeMillis() + 5_000
        do {
            var ready = false
            main { ready = predicate() }
            if (ready) return
            SystemClock.sleep(20)
        } while (SystemClock.uptimeMillis() < until)
        fail("Gallery state did not settle")
    }

    private fun displayed(name: String): RemoteZoomImageView {
        lateinit var found: RemoteZoomImageView
        await {
            val view = WindowInspector.getGlobalWindowViews().firstNotNullOfOrNull(::zoom)
            if (view?.contentDescription == name && view.width > 0 && view.drawable != null) {
                found = view
                true
            } else false
        }
        return found
    }

    private fun swipe(view: View, left: Boolean) = main {
        val t = SystemClock.uptimeMillis()
        for (i in 0..5) {
            val action = when (i) { 0 -> MotionEvent.ACTION_DOWN; 5 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
            val x = (.2f + (if (left) 5 - i else i) * .12f) * view.width
            val event = MotionEvent.obtain(t, t + i * 20L, action, x, view.height / 2f, 0)
            try { view.dispatchTouchEvent(event) } finally { event.recycle() }
        }
    }

    @Test fun animatedFileSwipeRapidSelectionAndRevocationReleaseDrawables() {
        val activity = foregroundUiTestActivity()
        val dir = File(activity.cacheDir, "remote-downloads").apply { mkdirs() }
        val gif = File.createTempFile("loop", ".gif", dir)
        val png = File.createTempFile("still", ".png", dir)
        val active = AtomicInteger()
        val peak = AtomicInteger()
        val images = List(14) { n ->
            RemoteContentBlock("artifact", null, if (n == 0) "loop.gif" else "image-$n.png",
                artifactId = "a$n", artifactVersion = "1", availability = "ready")
        }
        @Suppress("UNCHECKED_CAST")
        fun <T> state(name: String) = MainActivity::class.java.getDeclaredField("$name\$delegate")
            .apply { isAccessible = true }.get(activity) as MutableState<T>
        val selected = state<RemoteContentBlock?>("gallerySelection")
        try {
            val header = "GIF89a".toByteArray() + byteArrayOf(1, 0, 1, 0, -128, 0, 0, 0, 0, 0, -1, -1, -1,
                33, -1, 11) + "NETSCAPE2.0".toByteArray() + byteArrayOf(3, 1, 0, 0, 0)
            fun frame(data: Byte) = byteArrayOf(33, -7, 4, 0, 15, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, data, 1, 0)
            gif.writeBytes(header + frame(68) + frame(76) + byteArrayOf(59))
            val source = Bitmap.createBitmap(3072, 2048, Bitmap.Config.ARGB_8888)
            png.outputStream().use { source.compress(Bitmap.CompressFormat.PNG, 100, it) }
            source.recycle()
            main {
                activity.setContent { LobsterTheme {
                    selected.value?.let { item ->
                        RemoteGalleryViewer(images, item, load = { image ->
                            peak.accumulateAndGet(active.incrementAndGet(), ::maxOf)
                            try {
                                SystemClock.sleep(240)
                                if (image == images.first()) RemoteDownloadedFile(gif, "image/gif", "loop.gif")
                                else RemoteDownloadedFile(png, "image/png", image.name!!)
                            } finally { active.decrementAndGet() }
                        }, select = { selected.value = it }, open = {})
                    }
                } }
                state<LoginUser?>("user").value = LoginUser("isolated-gallery", null, null, null)
                selected.value = images.first()
            }
            val first = displayed("loop.gif")
            val animated = first.drawable as Animatable
            await { animated.isRunning }
            swipe(first, left = true)
            val second = displayed("image-1.png")
            await { !animated.isRunning && first.drawable == null }
            val bitmap = (second.drawable as BitmapDrawable).bitmap
            assertTrue(bitmap.width.toLong() * bitmap.height <= 4_194_304L)
            swipe(second, left = false)
            val previous = displayed("loop.gif")
            val again = previous.drawable as Animatable
            await { again.isRunning && second.drawable == null }
            for (image in images.drop(2)) {
                main { selected.value = image }
                SystemClock.sleep(45)
            }
            val last = displayed("image-13.png")
            assertTrue(peak.get() <= 2)
            await { !again.isRunning && previous.drawable == null }
            main { selected.value = images.first() }
            val current = displayed("loop.gif")
            val running = current.drawable as Animatable
            await { running.isRunning && last.drawable == null }
            main {
                val realtime = MainActivity::class.java.getDeclaredMethod("getRemoteRealtime")
                    .apply { isAccessible = true }.invoke(activity)
                RemoteRealtime::class.java.getDeclaredMethod("emit", String::class.java, String::class.java,
                    String::class.java, String::class.java).apply { isAccessible = true }
                    .invoke(realtime, "access.revoked", null, null, null)
            }
            assertNull("Revocation must clear the selection", selected.value)
            await { !running.isRunning && current.drawable == null && active.get() == 0 }
        } finally {
            main { activity.finish() }
            gif.delete()
            png.delete()
        }
    }
}
