package com.youdao.lobsterai

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer

internal val RemoteActivityLayout.Kind.icon: LobsterIconName? get() = when (this) {
    RemoteActivityLayout.Kind.Command -> LobsterIconName.ActivityCommand
    RemoteActivityLayout.Kind.Read -> LobsterIconName.ActivityRead
    RemoteActivityLayout.Kind.Edit -> LobsterIconName.ActivityEdit
    RemoteActivityLayout.Kind.Search -> LobsterIconName.ActivitySearch
    RemoteActivityLayout.Kind.Web -> LobsterIconName.ActivityWeb
    RemoteActivityLayout.Kind.Media -> LobsterIconName.ActivityMedia
    RemoteActivityLayout.Kind.Agent -> LobsterIconName.ActivityAgent
    RemoteActivityLayout.Kind.Todo -> LobsterIconName.ActivityTodo
    RemoteActivityLayout.Kind.Schedule -> LobsterIconName.ActivitySchedule
    RemoteActivityLayout.Kind.Tool -> LobsterIconName.ActivityTool
    RemoteActivityLayout.Kind.Thinking -> LobsterIconName.ActivityThinking
}

@Composable
internal fun Modifier.liveStepHighlight(active: Boolean): Modifier {
    if (!active) return this
    val highlight = MaterialTheme.colorScheme.onSurface
    val transition = rememberInfiniteTransition(label = "active step")
    val phase by transition.animateFloat(-.35f, 1.35f,
        infiniteRepeatable(tween(2400, easing = LinearEasing)), label = "text highlight")
    return graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
        drawContent()
        if (size.width > 0f) {
            val center = phase * size.width
            val radius = .18f * size.width
            drawRect(Brush.horizontalGradient(listOf(Color.Transparent, highlight, Color.Transparent),
                startX = center - radius, endX = center + radius), blendMode = BlendMode.SrcAtop)
        }
    }
}
