package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.provider.Settings
import androidx.compose.ui.platform.LocalConfiguration
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt

@RunWith(AndroidJUnit4::class)
class RemoteAgentActivityAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun animatedAvatarKeepsAgentSettingsTapTarget() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val bounds = AtomicReference(Rect.Zero)
        val clicks = java.util.concurrent.atomic.AtomicInteger()
        val phase = mutableStateOf(RemoteAgentActivityPhase.THINKING)
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Box(Modifier.padding(48.dp)) {
                            Box(Modifier.onGloballyPositioned { bounds.set(it.boundsInWindow()) }) {
                                ConversationAgentTitle("Agent tap regression", "agent-avatar-svg_brain", false,
                                    sessionId = "tap", activity = RemoteAgentActivitySnapshot("run", phase.value),
                                    openAgent = { clicks.incrementAndGet() })
                            }
                        }
                    }
                }
            }
            for ((index, value) in listOf(RemoteAgentActivityPhase.THINKING, RemoteAgentActivityPhase.EXECUTING,
                RemoteAgentActivityPhase.WAITING, RemoteAgentActivityPhase.SUCCEEDED).withIndex()) {
                inst.runOnMainSync { phase.value = value }
                SystemClock.sleep(400)
                val rect = bounds.get()
                val x = rect.center.x
                // Target the icon, not the caption below it.
                val y = rect.top + rect.height * .2f
                val now = SystemClock.uptimeMillis()
                for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                    val event = android.view.MotionEvent.obtain(now, SystemClock.uptimeMillis(), action, x, y, 0)
                    inst.sendPointerSync(event)
                    event.recycle()
                }
                inst.waitForIdleSync()
                assertEquals("Agent callback remains reachable in $value", index + 1, clicks.get())
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun avatarStaysStillAndObservedCompletionReturnsToIdle() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val state = mutableStateOf(RemoteAgentActivitySnapshot("run", RemoteAgentActivityPhase.THINKING))
        val bounds = AtomicReference(Rect.Zero)
        val dark = mutableStateOf(false)
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (dark.value) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides configuration) {
                    LobsterTheme {
                        Surface {
                            Column(Modifier.fillMaxSize().padding(top = 48.dp, start = 48.dp)) {
                                Box(Modifier.onGloballyPositioned { bounds.set(it.boundsInWindow()) }) {
                                    RemoteAgentActivityAvatar("agent-avatar-svg_brain", false, state.value)
                                }
                                Row {
                                    ConversationAgentTitle("Main", null, true, "main", state.value)
                                    ConversationAgentTitle("Code", "agent-avatar-svg_code", false, "code", state.value)
                                }
                            }
                        }
                    }
                    }
                }
            }
            fun capture(inner: Boolean): Bitmap {
                val rect = bounds.get()
                val screen = instrumentation.uiAutomation.takeScreenshot()
                val inset = if (inner) rect.width * .32f else 0f
                return Bitmap.createBitmap(screen, (rect.left + inset).roundToInt(), (rect.top + inset).roundToInt(),
                    (rect.width - inset * 2).roundToInt(), (rect.height - inset * 2).roundToInt()).also { screen.recycle() }
            }
            fun differs(inner: Boolean): Boolean {
                val a = capture(inner); SystemClock.sleep(450); val b = capture(inner)
                val different = !a.sameAs(b); a.recycle(); b.recycle(); return different
            }
            SystemClock.sleep(1200)
            assertFalse("Thinking retains the same avatar", differs(true))
            instrumentation.runOnMainSync { state.value = state.value.copy(phase = RemoteAgentActivityPhase.EXECUTING) }
            SystemClock.sleep(600)
            assertFalse("Execution keeps the avatar still", differs(false))
            assertFalse("Executing avatar stays stable", differs(true))
            instrumentation.runOnMainSync { state.value = state.value.copy(phase = RemoteAgentActivityPhase.SUCCEEDED) }
            // Animator frame delivery can lag wall time on a busy emulator.
            // Require stable rendered frames within a bounded completion window.
            SystemClock.sleep(1200)
            val completionDeadline = SystemClock.elapsedRealtime() + 4000
            var completedStill = false
            while (!completedStill && SystemClock.elapsedRealtime() < completionDeadline) {
                completedStill = !differs(false)
            }
            assertTrue("Completed avatar stops", completedStill)
            instrumentation.runOnMainSync { state.value = RemoteAgentActivitySnapshot("next", RemoteAgentActivityPhase.WAITING) }
            SystemClock.sleep(400)
            assertFalse("Waiting for sync/approval is static", differs(false))
            for (isDark in listOf(false, true)) {
                instrumentation.runOnMainSync {
                    dark.value = isDark
                    state.value = RemoteAgentActivitySnapshot("color", RemoteAgentActivityPhase.EXECUTING)
                }
                SystemClock.sleep(500)
                val shot = instrumentation.uiAutomation.takeScreenshot()
                val output = java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "agent-activity-${if (isDark) "dark" else "light"}.png")
                output.outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
                shot.recycle()
                assertFalse("Running avatar stays still in both themes", differs(false))
            }
            val resolver = instrumentation.targetContext.contentResolver
            val previous = Settings.Global.getString(resolver, Settings.Global.ANIMATOR_DURATION_SCALE)
            fun shell(command: String) {
                android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }
            }
            try {
                shell("settings put global animator_duration_scale 0")
                SystemClock.sleep(600)
                assertFalse("Reduced motion preserves the static avatar", differs(false))
            } finally {
                shell(if (previous == null) "settings delete global animator_duration_scale"
                    else "settings put global animator_duration_scale $previous")
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
