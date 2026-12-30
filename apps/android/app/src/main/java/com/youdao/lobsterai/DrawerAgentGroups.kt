package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal data class DrawerAgentPage(
    val items: List<RemoteSessionSummary> = emptyList(), val cursor: String? = null,
    val visibleCount: Int = DrawerAgentPolicy.PREVIEW_LIMIT, val loading: Boolean = false,
    val failed: Boolean = false, val loaded: Boolean = false,
)

/** Scoped to account, connection and computer. Cancellation prevents late responses from republishing. */
@Composable
internal fun RemoteDrawerAgentGroups(
    ownerId: String, device: RemoteDesktop?, client: RemoteDevicesClient?, catalog: RemoteAgentCatalog?,
    historyNames: Map<String, String>, recent: List<RemoteSessionSummary>, refreshRevision: Int,
    networkAvailable: Boolean, active: Boolean, selectedSessionId: String?, unreadIds: Set<String>,
    text: (String) -> String, onCatalog: (RemoteAgentCatalog) -> Unit,
    onCreate: (DrawerAgent) -> Unit, onOpen: (RemoteSessionSummary) -> Unit,
    sessionChanges: Map<String, Int> = emptyMap(),
    deletedSessionIds: Set<String> = emptySet(),
    pendingSessions: List<RemoteSessionSummary> = emptyList(),
    failedUnreadIds: Set<String> = emptySet(),
    onSettings: (DrawerAgent) -> Unit = {},
    onAllHome: () -> Unit = {},
    onNewTask: (DrawerAgent) -> Unit = onCreate,
    selectedAgent: String? = null,
    onScope: (String?) -> Unit = {},
    showUnfilteredTimeline: Boolean = true,
    filterHeader: (@Composable ((() -> Unit)?) -> Unit)? = null,
    cloudAttention: Boolean = false,
) {
    if (device == null || !device.hasReadAccess || client == null || !client.hasDrawerOwner(ownerId)) return
    key(ownerId, device.id, client, client.connectionEpoch) {
        var scoped by remember { mutableStateOf<String?>(null) }
        var fetched by remember { mutableStateOf<RemoteAgentCatalog?>(null) }
        var history by remember { mutableStateOf(emptyList<RemoteSessionSummary>()) }
        val pins = rememberAgentPins(ownerId, device.id)
        val publish by rememberUpdatedState(onCatalog)
        var denied by remember { mutableStateOf(false) }
        val activities by client.backgroundActivity.drawerActivity.collectAsState()
        LaunchedEffect(active, networkAvailable, refreshRevision, sessionChanges) {
            if (!active) return@LaunchedEffect
            history = withContext(Dispatchers.IO) { client.cachedDrawerSessions(ownerId, device.id) }
            if (catalog == null && fetched == null) fetched = withContext(Dispatchers.IO) { client.cachedAgentCatalog(device.id) }
            if (networkAvailable && client.isReady) {
                try {
                    withContext(Dispatchers.IO) { client.agentCatalog(device, reportRevocation = true) }?.let {
                        fetched = it
                        publish(it)
                        history = withContext(Dispatchers.IO) { client.cachedDrawerSessions(ownerId, device.id) }
                    }
                    denied = false
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (RemoteCachePolicy.accessRevoked(e)) { denied = true; history = emptyList(); fetched = null }
                }
            }
        }
        val localRows = remember(pendingSessions, recent) { pendingSessions + recent }
        val scopedRows = remember(localRows, history, device.id, deletedSessionIds) {
            (localRows + history).filter { it.deviceId == device.id && it.id !in deletedSessionIds }
        }
        // Progress timestamps update badges, but only session changes affect the directory.
        val pending by client.backgroundActivity.pendingExecutionUpdatedAt.collectAsState()
        val allRows by remember(scopedRows, client) {
            derivedStateOf(structuralEqualityPolicy()) { scopedRows.map { (activities[it.id]?.session ?: it).withDrawerDisplayTime(pending[it.id]) } }
        }
        val directoryCatalog = catalog ?: fetched
        val defaultAgentId = directoryCatalog?.defaultAgentId ?: "main"
        val supportsMultiAgent = DrawerAgentPolicy.supportsMultiAgent(directoryCatalog, device, client.controlCapabilities)
        val byAgent = remember(allRows, defaultAgentId, supportsMultiAgent) {
            allRows.mapNotNull { row ->
                DrawerAgentPolicy.attributedAgentId(row, defaultAgentId, supportsMultiAgent)?.let { it to row }
            }.groupBy({ it.first }, { it.second })
        }
        val unattributed = remember(allRows, defaultAgentId, supportsMultiAgent) {
            allRows.filter { DrawerAgentPolicy.attributedAgentId(it, defaultAgentId, supportsMultiAgent) == null }
        }
        val online = device.isOnline && networkAvailable
        val groups = remember(device.id, directoryCatalog, historyNames, allRows, online, supportsMultiAgent) {
            DrawerAgentPolicy.directory(device.id, directoryCatalog, historyNames, allRows, online, supportsMultiAgent)
        }
        val now by drawerTimelineClock(active, allRows, activities, pending)
        val inFlight = remember(allRows, activities, pending, now) {
            val nowMs = now.toEpochMilli()
            allRows.filter { row ->
                RemoteDrawerActivity.isPendingLoading(pending[row.id], nowMs) ||
                    (activities[row.id] ?: RemoteDrawerActivity.initial(row)).isLoading(nowMs)
            }.mapTo(mutableSetOf()) { it.id }
        }
        val badgeEligible = remember(allRows, inFlight) {
            allRows.filter { it.id !in inFlight && !it.needsDrawerAttention }.mapTo(mutableSetOf()) { it.id }
        }
        val failure = remember(byAgent, failedUnreadIds, badgeEligible) { byAgent.filterValues { tasks -> tasks.any { it.id in failedUnreadIds && it.id in badgeEligible } }.keys }
        val attention = remember(byAgent) { byAgent.filterValues { tasks -> tasks.any { it.needsDrawerAttention } }.keys }
        val unread = remember(byAgent, unreadIds, badgeEligible) { byAgent.filterValues { tasks -> tasks.any { it.id in unreadIds && it.id in badgeEligible } }.keys }
        val unattributedFailed = remember(unattributed, failedUnreadIds, badgeEligible) { unattributed.any { it.id in failedUnreadIds && it.id in badgeEligible } }
        val unattributedAttention = remember(unattributed) { unattributed.any { it.needsDrawerAttention } }
        val unattributedUnread = remember(unattributed, unreadIds, badgeEligible) { unattributed.any { it.id in unreadIds && it.id in badgeEligible } }
        val ordered = remember(groups, pins.ids, failure, attention, unread, byAgent, inFlight) {
            groups.sortedWith(compareBy<DrawerAgent> { pins.ids.indexOf(it.id).takeIf { rank -> rank >= 0 } ?: Int.MAX_VALUE }
                .thenByDescending { it.isMainAgent }.thenByDescending { it.id in failure }
                .thenByDescending { it.id in attention }.thenByDescending { it.id in unread }
                .thenByDescending { group -> byAgent[group.id].orEmpty().any { it.id in inFlight } }
                .thenByDescending { group -> byAgent[group.id]?.mapNotNull { RemoteSessionReadState.instant(it.updatedAt) }?.maxOrNull() })
        }
        LaunchedEffect(selectedAgent) {
            val default = directoryCatalog?.defaultAgentId ?: "main"
            if (!showUnfilteredTimeline) scoped = selectedAgent
            else if (selectedAgent != null && selectedAgent != default) scoped = selectedAgent
            else if (scoped != default) scoped = null
        }
        LaunchedEffect(selectedAgent, groups, directoryCatalog?.syncStatus, denied) {
            if (!showUnfilteredTimeline && selectedAgent != null &&
                (denied || directoryCatalog?.syncStatus == "ready" && groups.none { it.id == selectedAgent })) {
                onScope(null)
            }
        }
        val selected = scoped?.takeIf { id -> groups.any { it.id == id } }
        if (!denied) Column(Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
            if (filterHeader != null && ordered.size < 2) filterHeader(null)
            else DrawerAgentDock(ordered, selected, pins, unread, failure, attention, { scoped = it; onScope(it) }, { agent ->
                scoped = agent.id
                if (agent.restriction?.historyOnly == true) onScope(agent.id) else onCreate(agent)
            }, { scoped = null; onAllHome() }, onSettings, onNewTask,
                unattributedUnread = unattributedUnread, unattributedFailed = unattributedFailed, unattributedAttention = unattributedAttention || cloudAttention, filterHeader = filterHeader)
            if (ordered.size > 1) Spacer(Modifier.height(14.dp))
            if (selected != null || showUnfilteredTimeline) RemoteDrawerTimeline(client, ownerId, device.id, groups.firstOrNull { it.id == selected }, active, networkAvailable,
                refreshRevision to sessionChanges, localRows, deletedSessionIds, selectedSessionId,
                unreadIds, failedUnreadIds, onOpen, onCreate = onNewTask,
                defaultAgentId = defaultAgentId, supportsMultiAgent = supportsMultiAgent)
        }
    }
}

// Preserve the original section API for previews and existing callers.
@Composable
internal fun DrawerAgentSection(
    agent: DrawerAgent, page: DrawerAgentPage, selectedSessionId: String?, unreadIds: Set<String>,
    text: (String) -> String, onCreate: (DrawerAgent) -> Unit, onOpen: (RemoteSessionSummary) -> Unit,
    onMore: () -> Unit,
) = DrawerAgentSection(agent, page, selectedSessionId, unreadIds, text, onCreate, onOpen,
    emptyMap(), System.currentTimeMillis(), onMore = onMore)

@Composable
internal fun DrawerAgentSection(
    agent: DrawerAgent, page: DrawerAgentPage, selectedSessionId: String?, unreadIds: Set<String>,
    text: (String) -> String, onCreate: (DrawerAgent) -> Unit, onOpen: (RemoteSessionSummary) -> Unit,
    activity: Map<String, RemoteDrawerActivity>, nowMs: Long,
    active: Boolean = true,
    pendingExecution: Map<String, Long> = emptyMap(),
    onMore: () -> Unit,
) {
    var expanded by remember(agent.id) { mutableStateOf(true) }
    val colors = drawerPalette()
    val agentIconSize = drawerGroupIconSize()
    Column(verticalArrangement = Arrangement.spacedBy(DrawerVisuals.recentRowSpacing)) {
        Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 14.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.weight(1f).heightIn(min = 48.dp)
                .semantics { stateDescription = text(if (expanded) "已展开" else "已收起") }
                .homeClickable(onClickLabel = text(if (expanded) "收起" else "展开显示")) { expanded = !expanded; AppAnalytics.record(RLogAction.DRAWER, "operation" to "toggle_group", "outcome" to if (expanded) "expanded" else "collapsed") },
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                AgentAvatarIcon(agent.icon, agentIconSize, agent.isMainAgent)
                DrawerGroupTitle(agent.name, Modifier.weight(1f, fill = false))
                LobsterIcon(if (expanded) LobsterIconName.ChevronDown else LobsterIconName.ChevronRight, 14.dp, tint = colors.accountSecondary)
            }
            Box(Modifier.size(48.dp).homeClickable { onCreate(agent) }
                .semantics { contentDescription = "${text("新建任务")} · ${agent.name}" }, contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.Compose, 20.dp, tint = colors.accountSecondary)
            }
        }
        if (expanded) {
            page.items.take(page.visibleCount).forEach { session ->
                key(session.deviceId, session.id) {
                    val pendingUpdatedAt = pendingExecution[session.id] ?: if (session.id.startsWith("pending:")) {
                        RemoteSessionReadState.instant(session.updatedAt)?.toEpochMilli()
                    } else null
                    val isLoading = RemoteDrawerActivity.isPendingLoading(pendingUpdatedAt, nowMs) ||
                        (activity[session.id] ?: RemoteDrawerActivity.initial(session)).isLoading(nowMs)
                    DrawerRecentTaskRow(session.displayTitle,
                        selected = session.id == selectedSessionId, completedUnread = session.id in unreadIds,
                        loading = isLoading,
                        session = session, active = active) { onOpen(session) }
                }
            }
            if (page.items.isEmpty()) {
                Row(Modifier.padding(start = 24.dp + agentIconSize + DrawerVisuals.itemSpacing, end = 24.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (page.loading && !page.loaded) LobsterActivityIndicator(color = colors.secondary)
                    Text(text(when {
                        page.loading && !page.loaded -> "正在同步任务…"
                        page.failed -> "任务同步失败"
                        else -> "暂无任务"
                    }), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                }
            }
            if (page.visibleCount < page.items.size || page.cursor != null || page.failed) {
                val isLoadingMore = page.loading && page.loaded
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp).heightIn(min = 48.dp)
                    .homeClickable(enabled = !page.loading, onClick = onMore)
                    .padding(start = agentIconSize + DrawerVisuals.itemSpacing),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (isLoadingMore) LobsterActivityIndicator(color = colors.secondary)
                    Text(text(if (isLoadingMore) "正在加载更多…" else if (page.failed) "重试" else "展开显示"),
                        color = colors.accountSecondary, style = DrawerVisuals.hint)
                    if (!isLoadingMore) LobsterIcon(LobsterIconName.ChevronDown, 14.dp, tint = colors.accountSecondary)
                }
            }
        }
    }
}
