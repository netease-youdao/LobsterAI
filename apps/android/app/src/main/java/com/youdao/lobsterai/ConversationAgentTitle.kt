package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.IconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties

@Composable
internal fun ConversationNavigationBar(showsMenu: Boolean, onLeading: () -> Unit,
    title: @Composable () -> Unit, moreEnabled: Boolean = true, onMore: () -> Unit,
    menu: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).padding(top = 2.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        IconButton(onClick = onLeading, modifier = Modifier.size(48.dp)) {
            if (showsMenu) DrawerMenuIcon(L10n.source("打开菜单")) else LobsterBackIcon()
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { title() }
        Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            IconButton(onClick = onMore, enabled = moreEnabled, modifier = Modifier.size(48.dp)) {
                ConversationMoreIcon(L10n.source("会话操作"), moreEnabled)
            }
            menu()
        }
    }
}

@Composable
internal fun ConversationAgentTitle(title: String, icon: String?, mainAgent: Boolean,
    sessionId: String = "", activity: RemoteAgentActivitySnapshot = RemoteAgentActivitySnapshot(null, RemoteAgentActivityPhase.IDLE),
    idleSubtitle: String = "", cloud: Boolean = false, isForked: Boolean = false, openAgent: (() -> Unit)? = null) {
    val shape = RoundedCornerShape(50)
    var highlighted by remember(sessionId) { mutableStateOf(false) }
    val phase = activity.phase
    val subtitle = when {
        phase == RemoteAgentActivityPhase.IDLE || phase == RemoteAgentActivityPhase.CANCELLED ||
            phase == RemoteAgentActivityPhase.SUCCEEDED && !highlighted -> idleSubtitle
        else -> L10n.source(activity.detailLabel ?: phase.label)
    }
    val tint = when {
        phase == RemoteAgentActivityPhase.WAITING -> LobsterColors.CatalogWarning
        phase in setOf(RemoteAgentActivityPhase.FAILED, RemoteAgentActivityPhase.INTERRUPTED) -> MaterialTheme.colorScheme.error
        highlighted -> RemoteDevicePalette.online
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Row(Modifier.widthIn(max = 248.dp).heightIn(min = 40.dp)
        .glassControl(shape)
        .then(if (openAgent != null) Modifier.clickable(onClick = openAgent) else Modifier)
        .semantics(mergeDescendants = true) { heading(); stateDescription = subtitle }
        .padding(start = 7.dp, end = 14.dp, top = 3.dp, bottom = 3.dp),
        horizontalArrangement = Arrangement.spacedBy(9.dp), verticalAlignment = Alignment.CenterVertically) {
        key(sessionId) { RemoteAgentActivityAvatar(icon, mainAgent, activity, cloud) { highlighted = it } }
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (isForked) SessionForkIcon()
                Text(title, style = TextStyle(fontSize = 15.sp, lineHeight = 17.sp, fontWeight = FontWeight.SemiBold,
                    platformStyle = PlatformTextStyle(includeFontPadding = false)),
                    color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (subtitle.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (phase.moving) Box(Modifier.size(6.dp).background(tint, CircleShape))
                Text(subtitle, style = TextStyle(fontSize = 11.5.sp, lineHeight = 13.5.sp,
                    fontWeight = if (phase == RemoteAgentActivityPhase.WAITING || phase in setOf(RemoteAgentActivityPhase.FAILED, RemoteAgentActivityPhase.INTERRUPTED)) FontWeight.Medium else FontWeight.Normal,
                    platformStyle = PlatformTextStyle(includeFontPadding = false)),
                    color = tint, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
internal fun ConversationMoreIcon(description: String, enabled: Boolean = true) {
    val colors = MaterialTheme.colorScheme
    Box(Modifier.size(40.dp).glassControl()
        .semantics { contentDescription = description }, contentAlignment = Alignment.Center) {
        val ink = colors.onSurface.copy(alpha = if (enabled) 1f else .4f)
        Row(horizontalArrangement = Arrangement.spacedBy(3.5.dp)) {
            repeat(3) { Box(Modifier.size(3.dp).background(ink, CircleShape)) }
        }
    }
}

@Composable
internal fun ConversationFooterDetails(
    messageId: String,
    model: String?,
    usage: RemoteTurnUsage? = null,
    credits: TurnCreditsDisplay? = null,
) {
    val resolvedCredits = credits ?: usage?.display
    if (model.isNullOrBlank() && resolvedCredits == null) return
    var expanded by remember(messageId) { mutableStateOf(false) }
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    val density = LocalDensity.current
    val positionProvider = remember(density) {
        val gapPx = with(density) { 6.dp.roundToPx() }
        val marginPx = with(density) { 16.dp.roundToPx() }
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize,
            ): IntOffset {
                val maxX = (windowSize.width - popupContentSize.width - marginPx).coerceAtLeast(marginPx)
                val x = (anchorBounds.left + (anchorBounds.width - popupContentSize.width) / 2)
                    .coerceIn(marginPx, maxX)
                val aboveY = anchorBounds.top - popupContentSize.height - gapPx
                val belowY = anchorBounds.bottom + gapPx
                val y = if (aboveY >= marginPx) aboveY else belowY.coerceAtMost(
                    (windowSize.height - popupContentSize.height - marginPx).coerceAtLeast(marginPx)
                )
                return IntOffset(x, y)
            }
        }
    }
    Box {
        IconButton(onClick = { expanded = true },
            modifier = Modifier.size(32.dp, 44.dp).semantics { contentDescription = L10n.source("更多信息") }) {
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                repeat(3) { Box(Modifier.size(2.dp).background(ink, CircleShape)) }
            }
        }
        if (expanded) {
            Popup(
                popupPositionProvider = positionProvider,
                onDismissRequest = { expanded = false },
                properties = PopupProperties(focusable = true),
            ) {
                val shape = RoundedCornerShape(16.dp)
                val surface = modalSurfaceColor()
                val border = modalBorderColor()
                val divider = if (isLobsterInDarkTheme()) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
                Surface(
                    modifier = Modifier
                        .shadow(
                            elevation = 14.dp,
                            shape = shape,
                            ambientColor = Color.Black.copy(alpha = 0.14f),
                            spotColor = Color.Black.copy(alpha = 0.14f),
                        )
                        .border(BorderStroke(0.5.dp, border), shape),
                    shape = shape,
                    color = surface,
                    tonalElevation = 0.dp,
                ) {
                    Column(
                        Modifier
                            .width(IntrinsicSize.Max)
                            .widthIn(min = 168.dp, max = 260.dp)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (!model.isNullOrBlank()) FooterDetail(LobsterIconName.Model, L10n.source("模型"), model)
                        if (!model.isNullOrBlank() && resolvedCredits != null) HorizontalDivider(thickness = 0.5.dp, color = divider)
                        if (resolvedCredits != null) FooterDetail(LobsterIconName.CreditsConsumed, L10n.source("积分"),
                            resolvedCredits.amount?.let { resolvedCredits.formattedValue } ?: L10n.source(resolvedCredits.statusLabel))
                    }
                }
            }
        }
    }
}

@Composable
internal fun CloudTurnCreditsLabel(credits: TurnCreditsDisplay, modifier: Modifier = Modifier) {
    val displayText = credits.amount?.let { credits.formattedValue } ?: L10n.source(credits.statusLabel)
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {
            contentDescription = "${L10n.source("积分")} $displayText"
        },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LobsterIcon(LobsterIconName.CreditsConsumed, 14.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            text = displayText,
            style = LobsterTypography.Caption,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

@Composable
private fun FooterDetail(icon: LobsterIconName, label: String, value: String) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            LobsterIcon(icon, 13.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(label, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(16.dp))
        Spacer(Modifier.weight(1f))
        Text(value, textAlign = TextAlign.End, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurface)
    }
}
