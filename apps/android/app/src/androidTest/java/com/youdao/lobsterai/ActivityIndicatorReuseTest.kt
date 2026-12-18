package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.util.Log
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Pixel regression for the shared spinner after recreating a continuation row. */
@RunWith(AndroidJUnit4::class)
class ActivityIndicatorReuseTest {
    @Test fun spinnerRemainsVisibleAndAnimatedAcrossTwelveConversationTurns() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val turn = mutableStateOf(0)
        val loading = mutableStateOf(false)
        val frame = AtomicReference<Rect?>()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    MaterialTheme {
                        Surface(color = Color.White) {
                            val listState = rememberLazyListState()
                            val messageCount = (turn.value + 1) * 2
                            LaunchedEffect(turn.value, loading.value) {
                                if (loading.value) listState.scrollToItem(messageCount)
                            }
                            LazyColumn(state = listState) {
                                items((0 until messageCount).toList(), key = { "message-$it" }) {
                                    Text("Conversation message $it", Modifier.height(72.dp))
                                }
                                if (loading.value) item(key = "optimistic-continuation-loading-session") {
                                    Row(Modifier.padding(vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        LobsterActivityIndicator(
                                            modifier = Modifier.onGloballyPositioned { frame.set(it.boundsInWindow()) },
                                            color = Color.Black,
                                        )
                                        Text("思考中")
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for (index in 0 until 12) {
                instrumentation.runOnMainSync { loading.value = false; turn.value = index }
                instrumentation.waitForIdleSync()
                SystemClock.sleep(100)
                frame.set(null)
                instrumentation.runOnMainSync { loading.value = true }
                val deadline = SystemClock.uptimeMillis() + 3_000
                while (frame.get() == null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(30)
                instrumentation.waitForIdleSync()
                val rect = checkNotNull(frame.get()) { "Turn $index: loading row never laid out" }
                assertTrue("Turn $index: empty spinner bounds $rect", rect.width > 0 && rect.height > 0)
                val hashes = mutableSetOf<Long>()
                repeat(3) {
                    SystemClock.sleep(140)
                    val screenshot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
                    try {
                        val pixels = spinnerPixels(screenshot, rect)
                        val darkCount = pixels.count { color ->
                            ((color shr 16) and 255) + ((color shr 8) and 255) + (color and 255) < 650
                        }
                        assertTrue("Turn $index: spinner has no visible pixels ($darkCount)", darkCount >= 8)
                        hashes += pixels.fold(1L) { hash, pixel -> hash * 31 + pixel }
                    } finally { screenshot.recycle() }
                }
                assertTrue("Turn $index: spinner stopped animating", hashes.size > 1)
                Log.i("SpinnerReuseTest", "Turn ${index + 1}/12: visible and animated")
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    private fun spinnerPixels(screenshot: Bitmap, rect: Rect): IntArray {
        val left = rect.left.toInt().coerceIn(0, screenshot.width - 1)
        val top = rect.top.toInt().coerceIn(0, screenshot.height - 1)
        val width = rect.width.toInt().coerceIn(1, screenshot.width - left)
        val height = rect.height.toInt().coerceIn(1, screenshot.height - top)
        return IntArray(width * height).also {
            screenshot.getPixels(it, 0, width, left, top, width, height)
        }
    }
}
