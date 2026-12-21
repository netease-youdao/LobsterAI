package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DrawerAgentDirectorySheet(
    groups: List<DrawerAgent>, selected: String?, pins: AgentPins,
    unread: Set<String>, failed: Set<String>, attention: Set<String>,
    close: () -> Unit, open: (DrawerAgent) -> Unit, settings: (DrawerAgent) -> Unit,
) {
    val colors = drawerPalette().copy(tertiary = if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText)
    val secondarySurface = if (isLobsterInDarkTheme()) androidx.compose.ui.graphics.Color(0xFF141720) else LobsterColors.Surface
    val searchable = groups.size >= 6
    var query by rememberSaveable(searchable) { mutableStateOf("") }
    val keyword = query.trim()
    val matches = groups.filter {
        agentDisplayName(it.id, it.name, it.isMainAgent).contains(keyword, true) ||
            it.name.contains(keyword, true) || it.id.contains(keyword, true)
    }
    val (pinned, remaining) = matches.partition { keyword.isEmpty() && it.id in pins.ids }
    val (history, active) = remaining.partition { it.restriction?.historyOnly == true }
    val sections = listOf("已置顶" to pinned, (if (pinned.isEmpty()) null else "其他 Agent") to active, "仅历史记录" to history)
    LobsterBottomSheet(onDismissRequest = close,
        containerColor = MaterialTheme.colorScheme.background,
        shape = RoundedCornerShape(topStart = 36.dp, topEnd = 36.dp),
        dragHandle = {
            Box(Modifier.fillMaxWidth().height(14.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(colors.tertiary, CircleShape))
            }
        }) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 10.dp, bottom = if (searchable) 6.dp else 8.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(L10n.source("我的 Agent"), Modifier.weight(1f).semantics { heading() },
                    color = colors.primary, style = LobsterTypography.NavigationTitle)
                IconButton(onClick = close, modifier = Modifier.size(44.dp)) {
                    Box(Modifier.size(30.dp).background(secondarySurface, CircleShape), contentAlignment = Alignment.Center) {
                        LobsterIcon(LobsterIconName.Close, 13.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            contentDescription = L10n.source("关闭"))
                    }
                }
            }
            if (searchable) {
                val hint = L10n.source("搜索 Agent")
                BasicTextField(query, { query = it }, singleLine = true,
                    textStyle = LobsterTypography.SecondaryBody.copy(color = colors.primary),
                    cursorBrush = SolidColor(colors.primary),
                    modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 12.dp)
                        .background(secondarySurface, HomePanelShape(11.dp)).heightIn(min = 38.dp)
                        .semantics { contentDescription = hint },
                    decorationBox = { editor ->
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            LobsterIcon(LobsterIconName.Search, 15.dp, tint = colors.tertiary)
                            Box(Modifier.weight(1f)) {
                                if (query.isEmpty()) Text(hint, color = colors.secondary, style = LobsterTypography.SecondaryBody)
                                editor()
                            }
                            if (query.isNotEmpty()) IconButton({ query = "" }, Modifier.size(36.dp)) {
                                LobsterIcon(LobsterIconName.CloseCircleFilled, 16.dp, contentDescription = L10n.source("清除搜索"))
                            }
                        }
                    })
            }
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, top = if (searchable) 0.dp else 4.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (matches.isEmpty()) {
                    Column(Modifier.fillMaxWidth().padding(top = 48.dp), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        LobsterIcon(LobsterIconName.Search, 24.dp, tint = colors.tertiary)
                        Text(L10n.source("没有匹配的 Agent"), style = LobsterTypography.SecondaryBody, color = colors.secondary)
                    }
                }
                sections.forEach { (title, agents) ->
                    if (agents.isNotEmpty()) Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (title != null) Text(L10n.source(title), Modifier.padding(start = 6.dp).semantics { heading() },
                            style = LobsterTypography.Caption.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = colors.secondary)
                        Surface(shape = HomePanelShape(18.dp), color = MaterialTheme.colorScheme.surface,
                            border = BorderStroke(.5.dp, MaterialTheme.colorScheme.outline)) {
                            Column {
                                agents.forEachIndexed { index, agent ->
                                    key(agent.id) {
                                        DirectoryAgentRow(agent, agent.id == selected, agent.id in pins.ids,
                                            agent.id in failed, agent.id in attention, agent.id in unread,
                                            open = { open(agent) }, pin = { pins.toggle(agent.id) }, settings = { settings(agent) })
                                    }
                                    if (index < agents.lastIndex) HorizontalDivider(Modifier.padding(start = 58.dp),
                                        thickness = .5.dp, color = colors.separator)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DirectoryAgentRow(agent: DrawerAgent, selected: Boolean, pinned: Boolean, failed: Boolean,
    attention: Boolean, unread: Boolean, open: () -> Unit, pin: () -> Unit, settings: () -> Unit) {
    val colors = drawerPalette().copy(tertiary = if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText)
    val pinLabel = L10n.source(if (pinned) "取消置顶" else "置顶 Agent")
    val settingsLabel = L10n.source("Agent 设置")
    var menu by remember { mutableStateOf(false) }
    val view = LocalView.current
    val togglePin = { LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged); pin() }
    val openSettings = { LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged); settings() }
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) {
            Row(Modifier.fillMaxWidth().combinedClickable(onClick = open, onLongClick = { menu = true })
                .heightIn(min = 52.dp).padding(start = 14.dp, end = 4.dp, top = 9.dp, bottom = 9.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AgentAvatarIcon(agent.icon, 32.dp, agent.isMainAgent)
                Column(Modifier.weight(1f)) {
                Text(agentDisplayName(agent.id, agent.name, agent.isMainAgent), Modifier, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, color = colors.primary,
                    style = LobsterTypography.SecondaryBody.copy(fontSize = 15.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium))
                agent.restriction?.let { Text(L10n.source(it.label), style = LobsterTypography.Caption, color = colors.secondary) }
                }
                when {
                    failed -> DrawerFailureBadge()
                    attention -> DrawerPendingBadge()
                    unread -> RemoteCompletedUnreadDot()
                }
            }
            LobsterActionMenu(menu, { menu = false }) {
                LobsterActionMenuItem(pinLabel, if (pinned) LobsterIconName.Unpin else LobsterIconName.Pin) {
                    menu = false
                    togglePin()
                }
                if (agent.restriction?.historyOnly != true) LobsterActionMenuDivider()
                if (agent.restriction?.historyOnly != true) LobsterActionMenuItem(settingsLabel, LobsterIconName.MoreHorizontal) {
                    menu = false
                    openSettings()
                }
            }
        }
        IconButton(togglePin, Modifier.size(38.dp, 44.dp)) {
            DrawerPin(pinned, 15.dp, if (pinned) colors.primary else colors.tertiary, pinLabel)
        }
        if (agent.restriction?.historyOnly != true) IconButton(openSettings, Modifier.size(38.dp, 44.dp)) {
            LobsterIcon(LobsterIconName.MoreHorizontal, 16.dp, tint = colors.tertiary, contentDescription = settingsLabel)
        }
    }
}
