package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

@Composable
internal fun RemoteSessionDeleteConfirmation(
    session: RemoteSessionSummary, busy: Boolean, onDismiss: () -> Unit, onDelete: () -> Unit, message: String? = null,
) {
    val isRunning = session.runStatus in setOf("queued", "running", "cancelling")
    LobsterDialog(
        onDismissRequest = { if (!busy) onDismiss() },
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            color = modalSurfaceColor(),
            border = BorderStroke(1.dp, modalBorderColor()),
            tonalElevation = 0.dp,
        ) {
            Column(
                Modifier.padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(24.dp),
            ) {
                Box(Modifier.fillMaxWidth().heightIn(min = 44.dp), contentAlignment = Alignment.Center) {
                    Text(if (isRunning) "停止并删除任务？" else "删除任务？",
                        color = if (isLobsterInDarkTheme()) Color.White else MaterialTheme.colorScheme.onSurface,
                        style = LobsterTypography.SectionTitle)
                    LobsterSheetCloseButton(
                        description = L10n.source("关闭"),
                        onClick = onDismiss,
                        modifier = Modifier.align(Alignment.CenterEnd),
                        enabled = !busy,
                    )
                }
                Text(message ?: "将同步删除手机和电脑上的任务记录，电脑中的文件会保留。",
                    modifier = Modifier.fillMaxWidth(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    style = LobsterTypography.Body)
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Surface(
                        modifier = Modifier.weight(1f).height(52.dp).clickable(
                            enabled = !busy,
                            onClick = { onDismiss() },
                        ),
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text("取消", style = LobsterTypography.ButtonLabel)
                        }
                    }
                    Surface(
                        modifier = Modifier.weight(1f).height(52.dp).clickable(
                            enabled = !busy,
                            onClick = { onDelete() },
                        ),
                        shape = RoundedCornerShape(12.dp),
                        color = MaterialTheme.colorScheme.error,
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(if (busy) "提交中…"
                                else if (isRunning) "停止并删除" else "删除",
                                color = Color.White,
                                style = LobsterTypography.CardTitle)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun RemoteSessionMenuSurface(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val menuShape = RoundedCornerShape(16.dp)
    val menuBackground = modalSurfaceColor()
    val menuBorder = modalBorderColor()
    Box(modifier) {
        // SwiftUI lobsterModalSurface: black 24% * 65% (~15.6%), radius 22, y-offset 10.
        Box(
            Modifier
                .matchParentSize()
                .offset(y = 10.dp)
                .shadow(
                    elevation = 22.dp,
                    shape = menuShape,
                    ambientColor = Color.Black.copy(alpha = 0.156f),
                    spotColor = Color.Black.copy(alpha = 0.156f),
                ),
        )
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .border(BorderStroke(0.5.dp, menuBorder), menuShape),
            shape = menuShape,
            color = menuBackground,
            tonalElevation = 0.dp,
        ) {
            content()
        }
    }
}

@Composable
internal fun RemoteSessionDeleteMenuRow(enabled: Boolean, unavailableReason: String? = null, onClick: () -> Unit) {
    val foreground = if (enabled) LobsterColors.Notification else drawerPalette().secondary
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 50.dp)
            .clickable(enabled = enabled, onClick = onClick)
            .semantics { if (unavailableReason != null) stateDescription = unavailableReason }
            .padding(horizontal = 17.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.Trash, 19.dp, tint = foreground)
            }
            Text("删除", color = foreground, style = LobsterTypography.ButtonLabel)
        }
        if (!enabled && !unavailableReason.isNullOrBlank()) {
            Text(
                unavailableReason,
                color = drawerPalette().secondary,
                style = LobsterTypography.Caption,
                modifier = Modifier.padding(start = 17.dp, end = 17.dp, bottom = 12.dp),
            )
        }
    }
}
