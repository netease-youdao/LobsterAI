package com.youdao.lobsterai

import androidx.activity.BackEventCompat
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Move the whole page over the actual previous page until the gesture commits. */
@Composable
internal fun SwipeBackLayer(
    onBack: () -> Unit,
    enabled: Boolean = true,
    edgeWidth: Dp = 28.dp,
    content: @Composable (requestBack: () -> Unit) -> Unit,
) {
    val state = remember { RevealDrawerState() }
    val scope = rememberCoroutineScope()
    val currentBack by rememberUpdatedState(onBack)
    val currentEnabled by rememberUpdatedState(enabled)
    val density = LocalDensity.current
    val imeInsets = WindowInsets.ime
    val imeVisible by remember(imeInsets, density) { derivedStateOf { imeInsets.getBottom(density) > 0 } }
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val startDirection = if (rtl) -1f else 1f
    var settling by remember { mutableStateOf(false) }
    var distance by remember { mutableFloatStateOf(0f) }
    var direction by remember { mutableFloatStateOf(startDirection) }

    suspend fun finish(cancelled: Boolean) {
        if (settling) return
        settling = true
        try {
            if (cancelled || !currentEnabled) {
                state.close()
            } else {
                state.open()
                if (currentEnabled) currentBack() else state.close()
            }
        } finally { settling = false }
    }
    PredictiveBackHandler(enabled = enabled) { events ->
        try {
            events.collect { event ->
                direction = if (event.swipeEdge == BackEventCompat.EDGE_RIGHT) -1f else 1f
                state.dragTo(event.progress)
            }
            finish(false)
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) { state.close() }
            throw cancelled
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = constraints.maxWidth.toFloat().coerceAtLeast(1f)
        if (state.fraction > 0f) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.10f * (1f - state.fraction))))
        }
        Box(Modifier.fillMaxSize().graphicsLayer {
            val fraction = state.fraction
            translationX = width * fraction * direction
            if (fraction > 0f) {
                shape = RoundedCornerShape(28.dp * (fraction * 5).coerceIn(0f, 1f))
                clip = true
                shadowElevation = 12.dp.toPx() * fraction
            } else {
                clip = false
                shadowElevation = 0f
            }
        }) {
            content {
                if (currentEnabled && !settling && !state.isAnimationRunning) {
                    direction = startDirection
                    scope.launch { finish(false) }
                }
            }
        }
        if (settling || state.isOpen) {
            // Block a second tap on the moving page while the original pointer finishes.
            Surface(Modifier.fillMaxSize(), color = Color.Transparent) {}
        }
        Box(Modifier.align(Alignment.TopStart).windowInsetsPadding(WindowInsets.safeDrawing)
            .padding(top = 56.dp).width(edgeWidth).fillMaxHeight()
            .navigationHorizontalDrag(enabled = enabled && !imeVisible && !settling,
                canStart = { it * startDirection > 0 && !state.isAnimationRunning },
                onStart = { distance = 0f; direction = startDirection },
                onDrag = { delta ->
                    distance = (distance + delta * startDirection).coerceAtLeast(0f)
                    state.dragTo(distance / width)
                },
                onEnd = { cancelled, velocity ->
                    val commit = !cancelled && (distance >= width * 0.23f || velocity * startDirection >= 900f)
                    scope.launch { finish(!commit) }
                }))
    }
}
