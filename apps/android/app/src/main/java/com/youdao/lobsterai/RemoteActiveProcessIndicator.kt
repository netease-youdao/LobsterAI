package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import android.os.SystemClock
import androidx.compose.animation.core.*
import androidx.compose.runtime.*
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.delay
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import android.view.accessibility.AccessibilityManager
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlin.math.cos
import kotlin.math.PI
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private val thinkingPhases = listOf("正在思考", "正在分析", "正在梳理要点", "正在规划下一步", "正在推进")

@Composable
internal fun RemoteActiveProcessIndicator(
    label: String = "正在处理", waitingForFirstOutput: Boolean = false, startedAt: Long? = null,
    awaitingRunStart: Boolean = false, progress: Any? = null,
    awaitingRunStartLabel: String = "正在等待 AI 引擎就绪…", statusOverride: String? = null, animating: Boolean = true,
) {
    val origin = remember(waitingForFirstOutput, animating) { SystemClock.elapsedRealtime() }
    val silenceAnchor = remember(progress, animating) { SystemClock.elapsedRealtime() }
    val phaseAnchor = remember(statusOverride, awaitingRunStart, animating) { SystemClock.elapsedRealtime() }
    var age by remember(origin) { mutableLongStateOf(0L) }
    var elapsed by remember(startedAt) { mutableLongStateOf(0L) }
    LaunchedEffect(origin, startedAt, statusOverride) {
        while (animating && statusOverride == null && (waitingForFirstOutput || startedAt != null)) {
            age = SystemClock.elapsedRealtime() - origin
            elapsed = startedAt?.let { (System.currentTimeMillis() - it) / 1000 } ?: 0
            delay(200)
        }
    }
    val reduced = (rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f) == 0f
    val title = L10n.source(when {
        statusOverride != null -> statusOverride
        awaitingRunStart && age >= 2000 -> awaitingRunStartLabel
        !waitingForFirstOutput -> label
        animating && origin + age - silenceAnchor >= 30000 -> "模型仍在响应，请耐心等待…"
        !animating || reduced -> thinkingPhases.first()
        else -> thinkingPhases[((origin + age - phaseAnchor).coerceAtLeast(0L) / 2200 % thinkingPhases.size).toInt()]
    })
    val transition = rememberInfiniteTransition(label = "activity")
    val pulse = if (!animating || reduced) 1f else transition.animateFloat(0f, 1f,
        infiniteRepeatable(tween(900, easing = Easing { t -> ((1 - cos(PI * t)) / 2).toFloat() }), RepeatMode.Reverse), label = "breathing").value
    val sweep = if (!animating || reduced) 0f else transition.animateFloat(-.35f, 1.35f,
        infiniteRepeatable(tween(2400, easing = LinearEasing)), label = "sweep").value
    val dark = isLobsterInDarkTheme()
    val base = if (reduced) MaterialTheme.colorScheme.onSurfaceVariant else if (dark) Color(0xFF8B8FA3) else Color(0xFF808080)
    val dot = if (dark) Color(0xFF60A5FA) else Color(0xFF3B82F6)
    val highlight = MaterialTheme.colorScheme.onSurface
    val statusSemantics = if (statusOverride == null && waitingForFirstOutput && origin + age - silenceAnchor < 30000 && !(awaitingRunStart && age >= 2000)) {
        val thinking = L10n.source("正在思考")
        Modifier.clearAndSetSemantics { contentDescription = thinking }
    } else Modifier
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (animating) Box(Modifier.size(8.dp).graphicsLayer {
            alpha = if (reduced) .7f else .35f + .55f * pulse
            scaleX = .8f + .2f * pulse
            scaleY = scaleX
        }.background(dot, CircleShape))
        val textStyle = LobsterTypography.SecondaryBody
        var width by remember { mutableFloatStateOf(1f) }
        Text(title, modifier = Modifier.weight(1f, fill = false).then(statusSemantics),
            maxLines = 1, overflow = TextOverflow.Ellipsis, onTextLayout = { width = it.size.width.toFloat().coerceAtLeast(1f) },
            style = if (!animating || reduced) textStyle.copy(color = base) else textStyle.copy(brush = Brush.linearGradient(
                listOf(base, highlight, base), start = Offset(width * (sweep - .18f), 0f), end = Offset(width * (sweep + .18f), 0f))))
        if (elapsed > 0) {
            val duration = when {
                elapsed < 60 -> "${elapsed}s"
                elapsed < 3600 -> "${elapsed / 60}m ${elapsed % 60}s"
                else -> "${elapsed / 3600}h ${elapsed / 60 % 60}m"
            }
            Text(duration, Modifier.clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = LobsterTypography.Caption.copy(fontFeatureSettings = "tnum"))
        }
    }
}

// Apple's CJK fallback keeps these glyphs upright in otherwise italic text.
private val uprightThinkingGlyphs = Regex("""[\p{IsHan}\p{IsHiragana}\p{IsKatakana}\p{IsHangul}\u3000-\u303f\uff01-\uff60]+""")

@Composable
internal fun LiveThinkingPreview(body: String, modifier: Modifier = Modifier) {
    val full = remember(body) { body.trim().split(Regex("[\\s\\p{Z}]+")).joinToString(" ") }
    val ends = remember(full) {
        RemoteMarkdownReveal.ends(android.text.SpannableString(full))
    }
    val count = ends.lastIndex
    var shown by remember { mutableIntStateOf(minOf(count, 4)) }
    val accessibility = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var accessible by remember(accessibility) { mutableStateOf(accessibility.isTouchExplorationEnabled) }
    DisposableEffect(accessibility) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { accessible = it }
        accessibility.addTouchExplorationStateChangeListener(listener)
        onDispose { accessibility.removeTouchExplorationStateChangeListener(listener) }
    }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateFlow.collectAsState()
    val instant = accessible || !lifecycle.isAtLeast(Lifecycle.State.RESUMED) || (rememberCoroutineScope().coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f) == 0f
    LaunchedEffect(count, instant) {
        val start = shown.coerceAtMost(count)
        val delta = count - start
        if (instant || delta == 0) {
            shown = count
            return@LaunchedEffect
        }
        val raw = 78 + delta * 1.05
        val rate = if (raw <= 240) raw else 240 + sqrt((raw - 240) * 42)
        val seconds = maxOf(.08, delta / rate)
        val anchor = withFrameNanos { it }
        while (shown != count) withFrameNanos { time ->
            val t = ((time - anchor) / (seconds * 1e9)).coerceIn(0.0, 1.0)
            shown = start + (delta * (1 - (1 - t).pow(1.3))).roundToInt()
        }
    }
    val styled = remember(full) {
        buildAnnotatedString {
            append(full)
            uprightThinkingGlyphs.findAll(full).forEach { match ->
                addStyle(SpanStyle(fontStyle = FontStyle.Normal), match.range.first, match.range.last + 1)
            }
        }
    }
    fun tail(n: Int): AnnotatedString = if (n <= 220) styled.subSequence(0, ends[n])
        else AnnotatedString("…") + styled.subSequence(ends[n - 220], ends[n])
    val style = LobsterTypography.SecondaryBody.copy(
        fontStyle = androidx.compose.ui.text.font.FontStyle.Italic,
        fontSynthesis = androidx.compose.ui.text.font.FontSynthesis.None,
    )
    val finalTail = tail(count)
    Box(modifier.clearAndSetSemantics { contentDescription = finalTail.text }) {
        Text(finalTail, Modifier.graphicsLayer { alpha = 0f }, style = style, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(tail(if (instant) count else shown.coerceIn(0, count)), Modifier.matchParentSize(), style = style,
            color = processTextColor(), maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}
