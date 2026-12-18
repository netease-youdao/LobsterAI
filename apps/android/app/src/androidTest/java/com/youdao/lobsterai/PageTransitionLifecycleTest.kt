package com.youdao.lobsterai

import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PageTransitionLifecycleTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun pageChangesDisposeImmediatelyAndNeverMountTwoPages() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val route = mutableStateOf("HOME")
        val owner = mutableStateOf<String?>("test-owner")
        val redraw = mutableStateOf(0)
        val active = AtomicInteger()
        val peak = AtomicInteger()
        val mounted = ConcurrentHashMap<String, AtomicInteger>()
        val disposed = ConcurrentHashMap<String, AtomicInteger>()
        val visible = AtomicReference<String>()
        val visibleOwner = AtomicReference<String?>()
        val visibleRedraw = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Surface(Modifier.fillMaxSize()) {
                            PageTransitionHost(route.value, owner.value) {
                                val current = route.value
                                DisposableEffect(current) {
                                    mounted.computeIfAbsent(current) { AtomicInteger() }.incrementAndGet()
                                    peak.accumulateAndGet(active.incrementAndGet()) { a, b -> maxOf(a, b) }
                                    onDispose {
                                        disposed.computeIfAbsent(current) { AtomicInteger() }.incrementAndGet()
                                        active.decrementAndGet()
                                    }
                                }
                                SideEffect {
                                    visible.set(current)
                                    visibleOwner.set(owner.value)
                                    visibleRedraw.set(redraw.value)
                                }
                                Text("$current · ${redraw.value}")
                            }
                        }
                    }
                }
            }
            fun awaitFrame(expected: String, expectedOwner: String? = owner.value) {
                val deadline = SystemClock.uptimeMillis() + 3000
                while (visible.get() != expected || visibleOwner.get() != expectedOwner ||
                    visibleRedraw.get() != redraw.value) {
                    if (SystemClock.uptimeMillis() >= deadline) throw AssertionError("Page did not update: $expected")
                    SystemClock.sleep(10)
                }
                assertEquals(1, active.get())
                assertEquals(1, peak.get())
            }
            awaitFrame("HOME")
            val routes = listOf("PROFILE", "PROFILE_ABOUT", "PROFILE", "PROFILE_USAGE", "PROFILE", "PROFILE_STORAGE", "PROFILE",
                "PROFILE_HELP", "PROFILE_FEEDBACK", "PROFILE_HELP", "PROFILE", "SESSIONS", "SESSION_DETAIL", "SESSIONS", "PROFILE", "HOME", "DEVICES", "HOME")
            routes.forEach { next ->
                val previous = visible.get()
                instrumentation.runOnMainSync { route.value = next }
                awaitFrame(next)
                // Checked as soon as the new page is composed, not after waiting
                // for the 220ms animation. Disposal cannot be delayed by the visual effect.
                assertEquals(mounted[previous]!!.get(), disposed[previous]!!.get())
            }
            val homeMounts = mounted["HOME"]!!.get()
            repeat(5) {
                instrumentation.runOnMainSync { redraw.value += 1 }
                awaitFrame("HOME")
                assertEquals(homeMounts, mounted["HOME"]!!.get())
            }
            instrumentation.runOnMainSync { owner.value = "new-test-owner" }
            awaitFrame("HOME", "new-test-owner")
            // Account changes discard remembered UI state as well as saved state.
            assertEquals(homeMounts + 1, mounted["HOME"]!!.get())
            repeat(5) {
                instrumentation.runOnMainSync { route.value = "PROFILE" }
                awaitFrame("PROFILE")
                instrumentation.runOnMainSync { route.value = "HOME" }
                awaitFrame("HOME")
            }
            instrumentation.runOnMainSync { activity.finish() }
            val deadline = SystemClock.uptimeMillis() + 3000
            while (active.get() != 0 && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(10)
            assertEquals(0, active.get())
            assertTrue(disposed.values.sumOf { it.get() } == mounted.values.sumOf { it.get() })
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
