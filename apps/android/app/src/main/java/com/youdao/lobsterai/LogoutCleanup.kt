package com.youdao.lobsterai

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Survives activity recreation so a new login cannot race the old owner's file deletion. */
internal object LogoutCleanup {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val active = MutableStateFlow(false)
    val running = active.asStateFlow()

    fun start(deleteFiles: () -> Unit) {
        if (!active.compareAndSet(false, true)) return
        scope.launch {
            try {
                deleteFiles()
            } finally {
                active.value = false
            }
        }
    }
}

@Composable
internal fun LogoutCleanupGate(content: @Composable () -> Unit) {
    val running by LogoutCleanup.running.collectAsState()
    Box(Modifier.fillMaxSize()) {
        Box(if (running) Modifier.onPreviewKeyEvent { true }.clearAndSetSemantics {} else Modifier) { content() }
        if (running) {
            BackHandler {}
            Box(Modifier.matchParentSize().pointerInput(Unit) { detectTapGestures {} })
            var showProgress by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) {
                delay(300)
                showProgress = true
            }
            if (showProgress) ModalLoadingDialog(L10n.text("profile.logout.progress"))
        }
    }
}
