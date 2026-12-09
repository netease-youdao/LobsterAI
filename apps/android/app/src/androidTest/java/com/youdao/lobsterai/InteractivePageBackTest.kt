package com.youdao.lobsterai

import android.graphics.Bitmap
import android.os.SystemClock
import android.view.MotionEvent
import androidx.activity.BackEventCompat
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real host and AndroidX back dispatcher; no account or network task is created. */
@RunWith(AndroidJUnit4::class)
class InteractivePageBackTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun main(block: () -> Unit) = inst.runOnMainSync(block)
    private fun await(message: String, predicate: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (!predicate() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(20)
        assertTrue(message, predicate())
    }
    private fun shot(name: String): Bitmap {
        val bitmap = requireNotNull(inst.uiAutomation.takeScreenshot())
        File(inst.targetContext.getExternalFilesDir(null), "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        return bitmap
    }

    @Test fun predictiveBackRevealsParentCancelsAndCommitsOnlyOnce() = fixture { activity, route, state, calls, allow, mounted ->
        await("Home drawing is ready") { state.preview("owner:HOME") != null }
        main { route.value = "PROFILE" }
        await("Profile drawing is ready") { state.preview("owner:PROFILE") != null }
        val dispatcher = activity.onBackPressedDispatcher
        main {
            dispatcher.dispatchOnBackStarted(BackEventCompat(0f, 500f, 0f, BackEventCompat.EDGE_LEFT))
            dispatcher.dispatchOnBackProgressed(BackEventCompat(400f, 500f, 0.42f, BackEventCompat.EDGE_LEFT))
        }
        SystemClock.sleep(150)
        val bitmap = shot("back-predictive-paused")
        // A blue parent is visible behind the coral child, including at the safe-area edges.
        val left = bitmap.getPixel(bitmap.width / 8, bitmap.height / 2)
        val right = bitmap.getPixel(bitmap.width * 3 / 4, bitmap.height / 2)
        assertTrue("Parent preview is visible", android.graphics.Color.blue(left) > android.graphics.Color.red(left))
        assertTrue("Current page follows the gesture", android.graphics.Color.red(right) > android.graphics.Color.blue(right))
        bitmap.recycle()
        assertEquals(0, calls.get())
        assertEquals(1, mounted.get())
        main { dispatcher.dispatchOnBackCancelled() }
        SystemClock.sleep(600)
        assertEquals("PROFILE", route.value)
        assertEquals(0, calls.get())
        main {
            dispatcher.dispatchOnBackStarted(BackEventCompat(0f, 500f, 0f, BackEventCompat.EDGE_RIGHT))
            dispatcher.dispatchOnBackProgressed(BackEventCompat(400f, 500f, 0.55f, BackEventCompat.EDGE_RIGHT))
        }
        main { dispatcher.onBackPressed() }
        await("Exactly one return completes") { calls.get() == 1 && route.value == "HOME" }
        SystemClock.sleep(350)
        assertEquals(1, calls.get())
        assertEquals(1, mounted.get())
    }

    @Test fun guardedBackKeepsPageVisibleAndUsesOriginalCallback() = fixture { activity, route, state, calls, allow, _ ->
        await("Home drawing is ready") { state.preview("owner:HOME") != null }
        main { route.value = "PROFILE"; allow.value = false }
        await("Profile drawing is ready") { state.preview("owner:PROFILE") != null }
        main {
            activity.onBackPressedDispatcher.dispatchOnBackStarted(BackEventCompat(0f, 500f, 0f, BackEventCompat.EDGE_LEFT))
            activity.onBackPressedDispatcher.dispatchOnBackProgressed(BackEventCompat(500f, 500f, 0.7f, BackEventCompat.EDGE_LEFT))
        }
        SystemClock.sleep(120)
        val bitmap = shot("back-guarded")
        val left = bitmap.getPixel(bitmap.width / 8, bitmap.height / 2)
        assertTrue("Guarded page must not slide away", android.graphics.Color.red(left) > android.graphics.Color.blue(left))
        bitmap.recycle()
        main { activity.onBackPressedDispatcher.onBackPressed() }
        await("Existing guard receives one request") { calls.get() == 1 }
        assertEquals("PROFILE", route.value)
        assertEquals(1, calls.get())
    }

    @Test fun edgeDragCancelsThenCompletesWithoutDoublePop() = fixture { _, route, state, calls, _, _ ->
        await("Home drawing is ready") { state.preview("owner:HOME") != null }
        main { route.value = "PROFILE" }
        await("Profile drawing is ready") { state.preview("owner:PROFILE") != null }
        val bitmap = requireNotNull(inst.uiAutomation.takeScreenshot())
        val width = bitmap.width; val height = bitmap.height
        bitmap.recycle()
        fun drag(cancel: Boolean) {
            val now = SystemClock.uptimeMillis()
            fun event(action: Int, x: Float, time: Long) {
                val e = MotionEvent.obtain(now, time, action, x, height * 0.5f, 0)
                try { assertTrue(inst.uiAutomation.injectInputEvent(e, true)) } finally { e.recycle() }
            }
            event(MotionEvent.ACTION_DOWN, 12f, now)
            for (step in 1..12) {
                SystemClock.sleep(18)
                event(MotionEvent.ACTION_MOVE, 12f + width * 0.45f * step / 12f, SystemClock.uptimeMillis())
            }
            SystemClock.sleep(100)
            val paused = shot(if (cancel) "back-edge-cancel" else "back-edge-commit")
            val underlay = paused.getPixel(paused.width / 10, paused.height / 2)
            assertTrue("Edge drag reveals parent before release", android.graphics.Color.blue(underlay) > android.graphics.Color.red(underlay))
            paused.recycle()
            assertEquals("PROFILE", route.value)
            assertEquals(0, calls.get())
            event(if (cancel) MotionEvent.ACTION_CANCEL else MotionEvent.ACTION_UP, width * 0.45f, SystemClock.uptimeMillis())
        }
        drag(true)
        SystemClock.sleep(600)
        assertEquals(0, calls.get())
        assertEquals("PROFILE", route.value)
        drag(false)
        await("Edge gesture returns once") { calls.get() == 1 && route.value == "HOME" }
    }

    private fun fixture(test: (MainActivity, MutableState<String>, PageTransitionState, AtomicInteger, MutableState<Boolean>, AtomicInteger) -> Unit) {
        val activity = foregroundUiTestActivity()
        val route = mutableStateOf("HOME")
        val allow = mutableStateOf(true)
        val state = PageTransitionState()
        val calls = AtomicInteger()
        val mounted = AtomicInteger()
        try {
            main {
                activity.setContent {
                    LobsterTheme {
                        PageTransitionHost(route.value, "owner", state = state,
                            backPreviewKey = "HOME", allowBackPreview = allow.value,
                            onPageBack = if (route.value == "HOME") null else ({
                                calls.incrementAndGet()
                                if (allow.value) route.value = "HOME"
                            })) {
                            DisposableEffect(route.value) {
                                mounted.incrementAndGet()
                                onDispose { mounted.decrementAndGet() }
                            }
                            Surface(Modifier.fillMaxSize(), color = if (route.value == "HOME") Color(0xFF709ECC) else Color(0xFFEBA18B)) {
                                Column(Modifier.fillMaxSize().statusBarsPadding()) { Text(route.value) }
                            }
                        }
                    }
                }
            }
            test(activity, route, state, calls, allow, mounted)
        } finally { main { activity.finish() } }
    }
}
