package com.youdao.lobsterai

import android.content.Context
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter

// Only text that was visible in the list may survive a disconnect, never details or commands.
internal class DesktopSummaryMemory {
    data class Snapshot(val observedAt: String, val lines: List<String>, val expiresAt: Long)
    var snapshot by mutableStateOf<Snapshot?>(null)
    fun capture(page: DesktopPage<DesktopPlan>?) {
        val at = page?.observedAt
        snapshot = if (page == null || at == null || page.items.isEmpty()) null else {
            Snapshot(at, page.items.map { plan ->
                listOfNotNull(plan.name, plan.state?.title, desktopRuleLabel(plan.schedule, plan.zone) + " · " + plan.zone,
                    plan.next?.let { scheduleText("下次", "Next") + " · " + ScheduleClock.display(it, plan.zone) })
                    .joinToString("\n")
            }, SystemClock.elapsedRealtime() + 120_000L)
        }
    }
}

private val refreshDesktop get() = scheduleText("刷新", "Refresh")
private val desktopMore get() = scheduleText("加载更多", "Load more")
private val newDesktopPlan get() = scheduleText("新建定时任务", "New scheduled task")
private val resultTab get() = scheduleText("结果", "Results")

private fun DesktopScheduleStore.accessLabel(client: RemoteDevicesClient): String = when {
    !client.desktopSchedulesSupported && client.historyReadable -> scheduleText("仅结果", "Results only")
    !loaded || !device.isOnline -> scheduleText("权限待确认", "Check access")
    writable -> scheduleText("可管理", "Manage")
    readable -> scheduleText("可查看", "View")
    client.historyReadable -> scheduleText("仅结果", "Results only")
    else -> scheduleText("待授权", "Authorization required")
}

@Composable
internal fun DesktopScheduleScreen(
    device: RemoteDesktop, client: RemoteDevicesClient, online: Boolean, locations: ScheduleLocations, memory: DesktopSummaryMemory,
    openDrawer: () -> Unit, onHome: () -> Unit, openSession: (RemoteSessionSummary) -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val nav = locations.nav
    val store = remember {
        DesktopScheduleStore(device, client, scope, context.getSharedPreferences("desktop_schedule_receipts", Context.MODE_PRIVATE), nav)
    }
    val readableHistory = client.historyReadable
    val label = store.accessLabel(client)
    val draftQuestions = remember { mutableStateMapOf<String, RunQuestionDraft>() }
    var discard by remember { mutableStateOf(false) }
    fun back() {
        when {
            store.busy -> Unit
            store.preview == null && store.editor != null && store.draft != store.editor?.initial -> discard = true
            store.nested -> store.back()
            else -> onHome()
        }
    }
    BackHandler(store.nested || store.busy, ::back)
    if (discard) ScheduleDiscardDialog({ discard = false }) { discard = false; store.back() }
    DisposableEffect(nav) {
        onDispose {
            nav.desktopNested = false
            nav.desktopAccess = null
            nav.desktopCanCreate = false
        }
    }
    SideEffect {
        nav.desktopNested = store.nested
        nav.desktopAccess = label
        nav.desktopCanCreate = store.canCreate
    }
    val disconnected = !online || !device.isOnline
    LaunchedEffect(store, store.plans, store.loaded) {
        if (!disconnected && store.loaded) memory.capture(store.plans)
    }
    val saved = memory.snapshot
    LaunchedEffect(saved) {
        if (saved != null) {
            delay((saved.expiresAt - SystemClock.elapsedRealtime()).coerceAtLeast(0L))
            memory.snapshot = null
        }
    }
    LaunchedEffect(store) {
        if (online && (device.isOnline || saved == null)) store.refresh()
        client.desktopScheduleSignals.filter {
            it.deviceId == device.id && (it.operationId == null || store.pending && !store.busy)
        }.collectLatest {
            if (it.operationId == null) memory.snapshot = null
            delay(300)
            if (online) store.onChanged()
        }
    }
    LaunchedEffect(store.loaded, store.busy, nav.createAtLocation) {
        if (store.loaded && !store.busy && nav.createAtLocation) {
            nav.createAtLocation = false
            if (store.canCreate) store.edit(null)
        }
    }

    val results = nav.desktopResults && readableHistory
    val reference = store.history
    val editor = store.editor
    val preview = store.preview
    val detail = store.detail
    Column(Modifier.fillMaxSize().background(profileCanvas()).statusBarsPadding().navigationBarsPadding(),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize()) {
            if (store.nested) {
                ScheduleEditorHeader(when {
                    reference != null -> scheduleText("运行结果", "Run result")
                    preview != null -> scheduleText("确认操作", "Review")
                    editor != null -> if (editor.plan == null) newDesktopPlan else scheduleText("编辑任务", "Edit task")
                    else -> detail?.name.orEmpty()
                }, ::back)
                Text(device.displayName, Modifier.fillMaxWidth().padding(horizontal = 16.dp), textAlign = TextAlign.Center,
                    style = LobsterTypography.Emphasis)
            } else {
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(openDrawer) { DrawerMenuIcon(scheduleText("打开菜单", "Open menu")) }
                    Text(scheduleTitle, Modifier.weight(1f).semantics { heading() }, style = LobsterTypography.NavigationTitle,
                        textAlign = TextAlign.Center)
                    if (!results && (locations.nav.allLocations || store.canCreate)) {
                        IconButton({ if (nav.allLocations) locations.requestCreation() else store.edit(null) },
                            enabled = online && !store.busy) {
                            LobsterIcon(LobsterIconName.ComposerAdd, 22.dp, contentDescription = newDesktopPlan)
                        }
                    } else Spacer(Modifier.width(48.dp))
                }
                ScheduleLocationBar(locations)
                if (readableHistory && client.desktopSchedulesSupported) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(CircleShape)
                        .background(MaterialTheme.colorScheme.surfaceVariant).padding(3.dp)) {
                        for (showResults in listOf(false, true)) {
                            val selected = results == showResults
                            Box(Modifier.weight(1f).heightIn(min = 44.dp).clip(CircleShape)
                                .background(if (selected) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.surfaceVariant)
                                .selectable(selected, role = Role.Tab, enabled = !store.busy && online && (showResults || store.readable || disconnected && saved != null)) {
                                    if (!selected) {
                                        nav.desktopResults = showResults
                                        if (!showResults && !disconnected) store.refresh()
                                    }
                                }, contentAlignment = Alignment.Center) {
                                Text(if (showResults) resultTab else scheduleText("任务", "Tasks"), style = LobsterTypography.Emphasis)
                            }
                        }
                    }
                }
            }
            if (editor == null && preview == null && reference == null) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    val presence = if (device.isOnline) scheduleText("在线", "Online") else scheduleText("离线", "Offline")
                    Text("$presence · $label", Modifier.weight(1f), style = LobsterTypography.Caption, color = drawerPalette().secondary)
                    TextButton({ store.refresh(manual = true) }, enabled = online && !store.busy) { Text(refreshDesktop) }
                }
            }
            val message = when {
                !online -> scheduleText("手机网络不可用。", "Your phone is offline.")
                store.problem != null -> store.problem
                store.pending -> desktopPending
                !device.isOnline -> desktopOffline
                store.loaded && store.access?.ready == false -> scheduleText("请等待电脑就绪或升级桌面端。", "Wait for the computer or update the desktop app.")
                store.loaded && !store.readable && client.desktopSchedulesSupported -> desktopAuthorize
                store.waiting == "applying" -> scheduleText("正在处理…", "Applying…")
                store.waiting != null -> scheduleText("等待 ${device.displayName} 确认…", "Waiting for ${device.displayName}…")
                else -> store.notice
            }
            if (message != null) Text(message, Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
                .semantics { liveRegion = LiveRegionMode.Polite }, style = LobsterTypography.SecondaryBody,
                color = if (store.problem == null) drawerPalette().secondary else MaterialTheme.colorScheme.error)
            if (store.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            when {
                disconnected && saved != null && (!results || !online) -> {
                    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        item { Text(scheduleText("采集于", "As of") + " · " +
                            ScheduleClock.display(saved.observedAt, java.time.ZoneId.systemDefault().id)) }
                        items(saved.lines) { Text(it, Modifier.fillMaxWidth().profileCard().padding(16.dp)) }
                    }
                }
                !online -> Unit
                reference != null || (!store.nested && results) -> key(reference, store.historyRevision) {
                    AutomationHistoryContents(device, client, online, AutomationKind.SCHEDULED, draftQuestions,
                        reference, embedded = true, interactive = !nav.allLocations, open = openSession,
                        dismiss = { store.history = null })
                }
                preview != null -> DesktopPreviewPane(preview, store)
                editor != null -> DesktopScheduleForm(store, editor)
                detail != null -> DesktopDetail(store, detail, readableHistory)
                store.readable -> DesktopList(store)
                !store.loaded -> ScheduleLoading()
            }
        }
    }
}

@Composable
private fun DesktopList(store: DesktopScheduleStore) {
    val nav = store.navigation
    val plans = store.plans
    if (!nav.allLocations) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        DesktopFilter.entries.forEach { item ->
            FilterChip(nav.desktopFilter == item, enabled = !store.busy,
                onClick = { if (nav.desktopFilter != item) store.filter(item) }, label = { Text(item.title) })
        }
    }
    LazyColumn(Modifier.fillMaxSize(), state = store.planScroll, contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (plans == null) return@LazyColumn
        if (plans.items.isEmpty() && plans.next == null) item {
            if (nav.desktopFilter == DesktopFilter.ALL) Text(scheduleText("这台电脑还没有可查看的定时任务",
                "No visible schedules on this computer."), Modifier.padding(top = 24.dp))
            else TextButton({ store.filter(DesktopFilter.ALL) }, enabled = !store.busy) {
                Text(scheduleText("查看全部任务", "View all tasks"))
            }
        }
        items(plans.items, key = { it.id }) { plan ->
            Column(Modifier.fillMaxWidth().profileCard().clickable(enabled = !store.busy && store.can(plan, "get")) {
                nav.allLocations = false
                store.open(plan)
            }.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(plan.name, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis, style = LobsterTypography.CardTitle)
                    if (!nav.allLocations) DesktopCommands(store, plan, menu = true)
                }
                DesktopPlanFacts(plan)
            }
        }
        if (plans.next != null) item {
            TextButton(store::morePlans, enabled = !store.busy) { Text(desktopMore) }
        }
    }
}

private fun runStatus(status: String?) = when (status) {
    "success" -> scheduleText("成功", "Succeeded")
    "error" -> scheduleText("执行失败", "Failed")
    "skipped" -> scheduleText("已跳过", "Skipped")
    "running" -> scheduleText("正在运行", "Running")
    "stopped" -> scheduleText("已停止", "Stopped")
    else -> scheduleText("暂无状态", "No status")
}

@Composable
private fun DesktopPlanFacts(plan: DesktopPlan) {
    Text(listOfNotNull(plan.state?.title, runStatus("running").takeIf { plan.runId != null || plan.status == "running" })
        .joinToString(" · "), style = LobsterTypography.Emphasis)
    Text(desktopRuleLabel(plan.schedule, plan.zone) + " · " + plan.zone, style = LobsterTypography.Body)
    plan.next?.let { Text(scheduleText("下次", "Next") + " · " + ScheduleClock.display(it, plan.zone),
        style = LobsterTypography.SecondaryBody) }
    plan.last?.let { Text(scheduleText("上次", "Last") + " · " + ScheduleClock.display(it, plan.zone) + " · " + runStatus(plan.status),
        style = LobsterTypography.SecondaryBody) }
    if (plan.missed) Text(scheduleText("上次结果未送达", "Last delivery failed"), color = MaterialTheme.colorScheme.error)
    if (plan.readOnly != null) Text(desktopReadOnly, style = LobsterTypography.Caption)
}

@Composable
private fun ColumnScope.DesktopDetail(store: DesktopScheduleStore, plan: DesktopPlan, history: Boolean) {
    val page = store.runs
    LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = store.detailScroll, contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Column(Modifier.fillMaxWidth().profileCard().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                DesktopPlanFacts(plan)
                Text(listOfNotNull(plan.agent, plan.workspace, plan.model).joinToString(" · "), style = LobsterTypography.SecondaryBody)
                plan.message?.let { Text(it, style = LobsterTypography.Body) }
            }
        }
        if (page != null) {
            item { Text(scheduleText("运行记录", "Run history"), style = LobsterTypography.SectionTitle) }
            if (page.items.isEmpty() && page.next == null) item { Text(scheduleText("暂无运行记录", "No runs yet")) }
            items(page.items, key = { it.id }) { run ->
                Column(Modifier.fillMaxWidth().profileCard().padding(16.dp)) {
                    Text(ScheduleClock.display(run.started, plan.zone) + " · " + runStatus(run.status))
                    run.duration?.let { Text("$it ms", style = LobsterTypography.Caption) }
                    if (run.delivery == "failed") Text(scheduleText("结果未送达", "Delivery failed"), color = MaterialTheme.colorScheme.error)
                    if (history && run.history != null) TextButton({ store.history = run.history }, enabled = !store.busy) {
                        Text(scheduleText("查看结果", "View result"))
                    } else Text(if (!history) scheduleText("仅有运行状态", "Status only")
                        else scheduleText("暂无可读结果", "No result available"), style = LobsterTypography.Caption)
                }
            }
            if (page.next != null) item { TextButton(store::moreRuns, enabled = !store.busy) { Text(desktopMore) } }
        }
    }
    DesktopCommands(store, plan, menu = false)
}

internal fun desktopActionTitle(type: String): String = when (type) {
    "update" -> scheduleText("编辑", "Edit")
    "pause" -> scheduleText("暂停", "Pause")
    "resume" -> scheduleText("恢复", "Resume")
    "runNow" -> scheduleText("立即运行", "Run now")
    "stopRun" -> scheduleText("停止本次", "Stop this run")
    else -> scheduleText("删除", "Delete")
}

@Composable
private fun DesktopCommands(store: DesktopScheduleStore, plan: DesktopPlan, menu: Boolean) {
    var expanded by remember(plan.revision, plan.runId) { mutableStateOf(false) }
    var deleting by remember(plan.revision, plan.activity) { mutableStateOf(false) }
    val actions = listOf("update", "pause", "resume", "runNow", "stopRun", "delete").filter { store.can(plan, it) }
    if (actions.isEmpty()) return
    fun perform(action: String) {
        expanded = false
        when (action) {
            "delete" -> deleting = true
            "update" -> store.edit(plan)
            else -> store.action(plan, action)
        }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
        if (!menu) actions.filterNot { it == "delete" }.forEach { action ->
            TextButton({ perform(action) }, enabled = !store.busy) { Text(desktopActionTitle(action)) }
        }
        if (menu || "delete" in actions) Box {
            IconButton({ expanded = true }, enabled = !store.busy) {
                LobsterIcon(LobsterIconName.MoreHorizontal, 20.dp, contentDescription = scheduleText("更多操作", "More actions"))
            }
            LobsterActionMenu(expanded, { expanded = false }) {
                actions.filter { menu || it == "delete" }.forEach { action ->
                    val icon = when (action) {
                        "update" -> LobsterIconName.Pencil
                        "delete" -> LobsterIconName.Trash
                        else -> LobsterIconName.Clock
                    }
                    LobsterActionMenuItem(desktopActionTitle(action), icon, destructive = action == "delete") { perform(action) }
                }
            }
        }
    }
    if (deleting) LobsterConfirmationDialog(
        scheduleText("删除定时任务？", "Delete scheduled task?"),
        store.device.displayName + " · " + plan.name + "\n" + scheduleText(
            "将删除电脑上的计划和运行记录，相关已同步结果也会按同步规则移除。会话和文件会保留。",
            "This removes the schedule, runs and synced results. Conversations and files are kept."),
        scheduleText("取消", "Cancel"), desktopActionTitle("delete"), { deleting = false },
        { deleting = false; store.action(plan, "delete") }, confirmDestructive = true)
}
