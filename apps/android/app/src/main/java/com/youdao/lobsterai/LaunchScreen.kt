package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/** Keep the launch canvas continuous as the system splash hands off to the first page. */
@Composable
internal fun LaunchScreen() {
    Box(Modifier.fillMaxSize().background(if (isLobsterInDarkTheme()) LobsterColors.DarkCanvas else LobsterColors.Canvas))
}
