package com.youdao.lobsterai

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun drawerAttentionColor() = if (isLobsterInDarkTheme()) Color(0xFFFBBF24) else Color(0xFFF59E0B)

@Composable
internal fun DrawerPendingBadge() {
    val dark = isLobsterInDarkTheme()
    val dot = drawerAttentionColor()
    Row(Modifier.background(dot.copy(alpha = if (dark) .16f else .12f), CircleShape)
        .padding(horizontal = 6.5.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.size(4.5.dp).background(dot, CircleShape))
        Text(L10n.source("待确认"), color = if (dark) dot else Color(0xFFB45309),
            style = LobsterTypography.Caption.copy(fontSize = 11.sp, fontWeight = FontWeight.Medium), maxLines = 1)
    }
}

@Composable
internal fun DrawerFailureBadge(size: Dp = 13.dp) {
    val fill = if (isLobsterInDarkTheme()) Color(0xFFF87171) else Color(0xFFDC2626)
    val label = L10n.source("执行失败")
    Canvas(Modifier.size(size).semantics { contentDescription = label }) {
        val unit = this.size.minDimension
        drawCircle(fill)
        drawLine(Color.White, Offset(unit * .5f, unit * .24f), Offset(unit * .5f, unit * .54f),
            strokeWidth = unit * .12f, cap = StrokeCap.Round)
        drawCircle(Color.White, unit * .07f, Offset(unit * .5f, unit * .73f))
    }
}

@Composable
internal fun DrawerPin(pinned: Boolean, size: Dp, color: Color, label: String?) {
    Icon(painterResource(if (pinned) R.drawable.drawer_pushpin_filled else R.drawable.drawer_pushpin), label,
        modifier = Modifier.size(size).rotate(if (pinned) 35f else 0f), tint = color)
}
