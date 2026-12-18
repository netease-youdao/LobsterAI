package com.youdao.lobsterai

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/** One retained task scroller, with menu/account chrome outside it when space permits. */
@Composable
internal fun DrawerContentLayout(
    hasAgentContent: Boolean,
    modifier: Modifier = Modifier,
    menu: @Composable () -> Unit,
    account: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val scroll = rememberScrollState()
    var menuHeight by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val minimumAgentViewport = with(density) { (176.dp * fontScale).roundToPx() }
    val indicatorColor = drawerPalette().accountSecondary
    val indicatorAlpha by animateFloatAsState(
        if (scroll.isScrollInProgress && scroll.maxValue > 0) 0.45f else 0f,
        animationSpec = tween(150), label = "drawerScrollIndicator",
    )
    Column(modifier.fillMaxSize().padding(top = 2.dp)) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            // Use measured text height, so narrow windows and large fonts cannot
            // leave the Agent list with only a sliver of usable space.
            val pinsMenu = constraints.maxHeight - menuHeight >= minimumAgentViewport
            val header: @Composable () -> Unit = {
                Column(Modifier.fillMaxWidth().onSizeChanged { menuHeight = it.height }) { menu() }
            }
            val minContentHeight = if (pinsMenu) {
                with(density) { (constraints.maxHeight - menuHeight).coerceAtLeast(0).toDp() }
            } else 0.dp
            Column(Modifier.fillMaxSize()) {
                if (pinsMenu) header()
                Column(Modifier.weight(1f).fillMaxWidth().drawWithContent {
                    drawContent()
                    if (indicatorAlpha > 0f && scroll.maxValue > 0 && size.height > 0f) {
                        val contentHeight = size.height + scroll.maxValue
                        val thumbHeight = (size.height * size.height / contentHeight)
                            .coerceIn(minOf(24.dp.toPx(), size.height), size.height)
                        val top = (size.height - thumbHeight) * scroll.value / scroll.maxValue
                        drawRoundRect(indicatorColor.copy(alpha = indicatorAlpha),
                            topLeft = Offset(size.width - 4.dp.toPx(), top),
                            size = Size(2.dp.toPx(), thumbHeight), cornerRadius = CornerRadius(1.dp.toPx()))
                    }
                }.verticalScroll(scroll)) {
                    if (!pinsMenu) header()
                    // Keep this call at the same composition position across
                    // size changes: Agent paging effects and expansion state survive.
                    if (hasAgentContent) {
                        content()
                    } else {
                        Box(Modifier.fillMaxWidth().heightIn(min = minContentHeight),
                            contentAlignment = Alignment.Center) {
                            content()
                        }
                    }
                }
            }
        }
        account()
    }
}
