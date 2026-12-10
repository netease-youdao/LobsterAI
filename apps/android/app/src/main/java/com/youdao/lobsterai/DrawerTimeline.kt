package com.youdao.lobsterai

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.selected
import android.content.Context
import android.content.SharedPreferences
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray

@Composable
internal fun DrawerPageButton(title: String, loading: Boolean, onClick: () -> Unit) {
    val ink = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    Row(Modifier.fillMaxWidth().heightIn(min = 44.dp)
        .clickable(enabled = !loading, role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
        .padding(start = 20.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (loading) LobsterActivityIndicator()
        Text(L10n.source(if (loading) "正在加载更多…" else title), style = LobsterTypography.SecondaryBody, color = ink)
        if (!loading) LobsterIcon(LobsterIconName.ChevronDown, 14.dp, tint = ink)
    }
}

internal const val drawerPageSize = 25
private val drawerDates = listOf("今天", "昨天", "2–7 天前", "更早")
internal val RemoteSessionSummary.needsDrawerAttention: Boolean get() = runStatus in setOf("waiting_user", "waiting_approval", "waiting_local", "waiting_input")

internal val RemoteSessionSummary.activeInDrawer: Boolean
    get() = needsDrawerAttention || runStatus in RemoteDrawerActivity.active

internal fun drawerDateLabel(updatedAt: String, now: Instant, active: Boolean, zone: ZoneId = ZoneId.systemDefault()): String {
    val date = RemoteSessionReadState.instant(updatedAt)?.atZone(zone)?.toLocalDate()
        ?: return if (active) drawerDates.first() else drawerDates.last()
    val delta = ChronoUnit.DAYS.between(date, now.atZone(zone).toLocalDate())
    return drawerDates[when { delta <= 0 -> 0; delta == 1L -> 1; delta <= 7 -> 2; else -> 3 }]
}

@Composable
internal fun <T> DrawerDatedRows(rows: List<T>, now: Instant, summary: (T) -> RemoteSessionSummary, rowKey: (T) -> String = { summary(it).id }, row: @Composable (T) -> Unit) {
    val grouped = rows.groupBy {
        val session = summary(it)
        drawerDateLabel(session.updatedAt, now, session.activeInDrawer)
    }
    val firstGroup = drawerDates.firstOrNull { it in grouped }
    drawerDates.forEach { label ->
        grouped[label]?.let { tasks ->
            Text(L10n.source(label), Modifier.padding(start = 20.dp, top = if (label == firstGroup) 2.dp else 18.dp, bottom = 4.dp).semantics { heading() },
                color = drawerPalette().secondary, style = DrawerVisuals.sectionLabel)
            tasks.forEach { item -> key(rowKey(item)) { row(item) } }
        }
    }
}

internal data class AgentPins(val ids: List<String>, val toggle: (String) -> Unit)

@Composable
internal fun rememberAgentPins(owner: String, device: String): AgentPins {
    val context = LocalContext.current
    val prefs = remember(context) { context.getSharedPreferences("drawer_agent_pins", Context.MODE_PRIVATE) }
    val key = "${owner.length}:$owner:$device"
    fun read(): List<String> = runCatching {
        val array = JSONArray(prefs.getString(key, null) ?: "[]")
        List(array.length()) { array.getString(it) }
    }.getOrDefault(emptyList())
    var ids by remember(key) { mutableStateOf(read()) }
    DisposableEffect(key, prefs) {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, changed -> if (changed == key) ids = read() }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    return AgentPins(ids) { id ->
        val current = read()
        val next = if (id in current) current - id else current + id
        prefs.edit().putString(key, JSONArray(next).toString()).apply()
        ids = next
    }
}

@Composable
internal fun drawerTimelineClock(active: Boolean, visibleRows: List<RemoteSessionSummary>,
    activities: Map<String, RemoteDrawerActivity>, pending: Map<String, Long>): State<Instant> =
    produceState(Instant.now(), active, visibleRows, activities, pending) {
        do {
            value = Instant.now()
            if (!active) break
            val nowMs = value.toEpochMilli()
            var nextTickMs = nowMs + 60_000L
            for (row in visibleRows) {
                val activity = activities[row.id] ?: RemoteDrawerActivity.initial(row)
                val progress = activity.lastProgressMs
                if (progress != null && activity.isLoading(nowMs)) {
                    nextTickMs = minOf(nextTickMs, progress + RemoteDrawerActivity.INACTIVITY_TIMEOUT_MS)
                }
                val submitted = pending[row.id]
                if (submitted != null && RemoteDrawerActivity.isPendingLoading(submitted, nowMs)) {
                    nextTickMs = minOf(nextTickMs, submitted + RemoteDrawerActivity.INACTIVITY_TIMEOUT_MS)
                }
            }
            kotlinx.coroutines.delay((nextTickMs - System.currentTimeMillis()).coerceAtLeast(1L))
        } while (true)
    }

@Composable
internal fun RemoteDrawerTimeline(client: RemoteDevicesClient, owner: String, device: String, scopedAgent: DrawerAgent?,
    active: Boolean, online: Boolean, refreshToken: Any?, localRows: List<RemoteSessionSummary>, deleted: Set<String>,
    selected: String?, unread: Set<String>, failedUnread: Set<String>, open: (RemoteSessionSummary) -> Unit,
    onCreate: (DrawerAgent) -> Unit, defaultAgentId: String = "main", supportsMultiAgent: Boolean = false) {
    val agent = scopedAgent?.id
    val requested = remember(owner, device, client) { mutableStateMapOf<String?, Int>() }
    val limit = requested[agent] ?: drawerPageSize
    val activities by client.backgroundActivity.drawerActivity.collectAsState()
    val pending by client.backgroundActivity.pendingExecutionUpdatedAt.collectAsState()
    key(owner, device, client, client.connectionEpoch, agent, defaultAgentId, supportsMultiAgent) {
        var page by remember { mutableStateOf<RemoteSessionPage?>(null) }
        var denied by remember { mutableStateOf(false) }
        var busy by remember { mutableStateOf(false) }
        var failed by remember { mutableStateOf(false) }
        var loadedLimit by remember { mutableIntStateOf(0) }
        var lastRefresh by remember { mutableStateOf<Any?>(null) }
        var retry by remember { mutableIntStateOf(0) }
        LaunchedEffect(active, online, refreshToken, retry, limit) {
            if (!active || !client.hasDrawerOwner(owner)) return@LaunchedEffect
            busy = true
            failed = false
            try {
                if ((page == null || !online || !client.isReady) && !denied) page = withContext(Dispatchers.IO) {
                    agent?.let { client.cachedDrawerPage(owner, device, it) } ?: RemoteSessionPage(
                        client.cachedDrawerSessions(owner, device).filter {
                            agent == null || DrawerAgentPolicy.attributedAgentId(it, defaultAgentId, supportsMultiAgent) == agent
                        }, null)
                }
                if (online && client.isReady) {
                    val previous = page
                    val stamp = refreshToken to retry
                    if (previous != null && loadedLimit in 1 until limit && lastRefresh == stamp) {
                        val cursor = previous.nextCursor
                        if (previous.items.size < limit && cursor != null) {
                            val more = withContext(Dispatchers.IO) { client.sessions(device, agent, cursor) }
                            page = RemoteSessionPage((previous.items + more.items).distinctBy { it.id },
                                more.nextCursor?.takeUnless { it == cursor })
                        }
                    } else {
                        page = withContext(Dispatchers.IO) { DrawerAgentRefresh.load(limit) { cursor -> client.sessions(device, agent, cursor) } }
                    }
                    loadedLimit = limit
                    lastRefresh = stamp
                    denied = false
                } else failed = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed = true
                if (!RemoteCachePolicy.mayShowAfter(e)) {
                    page = null
                    loadedLimit = 0
                    denied = true
                }
            } finally { busy = false }
        }
        val pageItems = page?.items.orEmpty()
        val rows = remember(localRows, pageItems, denied, deleted, device, agent, defaultAgentId, supportsMultiAgent, activities, pending) {
            if (denied) emptyList() else (localRows + pageItems)
                .filter {
                    it.id !in deleted && it.deviceId == device
                        && (agent == null || DrawerAgentPolicy.attributedAgentId(it, defaultAgentId, supportsMultiAgent) == agent)
                }
                .map { (activities[it.id]?.session ?: it).withDrawerDisplayTime(pending[it.id]) }
                .map { it to RemoteSessionReadState.instant(it.updatedAt) }
                .sortedByDescending { it.second }
                .distinctBy { it.first.id }
                .map { it.first }
        }
        val visibleRows = rows.take(limit)
        val now by drawerTimelineClock(active, visibleRows, activities, pending)
        DrawerDatedRows(visibleRows, now, { (activities[it.id]?.session ?: it).withDrawerDisplayTime(pending[it.id]) }) { session ->
            val latest = activities[session.id]?.session ?: session
            val loading = RemoteDrawerActivity.isPendingLoading(pending[session.id], now.toEpochMilli()) ||
                (activities[session.id] ?: RemoteDrawerActivity.initial(session)).isLoading(now.toEpochMilli())
            DrawerRecentTaskRow(session.title.ifBlank { L10n.source("未命名会话") }, selected = selected == session.id,
                completedUnread = session.id in unread, failedUnread = session.id in failedUnread,
                needsAttention = latest.needsDrawerAttention, loading = loading, session = session, active = active) { open(session) }
        }
        if (rows.isEmpty() && !failed && (scopedAgent == null || page?.nextCursor == null)) {
            if (scopedAgent != null) {
                if (loadedLimit == 0) {
                    val colors = drawerPalette()
                    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)
                        .semantics { contentDescription = L10n.source("正在同步任务…") },
                        verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        repeat(5) { index ->
                            Box(Modifier.height(44.dp), contentAlignment = Alignment.CenterStart) {
                                Spacer(Modifier.width(if (index % 2 == 0) 195.dp else 145.dp).height(16.dp)
                                    .background(colors.selectedSurface.copy(alpha = .65f), RoundedCornerShape(6.dp)))
                            }
                        }
                    }
                } else {
                    DrawerAgentEmptyState(scopedAgent, onCreate)
                }
            } else {
                Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                    if (busy) LobsterActivityIndicator()
                    else Text(L10n.source("暂无任务"), style = LobsterTypography.SecondaryBody)
                }
            }
        }
        if (rows.size > limit || !failed && page?.nextCursor != null) {
            DrawerPageButton("显示更多", busy) { requested[agent] = limit + drawerPageSize }
        }
        if (failed) {
            if (scopedAgent != null && rows.isEmpty()) {
                Text(L10n.source("任务同步失败"), Modifier.padding(start = 20.dp, top = 6.dp, bottom = 8.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
            }
            DrawerPageButton("重试", busy) { retry++ }
        }
    }
}

@Composable
internal fun DrawerAgentEmptyState(agent: DrawerAgent, onCreate: (DrawerAgent) -> Unit) {
    val colors = drawerPalette()
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(L10n.source("暂无任务"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
        if (agent.canCreate) {
            val interaction = remember { MutableInteractionSource() }
            val pressed by interaction.collectIsPressedAsState()
            val reduceMotion = android.os.Build.VERSION.SDK_INT >= 26 && !android.animation.ValueAnimator.areAnimatorsEnabled()
            val press by animateFloatAsState(if (pressed) 1f else 0f, label = "drawerAgentTaskPress")
            Row(
                Modifier.graphicsLayer {
                    scaleX = if (reduceMotion) 1f else 1f - .03f * press
                    scaleY = scaleX
                    alpha = 1f - .16f * press
                }.clip(CircleShape).background(colors.iconSurface)
                    .border(.5.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape)
                    .clickable(interactionSource = interaction, indication = null, role = Role.Button) { onCreate(agent) }
                    .heightIn(min = 34.dp).padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LobsterIcon(LobsterIconName.ComposerAdd, 12.dp, tint = colors.primary)
                val name = agentDisplayName(agent.id, agent.name, agent.isMainAgent)
                Text(L10n.source("向 %s 发起任务").format(name), style = LobsterTypography.Caption,
                    fontSize = 13.sp, fontWeight = FontWeight.Medium, color = colors.primary)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DrawerScopeTile(label: String, active: Boolean, all: Boolean, clicked: () -> Unit,
    held: (() -> Unit)? = null, avatar: @Composable () -> Unit, badge: @Composable () -> Unit) {
    val shape = RoundedCornerShape(14.dp)
    val colors = drawerPalette()
    Box(Modifier.width(if (all) 64.dp else 76.dp).heightIn(min = 84.dp).clip(shape)
        .background(if (active) colors.selectedSurface else androidx.compose.ui.graphics.Color.Transparent)
        .semantics { selected = active }.combinedClickable(onClick = clicked, onLongClick = held),
        contentAlignment = Alignment.Center) {
        Column(Modifier.padding(horizontal = 4.dp, vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(7.dp)) {
            avatar()
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = LobsterTypography.Caption,
                color = if (active) colors.primary else colors.secondary)
        }
        Box(Modifier.align(Alignment.TopEnd).padding(5.dp)) { badge() }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
internal fun DrawerAgentDock(groups: List<DrawerAgent>, selected: String?, pins: AgentPins, unread: Set<String>,
    failed: Set<String>, attention: Set<String>, select: (String?) -> Unit, open: (DrawerAgent) -> Unit,
    allHome: () -> Unit, settings: (DrawerAgent) -> Unit, newTask: (DrawerAgent) -> Unit,
    unattributedUnread: Boolean = false, unattributedFailed: Boolean = false, unattributedAttention: Boolean = false,
    filterHeader: (@Composable ((() -> Unit)?) -> Unit)? = null) {
    val view = LocalView.current
    var directory by remember { mutableStateOf(false) }
    if (groups.isEmpty()) return
    if (groups.size == 1) {
        val agent = groups.first()
        var menu by remember(agent.id) { mutableStateOf(false) }
        Box {
            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp).heightIn(min = 54.dp)
                .combinedClickable(onClick = { open(agent) }, onLongClick = if (agent.canCreate) ({ menu = true }) else null),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                AgentAvatarIcon(agent.icon, 36.dp, agent.isMainAgent)
                Text(agentDisplayName(agent.id, agent.name, agent.isMainAgent), Modifier.weight(1f),
                    style = LobsterTypography.CardTitle, color = titleTextColor())
                LobsterIcon(LobsterIconName.ChevronRight, 14.dp)
            }
            LobsterActionMenu(menu && agent.canCreate, { menu = false }) {
                LobsterActionMenuItem(L10n.source("新建任务"), LobsterIconName.Compose) {
                    menu = false
                    newTask(agent)
                }
            }
        }
        return
    }
    if (filterHeader != null) filterHeader { directory = true }
    else Row(Modifier.padding(start = 20.dp).heightIn(min = 28.dp)
        .clickable(role = androidx.compose.ui.semantics.Role.Button) { directory = true }
        .semantics { heading() }.padding(end = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(L10n.source("我的 Agent"), color = drawerPalette().secondary, style = DrawerVisuals.sectionLabel)
        LobsterIcon(LobsterIconName.ChevronRight, 11.dp, tint = drawerPalette().secondary)
    }
    Spacer(Modifier.height(8.dp))
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        DrawerScopeTile(L10n.source("全部"), selected == null, true, { if (selected == null) allHome() else select(null) },
            avatar = {
                Box(Modifier.size(34.dp).background(if (selected == null) drawerPalette().iconSurface else drawerPalette().selectedSurface, androidx.compose.foundation.shape.CircleShape),
                    contentAlignment = Alignment.Center) {
                    LobsterIcon(if (selected == null) LobsterIconName.DrawerStackSelected else LobsterIconName.DrawerStack, 17.dp)
                }
            }) {
            if (selected != null) DrawerScopeBadge(
                failed.any { it != selected } || unattributedFailed,
                attention.any { it != selected } || unattributedAttention,
                unread.any { it != selected } || unattributedUnread
            )
        }
        groups.take(maxOf(8, pins.ids.size)).forEach { agent ->
            key(agent.id) {
                var menu by remember { mutableStateOf(false) }
                Box {
                    DrawerScopeTile(agentDisplayName(agent.id, agent.name, agent.isMainAgent), selected == agent.id, false,
                        { if (selected == agent.id) open(agent) else select(agent.id) }, { menu = true },
                        avatar = { AgentAvatarIcon(agent.icon, 34.dp, agent.isMainAgent) }) {
                        DrawerScopeBadge(agent.id in failed, agent.id in attention, agent.id in unread, pinned = agent.id in pins.ids)
                    }
                    LobsterActionMenu(menu, { menu = false }) {
                        if (agent.restriction?.historyOnly != true) LobsterActionMenuItem(L10n.source("进入主页"), LobsterIconName.OpenAgentSpace) {
                            menu = false
                            open(agent)
                        }
                        if (agent.restriction?.historyOnly != true) LobsterActionMenuDivider()
                        val pinned = agent.id in pins.ids
                        LobsterActionMenuItem(L10n.source(if (pinned) "取消置顶" else "置顶 Agent"),
                            if (pinned) LobsterIconName.Unpin else LobsterIconName.Pin) {
                            menu = false
                            LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                            pins.toggle(agent.id)
                        }
                        if (agent.canCreate) LobsterActionMenuDivider()
                        if (agent.canCreate) LobsterActionMenuItem(L10n.source("新建任务"), LobsterIconName.Compose,
                            enabled = agent.canCreate) {
                            menu = false
                            newTask(agent)
                        }
                    }
                }
            }
        }
    }
    if (directory) DrawerAgentDirectorySheet(groups, selected, pins, unread, failed, attention,
        close = { directory = false },
        open = { directory = false; open(it) },
        settings = { directory = false; settings(it) })

}


@Composable
private fun DrawerScopeBadge(failed: Boolean, attention: Boolean, unread: Boolean, pinned: Boolean = false) {
    when {
        failed -> DrawerFailureBadge(12.dp)
        attention -> {
            val description = L10n.source("待确认")
            Box(Modifier.padding(2.dp).size(6.dp).background(drawerAttentionColor(), androidx.compose.foundation.shape.CircleShape)
                .semantics { contentDescription = description })
        }
        unread -> RemoteCompletedUnreadDot(Modifier.padding(2.dp).size(6.dp))
        pinned -> Box(Modifier.padding(2.dp)) { DrawerPin(true, 9.dp, drawerPalette().secondary, null) }
    }
}
