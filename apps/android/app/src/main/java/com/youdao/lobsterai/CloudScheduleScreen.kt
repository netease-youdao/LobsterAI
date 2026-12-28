@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.youdao.lobsterai

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal val scheduleDarkOutline = Color.White.copy(alpha = .42f)
internal val scheduleDarkDivider = Color.White.copy(alpha = .22f)

private val newSchedule get() = scheduleText("新建定时任务", "New scheduled task")
private val viewRunning get() = scheduleText("查看进行中的任务", "View ongoing run")
private val refreshLabel get() = scheduleText("刷新", "Refresh")

@Composable
internal fun CloudScheduleScreen(
    cloud: CloudWorkspace, foreground: Boolean, drawerOpen: Boolean, online: Boolean,
    openDrawer: () -> Unit, onHome: () -> Unit, rediscover: suspend () -> Unit,
    compose: (String) -> Unit, open: (ScheduleOccurrence) -> Unit,
) = key(cloud, cloud.scheduleNavigation) {
    val colors = MaterialTheme.colorScheme
    val scheduleColors = if (isLobsterInDarkTheme()) colors.copy(
        primary = Color(0xFFA5B4FC),
        outline = scheduleDarkOutline,
        outlineVariant = scheduleDarkDivider,
    ) else colors
    MaterialTheme(colorScheme = scheduleColors) {
        SchedulePage(cloud, foreground, drawerOpen, online, openDrawer, onHome, rediscover, compose, open)
    }
}

@Composable
private fun SchedulePage(
    cloud: CloudWorkspace, foreground: Boolean, drawerOpen: Boolean, online: Boolean,
    openDrawer: () -> Unit, onHome: () -> Unit, rediscover: suspend () -> Unit,
    compose: (String) -> Unit, open: (ScheduleOccurrence) -> Unit,
) {
    val store = cloud.schedules
    val nav = cloud.scheduleNavigation
    val scope = rememberCoroutineScope()
    val actions = remember { ScheduleActions(store, nav, scope, open) }
    val supported = store.supported
    val active = foreground && !drawerOpen && supported
    val detail = store.detailId != null || nav.requestedDetail != null
    val editor = actions.editor
    val retry: () -> Unit = {
        scope.launch {
            if (!store.supported || store.activationMessage != null || cloud.discoveryError) rediscover()
            if (store.supported && store.visible) store.enter()
        }
    }
    DisposableEffect(active, online) {
        store.online = online
        if (!active) actions.dismiss()
        onDispose { store.leave() }
    }
    LaunchedEffect(active, online) {
        if (active) {
            store.enter()
            if (online) store.observe()
        }
    }
    LaunchedEffect(active, store.canShowList, store.canManage, nav.requestedDetail) {
        if (!active || !store.canShowList) return@LaunchedEffect
        val target = nav.requestedDetail
        if (target != null) {
            nav.requestedDetail = null
            actions.detail(target)
        } else if (nav.seed != null && !nav.startedSeed && store.canManage) {
            nav.startedSeed = true
            actions.editor = ScheduleEditorRoute(chat = nav.seed)
        }
    }
    SideEffect { nav.editing = editor != null }
    if (editor != null && supported) {
        CloudScheduleEditor(store, editor.initial, editor.copy, editor.chat != null,
            onBack = {
                actions.editor = null
                if (nav.seed != null && store.detailId == null) onHome()
            }, onSaved = actions::saved, initialText = editor.chat.orEmpty(), recovered = editor.recovered)
        return
    }
    val goBack: () -> Unit = {
        if (nav.seed != null) onHome()
        else if (detail) {
            nav.requestedDetail = null
            actions.closeDetail()
        } else onHome()
    }
    BackHandler(!drawerOpen && (detail || nav.seed != null), goBack)
    val scopeList = when {
        detail -> nav.history
        store.results -> nav.results
        else -> nav.plans
    }
    Column(Modifier.fillMaxSize().background(profileCanvas()).statusBarsPadding(),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (detail || nav.seed != null) IconButton(goBack) {
                    ProfileNavigationIcon(LobsterIconName.ChevronLeft, scheduleText("返回", "Back"))
                } else IconButton(openDrawer) { DrawerMenuIcon(scheduleText("打开菜单", "Open menu")) }
                Text(if (detail) store.detail?.title ?: scheduleText("任务详情", "Task details") else scheduleTitle,
                    Modifier.weight(1f).semantics { heading() }, style = LobsterTypography.NavigationTitle,
                    textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (detail) {
                    val item = store.detail
                    if (item == null) Spacer(Modifier.width(48.dp)) else ScheduleMenu(item, actions, detail = true)
                } else IconButton({ actions.creating = true }, Modifier.testTag("schedule.add"), enabled = actions.canCreate) {
                    LobsterIcon(LobsterIconName.ComposerAdd, 22.dp, contentDescription = newSchedule)
                }
            }
            if (supported && !detail && store.policy?.supportsResultFeed == true) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth()
                    .clip(CircleShape).background(MaterialTheme.colorScheme.onSurface.copy(alpha = .06f)).padding(3.dp)) {
                    listOf(false, true).forEach { results ->
                        val selected = store.results == results
                        Box(Modifier.weight(1f).heightIn(min = 44.dp).clip(CircleShape)
                            .background(if (selected) MaterialTheme.colorScheme.surface else Color.Transparent)
                            .selectable(selected, role = Role.Tab) {
                                actions.dismiss()
                                scope.launch { store.selectTab(results) }
                            }, contentAlignment = Alignment.Center) {
                            Text(if (results) scheduleText("结果", "Results") else scheduleText("任务", "Tasks"),
                                style = LobsterTypography.Emphasis)
                        }
                    }
                }
            }
            if (!detail && store.canShowList && !store.results) ScheduleFilters(store) {
                actions.dismiss()
                scope.launch { nav.plans.scrollToItem(0) }
            }
            if (!supported || !store.canShowList) {
                Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center) {
                    val unsupported = !supported && (cloud.caps != null || cloud.catalogProblem == CloudWorkspace.CatalogProblem.UNSUPPORTED)
                    when {
                        cloud.discovering || (supported && store.failure == null && online) -> ScheduleLoading()
                        unsupported -> Text(scheduleText("当前环境暂不支持定时任务。", "Schedules are unavailable in this environment."))
                        else -> ScheduleRetry(store.failure ?: scheduleText("无法加载定时任务", "Unable to load schedules"), retry)
                    }
                }
            } else {
                val plan = store.detail
                var manual by remember { mutableStateOf(false) }
                PullToRefreshBox(isRefreshing = manual, onRefresh = {
                    if (!manual && !store.loading) {
                        actions.order = emptyList()
                        scope.launch {
                            manual = true
                            try { store.refresh() } finally { manual = false }
                        }
                    }
                }, modifier = Modifier.weight(1f)) {
                    ScheduleList(actions, nav, scopeList, detail, retry, compose)
                }
                if (detail && plan != null) ScheduleCommands(plan, actions)
            }
        }
    }
    if (actions.creating && active) LobsterBottomSheet(onDismissRequest = { actions.creating = false }) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 16.dp)) {
            LobsterActionMenuItem(scheduleText("对话创建", "Create in chat"), LobsterIconName.Messages, actions.canCreate) {
                actions.creating = false
                if (cloud.supportsScheduleAgent) compose("") else actions.editor = ScheduleEditorRoute(chat = "")
            }
            HorizontalDivider(thickness = .5.dp)
            LobsterActionMenuItem(scheduleText("自定义创建", "Custom setup"), LobsterIconName.Pencil, actions.canCreate) {
                actions.creating = false
                actions.editor = ScheduleEditorRoute()
            }
            TextButton({ actions.creating = false }, Modifier.fillMaxWidth()) { Text(scheduleText("取消", "Cancel")) }
        }
    }
    actions.confirmation?.takeIf { active }?.let { dialog ->
        LobsterConfirmationDialog(dialog.title, dialog.message, scheduleText("取消", "Cancel"), dialog.label,
            { actions.confirmation = null }, {
                if (actions.confirmation === dialog && store.canManage) {
                    actions.confirmation = null
                    dialog.confirm()
                }
            }, confirmDestructive = dialog.destructive)
    }
}

@Composable
private fun ScheduleFilters(store: CloudScheduleStore, onChoose: () -> Unit) {
    val counts = remember(store.plans) { store.plans.groupingBy { it.status }.eachCount() }
    val statuses = buildList {
        add(null)
        add(ScheduleStatus.ACTIVE)
        add(ScheduleStatus.PAUSED)
        add(ScheduleStatus.FINISHED)
        if (ScheduleStatus.BLOCKED in counts || store.filter == ScheduleStatus.BLOCKED) add(ScheduleStatus.BLOCKED)
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 3.dp)) {
        for (status in statuses) {
            val selected = status == store.filter
            val count = if (status == null) store.plans.size else counts[status] ?: 0
            Box(Modifier.heightIn(min = 44.dp).selectable(selected, role = Role.Tab) {
                if (!selected) { store.filter = status; onChoose() }
            }.padding(horizontal = 3.dp), contentAlignment = Alignment.Center) {
                Text((status?.label ?: scheduleText("全部", "All")) + " " + count,
                    Modifier.background(if (selected) drawerPalette().primary else Color.Transparent, CircleShape)
                        .padding(horizontal = 12.dp, vertical = 7.dp), style = LobsterTypography.Emphasis,
                    color = if (selected) profileCanvas() else drawerPalette().secondary)
            }
        }
    }
}

@Composable
private fun ScheduleList(
    actions: ScheduleActions, nav: ScheduleNavigation, list: LazyListState, detail: Boolean,
    retry: () -> Unit, compose: (String) -> Unit,
) {
    val store = actions.store
    val scope = rememberCoroutineScope()
    val showRecords = detail || store.results
    val page = if (detail) store.history else store.feed
    val focused = store.focusedOccurrence
    val notice = store.notice
    val warning = store.detailFailure ?: store.failure ?: store.activationMessage
    val completed = store.completed
    val pending = store.pendingNotices.filter { !detail || it.scheduleId == store.detailId }
    val recovery = store.closedDraft?.takeIf { !detail || it.scheduleId == store.detailId }
    val limit = actions.full && (!detail || store.detail?.status == ScheduleStatus.FINISHED)
    val plans = remember(store.plans, store.filter, actions.order) {
        val filter = store.filter
        val rows = store.plans
        if (filter != null) rows.filter { it.status == filter }
        else if (actions.order.isEmpty() || actions.order.toSet() != rows.map { it.id }.toSet()) rows
        else rows.sortedWith(compareByDescending<CloudSchedule> { it.requiresAttention }.thenBy { actions.order.indexOf(it.id) })
    }
    LaunchedEffect(list, showRecords, detail) {
        if (showRecords) snapshotFlow { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 0 }.collect {
            if (detail) store.holdHistory = it else store.holdFeed = it
        }
    }
    // One static header keeps record indexes stable across changing notices and refreshes.
    LaunchedEffect(detail, page.items, focused) {
        if (detail && focused != null) {
            val index = page.items.indexOfFirst { it.id == focused }
            if (index >= 0) {
                list.scrollToItem(index + 1)
                delay(2400)
                store.focusedOccurrence = null
            }
        }
    }
    LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp, 0.dp, 16.dp, 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item(key = "header") {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (warning != null) ScheduleRetry(warning, retry)
                if (limit) Text(scheduleText("计划数量已达上限，请删除不再需要的计划。", "Schedule limit reached. Delete unused schedules."),
                    style = LobsterTypography.SecondaryBody)
                if (notice != null) Row(Modifier.fillMaxWidth().profileCard().padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(notice, Modifier.weight(1f), style = LobsterTypography.SecondaryBody)
                    IconButton({ store.notice = null }) { LobsterIcon(LobsterIconName.Close, 15.dp, contentDescription = scheduleText("关闭", "Close")) }
                }
                pending.forEach { key(it.id) { SchedulePendingAction(store, it, actions::resolved) } }
                if (recovery != null) TextButton({ actions.recover(recovery) }, enabled = store.allowsActivation) {
                    Text(scheduleText("恢复未提交的草稿", "Recover unsent draft"))
                }
                if (completed != null && !detail) {
                    val title = store.plans.firstOrNull { it.id == completed.scheduleId }?.title
                        ?: completed.scheduleTitle ?: scheduleTitle
                    Row(Modifier.fillMaxWidth().profileCard().padding(start = 14.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(title, style = LobsterTypography.Emphasis, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(scheduleText("本次运行已结束", "Run finished"), style = LobsterTypography.Caption,
                                color = drawerPalette().secondary)
                        }
                        TextButton({
                            store.completed = null
                            actions.detail(completed.scheduleId, completed.id)
                        }) { Text(scheduleText("查看结果", "View result")) }
                        IconButton({ store.completed = null }) {
                            LobsterIcon(LobsterIconName.Close, 15.dp, contentDescription = scheduleText("关闭", "Close"))
                        }
                    }
                }
                if (detail) {
                    val item = store.detail
                    if (item != null) {
                        ScheduleDetail(item, actions)
                        Text(scheduleText("执行记录", "Run history"), Modifier.padding(top = 10.dp).semantics { heading() },
                            style = LobsterTypography.CardTitle)
                    } else if (warning == null) ScheduleLoading()
                }
            }
        }
        if (showRecords) {
            if (!detail || store.detail != null) {
                items(page.items, key = { it.id }) { record ->
                    ScheduleResultCard(record, actions, detail, nav, list)
                }
                item(key = "pagination") {
                    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                        when {
                            page.failure != null -> ScheduleRetry(page.failure) { scope.launch { store.retryPage(detail) } }
                            page.loading -> ScheduleLoading()
                            page.cursor != null -> TextButton({ scope.launch { store.loadPage(detail, more = true) } }, enabled = store.online) {
                                Text(scheduleText("加载更多", "Load more"))
                            }
                            page.loaded && page.items.isEmpty() -> {
                                Text(if (detail) scheduleText("暂无执行记录", "No runs yet")
                                    else scheduleText("运行后，结果会显示在这里", "Results will appear here after a run"),
                                    Modifier.padding(top = 24.dp), color = drawerPalette().secondary)
                                if (!detail) TextButton({ scope.launch { store.selectTab(false) } }) {
                                    Text(scheduleText("查看任务", "View tasks"))
                                }
                            }
                        }
                    }
                }
            }
        } else if (plans.isEmpty()) {
            item {
                Column(Modifier.fillMaxWidth().padding(top = 48.dp), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (store.filter != null) {
                        TextButton({ store.filter = null }) { Text(scheduleText("查看全部", "View all")) }
                    } else {
                        LobsterIcon(LobsterIconName.ActivitySchedule, 42.dp)
                        Text(scheduleText("让云端按时帮你做事", "Let the cloud run tasks on schedule"),
                            style = LobsterTypography.SectionTitle, textAlign = TextAlign.Center)
                        LobsterPrimaryButton({ actions.creating = true }, enabled = actions.canCreate) { Text(newSchedule) }
                        TextButton({
                            val example = scheduleExamples.first()
                            if (store.policy?.supportsAgentTools == true) compose(example)
                            else actions.editor = ScheduleEditorRoute(chat = example)
                        }, enabled = actions.canCreate) { Text(scheduleExamples.first(), textAlign = TextAlign.Center) }
                    }
                }
            }
        } else items(plans, key = { it.id }) { SchedulePlanCard(it, actions) }
    }
    if (showRecords && page.buffered.isNotEmpty()) {
        Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.TopCenter) {
            ElevatedButton({
                scope.launch {
                    list.scrollToItem(0)
                    if (detail) store.holdHistory = false else store.holdFeed = false
                    store.loadPage(detail)
                }
            }) { Text(scheduleText("查看新结果", "Show new results")) }
        }
    }
}

@Composable
internal fun ScheduleRetry(message: String, retry: () -> Unit) {
    Row(Modifier.fillMaxWidth().profileCard().padding(horizontal = 14.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(message, Modifier.weight(1f), style = LobsterTypography.SecondaryBody)
        TextButton(retry) { Text(scheduleText("重试", "Retry")) }
    }
}

@Composable
private fun showScheduleProgress(): Boolean {
    var display by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(250); display = true }
    return display
}

@Composable
internal fun ScheduleLoading() {
    Box(Modifier.fillMaxWidth().height(52.dp), contentAlignment = Alignment.Center) {
        if (showScheduleProgress()) LobsterActivityIndicator()
    }
}

@Composable
private fun ScheduleMenu(plan: CloudSchedule, actions: ScheduleActions, detail: Boolean = false) {
    var menu by remember(plan.id, plan.version) { mutableStateOf(false) }
    val active = actions.enabled(plan)
    val store = actions.store
    Box {
        IconButton({ menu = true }, enabled = active) {
            LobsterIcon(LobsterIconName.MoreHorizontal, 19.dp, contentDescription = scheduleText("更多操作", "More actions"))
        }
        LobsterActionMenu(menu && active, { menu = false }) {
            Text(plan.title, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp).semantics { heading() },
                style = LobsterTypography.CardTitle, color = drawerPalette().primary,
                textAlign = TextAlign.Start, maxLines = 2, overflow = TextOverflow.Ellipsis)
            HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            if (plan.status == ScheduleStatus.FINISHED) {
                if (!detail) LobsterActionMenuItem(scheduleCopyLabel, LobsterIconName.Copy, actions.canCreate) {
                    menu = false
                    actions.edit(plan)
                }
            } else {
                LobsterActionMenuItem(ScheduleOperation.UPDATE.label, LobsterIconName.Pencil, store.allowsActivation) {
                    menu = false
                    actions.edit(plan)
                }
                if (!detail) {
                    val flight = plan.inFlight
                    if (flight != null) LobsterActionMenuItem(viewRunning, LobsterIconName.ArrowRight, flight.canOpen) {
                        menu = false
                        actions.open(flight)
                    } else if (plan.canRun) LobsterActionMenuItem(ScheduleOperation.RUN_NOW.label, LobsterIconName.Clock, store.allowsActivation) {
                        menu = false
                        actions.prepare(plan, run = true)
                    }
                }
            }
            if (!detail || plan.status != ScheduleStatus.FINISHED) HorizontalDivider(Modifier.padding(horizontal = 16.dp))
            LobsterActionMenuItem(ScheduleOperation.DELETE.label, LobsterIconName.Trash, destructive = true) {
                menu = false
                actions.delete(plan)
            }
        }
    }
}

private fun CloudSchedule.nextLabel(store: CloudScheduleStore, compact: Boolean): String {
    if (needsReview) return scheduleText("请核对上次执行结果", "Review the last run")
    if (needsReauthorization) return scheduleText("需重新授权", "Reauthorization required")
    if (status == ScheduleStatus.BLOCKED) return ScheduleOccurrence.reasonMessage(reason) ?: status.label
    if (status != ScheduleStatus.ACTIVE) return status.label
    val now = store.clock?.now
    val next = ScheduleClock.parse(nextFireAt)
    if (next != null && now != null) {
        if (next <= now) return scheduleText("已到计划时间，正在同步", "Due now, syncing")
        if (compact) return ScheduleClock.nextDay(nextFireAt, rule.timeZone, now)
    }
    return scheduleText("下次执行", "Next run") + " · " + ScheduleClock.display(nextFireAt, rule.timeZone)
}

@Composable
private fun SchedulePlanCard(plan: CloudSchedule, actions: ScheduleActions) {
    val store = actions.store
    val busy = actions.fetching == plan.id || store.pending.any { it.scheduleId == plan.id && it.id in store.submitting }
    val flight = plan.inFlight
    Column(Modifier.fillMaxWidth().profileCard().testTag("schedule.card." + plan.id)
        .clickable(enabled = store.online && !busy) { actions.detail(plan.id) }
        .padding(start = 16.dp, end = 10.dp, top = 7.dp, bottom = 4.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            LobsterIcon(LobsterIconName.Cloud, 19.dp, contentDescription = scheduleText("云端运行", "Runs in the cloud"))
            Text(plan.title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis, style = LobsterTypography.CardTitle)
            when {
                plan.status == ScheduleStatus.FINISHED || plan.status == ScheduleStatus.UNKNOWN -> Unit
                plan.requiresAttention -> TextButton({ actions.detail(plan.id) }, enabled = store.online && !busy) {
                    Text(scheduleText("去处理", "Review"))
                }
                else -> ScheduleSwitch(plan, actions, busy)
            }
        }
        plan.promptPreview?.let { Text(it, Modifier.padding(end = 6.dp), style = LobsterTypography.SecondaryBody,
            color = drawerPalette().secondary, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        ScheduleBadges(plan, store)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            LobsterIcon(LobsterIconName.ActivitySchedule, 15.dp, tint = drawerPalette().secondary)
            Text(plan.rule.summary + " · " + plan.nextLabel(store, true), Modifier.weight(1f),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
            ScheduleMenu(plan, actions)
        }
        if (flight != null && flight.waitingForAnswer && flight.canOpen) {
            TextButton({ actions.open(flight) }, enabled = store.online) { Text(flight.openLabel) }
        }
    }
}

@Composable
private fun ScheduleSwitch(plan: CloudSchedule, actions: ScheduleActions, busy: Boolean) {
    val checked = plan.status == ScheduleStatus.ACTIVE
    val progress = busy && showScheduleProgress()
    val colors = SwitchDefaults.colors()
    // Preserve the thumb, track and title width while waiting for the server to confirm the change.
    Box(contentAlignment = Alignment.Center) {
        Switch(
            checked = checked,
            onCheckedChange = { actions.toggle(plan) },
            enabled = actions.enabled(plan) && (checked || actions.store.allowsActivation && plan.lastOccurrence?.unknownState != true),
            modifier = Modifier.testTag("schedule.switch." + plan.id).semantics { contentDescription = plan.title },
            colors = if (!busy) colors else colors.copy(
                disabledCheckedThumbColor = colors.checkedThumbColor,
                disabledCheckedTrackColor = colors.checkedTrackColor,
                disabledCheckedBorderColor = colors.checkedBorderColor,
                disabledUncheckedThumbColor = colors.uncheckedThumbColor,
                disabledUncheckedTrackColor = colors.uncheckedTrackColor,
                disabledUncheckedBorderColor = colors.uncheckedBorderColor,
            ),
        )
        // Overlay the free end of the track. A thumb icon resizes the thumb and splits the switch's semantics.
        if (progress) LobsterActivityIndicator(
            Modifier.offset(x = if (checked) (-11).dp else 11.dp).size(14.dp),
            if (checked) colors.checkedThumbColor else colors.uncheckedThumbColor,
        )
    }
}

@Composable
private fun ScheduleBadges(plan: CloudSchedule, store: CloudScheduleStore) {
    if (plan.inFlight != null) Text(scheduleText("本次仍在进行", "Run in progress"),
        Modifier.padding(top = 5.dp), style = LobsterTypography.Caption, color = drawerPalette().secondary)
    val count = plan.consecutiveFailures ?: 0
    if (count >= (store.policy?.failureNoticeThreshold ?: 3)) {
        Text(scheduleText("已连续失败 $count 次", "$count consecutive failures"), Modifier.padding(top = 5.dp),
            style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.error)
    }
}

@Composable
internal fun ExpandableSchedulePrompt(prompt: String) {
    var expanded by remember(prompt) { mutableStateOf(false) }
    var clipped by remember(prompt) { mutableStateOf(false) }
    Text(prompt, style = LobsterTypography.Body, maxLines = if (expanded) Int.MAX_VALUE else 3,
        onTextLayout = { if (!expanded) clipped = it.hasVisualOverflow }, overflow = TextOverflow.Ellipsis)
    if (expanded || clipped) TextButton({ expanded = !expanded }) { Text(scheduleExpandLabel(expanded)) }
}

@Composable
private fun ScheduleDetail(plan: CloudSchedule, actions: ScheduleActions) {
    val store = actions.store
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().profileCard().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LobsterIcon(LobsterIconName.Cloud, 19.dp)
            Text(store.space + " · " + plan.status.label, style = LobsterTypography.Emphasis)
        }
        plan.prompt?.let { ExpandableSchedulePrompt(it) }
        HorizontalDivider(thickness = .5.dp)
        plan.model?.let { Text(scheduleText("模型", "Model") + " · " + it.scheduleModelLabel(), style = LobsterTypography.SecondaryBody) }
        Text(plan.rule.summary + " · " + plan.rule.timeZone, style = LobsterTypography.SecondaryBody)
        if (plan.rule.startDate != null && plan.rule.endDate != null) {
            Text(plan.rule.startDate + " – " + plan.rule.endDate, style = LobsterTypography.SecondaryBody)
        }
        Text(plan.nextLabel(store, false), style = LobsterTypography.Emphasis)
        if (plan.status == ScheduleStatus.ACTIVE && !plan.requiresAttention && store.policy?.dispatchEnabled != false &&
            ScheduleClock.parse(plan.nextFireAt) != null) {
            Text(scheduleText("到点后云端会安排执行，繁忙时可能排队。", "The cloud schedules the run when due. Busy periods may cause delays."),
                color = drawerPalette().secondary, style = LobsterTypography.Caption)
        }
        ScheduleBadges(plan, store)
        if (plan.inFlight != null) Text(scheduleStopHint, style = LobsterTypography.SecondaryBody)
        if (plan.needsReview) {
            Text(scheduleReviewMessage, style = LobsterTypography.SecondaryBody)
            store.history.items.firstOrNull { it.needsReview && it.canOpen }?.let { record ->
                TextButton({ actions.open(record) }, enabled = store.online) { Text(scheduleText("查看原结果", "View original result")) }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(store.syncedAt?.let { scheduleText("上次同步", "Last synced") + " · " +
                ScheduleClock.display(it, plan.rule.timeZone, seconds = true) }.orEmpty(),
                Modifier.weight(1f), color = drawerPalette().secondary, style = LobsterTypography.Caption)
            TextButton({ scope.launch { store.refresh() } }, enabled = !store.loading && store.online) { Text(refreshLabel) }
        }
    }
}

@Composable
private fun ScheduleCommands(item: CloudSchedule, actions: ScheduleActions) {
    val enabled = actions.enabled(item)
    val active = item.status == ScheduleStatus.ACTIVE
    val flight = item.inFlight
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (item.status == ScheduleStatus.FINISHED) {
            LobsterPrimaryButton({ actions.edit(item) }, Modifier.weight(1f), enabled && actions.canCreate) { Text(scheduleCopyLabel) }
        } else {
            if (item.status in setOf(ScheduleStatus.ACTIVE, ScheduleStatus.PAUSED, ScheduleStatus.BLOCKED)) {
                OutlinedButton({ actions.toggle(item) }, Modifier.weight(1f).heightIn(min = 48.dp),
                    enabled && (active || actions.store.allowsActivation && item.lastOccurrence?.unknownState != true)) {
                    Text(when {
                        active -> scheduleText("暂停任务", "Pause task")
                        item.needsReview -> scheduleText("核对并恢复", "Review and resume")
                        else -> scheduleText("恢复任务", "Resume task")
                    })
                }
            }
            if (flight != null) {
                LobsterPrimaryButton({ actions.open(flight) }, Modifier.weight(1f), flight.canOpen && actions.store.online) { Text(viewRunning) }
            } else if (item.canRun) {
                LobsterPrimaryButton({ actions.prepare(item, run = true) }, Modifier.weight(1f), enabled && actions.store.allowsActivation) {
                    Text(ScheduleOperation.RUN_NOW.label)
                }
            } else if (item.requiresAttention) {
                LobsterPrimaryButton({ actions.edit(item) }, Modifier.weight(1f), enabled && actions.store.allowsActivation) {
                    Text(scheduleText("修复设置", "Fix settings"))
                }
            }
        }
    }
}
