package com.youdao.lobsterai

import android.graphics.BitmapFactory
import android.os.SystemClock
import android.view.accessibility.AccessibilityManager
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlin.math.roundToInt

private const val GestureIntervalMillis = 3_000L
private const val GestureDurationMillis = 840

private val ClawFrameOrder = intArrayOf(
    0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1, 0,
    7, 8, 9, 10, 11, 12, 11, 10, 9, 8, 7, 0,
)

// Matches the iOS home atlas: 13 claw poses, then 80 left and 96 right antenna poses.
private const val FrameSize = 96
private const val AtlasColumns = 12
private const val LeftAntennaStart = 13
private const val LeftAntennaCount = 80
private const val RightAntennaStart = LeftAntennaStart + LeftAntennaCount
private const val RightAntennaCount = 96
private const val AntennaFrameMillis = 80L

@Composable
internal fun HomeLobsterWave(modifier: Modifier, isActive: Boolean) {
    val context = LocalContext.current
    val resources = context.resources
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val accessibility = remember(context) { context.getSystemService(AccessibilityManager::class.java) }
    val motionScale = rememberCoroutineScope().coroutineContext[MotionDurationScale]
    val atlas by produceState<ImageBitmap?>(null, resources) {
        value = withContext(Dispatchers.IO) {
            BitmapFactory.decodeResource(resources, R.drawable.home_lobster_wave)?.asImageBitmap()
        }
    }
    var elapsedMillis by remember { mutableLongStateOf(0L) }

    LaunchedEffect(lifecycle, accessibility, motionScale, atlas, isActive) {
        if (atlas == null || !isActive) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var start: Long? = null
            try {
                while (true) {
                    if (motionScale?.scaleFactor == 0f || accessibility?.isTouchExplorationEnabled == true) {
                        start = null
                        elapsedMillis = 0L
                        delay(200)
                    } else {
                        val now = SystemClock.uptimeMillis()
                        val playbackStart = start ?: now.also { start = it }
                        elapsedMillis = now - playbackStart
                        delay(32)
                    }
                }
            } finally {
                elapsedMillis = 0L
            }
        }
    }

    Canvas(modifier) {
        val frames = atlas ?: return@Canvas
        val elapsed = elapsedMillis
        val clawIndex = ((elapsed % GestureIntervalMillis) * ClawFrameOrder.size / GestureDurationMillis)
            .coerceAtMost(ClawFrameOrder.lastIndex.toLong()).toInt()
        val antennaFrame = elapsed / AntennaFrameMillis
        val destination = IntSize(size.width.roundToInt(), size.height.roundToInt())
        fun drawFrame(frame: Int) {
            drawImage(
                image = frames,
                srcOffset = IntOffset(frame % AtlasColumns * FrameSize, frame / AtlasColumns * FrameSize),
                srcSize = IntSize(FrameSize, FrameSize),
                dstSize = destination,
            )
        }
        drawFrame(ClawFrameOrder[clawIndex])
        drawFrame(LeftAntennaStart + (antennaFrame % LeftAntennaCount).toInt())
        drawFrame(RightAntennaStart + (antennaFrame % RightAntennaCount).toInt())
    }
}
