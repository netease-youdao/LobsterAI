package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class HistoryStackAnimationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun pushesAndPopsPaintBothPagesWithoutBlankStrips() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val route = mutableStateOf("PROFILE")
        val colors = mapOf("PROFILE" to android.graphics.Color.RED,
            "SESSIONS" to android.graphics.Color.BLUE, "SESSION_DETAIL" to android.graphics.Color.GREEN)
        try {
            inst.runOnMainSync {
                activity.setContent {
                    PageTransitionHost(route.value, "animation-test") {
                        Box(Modifier.fillMaxSize().background(Color(colors.getValue(route.value))))
                    }
                }
            }
            SystemClock.sleep(500)
            for (next in listOf("SESSIONS", "SESSION_DETAIL", "SESSIONS", "PROFILE")) {
                val before = colors.getValue(route.value)
                val after = colors.getValue(next)
                inst.runOnMainSync { route.value = next }
                var sawBoth = false
                val deadline = SystemClock.uptimeMillis() + 400
                while (SystemClock.uptimeMillis() < deadline && !sawBoth) {
                    val bitmap = inst.uiAutomation.takeScreenshot() ?: continue
                    val pixels = (1..9).map { bitmap.getPixel(bitmap.width * it / 10, bitmap.height / 2) }
                    // Returning pages now cast a gentle scrim/shadow on the underlay.
                    fun matches(actual: Int, expected: Int): Boolean = listOf(16, 8, 0).all { shift ->
                        val a = (actual shr shift) and 255
                        val e = (expected shr shift) and 255
                        if (e == 255) a >= 200 else a <= 16
                    }
                    sawBoth = pixels.any { matches(it, before) } && pixels.any { matches(it, after) }
                    if (sawBoth) File(inst.targetContext.cacheDir, "history-motion-$before-$after.png")
                        .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                    if (!sawBoth) SystemClock.sleep(10)
                }
                assertTrue("$next must slide over the previous page, with both pages painted", sawBoth)
                SystemClock.sleep(350)
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
