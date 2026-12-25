package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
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
    val pointer = remember { mutableStateOf(IntOffset.Zero) }
    val positionProvider = remember(density) {
        val tipDistance = with(density) { 12.dp.roundToPx() }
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
                val aboveY = anchorBounds.center.y - popupContentSize.height - tipDistance
                val belowY = anchorBounds.center.y + tipDistance
                val y = if (aboveY >= marginPx) aboveY else belowY.coerceAtMost(
                    (windowSize.height - popupContentSize.height - marginPx).coerceAtLeast(marginPx)
                )
                // Express the anchor in popup coordinates after clamping to the window.
                pointer.value = anchorBounds.center - IntOffset(x, y)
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
                val configuration = LocalConfiguration.current
                val maxWidth = (configuration.screenWidthDp - 32).coerceIn(1, 296).dp
                val maxHeight = (configuration.screenHeightDp - 64).coerceIn(1, 380).dp
                val shape = RoundedCornerShape(16.dp)
                val surface = modalSurfaceColor()
                val border = modalBorderColor()
                val divider = if (isLobsterInDarkTheme()) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
                Surface(
                    modifier = Modifier
                        .widthIn(max = maxWidth)
                        .drawWithContent {
                            drawContent()
                            val anchor = pointer.value
                            val inset = minOf(26.dp.toPx(), size.width / 2)
                            val center = anchor.x.toFloat().coerceIn(inset, size.width - inset)
                            val height = 9.dp.toPx()
                            val above = anchor.y > size.height / 2
                            val base = if (above) size.height - height - 1.dp.toPx() else height + 1.dp.toPx()
                            val tip = if (above) size.height else 0f
                            val arrow = Path().apply {
                                moveTo(center - height, base)
                                lineTo(center, tip)
                                lineTo(center + height, base)
                            }
                            drawPath(arrow, surface)
                            drawPath(arrow, border, style = Stroke(width = 0.5.dp.toPx()))
                        }
                        .padding(vertical = 9.dp)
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
                            .widthIn(min = 168.dp, max = if (resolvedCredits?.details == null) 260.dp else 296.dp)
                            .heightIn(max = maxHeight)
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        val details = resolvedCredits?.details
                        if (details != null) {
                            TurnUsageCard(model, resolvedCredits, details) { expanded = false }
                        } else {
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

internal val LocalOpenTurnUsage = staticCompositionLocalOf<() -> Unit> { {} }

private fun compactTokenCount(count: Int): String {
    if (count < 10_000) return "%,d Token".format(java.util.Locale.US, count)
    val format = java.text.DecimalFormat("#,##0.##", java.text.DecimalFormatSymbols(java.util.Locale.US))
    if (L10n.languageTag.startsWith("zh")) return format.format(count / 10_000.0) + " 万 Token"
    format.maximumFractionDigits = 1
    return when {
        count >= 1_000_000_000 -> format.format(count / 1e9) + "B Token"
        count >= 1_000_000 -> format.format(count / 1e6) + "M Token"
        else -> format.format(count / 1e3) + "K Token"
    }
}

@Composable
private fun TurnUsageCard(model: String?, credits: TurnCreditsDisplay, details: TurnTokenDetails, dismiss: () -> Unit) {
    val openUsage = LocalOpenTurnUsage.current
    val context = androidx.compose.ui.platform.LocalContext.current
    var copied by remember { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    val secondary = colors.onSurfaceVariant
    val green = Color(0xFF13BF81)
    val style = LobsterTypography.Caption
    val value = credits.amount?.let { credits.formattedValue } ?: L10n.source(credits.statusLabel)
    val amounts = details.estimates
    val rows = buildList {
        add(Triple("新输入", details.input, amounts?.get("uncachedInput")))
        add(Triple("缓存读取", details.read, amounts?.get("cacheRead")))
        if (details.write > 0) add(Triple("缓存写入", details.write, amounts?.get("cacheWrite")))
        add(Triple("输出", details.output, amounts?.get("output")))
    }
    val period = when (details.period) {
        "peak" -> "高峰时段计价"
        "off_peak" -> "空闲时段计价"
        "mixed" -> "混合时段计价"
        else -> null
    }
    val speed = details.sessionTpsTenths?.let {
        L10n.source("会话生成速度") + " " + (if (it % 10 == 0) it / 10 else it / 10.0) + " tok/s"
    }
    val savings = amounts?.get("cacheSavings")?.takeIf { it != "0.00" }?.let {
        L10n.source("缓存已帮你省下 %s 积分").format(it)
    }
    Column(Modifier.width(258.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(L10n.source("本轮消耗"), Modifier.weight(1f), style = style, color = secondary)
            if (period != null) Row(Modifier.background(secondary.copy(alpha = .08f), RoundedCornerShape(50))
                .padding(horizontal = 8.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                LobsterIcon(LobsterIconName.UsageClock, 12.dp, tint = secondary)
                Text(L10n.source(period), style = style, fontSize = 11.sp, color = secondary)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(value, Modifier.alignByBaseline(), fontSize = 26.sp, fontWeight = FontWeight.SemiBold, color = colors.onSurface)
            if (credits.amount != null) Text(L10n.source("积分"), Modifier.alignByBaseline(), style = style, color = secondary)
        }
        HorizontalDivider(thickness = 1.5.dp, color = green)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.size(6.dp).background(green, CircleShape))
            Text(L10n.source("对话与推理"), Modifier.weight(1f), style = style, fontWeight = FontWeight.Medium)
            Text(value, style = style)
        }
        if (!model.isNullOrBlank()) {
            val name = Regex("[（(]([^（）()]+)[）)]$").find(model)?.groupValues?.get(1) ?: model
            Text(name, Modifier.padding(start = 12.dp), color = secondary, style = style)
        }
        Row(Modifier.padding(start = 12.dp).height(IntrinsicSize.Min)) {
            Box(Modifier.width(1.dp).fillMaxHeight().background(secondary.copy(alpha = .15f)))
            Column(Modifier.padding(start = 9.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                rows.forEach { (label, count, amount) ->
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(L10n.source(label) + " " + compactTokenCount(count), Modifier.weight(1f), style = style, color = secondary)
                        if (amount != null) Text(amount, style = style, color = secondary)
                    }
                }
            }
        }
        if (speed != null) Text(speed, style = style, color = secondary)
        if (savings != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            LobsterIcon(LobsterIconName.UsageInfo, 14.dp, tint = secondary)
            Text(savings, style = style, color = secondary)
        }
        HorizontalDivider(thickness = .5.dp, color = secondary.copy(alpha = .18f))
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Row(Modifier.clickable {
                val diagnostics = buildString {
                    model?.let { appendLine(it) }
                    appendLine(L10n.source("积分") + " " + value)
                    appendLine(L10n.source("本轮 Token") + " " + details.total)
                    rows.forEach { (label, count, amount) ->
                        appendLine(listOfNotNull(L10n.source(label), count, amount).joinToString("  "))
                    }
                    period?.let { appendLine(L10n.source(it)) }
                    speed?.let { appendLine(it) }
                    savings?.let { appendLine(it) }
                }
                try {
                    context.getSystemService(android.content.ClipboardManager::class.java)
                        .setPrimaryClip(android.content.ClipData.newPlainText(L10n.source("复制诊断信息"), diagnostics))
                    copied = true
                } catch (error: RuntimeException) {
                    android.util.Log.w("TurnUsage", "Clipboard unavailable: " + error.javaClass.simpleName)
                    android.widget.Toast.makeText(context, L10n.source("复制失败"), android.widget.Toast.LENGTH_SHORT).show()
                }
            }.heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                LobsterIcon(LobsterIconName.Copy, 14.dp, tint = secondary)
                Text(L10n.source(if (copied) "已复制" else "复制诊断信息"), style = style, color = secondary)
            }
            val link = if (isLobsterInDarkTheme()) Color(0xFF87B4FF) else Color(0xFF2469EB)
            Row(Modifier.clickable { dismiss(); openUsage() }.heightIn(min = 32.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(L10n.source("用量明细"), style = style, color = link)
                LobsterIcon(LobsterIconName.UsageExternal, 12.dp, tint = link)
            }
        }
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
