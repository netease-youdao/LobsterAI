package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

@Composable
internal fun RemoteCompletedUnreadDot(modifier: Modifier = Modifier, failed: Boolean = false) {
    val label = if (failed) L10n.source("执行失败") else L10n.source("已完成，未查看")
    val color = if (failed) androidx.compose.material3.MaterialTheme.colorScheme.error else if (isLobsterInDarkTheme()) LobsterColors.DarkCompletedUnread else LobsterColors.CompletedUnread
    Box(modifier.size(8.dp).background(color, CircleShape).semantics { contentDescription = label })
}
