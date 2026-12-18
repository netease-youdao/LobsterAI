package com.youdao.lobsterai

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.pullToRefresh
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LobsterPullToRefresh(
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    headerHeight: Dp = LocalNavigationContentTop.current,
    content: @Composable BoxScope.() -> Unit,
) {
    val state = rememberPullToRefreshState()
    val reveal = 64.dp
    Box(modifier.clipToBounds().pullToRefresh(
        isRefreshing = isRefreshing, state = state, enabled = enabled,
        threshold = reveal, onRefresh = onRefresh,
    )) {
        Box(Modifier.fillMaxSize().offset {
            IntOffset(0, (reveal.toPx() * state.distanceFraction).roundToInt())
        }, content = content)
        val fraction = state.distanceFraction
        if (fraction > 0f) {
            Box(Modifier.align(Alignment.TopCenter).padding(top = headerHeight).graphicsLayer {
                translationY = (reveal.toPx() * fraction - size.height) / 2f
                alpha = fraction.coerceIn(0f, 1f)
            }) {
                if (isRefreshing) LobsterActivityIndicator()
                else LobsterIndicatorSpokes(phase = fraction)
            }
        }
    }
}
