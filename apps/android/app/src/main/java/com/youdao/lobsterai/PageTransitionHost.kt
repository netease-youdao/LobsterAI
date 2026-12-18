package com.youdao.lobsterai

import android.util.Log
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.translate
import kotlinx.coroutines.CancellationException
import kotlin.coroutines.coroutineContext

// Content can defer expensive rows while the complete page, including its bars, moves.
internal val LocalPageTransitionReady = staticCompositionLocalOf { true }

private data class PageTarget(val route: String, val accountKey: String?, val searchDetail: Boolean = false, val visualKey: String = route)
private data class PageMotionPlan(val from: String, val to: String, val motion: PageMotion)

/** Animate only the current page. An outgoing page is never kept composed:
 * its effects, WebViews and recorder cleanup retain their original lifecycle.
 * A bounded cache of immutable drawings supplies return previews without
 * retaining compositions or effects. Account changes and peer replacements only fade.
 */
@Composable
internal fun PageTransitionHost(
    route: String, accountKey: String?, stateKey: String = route,
    animateRouteChange: Boolean = true, state: PageTransitionState? = null,
    onSearchBack: (() -> Unit)? = null, searchDetail: Boolean = false,
    onPageBack: (() -> Unit)? = null,
    backPreviewKey: String? = null,
    allowBackPreview: Boolean = true,
    resolveMotion: ((String, String) -> PageMotion)? = null,
    content: @Composable () -> Unit,
) {
    val target = PageTarget(route, accountKey, searchDetail, stateKey)
    val holder = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    val savedKeys = rememberSaveable { hashMapOf<String, String>() }
    var previousAccount by rememberSaveable { mutableStateOf(accountKey) }
    val scopedStateKey = "${accountKey.orEmpty()}:$stateKey"
    SideEffect {
        val discarded = PageStateRetention.discardedKeys(savedKeys, route, scopedStateKey, previousAccount != accountKey)
        discarded.forEach(holder::removeState)
        if (discarded.isNotEmpty()) Log.d("LobsterRenderer", "Page state released route=$route count=${discarded.size} retained=${savedKeys.size}")
        previousAccount = accountKey
    }
    var previous by remember { mutableStateOf(target) }
    var completedBackFrom by remember { mutableStateOf<PageTarget?>(null) }
    val skipCompletedBack = remember(target) { completedBackFrom == previous && target != previous }
    SideEffect { if (completedBackFrom != target) completedBackFrom = null }
    val plan = remember(target) {
        PageMotionPlan(previous.route, route,
            if (!animateRouteChange || skipCompletedBack) PageMotion.NONE
            else if (previous.accountKey != accountKey) PageMotion.RESET
            else resolveMotion?.invoke(previous.route, route)
                ?: PageTransitionPolicy.resolve(previous.route, route, false, previous.searchDetail, searchDetail))
    }
    val loginStep = plan.from.startsWith("LOGIN_") && plan.to.startsWith("LOGIN_") && plan.motion in setOf(PageMotion.FORWARD, PageMotion.BACK)
    val stackMotion = plan.motion in setOf(PageMotion.FORWARD, PageMotion.BACK)
    // Ordinary transitions retain display lists briefly. Search previews use an
    // immutable capture made before navigation, because disposed child layers
    // can otherwise be reused for the new page during a detail round trip.
    val layers = listOf(rememberGraphicsLayer(), rememberGraphicsLayer())
    val paintedTargets = remember { arrayOfNulls<PageTarget>(2) }
    var lastLayerIndex by remember { mutableStateOf(0) }
    val outgoingIndex = remember(target) { lastLayerIndex }
    val layerIndex = remember(target) { 1 - lastLayerIndex }
    val transitionState = state ?: remember(accountKey) { PageTransitionState() }
    val backGesture = remember(target) { RevealDrawerState() }
    val gestureScope = rememberCoroutineScope()
    val currentBack by rememberUpdatedState(onSearchBack ?: onPageBack)
    val previewAllowed by rememberUpdatedState(allowBackPreview)
    val background = MaterialTheme.colorScheme.background
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var resumeRevision by remember { mutableIntStateOf(0) }
    var settling by remember(target) { mutableStateOf(false) }
    var gestureDirection by remember(target) { mutableFloatStateOf(1f) }
    val currentTarget by rememberUpdatedState(target)
    val keyForPreview = backPreviewKey?.let { "${accountKey.orEmpty()}:$it" }
    val preview = if (route == "TASK_SEARCH") transitionState.searchSource else transitionState.preview(keyForPreview)
    val currentPreview by rememberUpdatedState(preview)
    DisposableEffect(transitionState, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) transitionState.clearPages()
            if (event == Lifecycle.Event.ON_RESUME) resumeRevision++
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); transitionState.clearPages() }
    }
    LaunchedEffect(accountKey, background, L10n.languageTag) { transitionState.clearPages() }
    var gestureWidth by remember { mutableStateOf(1f) }
    var viewportSize by remember { mutableStateOf(IntSize.Zero) }
    var gestureDistance by remember { mutableStateOf(0f) }
    val outgoingTarget = remember(target) { previous }
    val frozenOutgoing = remember(target) {
        transitionState.preview("${outgoingTarget.accountKey.orEmpty()}:${outgoingTarget.visualKey}")
    }
    val frozenLayer = rememberGraphicsLayer()
    SideEffect { lastLayerIndex = layerIndex }
    LaunchedEffect(target) {
        if ((outgoingTarget.route == "TASK_SEARCH" || outgoingTarget.searchDetail) && route != "TASK_SEARCH" && !searchDetail)
            transitionState.releaseSearchSource()
    }
    val progress = remember(target) { Animatable(if (plan.motion == PageMotion.NONE) 1f else 0f) }
    val isTransitionReady by remember(progress) { derivedStateOf { progress.value == 1f } }
    SideEffect { previous = target }
    LaunchedEffect(progress) {
        if (plan.motion == PageMotion.NONE) return@LaunchedEffect
        val reducedMotion = (coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f) == 0f
        if (reducedMotion) {
            progress.snapTo(1f)
            Log.d("LobsterRenderer", "Page transition skipped from=${plan.from} to=${plan.to} reason=system_animation_disabled")
            return@LaunchedEffect
        }
        Log.d("LobsterRenderer", "Page transition started from=${plan.from} to=${plan.to} motion=${plan.motion}")
        try {
            progress.animateTo(1f, if (loginStep) tween(280, easing = loginSpringCurve)
                else tween(if (stackMotion) 250 else 180, easing = FastOutSlowInEasing))
            Log.d("LobsterRenderer", "Page transition finished to=${plan.to}")
        } catch (cancelled: CancellationException) {
            // A newer navigation or page disposal cancels the old animation only.
            Log.d("LobsterRenderer", "Page transition cancelled from=${plan.from} to=${plan.to}")
            throw cancelled
        }
    }
    val density = LocalDensity.current
    val imeInsets = WindowInsets.ime
    val imeVisible by remember(imeInsets, density) { derivedStateOf { imeInsets.getBottom(density) > 0 } }
    LaunchedEffect(scopedStateKey, isTransitionReady, resumeRevision, background, L10n.languageTag, viewportSize) {
        if (isTransitionReady) {
            repeat(2) { withFrameNanos { } }
            transitionState.capturePage(scopedStateKey)
        }
    }
    suspend fun finishBack(cancelled: Boolean) {
        if (settling) return
        settling = true
        try {
            if (cancelled) backGesture.close()
            else if (previewAllowed && currentPreview != null && backGesture.fraction > 0f) {
                backGesture.open()
                if (currentTarget != target) return
                completedBackFrom = target
                currentBack?.invoke()
                // Guards can still reject a return (e.g. a submission began mid-drag).
                withFrameNanos { }
                if (currentTarget == target) {
                    completedBackFrom = null
                    backGesture.close()
                }
            } else {
                backGesture.close()
                if (currentTarget == target) currentBack?.invoke()
            }
        } finally { settling = false }
    }
    // Keep the handler enabled while its completion coroutine settles. Disabling
    // it here cancels the very back event that is finishing the animation.
    PredictiveBackHandler(enabled = currentBack != null && !imeVisible && isTransitionReady) { events ->
        try {
            events.collect {
                gestureDirection = if (it.swipeEdge == androidx.activity.BackEventCompat.EDGE_RIGHT) -1f else 1f
                if (previewAllowed && currentPreview != null) backGesture.dragTo(it.progress)
            }
            finishBack(false)
        } catch (cancelled: CancellationException) {
            withContext(NonCancellable) { backGesture.close() }
            throw cancelled
        }
    }
    val edgeWidth = with(density) { 28.dp.toPx() }
    val headerBottom = WindowInsets.safeDrawing.getTop(density) + with(density) { 56.dp.toPx() }
    val rtl = androidx.compose.ui.platform.LocalLayoutDirection.current == androidx.compose.ui.unit.LayoutDirection.Rtl
    val startDirection = if (rtl) -1f else 1f
    // Observe from the page parent in the Initial pass so controls in the edge strip still receive taps,
    // while embedded WebViews/AndroidViews cannot swallow a rightward edge swipe.
    Box(Modifier.fillMaxSize().navigationHorizontalDrag(
        enabled = currentBack != null && !imeVisible && isTransitionReady && !settling,
        pass = PointerEventPass.Initial,
        canStartAt = { down ->
            val fromStart = if (rtl) gestureWidth - down.x else down.x
            fromStart in 0f..edgeWidth && down.y >= headerBottom
        },
        canStart = { delta -> delta * startDirection > 0 && !backGesture.isAnimationRunning },
        onStart = { gestureDistance = 0f; gestureDirection = startDirection },
        onDrag = { delta ->
            gestureDistance = (gestureDistance + delta * startDirection).coerceAtLeast(0f)
            if (previewAllowed && currentPreview != null) backGesture.dragTo(gestureDistance / gestureWidth)
        },
        onEnd = { cancelled, velocity ->
            val commit = !cancelled && (gestureDistance >= gestureWidth * 0.23f || velocity * startDirection >= 900f)
            gestureScope.launch { finishBack(!commit) }
        },
    ).onSizeChanged {
        if (viewportSize != IntSize.Zero && viewportSize != it) transitionState.clearPages()
        viewportSize = it
        gestureWidth = it.width.toFloat().coerceAtLeast(1f)
    }.graphicsLayer {
        val fraction = progress.value
        alpha = if (plan.motion == PageMotion.RESET) fraction else 1f
        clip = true
    }.drawWithContent {
        val incoming = layers[layerIndex]
        val outgoing = if (frozenOutgoing != null) frozenLayer.apply {
            clip = false
            shadowElevation = 0f
            record {
                drawRect(background)
                drawImage(frozenOutgoing, dstSize = IntSize(size.width.toInt(), size.height.toInt()))
            }
        } else layers[outgoingIndex]
        incoming.clip = false
        incoming.shadowElevation = 0f
        incoming.record {
            drawRect(background)
            this@drawWithContent.drawContent()
        }
        paintedTargets[layerIndex] = target
        transitionState.currentLayer = incoming
        transitionState.currentKey = scopedStateKey
        val canSlide = !loginStep && stackMotion && progress.value < 1f &&
            (frozenOutgoing != null || paintedTargets[outgoingIndex] == outgoingTarget) && outgoingTarget.accountKey == accountKey
        clipRect {
            if (backGesture.fraction > 0f && preview != null) {
                drawRect(background)
                drawImage(preview, dstSize = IntSize(size.width.toInt(), size.height.toInt()))
                drawBackSurface(incoming, backGesture.fraction, gestureDirection)
            } else if (canSlide && plan.motion == PageMotion.FORWARD) {
                drawLayer(outgoing)
                translate(left = size.width * (1f - progress.value)) { drawLayer(incoming) }
            } else if (canSlide && plan.motion == PageMotion.BACK) {
                drawLayer(incoming)
                drawBackSurface(outgoing, progress.value)
            } else {
                drawLayer(incoming)
            }
        }
    }) {
        // The key changes synchronously with the route, not at animation completion.
        CompositionLocalProvider(LocalPageTransitionReady provides isTransitionReady) {
            key(route, accountKey) {
                holder.SaveableStateProvider(scopedStateKey) {
                    if (loginStep) Box(Modifier.fillMaxSize().graphicsLayer {
                        alpha = progress.value
                        val direction = if (plan.motion == PageMotion.FORWARD) 1f else -1f
                        translationX = direction * 22.dp.toPx() * (1f - progress.value)
                    }) { content() } else content()
                }
            }
        }

    }
}

/** Decorate the moving full-page surface only; the underlay/scrim stay fixed. */
private fun DrawScope.drawBackSurface(layer: GraphicsLayer, progress: Float, direction: Float = 1f) {
    val p = progress.coerceIn(0f, 1f)
    val reveal = (p * size.width / 64.dp.toPx()).coerceIn(0f, 1f)
    drawRect(Color.Black.copy(alpha = 0.10f * (1f - p)))
    layer.setRoundRectOutline(cornerRadius = minOf(36.dp.toPx(), size.width * 0.10f) * reveal)
    layer.clip = true
    layer.shadowElevation = 18.dp.toPx() * reveal * (1f - p)
    translate(left = size.width * p * direction) { drawLayer(layer) }
}
