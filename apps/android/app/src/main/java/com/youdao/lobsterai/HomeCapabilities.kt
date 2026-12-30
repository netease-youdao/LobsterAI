package com.youdao.lobsterai

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

@Composable
internal fun HomeCapabilityGrid(open: (HomeCapability) -> Unit) {
    BoxWithConstraints {
        val dark = isLobsterInDarkTheme()
        val compact = LocalDensity.current.fontScale >= 1.5f
        val columns = when { compact -> 1; maxWidth >= 680.dp -> 4; else -> 2 }
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            homeCapabilities.chunked(columns).forEach { group ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    group.forEach { cap ->
                        val shape = HomePanelShape(16.dp)
                        Surface(onClick = { open(cap) }, modifier = Modifier.weight(1f).fillMaxHeight()
                            .homePanelBorder(shape, .75.dp, if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder),
                            shape = shape, color = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface) {
                            val symbol: @Composable () -> Unit = {
                                Icon(painterResource(cap.icon), null, Modifier.size(24.dp),
                                    tint = if (dark) cap.darkAccent else cap.lightAccent)
                            }
                            val caption: @Composable () -> Unit = {
                                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(L10n.source(cap.title), style = LobsterTypography.CardTitle,
                                        fontSize = if (compact) 15.5.sp else 15.sp, fontWeight = FontWeight.SemiBold, maxLines = if (compact) Int.MAX_VALUE else 1,
                                        overflow = TextOverflow.Ellipsis)
                                    Text(L10n.source(cap.subtitle), color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Caption,
                                        fontSize = if (compact) 12.5.sp else 12.sp, maxLines = if (compact) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            if (compact) Row(Modifier.heightIn(min = 64.dp).padding(16.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                symbol()
                                Column(Modifier.weight(1f)) { caption() }
                                LobsterIcon(LobsterIconName.ChevronRight, 12.dp)
                            }
                            else Column(Modifier.heightIn(min = 104.dp).padding(16.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                symbol(); caption()
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeCaseSheet(category: HomeCapability, changeCategory: (HomeCapability) -> Unit,
    choose: (HomeCase) -> Unit, close: () -> Unit) {
    val config = LocalConfiguration.current
    val largeType = LocalDensity.current.fontScale >= 1.5f
    val largeOnly = config.screenHeightDp < config.screenWidthDp || largeType
    var expanded by remember { mutableStateOf(false) }
    // Leave room for the extra line of prompt text on compact phones.
    val initialRatio = if (config.screenWidthDp < 380 && config.screenHeightDp < 850) .78f else .70f
    val ratio by animateFloatAsState(if (largeOnly || expanded) 1f else initialRatio, label = "caseSheetHeight")
    val threshold = with(LocalDensity.current) { 28.dp.toPx() }
    val dark = isLobsterInDarkTheme()
    LobsterBottomSheet(onDismissRequest = close, dragHandle = null,
        containerColor = MaterialTheme.colorScheme.background,
        modifier = Modifier.padding(start = 8.dp, end = 8.dp, bottom = 6.dp),
        shape = HomePanelShape(36.dp),
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(ratio).padding(horizontal = 16.dp)) {
            Column(Modifier.fillMaxWidth().pointerInput(largeOnly, expanded) {
                var delta = 0f
                detectVerticalDragGestures(onDragStart = { delta = 0f }, onDragEnd = {
                    if (delta < -threshold && !largeOnly) expanded = true
                    if (delta > threshold) {
                        if (expanded && !largeOnly) expanded = false else close()
                    }
                }) { change, dy -> change.consume(); delta += dy }
            }) {
                Box(Modifier.fillMaxWidth().height(16.dp), contentAlignment = Alignment.Center) {
                    Spacer(Modifier.size(36.dp, 4.dp).background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .40f),
                        RoundedCornerShape(50)))
                }
                Box(Modifier.fillMaxWidth().padding(bottom = 10.dp).heightIn(min = 44.dp), contentAlignment = Alignment.Center) {
                    LobsterSheetCloseButton(L10n.source("关闭推荐示例"), close, Modifier.align(Alignment.CenterStart))
                    Text(L10n.source("场景案例"), Modifier.padding(horizontal = 48.dp).semantics { heading() }, style = LobsterTypography.NavigationTitle,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            HomeCaseCategoryTabs(category, changeCategory)
            key(category.id) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 28.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(L10n.source(category.subtitle), Modifier.weight(1f).alignByBaseline(),
                            style = LobsterTypography.Caption, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                        if (!largeType) Text(L10n.source("轻点填入"), Modifier.alignByBaseline(),
                            style = LobsterTypography.Caption, fontSize = 12.sp, fontWeight = FontWeight.Normal,
                            color = if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText, maxLines = 1)
                    }
                    category.cases.forEach { item ->
                        Surface(onClick = { choose(item) }, modifier = Modifier.fillMaxWidth(), shape = HomePanelShape(18.dp),
                            color = MaterialTheme.colorScheme.surface, border = BorderStroke(.5.dp, MaterialTheme.colorScheme.outlineVariant)) {
                            Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                val tag: @Composable () -> Unit = {
                                    Text(L10n.source(item.tag), Modifier.background(if (dark) Color(0xFF232736) else Color(0xFFF1F2F7), CircleShape)
                                        .padding(horizontal = 8.5.dp, vertical = 3.5.dp), style = LobsterTypography.Badge,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                                }
                                if (largeType) {
                                    Text(L10n.source(item.title), style = LobsterTypography.CardTitle, fontSize = 15.sp, color = titleTextColor())
                                    tag()
                                } else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Text(L10n.source(item.title), Modifier.weight(1f), style = LobsterTypography.CardTitle, fontSize = 15.sp, color = titleTextColor())
                                    tag()
                                }
                                Text(L10n.source(item.prompt), color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody, fontSize = 13.5.sp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HomeCaseCategoryTabs(category: HomeCapability, change: (HomeCapability) -> Unit) {
    val dark = isLobsterInDarkTheme()
    val track = if (dark) Color(0xFF151821) else Color(0xFFECEEF5)
    val selectedSurface = if (dark) Color(0xFF262B38) else Color.White
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val style = LobsterTypography.SecondaryBody.copy(fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val labels = homeCapabilities.map { L10n.source(it.title) }
    val segmentWidth = with(density) { labels.maxOf { measurer.measure(it, style, maxLines = 1).size.width }.toDp() } + 20.dp
    BoxWithConstraints(Modifier.fillMaxWidth().padding(top = 2.dp, bottom = 14.dp)) {
        val segmented = density.fontScale < 1.5f && (segmentWidth * labels.size + 15.dp) <= maxWidth
        val tab: @Composable (HomeCapability, Modifier) -> Unit = { item, modifier ->
            val selected = item == category
            val shape = RoundedCornerShape(50)
            Box(modifier.clip(shape)
                .background(if (selected) selectedSurface else if (segmented) Color.Transparent else track)
                .then(if (selected) Modifier.border(.5.dp, border, shape) else Modifier)
                .selectable(selected, role = Role.Tab) { change(item) }
                .heightIn(min = 36.dp).padding(horizontal = if (segmented) 10.dp else 14.dp, vertical = 6.dp),
                contentAlignment = Alignment.Center) {
                Text(L10n.source(item.title), style = style,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                    color = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1)
            }
        }
        if (segmented) {
            Row(Modifier.fillMaxWidth().background(track, RoundedCornerShape(50)).border(.5.dp, border.copy(alpha = border.alpha * .55f), CircleShape).padding(3.dp),
                horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                homeCapabilities.forEach { tab(it, Modifier.weight(1f)) }
            }
        } else {
            val index = homeCapabilities.indexOf(category).coerceAtLeast(0)
            val scroll = rememberLazyListState(index)
            LaunchedEffect(index) { scroll.animateScrollToItem(index) }
            LazyRow(state = scroll, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                items(homeCapabilities, key = { it.id }) { tab(it, Modifier) }
            }
        }
    }
}

@Composable
internal fun HomeComposerContext(device: RemoteDesktop?, cloud: Boolean, availability: DesktopTaskAvailability?, canChooseAgent: Boolean, name: String?,
    agentIcon: String?, isMainAgent: Boolean, language: AppLanguage, openTarget: () -> Unit,
    devices: List<RemoteDesktop>, openAgent: () -> Unit) {
    val tertiary = if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
    BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
        val agentMaxWidth = maxWidth / 2
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.weight(1f, fill = false).heightIn(min = 38.dp).homeClickable(onClick = openTarget)
                .padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                ExecutionLocationIndicator(cloud, device?.isOnline, 14.dp, supportingIconColor())
                Text(if (cloud) L10n.source("云端运行", language) else device?.let { RemoteDeviceSelection.label(it, devices) }?.compactDrawerDeviceName()?.takeIf { it.isNotBlank() } ?: L10n.source("连接电脑", language),
                    Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = LobsterTypography.SecondaryBody, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                val badge = when (availability) {
                    DesktopTaskAvailability.OFFLINE -> "离线"
                    DesktopTaskAvailability.DISABLED -> "远控已关闭"
                    DesktopTaskAvailability.SYNC_ONLY -> "仅同步"
                    DesktopTaskAvailability.UNAVAILABLE -> "不可用"
                    else -> null
                }
                if (badge != null) Text(L10n.source(badge, language), Modifier.background(
                    if (isLobsterInDarkTheme()) Color(0xFF141720) else LobsterColors.Surface,
                    RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp),
                    color = tertiary, style = LobsterTypography.Badge.copy(fontSize = 11.sp), maxLines = 1)
                LobsterIcon(LobsterIconName.ChevronDown, 10.dp, tint = tertiary)
            }
            if (canChooseAgent) {
                Row(Modifier.widthIn(max = agentMaxWidth).heightIn(min = 38.dp).homeClickable(onClick = openAgent)
                    .padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    AgentAvatarIcon(agentIcon, 17.dp, isMainAgent)
                    Text(name ?: "Lobster", Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        style = LobsterTypography.SecondaryBody, fontSize = 13.sp, fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    LobsterIcon(LobsterIconName.ChevronDown, 10.dp, tint = tertiary)
                }
            }
        }
    }
    val fileScope = RemoteHomeSubmissionPolicy.fileScope(cloud, device, availability)
    if (fileScope != null) Text(L10n.source(fileScope, language),
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
        color = tertiary, style = LobsterTypography.Caption)
}

@Composable
internal fun HomeInlineModelChip(label: String, icon: ModelIconIdentity?, isCustom: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    Row(Modifier.heightIn(min = 40.dp).homeClickable(enabled = enabled, onClick = onClick).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (icon != null) ModelBrandIcon(icon, 15.dp) else LobsterIcon(LobsterIconName.Model, 14.dp)
        Text(label, Modifier.weight(1f, fill = false), style = LobsterTypography.SecondaryBody,
            fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (isCustom) {
            val dark = isLobsterInDarkTheme()
            Text(L10n.source("自定义"), Modifier.background(if (dark) LobsterColors.DarkModelCustomTagSurface
                else LobsterColors.ModelCustomTagSurface, RoundedCornerShape(50)).padding(horizontal = 5.dp, vertical = 2.dp),
                style = LobsterTypography.CompactBadge, color = if (dark) LobsterColors.DarkModelCustomTagText else LobsterColors.ModelCustomTagText)
        }
        if (enabled) LobsterIcon(LobsterIconName.ChevronDown, 11.dp)
    }
}

private val mainAgentAliases = setOf("main", "lobster", "lobsterai", "lobster ai", "主 agent", "主agent",
    "主助手", "main agent", "primary agent", "default agent")

internal fun agentDisplayName(id: String, name: String, main: Boolean): String {
    val trimmed = name.trim()
    return if (main && (trimmed.isEmpty() || trimmed.lowercase(java.util.Locale.ROOT) in mainAgentAliases)) L10n.source("主 Agent")
    else trimmed.ifEmpty { id }
}

internal fun RemoteAgentCatalogItem.chooserName() = agentDisplayName(id, name, isMainAgent)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeAgentChooser(agents: List<RemoteAgentCatalogItem>, current: String?, defaultAgentId: String?,
    close: () -> Unit, select: (RemoteAgentCatalogItem) -> Unit, configure: (RemoteAgentCatalogItem) -> Unit) {
    val config = LocalConfiguration.current
    val large = LocalDensity.current.fontScale >= 1.5f
    val compact = config.screenHeightDp < 480
    val scrollControls = large || compact
    val searchable = agents.size >= 5
    var query by remember(searchable) { mutableStateOf("") }
    val tokens = query.trim().split(Regex("\\s+")).filter(String::isNotEmpty)
    val language = L10n.languageTag
    val sorted = remember(agents, defaultAgentId, language) {
        val locale = java.util.Locale.forLanguageTag(language)
        val collator = android.icu.text.Collator.getInstance(locale).apply {
            strength = android.icu.text.Collator.SECONDARY
        }
        agents.sortedWith(compareByDescending<RemoteAgentCatalogItem> { it.id == defaultAgentId }
            .thenComparator { left, right -> collator.compare(left.chooserName(), right.chooserName()) }.thenBy { it.id })
    }
    val active = sorted.firstOrNull { it.canCreate && it.id == (current ?: defaultAgentId ?: "main") }
    val matches = sorted.filter { agent ->
        tokens.all { token -> listOf(agent.chooserName(), agent.name, agent.id).any { it.contains(token, true) } }
    }
    val dark = isLobsterInDarkTheme()
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val tertiary = if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
    val unavailableText = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val warning = if (dark) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
    val separator = if (dark) Color.White.copy(alpha = .08f) else LobsterColors.SubtleBorder
    val searchBorder = if (dark) Color.White.copy(alpha = .10f) else Color(0x140F172A)
    val search: @Composable () -> Unit = {
        BasicTextField(query, { query = it }, singleLine = true,
            textStyle = LobsterTypography.Body.copy(fontSize = 16.sp, color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.onSurface),
            modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = if (scrollControls) 12.dp else 10.dp)
                .then(if (dark) Modifier else Modifier.homeSoftShadow(androidx.compose.ui.unit.Dp.Infinity, LobsterColors.SurfaceShadow, 6.dp, 2.dp))
                .background(if (dark) Color(0xFF222634) else Color.White, CircleShape)
                .border(.75.dp, searchBorder, CircleShape).clip(CircleShape)
                .heightIn(min = 44.dp).semantics { contentDescription = L10n.source("搜索 Agent") },
            decorationBox = { editor ->
                Row(Modifier.fillMaxWidth().padding(start = 15.dp, end = if (query.isBlank()) 15.dp else 6.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    LobsterIcon(LobsterIconName.Search, 16.dp, tint = MaterialTheme.colorScheme.onSurface)
                    Box(Modifier.weight(1f)) {
                        if (query.isEmpty()) Text(L10n.source("搜索 Agent"), color = tertiary, style = LobsterTypography.Body)
                        editor()
                    }
                    if (query.isNotBlank()) IconButton(onClick = { query = "" }, modifier = Modifier.size(32.dp)) {
                        LobsterIcon(LobsterIconName.Close, 16.dp, contentDescription = L10n.source("清除搜索"))
                    }
                }
            })
    }
    LobsterBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
        dragHandle = {
            Box(Modifier.fillMaxWidth().height(12.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(tertiary.copy(alpha = .5f), CircleShape))
            }
        }) {
        Column(Modifier.fillMaxWidth().fillMaxHeight()) {
            Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = if (compact) 0.dp else 4.dp,
                bottom = if (compact) 4.dp else 8.dp), contentAlignment = Alignment.Center) {
                Text(L10n.source("选择 Agent"), Modifier.semantics { heading() }, color = titleTextColor(), style = LobsterTypography.NavigationTitle)
                LobsterSheetCloseButton(L10n.source("关闭"), close, modifier = Modifier.align(Alignment.CenterStart))
            }
            if (searchable && !scrollControls) search()
            Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(bottom = 28.dp)) {
                if (searchable && scrollControls) search()
                if (matches.isEmpty()) {
                    Column(Modifier.fillMaxWidth().padding(vertical = 44.dp), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (tokens.isNotEmpty()) LobsterIcon(LobsterIconName.Search, 24.dp, tint = tertiary)
                        Text(L10n.source("没有匹配的 Agent"), color = secondary, style = LobsterTypography.Emphasis)
                        if (tokens.isNotEmpty()) {
                            Text(L10n.source("试试其他 Agent 名称"), color = tertiary, style = LobsterTypography.Caption)
                            TextButton(onClick = { query = "" }) { Text(L10n.source("清除搜索")) }
                        }
                    }
                } else {
                    val groups = if (tokens.isNotEmpty()) listOf("搜索结果" to matches) else
                        listOf("当前使用" to listOfNotNull(active), (if (active == null) "全部 Agent" else "更多") to matches.filter { it != active })
                    groups.filter { it.second.isNotEmpty() }.forEachIndexed { groupIndex, (title, items) ->
                        Text(L10n.source(title), Modifier.padding(start = 20.dp, top = if (groupIndex == 0) 8.dp else 20.dp,
                            bottom = if (tokens.isEmpty()) 4.dp else 6.dp).semantics { heading() },
                            style = LobsterTypography.Caption.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium), color = secondary)
                        items.forEachIndexed { index, agent ->
                            val selected = active?.id == agent.id
                            val name = agent.chooserName()
                            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = if (selected) 18.dp else 8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Row(Modifier.weight(1f).heightIn(min = 54.dp).homeClickable(enabled = agent.canCreate) { select(agent) }
                                    .semantics { this.selected = selected }.alpha(if (agent.canCreate) 1f else .62f)
                                    .padding(vertical = 13.dp), verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    AgentAvatarIcon(agent.icon, if (large) 32.dp else 28.dp, agent.isMainAgent || agent.id == defaultAgentId)
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Text(name, style = if (large) LobsterTypography.CardTitle else LobsterTypography.Body,
                                            color = if (agent.canCreate) titleTextColor() else unavailableText,
                                            maxLines = if (large) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
                                        if (!agent.canCreate) Row(verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            LobsterIcon(LobsterIconName.InfoCircle, 12.dp, tint = warning)
                                            Text(L10n.source(when (agent.unavailableReason) {
                                                "AGENT_DISABLED" -> "Agent 已停用"
                                                "WORKSPACE_UNAVAILABLE" -> "默认工作区不可用"
                                                else -> "当前不可用"
                                            }), color = warning, style = LobsterTypography.Badge)
                                        }
                                    }
                                }
                                val description = L10n.source("配置 %@").replace("%@", name)
                                IconButton(onClick = { configure(agent) }, modifier = Modifier.size(44.dp).semantics { contentDescription = description }) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                        repeat(3) { Box(Modifier.size(3.dp).background(tertiary, CircleShape)) }
                                    }
                                }
                                if (selected) Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                                    LobsterIcon(LobsterIconName.Check, 15.dp, tint = titleTextColor())
                                }
                            }
                            if (index < items.lastIndex) HorizontalDivider(Modifier.padding(horizontal = 20.dp), thickness = .5.dp, color = separator)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun ExecutionLocationIndicator(cloud: Boolean, online: Boolean?, size: Dp, color: Color) {
    val offlineColor = if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
    val onlineColor = RemoteDevicePalette.online
    val dot = maxOf(5f, kotlin.math.round(size.value * .36f)).dp
    Box(Modifier.size(maxOf(size + 2.dp, 16.dp)).drawWithContent {
        drawContent()
        if (!cloud && online != null) {
            val icon = size.toPx()
            val radius = dot.toPx() / 2
            val dx = icon * .61f - radius
            val center = Offset(this.center.x + if (layoutDirection == LayoutDirection.Ltr) dx else -dx,
                this.center.y - icon * .54f + radius)
            drawCircle(if (online) onlineColor else offlineColor, radius, center)
        }
    }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(if (cloud) size + 2.dp else size).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                if (!cloud && online != null) {
                    val radius = dot.toPx() / 2
                    val x = this.size.width * 1.11f - radius
                    val center = Offset(if (layoutDirection == LayoutDirection.Ltr) x else this.size.width - x,
                        radius - this.size.height * .04f)
                    drawCircle(Color.Transparent, radius + 1.5.dp.toPx(), center, blendMode = BlendMode.Clear)
                }
            }, contentAlignment = Alignment.Center) {
            LobsterIcon(if (cloud) LobsterIconName.Cloud else LobsterIconName.Computer, if (cloud) size + 2.dp else size, tint = color)
        }
    }
}
