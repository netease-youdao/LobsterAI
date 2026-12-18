package com.youdao.lobsterai

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.material3.DrawerValue
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.*
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.*
import kotlinx.coroutines.launch
import kotlin.math.abs

/** Presentation only: the current business page remains composed at full size. */
@Stable
internal class RevealDrawerState {
    private val animation = Animatable(0f)
    private var drag by mutableStateOf<Float?>(null)
    var targetValue by mutableStateOf(DrawerValue.Closed)
        private set
    val fraction: Float get() = (drag ?: animation.value).coerceIn(0f, 1f)
    private val visible = derivedStateOf { targetValue == DrawerValue.Open || fraction > 0.001f }
    val isOpen: Boolean get() = visible.value
    private val closed = derivedStateOf { fraction <= 0.001f && targetValue == DrawerValue.Closed && !isAnimationRunning }
    private val opened = derivedStateOf { fraction == 1f && targetValue == DrawerValue.Open && !isAnimationRunning }
    val isOpenAndSettled: Boolean get() = opened.value
    val isClosedAndSettled: Boolean get() = closed.value
    val isAnimationRunning: Boolean get() = animation.isRunning || drag != null
    suspend fun open() = settle(true)
    suspend fun close() = settle(false)
    fun dragTo(value: Float) { drag = value.coerceIn(0f, 1f) }
    suspend fun settle(open: Boolean) {
        targetValue = if (open) DrawerValue.Open else DrawerValue.Closed
        val start = fraction
        animation.snapTo(start)
        drag = null
        animation.animateTo(if (open) 1f else 0f, spring(dampingRatio = 1f, stiffness = 500f))
    }
}

/** Direction is resolved before claiming touches; child editors and horizontal
 * scrollers get first refusal. Consuming the drag cancels the row's pending tap. */
@Composable
internal fun Modifier.navigationHorizontalDrag(
    enabled: Boolean,
    pass: PointerEventPass = PointerEventPass.Main,
    canStart: (Float) -> Boolean = { true },
    canStartAt: (Offset) -> Boolean = { true },
    onStart: () -> Unit,
    onDrag: (Float) -> Unit,
    onEnd: (cancelled: Boolean, velocityPxPerSecond: Float) -> Unit,
): Modifier {
    val currentStart by rememberUpdatedState(onStart)
    val currentDrag by rememberUpdatedState(onDrag)
    val currentEnd by rememberUpdatedState(onEnd)
    val currentCanStart by rememberUpdatedState(canStart)
    val currentCanStartAt by rememberUpdatedState(canStartAt)
    return if (!enabled) this else pointerInput(pass) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = pass)
            if (!currentCanStartAt(down.position)) return@awaitEachGesture
            val velocity = VelocityTracker().apply { addPointerInputChange(down) }
            var claimed = false
            var total = 0f
            var cancelled = true
            var claimTimeMs = down.uptimeMillis
            var lastTimeMs = down.uptimeMillis
            var initialSign = 0f
            var reversed = false
            try {
                while (true) {
                    val event = awaitPointerEvent(pass = pass)
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (event.changes.any { it.id != down.id && it.pressed }) break
                    if (change.isConsumed) break
                    // Use Compose's movement accumulator and release handling:
                    // treating the stationary UP sample as movement kills a short flick.
                    velocity.addPointerInputChange(change)
                    val delta = change.position - down.position
                    if (!claimed) {
                        if (!change.pressed) { cancelled = false; break }
                        if (abs(delta.y) > viewConfiguration.touchSlop && abs(delta.y) >= abs(delta.x)) break
                        if (abs(delta.x) > viewConfiguration.touchSlop && abs(delta.x) > abs(delta.y) * 1.25f) {
                            if (!currentCanStart(delta.x)) break
                            claimed = true
                            claimTimeMs = down.uptimeMillis
                            initialSign = if (delta.x >= 0f) 1f else -1f
                            currentStart()
                        }
                    }
                    if (claimed) {
                        val step = delta.x - total
                        if (abs(step) > 2f && step * initialSign < 0f) reversed = true
                        total = delta.x
                        lastTimeMs = change.uptimeMillis
                        currentDrag(step)
                        change.consume()
                    }
                    if (!change.pressed) { cancelled = false; break }
                }
            } finally {
                if (claimed) {
                    var vx = if (cancelled) 0f else velocity.calculateVelocity().x
                    if (!cancelled && vx == 0f && !reversed && abs(total) > 0f) {
                        val elapsedMs = (lastTimeMs - claimTimeMs).coerceAtLeast(1L)
                        if (elapsedMs <= 500L) vx = total * 1000f / elapsedMs
                    }
                    currentEnd(cancelled, vx)
                }
            }
        }
    }
}


@Composable
internal fun AppRevealDrawer(
    state: RevealDrawerState,
    gesturesEnabled: Boolean,
    onDragStarted: () -> Unit,
    drawerContent: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val dark = isLobsterInDarkTheme()
    val drawerCanvas = if (dark) LobsterColors.DarkDrawerCanvas else LobsterColors.DrawerCanvas
    val pageSurface = if (dark) LobsterColors.DarkCanvas else LobsterColors.Canvas
    val drawerScrim = if (dark) LobsterColors.DarkDrawerScrim else LobsterColors.DrawerScrim
    val pageBorder = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val density = LocalDensity.current
    val gestureEnabled by rememberUpdatedState(gesturesEnabled)
    val startCallback by rememberUpdatedState(onDragStarted)
    BoxWithConstraints(Modifier.fillMaxSize().background(drawerCanvas)) {
        val width = minOf(maxWidth * 0.78f, 340.dp)
        val shadowRadius = minOf(48.dp, maxWidth * .122f)
        val widthPx = with(density) { width.toPx() }
        var start by remember { mutableFloatStateOf(0f) }
        var distance by remember { mutableFloatStateOf(0f) }
        Box(Modifier.fillMaxSize().navigationHorizontalDrag(
            enabled = true,
            canStart = { delta -> gestureEnabled && !state.isAnimationRunning && if (state.isOpen) delta < 0 else delta > 0 },
            onStart = { start = state.fraction; distance = 0f; startCallback() },
            onDrag = { delta -> distance += delta; state.dragTo(start + distance / widthPx) },
            onEnd = { cancelled, velocity ->
                val wasOpen = start > 0.5f
                val targetOpen = DrawerGesturePolicy.targetIsOpen(
                    width = width.value, wasOpen = wasOpen, translation = distance / density.density,
                    velocity = velocity / density.density, cancelled = cancelled)
                android.util.Log.d("LobsterRenderer", "Drawer drag released distance_dp=${distance / density.density} " +
                    "velocity_dp_s=${velocity / density.density} cancelled=$cancelled target_open=$targetOpen")
                if (!cancelled && targetOpen != wasOpen) LobsterHaptics.play(hapticView, LobsterHaptics.Event.DrawerSettled)
                scope.launch { state.settle(targetOpen) }
            },
        )) {
            Box(Modifier.width(width).fillMaxHeight().graphicsLayer {
                translationX = kotlin.math.round((state.fraction - 1f) * widthPx * .22f)
                clip = true
            }.then(if (!state.isOpenAndSettled) Modifier.clearAndSetSemantics {} else Modifier)
                .background(drawerCanvas).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
                drawerContent()
                if (!state.isOpenAndSettled) Box(Modifier.matchParentSize().pointerInput(Unit) {
                    awaitPointerEventScope { while (true) awaitPointerEvent() }
                })
            }
            val shadowColor = Color.Black.copy(alpha = if (dark) .65f else .28f)
            val fullPageCornerPx = with(density) { shadowRadius.toPx() }
            val fullPageShape = remember(fullPageCornerPx) { RevealPageShape(0f, fullPageCornerPx) }
            Box(Modifier.fillMaxSize().graphicsLayer {
                val progress = state.fraction
                translationX = kotlin.math.round(progress * widthPx)
                val cornerFactor = minOf(1f, progress * 6f)
                shape = when {
                    cornerFactor <= 0f -> RectangleShape
                    cornerFactor >= 1f -> fullPageShape
                    else -> RevealPageShape(0f, fullPageCornerPx * cornerFactor)
                }
                clip = cornerFactor > 0f
                shadowElevation = 24.dp.toPx() * progress
                ambientShadowColor = shadowColor
                spotShadowColor = shadowColor
            }.background(pageSurface).drawWithContent {
                drawContent()
                val progress = state.fraction
                if (progress > 0f) {
                    drawRect(drawerScrim.copy(alpha = drawerScrim.alpha * progress))
                    val inset = 0f
                    val strokeWidth = 0.5.dp.toPx()
                    val halfStroke = strokeWidth / 2f
                    val radius = (minOf(48.dp.toPx(), size.width * .122f) * minOf(1f, progress * 6f) - halfStroke).coerceAtLeast(0f)
                    // Strokes are centered on their path. Inset the entire outline
                    // so the page's rounded clip does not remove its outer half.
                    drawRoundRect(pageBorder.copy(alpha = pageBorder.alpha * progress),
                        topLeft = Offset(halfStroke, inset + halfStroke),
                        size = Size((size.width - strokeWidth).coerceAtLeast(0f),
                            (size.height - inset * 2 - strokeWidth).coerceAtLeast(0f)),
                        cornerRadius = CornerRadius(radius),
                        style = Stroke(strokeWidth))
                }
            }) {
                Box(Modifier.fillMaxSize()
                    .then(if (state.isOpen) Modifier.clearAndSetSemantics {} else Modifier)) { content() }
                if (state.isOpen) {
                    Box(Modifier.matchParentSize().clickable { scope.launch { state.close() } })
                }
            }
        }
    }
}

private data class RevealPageShape(val inset: Float, val radius: Float) : Shape {
    override fun createOutline(size: androidx.compose.ui.geometry.Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Rounded(RoundRect(0f, inset, size.width, (size.height - inset).coerceAtLeast(inset), CornerRadius(radius)))
}
