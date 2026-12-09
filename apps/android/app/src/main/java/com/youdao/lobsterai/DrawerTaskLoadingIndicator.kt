package com.youdao.lobsterai

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** Matches the iOS drawer: 15pt box, 270-degree arc, 1.5pt round stroke, 800ms turn. */
@Composable
internal fun DrawerTaskLoadingIndicator(color: Color, active: Boolean = true) {
    val angle = if (active) {
        val transition = rememberInfiniteTransition(label = "drawer-task")
        transition.animateFloat(0f, 360f,
            infiniteRepeatable(tween(800, easing = LinearEasing)), label = "drawer-task-angle").value
    } else 0f
    val label = L10n.source("执行中")
    Canvas(Modifier.size(15.dp).semantics { contentDescription = label }) {
        val stroke = 1.5.dp.toPx()
        drawArc(color, angle - 90f, 270f, false, Offset(stroke / 2, stroke / 2),
            Size(size.width - stroke, size.height - stroke), style = Stroke(stroke, cap = StrokeCap.Round))
    }
}
