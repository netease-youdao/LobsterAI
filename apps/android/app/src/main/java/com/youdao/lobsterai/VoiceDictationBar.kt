package com.youdao.lobsterai

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.util.Locale

@Composable
internal fun VoiceDictationBar(
    phase: VoiceInputPhase, startedAt: Long, level: () -> Float, empty: Boolean,
    cancel: () -> Unit, finish: () -> Unit,
) {
    val reduceMotion = android.os.Build.VERSION.SDK_INT >= 26 && !android.animation.ValueAnimator.areAnimatorsEnabled()
    val recording = phase == VoiceInputPhase.RECORDING
    val currentLevel by rememberUpdatedState(level)
    val samples = remember(startedAt) { mutableStateListOf<Float>() }
    var seconds by remember(startedAt) { mutableIntStateOf(0) }
    LaunchedEffect(recording, startedAt) {
        var smoothed = 0f
        while (recording) {
            val next = currentLevel().coerceIn(0f, 1f)
            smoothed += (next - smoothed) * if (next > smoothed) .58f else .24f
            if (samples.size >= 72) samples.removeAt(0)
            samples.add(smoothed)
            seconds = ((SystemClock.elapsedRealtime() - startedAt) / 1000).toInt().coerceIn(0, 60)
            delay(60)
        }
    }
    val color = MaterialTheme.colorScheme.onSurface
    Row(Modifier.fillMaxWidth().heightIn(min = if (empty) 52.dp else 44.dp).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        IconButton(onClick = cancel, modifier = Modifier.size(40.dp, 44.dp).semantics {
            contentDescription = L10n.source("取消录音")
        }) {
            Box(Modifier.size(32.dp).background(color.copy(alpha = .07f), CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.Close, 14.dp)
            }
        }
        if (recording) {
            Canvas(Modifier.weight(1f).height(28.dp).semantics { contentDescription = L10n.source("正在收音") }) {
                val step = 5.5.dp.toPx()
                val width = 2.5.dp.toPx()
                val count = ((size.width + 3.dp.toPx()) / step).toInt().coerceAtLeast(1)
                val origin = (size.width - width - (count - 1) * step).coerceAtLeast(0f)
                for (i in 0 until count) {
                    val relative = i.toFloat() / (count - 1).coerceAtLeast(1)
                    val value = if (reduceMotion) {
                        (samples.lastOrNull() ?: 0f) * (1 - kotlin.math.abs(2 * relative - 1) * .72f)
                    } else samples.getOrNull(samples.size - count + i) ?: 0f
                    val active = value > .01f
                    val height = if (active) (4.5f + 19.5f * value).dp.toPx() else width
                    val half = (height - width) / 2
                    val x = origin + i * step + width / 2
                    val fade = minOf(relative / .08f, (1 - relative) / .04f, 1f)
                    val opacity = if (active) .44f + .48f * value else .24f
                    drawLine(color.copy(alpha = opacity * fade),
                        Offset(x, center.y - half), Offset(x, center.y + half + .01f),
                        strokeWidth = 2.5.dp.toPx(), cap = StrokeCap.Round)
                }
            }
            Text(String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60), fontSize = 13.5.sp, fontWeight = FontWeight.Medium,
                color = if (seconds >= 50) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
        } else Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Text(L10n.source("正在识别…"), fontSize = 14.5.sp, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        IconButton(onClick = finish, enabled = recording, modifier = Modifier.size(40.dp, 44.dp).semantics {
            contentDescription = L10n.source(if (recording) "完成录音" else "正在识别…")
        }) {
            Box(Modifier.size(32.dp).background(color, CircleShape), contentAlignment = Alignment.Center) {
                val foreground = MaterialTheme.colorScheme.surface
                if (recording) LobsterIcon(LobsterIconName.Check, 14.dp, tint = foreground)
                else CircularProgressIndicator(Modifier.size(15.dp), color = foreground, strokeWidth = 2.dp)
            }
        }
    }
}
