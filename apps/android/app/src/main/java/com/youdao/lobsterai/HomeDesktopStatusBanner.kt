package com.youdao.lobsterai

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun HomeDesktopStatusBanner(
    availability: DesktopTaskAvailability, cloud: Boolean, other: Boolean,
    highlighted: Boolean, retrying: Boolean,
    switch: () -> Unit, connect: () -> Unit, retry: () -> Unit,
) {
    val dark = isLobsterInDarkTheme()
    val stacked = LocalDensity.current.fontScale >= 1.5f
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val attention = if (dark) Color(0xFFFBBF24) else Color(0xFFF59E0B)
    val shape = RoundedCornerShape(16.dp)
    val highlight by animateFloatAsState(if (highlighted) 1f else 0f,
        tween(if (highlighted) 140 else 280), label = "statusHighlight")
    val status: @Composable (Modifier) -> Unit = { modifier ->
        Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val icon = when (availability) {
                DesktopTaskAvailability.MISSING -> LobsterIconName.Computer
                DesktopTaskAvailability.NETWORK -> LobsterIconName.WifiOff
                else -> LobsterIconName.AlertCircleFilled
            }
            Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                LobsterIcon(icon, 19.dp, tint = if (availability == DesktopTaskAvailability.MISSING) supportingIconColor() else attention)
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(L10n.source(availability.title), style = LobsterTypography.Emphasis.copy(fontSize = 14.5.sp, lineHeight = 18.sp,
                    fontWeight = FontWeight.SemiBold), color = titleTextColor(), maxLines = if (stacked) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
                Text(L10n.source(availability.subtitle(cloud, other)), style = LobsterTypography.Caption,
                    color = if (dark) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText,
                    maxLines = if (stacked) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
    val actions: @Composable () -> Unit = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (availability != DesktopTaskAvailability.NETWORK && (cloud || other))
                StatusAction("切换", primary = false, onClick = switch)
            if (availability == DesktopTaskAvailability.MISSING)
                StatusAction("去连接", primary = true, onClick = connect)
            else StatusAction("重试", primary = true, busy = retrying, onClick = retry)
        }
    }
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        val card = Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
            .homeSoftShadow(16.dp, Color.Black.copy(alpha = if (dark) .21f else .03375f), 8.dp, 2.dp)
            .background(if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface, shape)
            .border((.5f + .75f * highlight).dp, androidx.compose.ui.graphics.lerp(border, attention.copy(alpha = .65f), highlight), shape)
            .padding(horizontal = 14.dp, vertical = 12.dp)
        if (stacked) Column(card, verticalArrangement = Arrangement.spacedBy(10.dp)) { status(Modifier); actions() }
        else Row(card, horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            status(Modifier.weight(1f))
            actions()
        }
    }
}

@Composable
internal fun StatusAction(label: String, primary: Boolean, busy: Boolean = false, compact: Boolean = false, onClick: () -> Unit) {
    val dark = isLobsterInDarkTheme()
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val progress by animateFloatAsState(if (pressed) 1f else 0f, label = "statusActionPress")
    val ink = if (primary) primaryActionText() else titleTextColor()
    val stroke = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val spoken = L10n.source(if (busy) "检查中…" else label)
    Box(Modifier.clickable(interactionSource = source, indication = null, role = Role.Button, enabled = !busy, onClick = onClick)
        .semantics { contentDescription = spoken }.padding(vertical = if (compact) 0.dp else 6.dp)
        .graphicsLayer { scaleX = 1f - progress * .03f; scaleY = scaleX; alpha = 1f - progress * .16f }
        .background(if (primary) primaryActionSurface() else if (dark) Color(0xFF141720) else LobsterColors.Surface, CircleShape)
        .then(if (primary) Modifier else Modifier.border(.5.dp, stroke, CircleShape))
        .heightIn(min = if (compact) 26.dp else 32.dp).padding(horizontal = if (compact) 10.dp else if (primary) 13.dp else 12.dp), contentAlignment = Alignment.Center) {
        Text(L10n.source(label), Modifier.alpha(if (busy) 0f else 1f), color = ink,
            style = LobsterTypography.Caption.copy(fontSize = if (compact) 12.sp else 13.sp, fontWeight = if (primary) FontWeight.SemiBold else FontWeight.Medium), maxLines = 1)
        if (busy) LobsterActivityIndicator(Modifier.size(if (compact) 12.dp else 13.dp), ink)
    }
}
