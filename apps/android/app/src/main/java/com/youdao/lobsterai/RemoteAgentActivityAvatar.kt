package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay

@Composable
internal fun RemoteAgentActivityAvatar(icon: String?, mainAgent: Boolean, snapshot: RemoteAgentActivitySnapshot,
    cloud: Boolean = false, completedHighlight: (Boolean) -> Unit = {}) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var foreground by remember(lifecycle) { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, _ -> foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val tracker = remember(foreground) { RemoteAgentActivityTransition() }
    val callback by rememberUpdatedState(completedHighlight)
    var completed by remember { mutableStateOf(false) }
    LaunchedEffect(snapshot.runId, snapshot.phase, foreground) {
        completed = foreground && tracker.update(snapshot).complete
        callback(completed)
        if (completed) {
            delay(1_200)
            completed = false
            callback(false)
        }
    }
    Box(Modifier.size(28.dp).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        if (cloud) Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.primary.copy(alpha = .14f), CircleShape),
            contentAlignment = Alignment.Center) { LobsterIcon(LobsterIconName.CloudFilled, 15.dp, tint = MaterialTheme.colorScheme.primary) }
        else AgentAvatarIcon(icon, 28.dp, mainAgent)
        val badge = when {
            completed -> "✓" to RemoteDevicePalette.online
            snapshot.phase in setOf(RemoteAgentActivityPhase.FAILED, RemoteAgentActivityPhase.INTERRUPTED) -> "!" to MaterialTheme.colorScheme.error
            snapshot.phase == RemoteAgentActivityPhase.WAITING -> "!" to LobsterColors.CatalogWarning
            else -> null
        }
        if (badge != null) Box(Modifier.align(Alignment.BottomEnd).offset(x = 2.dp, y = 2.dp).size(14.dp)
            .background(badge.second, CircleShape).border(1.dp, MaterialTheme.colorScheme.surface, CircleShape),
            contentAlignment = Alignment.Center) { Text(badge.first, color = Color.White, fontSize = 9.sp, lineHeight = 10.sp) }
    }
}
