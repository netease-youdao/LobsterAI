package com.youdao.lobsterai

import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.time.Instant

internal fun String.compactDrawerDeviceName(): String {
    val name = trim()
    return if (name.length > 6 && name.endsWith(".local", ignoreCase = true))
        name.dropLast(6).trim().ifEmpty { name } else name
}

internal data class DrawerSourceFilter(val source: TaskSource = TaskSource.ALL, val deviceId: String? = null)

@Composable
internal fun DrawerFilterHeader(filter: DrawerSourceFilter, devices: List<RemoteDesktop>, hasCloud: Boolean,
    agent: String?, agentDevice: RemoteDesktop?, directory: (() -> Unit)?, selectAgentDevice: (String) -> Unit, change: (DrawerSourceFilter) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    val standaloneAgent = agent.takeIf { directory == null }
    val filtered = filter.source != TaskSource.ALL || standaloneAgent != null
    val colors = drawerPalette()
    val view = LocalView.current
    val deviceName = devices.find { it.id == filter.deviceId }?.displayName?.compactDrawerDeviceName()
    val showsFilter = (devices.isNotEmpty() && hasCloud) || devices.size > 1
    val label = when {
        standaloneAgent != null -> standaloneAgent
        filter.source != TaskSource.DESKTOP -> L10n.source(filter.source.label)
        devices.size == 1 -> L10n.source("电脑")
        deviceName != null -> deviceName
        else -> L10n.source("全部电脑")
    }
    if (directory == null && !showsFilter && !filtered) return
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
        if (directory != null) {
            Row(Modifier.heightIn(min = 28.dp).homeClickable(onClick = directory).padding(end = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(L10n.source("我的 Agent"), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = colors.secondary)
                LobsterIcon(LobsterIconName.ChevronRight, 11.dp, tint = colors.secondary)
            }
            Spacer(Modifier.weight(1f))
        } else if (filtered) Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Text(L10n.source("已筛选："), fontSize = 12.5.sp, color = colors.secondary)
            Text(label, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, color = colors.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        } else Text(L10n.source("最近任务"), Modifier.weight(1f), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = colors.secondary)
        if (directory != null && filter.deviceId == null && devices.size > 1 && agentDevice != null) {
            var deviceMenu by remember { mutableStateOf(false) }
            Box {
                Row(Modifier.widthIn(max = 112.dp).heightIn(min = 28.dp).homeClickable { deviceMenu = true },
                    horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                    Text(agentDevice.displayName.compactDrawerDeviceName(), Modifier.weight(1f, fill = false), maxLines = 1,
                        overflow = TextOverflow.Ellipsis, color = colors.tertiary, style = LobsterTypography.Badge)
                    LobsterIcon(LobsterIconName.ChevronsUpDown, 8.5.dp, tint = colors.tertiary)
                }
                DropdownMenu(deviceMenu, { deviceMenu = false }) {
                    devices.forEach { device -> DropdownMenuItem(text = { Text(device.displayName.compactDrawerDeviceName()) },
                        trailingIcon = { if (device.id == agentDevice.id) LobsterIcon(LobsterIconName.Check, 12.dp) },
                        onClick = { deviceMenu = false; selectAgentDevice(device.id) }) }
                }
            }
        }
        if (filtered && directory == null) Text(L10n.source("清除"), Modifier.homeClickable { change(DrawerSourceFilter()) }.padding(horizontal = 6.dp, vertical = 5.dp),
            style = LobsterTypography.Caption, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = colors.secondary)
        if (showsFilter) Box {
            val description = L10n.source("筛选任务")
            Box(Modifier.size(32.dp, 28.dp).semantics { contentDescription = description }.homeClickable {
                LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                menu = true
            }, contentAlignment = Alignment.CenterEnd) {
                val active = filter.source != TaskSource.ALL
                Box(Modifier.size(28.dp).background(
                    if (active || menu) colors.selectedSurface else Color.Transparent, RoundedCornerShape(7.dp)),
                    contentAlignment = Alignment.Center) {
                    LobsterIcon(if (active) LobsterIconName.DrawerFilterActive else LobsterIconName.DrawerFilter,
                        15.5.dp, tint = if (active) colors.accountAccent else if (menu) colors.primary else colors.secondary)
                }
            }
            LobsterActionMenu(menu, { menu = false }, positionProvider = deviceMenuPosition(outsideAnchor = true),
                drawerFilterWidth = if (devices.size > 1) 196.dp else 152.dp) {
                val choices = buildList {
                    if (hasCloud) add(DrawerSourceFilter() to L10n.source("全部"))
                    if (hasCloud) add(DrawerSourceFilter(TaskSource.CLOUD) to L10n.source("云端"))
                    if (devices.size > 1) add(DrawerSourceFilter(TaskSource.DESKTOP) to L10n.source("全部电脑"))
                    devices.forEach { add(DrawerSourceFilter(TaskSource.DESKTOP, it.id) to if (devices.size == 1) L10n.source("电脑") else it.displayName.compactDrawerDeviceName()) }
                }
                choices.forEach { (choice, title) ->
                    val selected = choice == filter || (!hasCloud && filter.source == TaskSource.ALL &&
                        choice == DrawerSourceFilter(TaskSource.DESKTOP))
                    if (devices.size > 1 && choice.deviceId == devices.first().id) {
                        HorizontalDivider(Modifier.padding(horizontal = 8.dp, vertical = 3.dp), thickness = .5.dp, color = colors.separator)
                    }
                    val shape = RoundedCornerShape(10.dp)
                    val tint = if (selected) colors.primary else colors.secondary
                    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 1.dp)
                        .background(if (selected) colors.selectedSurface else Color.Transparent, shape)
                        .clickable {
                            if (!selected) LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                            change(choice)
                            menu = false
                        }.heightIn(min = if (LocalDensity.current.fontScale >= 1.5f) 44.dp else 38.dp)
                        .padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
                            when (choice.source) {
                                TaskSource.ALL -> LobsterIcon(LobsterIconName.DrawerStack, 13.dp, tint = tint)
                                TaskSource.CLOUD -> LobsterIcon(LobsterIconName.Cloud, 13.5.dp, tint = tint)
                                TaskSource.DESKTOP -> ExecutionLocationIndicator(false,
                                    devices.firstOrNull { it.id == choice.deviceId && devices.size > 1 }?.isOnline, 13.5.dp, tint)
                            }
                        }
                        Text(title, Modifier.weight(1f), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (selected) LobsterIcon(LobsterIconName.Check, 12.dp)
                    }
                }
            }
        }
    }
    if (filtered && directory != null) Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), style = LobsterTypography.Caption)
        Text(L10n.source("清除"), Modifier.homeClickable { change(DrawerSourceFilter()) }.padding(horizontal = 6.dp, vertical = 5.dp),
            style = LobsterTypography.Caption, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = colors.secondary)
    }
}

@Composable
internal fun TaskSyncNotice(message: String, busy: Boolean, retry: () -> Unit) {
    Surface(shape = RoundedCornerShape(10.dp), color = drawerPalette().selectedSurface.let { it.copy(alpha = it.alpha * .6f) }) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(L10n.source(message), Modifier.weight(1f), style = LobsterTypography.Caption, fontSize = 12.sp, color = drawerPalette().secondary,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            Box(Modifier.homeClickable(enabled = !busy, onClick = retry)) {
                if (busy) LobsterActivityIndicator(Modifier.size(12.dp)) else Text(L10n.source("重试"), fontSize = 12.sp,
                    fontWeight = FontWeight.Medium, color = drawerPalette().accountAccent)
            }
        }
    }
}

@Composable
internal fun UnifiedDrawerTasks(owner: String, filter: DrawerSourceFilter, readable: List<RemoteDesktop>,
    client: RemoteDevicesClient?, cloud: CloudWorkspace?, localRows: List<RemoteSessionSummary>,
    active: Boolean, visible: Boolean, online: Boolean, revision: Any?, deleted: Set<String>, unread: Set<String>, failedUnread: Set<String>,
    selectedRemote: String?, selectedCloud: String?, busy: Boolean, openRemote: (RemoteSessionSummary) -> Unit,
    openCloud: (String) -> Unit, deleteCloud: (JSONObject) -> Unit, showsAgentDock: Boolean = false) {
    val ids = readable.map { it.id }.toSet()
    val deviceId = filter.deviceId.takeIf { ids.size > 1 }
    val desktop = filter.source != TaskSource.CLOUD && ids.isNotEmpty() && client != null
    val ws = cloud.takeIf { filter.source != TaskSource.DESKTOP }
    val coroutine = rememberCoroutineScope()
    val epoch = client?.connectionEpoch
    val pagesByDevice = remember(owner, client, epoch, ids) { mutableMapOf<String?, RemoteSessionPage>() }
    val limitsByDevice = remember(owner, client, epoch, ids) { mutableMapOf<String?, Int>() }
    if (!visible) return
    key(owner, client, epoch, ids, deviceId, desktop) {
        var page by remember { mutableStateOf(pagesByDevice[deviceId] ?: RemoteSessionPage(emptyList(), null)) }
        var failed by remember { mutableStateOf(false) }
        var denied by remember { mutableStateOf(false) }
        var loading by remember { mutableStateOf(false) }
        var retry by remember { mutableIntStateOf(0) }
        var limit by remember { mutableIntStateOf(limitsByDevice[deviceId] ?: drawerPageSize) }
        var loadedLimit by remember { mutableIntStateOf(0) }
        var lastRevision by remember { mutableStateOf<Any?>(null) }
        LaunchedEffect(active, online, revision, retry, limit) {
            if (!active || !desktop || client == null || !client.hasDrawerOwner(owner)) return@LaunchedEffect
            loading = true
            try {
                if (page.items.isEmpty() && !denied) {
                    val cached = withContext(Dispatchers.IO) {
                        ids.filter { deviceId == null || it == deviceId }.flatMap { client.cachedDrawerSessions(owner, it) }
                    }
                    page = RemoteSessionPage(cached, null)
                }
                if (online && client.isReady) {
                    val previous = page
                    val stamp = revision to retry
                    page = withContext(Dispatchers.IO) {
                        if (loadedLimit > 0 && loadedLimit < limit && lastRevision == stamp) {
                            val cursor = previous.nextCursor
                            if (previous.items.size >= limit || cursor == null) previous else {
                                val next = client.sessions(deviceId, cursor = cursor)
                                RemoteSessionPage((previous.items + next.items).distinctBy { it.id },
                                    next.nextCursor?.takeUnless { it == cursor })
                            }
                        } else DrawerAgentRefresh.load(limit) { cursor -> client.sessions(deviceId, cursor = cursor) }
                    }
                    pagesByDevice[deviceId] = page
                    limitsByDevice[deviceId] = limit
                    loadedLimit = limit
                    lastRevision = stamp
                    denied = false
                    failed = false
                } else failed = true
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                failed = true
                if (!RemoteCachePolicy.mayShowAfter(e)) {
                    pagesByDevice.clear()
                    limitsByDevice.clear()
                    page = RemoteSessionPage(emptyList(), null)
                    denied = true
                }
            } finally { loading = false }
        }
        LaunchedEffect(active, ws, ws?.api?.environment) { if (active && ws != null && !ws.tasksLoaded) ws.list() }
        val activities = client?.backgroundActivity?.drawerActivity?.collectAsState()?.value.orEmpty()
        val pending = client?.backgroundActivity?.pendingExecutionUpdatedAt?.collectAsState()?.value.orEmpty()
        val remoteRows = if (!desktop || denied) emptyList() else (localRows + page.items)
            .filter { it.deviceId in ids && (filter.deviceId == null || it.deviceId == filter.deviceId) && it.id !in deleted }
            .map { row -> (activities[row.id]?.session ?: row).withDrawerDisplayTime(pending[row.id]) }
            .sortedByDescending { RemoteSessionReadState.instant(it.updatedAt) }.distinctBy { it.id }
        val visible = remoteRows.take(limit)
        val cloudRecords = ws?.tasks.orEmpty().associateBy { it.getString("id") }
        val merged = mergeTaskSources(cloudRecords.values.map { it.cloudSummary() }, visible)
        val now by drawerTimelineClock(active, visible, activities, pending)
        val cloudFailed = ws?.listError == true
        val desktopFailed = desktop && failed
        val cloudMore = ws?.cursor != null
        val desktopMore = desktop && (remoteRows.size > limit || page.nextCursor != null)
        val cloudTail = merged.lastOrNull { it.cloud && it.date != null }?.date
        val desktopTail = merged.lastOrNull { !it.cloud && it.date != null }?.date
        val partial = filter.source == TaskSource.ALL && merged.isNotEmpty()
        val pages = nextTaskPages(cloudMore && !(partial && cloudFailed), cloudTail,
            remoteRows.size > limit || (desktopMore && !(partial && desktopFailed)), desktopTail)
        val rows = chronologicalDrawerRows(merged, cloudTail.takeIf { cloudMore && !cloudFailed },
            desktopTail.takeIf { remoteRows.size > limit || (desktopMore && !desktopFailed) })
        if (partial && ws?.listError == true) TaskSyncNotice("云端任务暂未同步", ws.listBusy) { coroutine.launch { ws.retryList() } }
        if (partial && desktopFailed) TaskSyncNotice("电脑任务暂未同步", loading) { retry++ }
        DrawerDatedRows(rows, now, { it.session }, rowKey = { it.key }) { item ->
            val session = item.session
            val showSource = ws != null && desktop
            if (item.cloud && ws != null) {
                val record = cloudRecords.getValue(session.id)
                CloudDrawerTaskActions(ws, record, busy, deleteCloud) {
                    DrawerRecentTaskRow(session.title.ifBlank { L10n.source("未命名会话") }, session.id == selectedCloud,
                        loading = session.runStatus in cloudDrawerLoadingStates, needsAttention = session.needsDrawerAttention,
                        session = session, active = active, source = TaskSource.CLOUD.takeIf { showSource }) { openCloud(session.id) }
                }
            } else {
                val loadingTask = RemoteDrawerActivity.isPendingLoading(pending[session.id], now.toEpochMilli()) ||
                    (activities[session.id] ?: RemoteDrawerActivity.initial(session)).isLoading(now.toEpochMilli())
                DrawerRecentTaskRow(session.title.ifBlank { L10n.source("未命名会话") }, session.id == selectedRemote,
                    completedUnread = session.id in unread, failedUnread = session.id in failedUnread,
                    loading = loadingTask, needsAttention = session.needsDrawerAttention, session = session, active = active,
                    source = TaskSource.DESKTOP.takeIf { showSource }) { openRemote(session) }
            }
        }
        if (rows.isEmpty() && !pages.first && !pages.second) {
            when {
                (loading && loadedLimit == 0) || (ws?.listBusy == true && !ws.tasksLoaded) -> Column(Modifier.fillMaxWidth().semantics {
                    contentDescription = L10n.source("正在同步任务…")
                }) {
                    val surface = drawerPalette().selectedSurface.copy(alpha = .65f)
                    repeat(5) { index ->
                        Box(Modifier.height(44.dp).padding(horizontal = 10.dp), contentAlignment = Alignment.CenterStart) {
                            Spacer(Modifier.width(if (index % 2 == 0) 195.dp else 145.dp).height(16.dp)
                                .background(surface, RoundedCornerShape(6.dp)))
                        }
                    }
                }
                cloudFailed || desktopFailed -> {
                    Text(L10n.source("任务同步失败"), Modifier.padding(horizontal = 10.dp),
                        style = LobsterTypography.SecondaryBody, color = drawerPalette().secondary)
                    DrawerPageButton("重试", false) {
                        if (cloudFailed && ws != null) coroutine.launch { ws.retryList() }
                        if (desktopFailed) retry++
                    }
                }
                showsAgentDock -> Text(L10n.source("暂无任务"), Modifier.padding(horizontal = 10.dp),
                    style = LobsterTypography.SecondaryBody, color = drawerPalette().secondary)
                else -> {
                    val cloudOnly = filter.source == TaskSource.CLOUD
                    Column(Modifier.fillMaxWidth().heightIn(min = 220.dp), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically)) {
                        Box(Modifier.size(44.dp).background(drawerPalette().iconSurface, RoundedCornerShape(50)),
                            contentAlignment = Alignment.Center) {
                            LobsterIcon(if (cloudOnly) LobsterIconName.Cloud else LobsterIconName.Messages,
                                if (cloudOnly) 18.dp else 19.dp, tint = drawerPalette().secondary)
                        }
                        Text(L10n.source(if (cloudOnly) "暂无云端任务" else "暂无任务"), style = LobsterTypography.Emphasis)
                        Text(L10n.source(if (cloudOnly) "在首页发起对话即可创建任务" else "在首页发起任务后，会显示在这里"),
                            style = LobsterTypography.Caption, color = drawerPalette().secondary)
                    }
                }
            }
        }
        if (pages.first || pages.second) DrawerPageButton("显示更多", loading || ws?.listBusy == true) {
            if (pages.first) coroutine.launch { ws?.list(more = true) }
            if (pages.second) limit += drawerPageSize
        }
    }
}

internal fun RemoteSessionSummary.withDrawerDisplayTime(pending: Long?): RemoteSessionSummary {
    if (pending == null) return this
    val local = Instant.ofEpochMilli(pending)
    return if (RemoteSessionReadState.instant(updatedAt)?.let { !local.isAfter(it) } == true) this
        else copy(updatedAt = local.toString())
}
