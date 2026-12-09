package com.youdao.lobsterai

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.progressSemantics
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** Matches iOS: eight fading spokes in a 20dp box, completing a cycle every 800ms. */
@Composable
internal fun LobsterActivityIndicator(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    // Compose's animation clock respects the system animator duration scale.
    val transition = rememberInfiniteTransition(label = "lobster-loading")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(800, easing = LinearEasing)),
        label = "lobster-loading-phase",
    )
    val label = L10n.source("正在加载")
    LobsterIndicatorSpokes(phase, modifier.progressSemantics().semantics { contentDescription = label }, color)
}

@Composable
internal fun LobsterIndicatorSpokes(
    phase: Float,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    Canvas(modifier.size(20.dp)) {
        val unit = size.minDimension / 20f
        repeat(8) { index ->
            val age = (phase - index / 8f + 1f) % 1f
            val opacity = 0.18f + 0.82f * (1f - age)
            rotate(index * 45f) {
                drawLine(
                    color = color.copy(alpha = color.alpha * opacity),
                    start = Offset(center.x, center.y - 8.25f * unit),
                    end = Offset(center.x, center.y - 5.25f * unit),
                    strokeWidth = 2.5f * unit,
                    cap = StrokeCap.Round,
                )
            }
        }
    }
}
