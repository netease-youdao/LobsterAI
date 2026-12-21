package com.youdao.lobsterai

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant

/** Activity-owned state survives the trip to a task; reset for each new sidebar entry/account. */
internal class TaskSearchState {
    var scope by mutableStateOf(TaskSource.ALL)
    var query by mutableStateOf(TextFieldValue())
    var results by mutableStateOf(emptyList<RemoteSessionSummary>())
    var loading by mutableStateOf(true)
    var failed by mutableStateOf(false)
    var opening by mutableStateOf<String?>(null)
    var openError by mutableStateOf<String?>(null)
    var loadedQuery by mutableStateOf<String?>(null)
    val list = LazyListState()
}

@Composable
internal fun TaskSearchScreen(owner: String, language: AppLanguage, client: RemoteDevicesClient?,
    state: TaskSearchState, onBack: () -> Unit, onOpen: (RemoteSessionSummary) -> Unit, cloud: CloudWorkspace? = null, onOpenCloud: ((String) -> Unit)? = null,
    hasDesktop: Boolean = client != null) {
    fun t(value: String) = L10n.source(value, language)
    val colors = drawerPalette()
    val dark = isLobsterInDarkTheme()
    val surface = if (dark) LobsterColors.DarkSurface else androidx.compose.ui.graphics.Color.White
    val field = if (dark) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    val accent = if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
    val isLargeFont = LocalDensity.current.fontScale >= 1.35f
    val hasScrolled by remember(state.list) {
        derivedStateOf { state.list.firstVisibleItemIndex > 0 || state.list.firstVisibleItemScrollOffset > 0 }
    }
    val topDividerAlpha by animateFloatAsState(targetValue = if (hasScrolled && !dark) 1f else 0f,
        animationSpec = androidx.compose.animation.core.tween(150), label = "searchTopDivider")
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val coroutine = rememberCoroutineScope()
    var retry by remember { mutableIntStateOf(0) }
    var submitTrigger by remember { mutableIntStateOf(0) }
    val lastSubmit = remember { intArrayOf(0) }
    val lastRetry = remember { intArrayOf(0) }
    val userQuery = remember { booleanArrayOf(false) }
    val keyword = state.query.text.trim()
    val isComposing = state.query.composition != null
    val displayedQuery = state.loadedQuery ?: keyword
    val displayedTokens = remember(displayedQuery) { RemoteTaskSearchPolicy.tokens(displayedQuery) }
    fun dismissKeyboard() { keyboard?.hide(); focusManager.clearFocus() }

    val view = LocalView.current
    val both = hasDesktop && cloud != null
    val showsDesktop = hasDesktop && client != null && (!both || state.scope != TaskSource.CLOUD)
    val showsCloud = cloud != null && (!both || state.scope != TaskSource.DESKTOP)
    val cloudRows = if (showsCloud) cloud!!.tasks.map { it.cloudSummary() }.filter { row ->
        displayedTokens.all { row.title.contains(it, ignoreCase = true) }
    } else emptyList()
    val cloudFailed = showsCloud && cloud?.listError == true
    val desktopFailed = showsDesktop && state.failed
    val blockingError = (cloudFailed || desktopFailed) && (!showsCloud || cloudFailed) && (!showsDesktop || desktopFailed)
    val rows = mergeTaskSources(cloudRows, if (showsDesktop) state.results else emptyList())
    LaunchedEffect(cloud, showsCloud, cloud?.api?.environment) {
        if (showsCloud && !cloud!!.tasksLoaded) cloud.list()
    }
    LaunchedEffect(client, owner, keyword, isComposing, retry, submitTrigger, client?.activityTimingNamespace, showsDesktop, state.scope) {
        if (isComposing) return@LaunchedEffect
        val immediate = retry != lastRetry[0] || submitTrigger != lastSubmit[0]
        lastRetry[0] = retry
        lastSubmit[0] = submitTrigger
        val changed = state.loadedQuery != keyword
        val silent = !changed && state.results.isNotEmpty() && !state.failed && !immediate
        if (!silent) state.loading = true
        if (keyword.isNotEmpty() && !silent && !immediate) delay(200)
        val analytics = if (showsDesktop && !silent && userQuery[0] && keyword.isNotEmpty())
            AppAnalytics.begin(RLogAction.SEARCH, "operation" to "query", "page" to "search") else null
        userQuery[0] = false
        try {
            if (showsDesktop) state.results = withContext(Dispatchers.IO) {
                requireNotNull(client).openCachedScope(owner)
                client.localTaskSearch(owner, keyword)
            }
            state.failed = false
            analytics?.success("result_count" to state.results.size)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) {
            if (changed) state.results = emptyList()
            analytics?.record("end", "failed")
            state.failed = true
        }
        state.loadedQuery = keyword
        state.loading = false
        if (changed) state.list.scrollToItem(0)
    }
    LaunchedEffect(state.list.isScrollInProgress) {
        if (state.list.isScrollInProgress) dismissKeyboard()
    }
    DisposableEffect(Unit) { onDispose { state.opening = null } }

    val tablet = LocalConfiguration.current.smallestScreenWidthDp >= 600
    val contentWidth = Modifier.widthIn(max = 760.dp).fillMaxWidth()
    val headerInset = if (tablet) 20.dp else 16.dp
    NavigationGlassScaffold(containerColor = surface, topBar = {
        Column(if (tablet) Modifier.fillMaxWidth().wrapContentWidth().then(contentWidth) else Modifier) {
            Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = headerInset).heightIn(min = 56.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                IconButton(onClick = { dismissKeyboard(); onBack() }, modifier = Modifier.size(40.dp)) {
                    ProfileNavigationIcon(LobsterIconName.ChevronLeft, t("返回"))
                }
                Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(field).padding(start = 12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (state.loading || showsCloud && cloud?.listBusy == true) {
                        LobsterActivityIndicator(modifier = Modifier.size(18.dp), color = colors.secondary)
                    } else {
                        LobsterIcon(LobsterIconName.Search, 18.dp, tint = colors.secondary)
                    }
                    BasicTextField(value = state.query, onValueChange = {
                        if (state.query.text != it.text || state.query.composition != it.composition) userQuery[0] = true
                        state.query = it
                    },
                        modifier = Modifier.weight(1f).heightIn(min = 44.dp).focusRequester(focus)
                            .semantics { contentDescription = t("搜索任务") },
                        textStyle = LobsterTypography.Body.copy(color = colors.primary), singleLine = true,
                        cursorBrush = SolidColor(accent),
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = {
                            if (cloud != null && !isComposing && keyword.isNotEmpty()) {
                                val fields = arrayOf("operation" to "query", "page" to "cloud_search")
                                if (state.loadedQuery == keyword) AppAnalytics.record(RLogAction.SEARCH, *fields, "result_count" to state.results.size)
                                else AppAnalytics.record(RLogAction.SEARCH, *fields)
                            }
                            dismissKeyboard()
                            if (!isComposing && (state.loading || state.loadedQuery != keyword)) submitTrigger++
                        }),
                        decorationBox = { inner -> Box(contentAlignment = Alignment.CenterStart) {
                            if (state.query.text.isEmpty()) Text(t("搜索任务"), style = LobsterTypography.Body, color = colors.secondary)
                            inner()
                        } })
                    if (state.query.text.isNotEmpty()) IconButton(onClick = {
                        state.query = TextFieldValue(); focus.requestFocus(); keyboard?.show()
                    }, modifier = Modifier.size(44.dp)) {
                        LobsterIcon(LobsterIconName.CloseCircleFilled, 18.dp, tint = colors.secondary, contentDescription = t("清空搜索内容"))
                    } else Spacer(Modifier.width(12.dp))
                }
            }
            if (both) Row(Modifier.padding(start = headerInset, end = headerInset, top = 4.dp, bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                TaskSource.entries.forEach { source ->
                    val selected = state.scope == source
                    val scopeDescription = t("筛选任务") + " · " + t(source.label)
                    Box(Modifier.semantics { contentDescription = scopeDescription }.heightIn(min = 30.dp).clip(CircleShape)
                        .background(if (selected) colors.selectedSurface else field)
                        .selectable(selected, role = androidx.compose.ui.semantics.Role.Tab) {
                            if (!selected) {
                                LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                                state.results = emptyList()
                                state.failed = false
                                state.loadedQuery = null
                                state.loading = true
                                state.scope = source
                                coroutine.launch { state.list.scrollToItem(0) }
                            }
                        }.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                        Text(t(source.label), style = LobsterTypography.Caption,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                            color = if (selected) colors.primary else colors.secondary)
                    }
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.separator, modifier = Modifier.alpha(topDividerAlpha))
        }
    }) { glassPadding ->
    Column(Modifier.fillMaxSize().padding(bottom = glassPadding.calculateBottomPadding()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(contentWidth.weight(1f)) {
            LazyColumn(state = state.list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = glassPadding.calculateTopPadding())) {
                if (rows.isNotEmpty() && showsCloud && cloud?.listError == true) item(key = "search.cloud.error") {
                    TaskSyncNotice("云端任务暂未同步", cloud.listBusy) { coroutine.launch { cloud.retryList() } }
                }
                if (rows.isNotEmpty() && desktopFailed) item(key = "search.desktop.error") {
                    TaskSyncNotice("电脑任务暂未同步", state.loading) { retry++ }
                }
                if (rows.isEmpty() && !state.loading && !(showsCloud && cloud?.listBusy == true) && !isComposing && (state.loadedQuery != null || state.failed)) item(key = "search.empty") {
                    Column(Modifier.fillMaxWidth().padding(top = 64.dp, bottom = 24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Box(Modifier.size(64.dp).clip(CircleShape).background(field), contentAlignment = Alignment.Center) {
                            LobsterIcon(if (blockingError) LobsterIconName.AlertCircle else LobsterIconName.Search, 30.dp, tint = colors.secondary)
                        }
                        if (blockingError) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(t(if (desktopFailed) "本地任务读取失败，请重试" else "任务同步失败"), style = LobsterTypography.SecondaryBody, color = colors.secondary, textAlign = TextAlign.Center)
                                TextButton(
                                    onClick = {
                                        if (cloudFailed) {
                                            AppAnalytics.record(RLogAction.HISTORY, "operation" to "retry", "page" to "cloud_search")
                                            coroutine.launch { cloud?.retryList() }
                                        }
                                        if (desktopFailed) {
                                            AppAnalytics.record(RLogAction.SEARCH, "operation" to "retry", "page" to "search")
                                            userQuery[0] = true
                                            retry++
                                        }
                                    },
                                    modifier = Modifier.defaultMinSize(minWidth = 80.dp, minHeight = 44.dp),
                                ) { Text(t("重试"), color = accent) }
                            }
                        } else {
                            Text(t(if (displayedQuery.isEmpty()) (if (!showsDesktop && showsCloud) "暂无云端任务" else "暂无本地任务") else "未找到相关任务"),
                                style = LobsterTypography.CardTitle, color = colors.primary, textAlign = TextAlign.Center)
                            if (displayedQuery.isNotEmpty()) {
                                Text(t("可尝试更换关键词，或用空格分隔多个词"),
                                    style = LobsterTypography.SecondaryBody, color = colors.secondary, textAlign = TextAlign.Center)
                            }
                        }
                    }
                }
                if (rows.isNotEmpty()) item(key = "search.header") {
                    val headerText = if (displayedQuery.isEmpty()) t("最近任务") else "${t("搜索结果")} (${rows.size})"
                    Text(
                        headerText,
                        Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp).semantics { heading() },
                        style = LobsterTypography.Caption,
                        color = colors.secondary,
                    )
                }
                items(rows, key = { it.key }) { item ->
                    val session = item.session
                    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.clickable(enabled = state.opening == null) {
                        dismissKeyboard(); state.opening = item.key
                        coroutine.launch {
                            try {
                                val current = if (item.cloud) cloud!!.tasks.firstOrNull { it.field("id") == session.id }?.cloudSummary() else withContext(Dispatchers.IO) { requireNotNull(client).localTaskSearchSession(owner, session.id) }
                                if (current != null) {
                                    if (item.cloud && onOpenCloud != null) onOpenCloud(current.id) else onOpen(current)
                                } else {
                                    if (!item.cloud) state.results = state.results.filterNot { it.id == session.id }
                                    state.openError = "该任务已被删除或不再可用"
                                }
                            } catch (cancelled: CancellationException) { throw cancelled }
                            catch (_: Exception) { state.openError = "本地任务读取失败，请重试" }
                            finally { state.opening = null }
                        }
                    }.heightIn(min = 72.dp)
                        .padding(vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(7.dp)) {
                        val title = session.displayTitle
                        val highlighted = remember(title, displayedTokens, accent) { buildAnnotatedString {
                            append(title)
                            for (token in displayedTokens) {
                                var start = title.indexOf(token, ignoreCase = true)
                                while (start >= 0) {
                                    addStyle(SpanStyle(color = accent, fontWeight = FontWeight.SemiBold), start, start + token.length)
                                    start = title.indexOf(token, start + token.length, ignoreCase = true)
                                }
                            }
                        } }
                        val showSource = both && state.scope == TaskSource.ALL
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (session.isForked && !showSource) {
                                SessionForkIcon()
                                Spacer(Modifier.width(4.dp))
                            }
                            Text(highlighted, Modifier.weight(1f), style = LobsterTypography.CardTitle, color = colors.primary,
                                maxLines = if (isLargeFont) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                            if (state.opening == item.key) LobsterActivityIndicator(color = accent)
                        }
                        val subtitle = if (item.cloud) listOfNotNull(t("云端").takeIf { both && state.scope == TaskSource.ALL },
                            cloudStatus(session.runStatus)?.title?.let(::t)).joinToString(" · ") else listOfNotNull(session.deviceName.compactDrawerDeviceName(), session.agentName?.let { name ->
                            val id = DrawerAgentPolicy.agentId(session)
                            agentDisplayName(id, name, id == "main")
                        }).filter { it.isNotEmpty() }.joinToString(" · ")
                        val time = remember(session.updatedAt) { runCatching { RemoteSessionTimeFormatter.format(Instant.parse(session.updatedAt)) }.getOrNull() }
                        val subtitleLabel: @Composable (Modifier) -> Unit = { modifier ->
                            Row(modifier, horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                                if (showSource) LobsterIcon(
                                    if (item.cloud) LobsterIconName.Cloud else LobsterIconName.Computer, 11.5.dp,
                                    tint = colors.tertiary, contentDescription = t(if (item.cloud) "云端" else "电脑"))
                                if (session.isForked && showSource) SessionForkIcon(tint = colors.tertiary)
                                Text(subtitle, style = LobsterTypography.Caption, color = colors.secondary,
                                    maxLines = if (isLargeFont) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
                            }
                        }
                        if (isLargeFont) {
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (subtitle.isNotEmpty() || both && state.scope == TaskSource.ALL) subtitleLabel(Modifier)
                                if (time != null) Text(time, style = LobsterTypography.Caption, color = colors.secondary)
                            }
                        } else {
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                                subtitleLabel(Modifier.weight(1f))
                                if (time != null) Text(time, style = LobsterTypography.Caption, color = colors.secondary, maxLines = 1)
                            }
                        }
                    }
                    HorizontalDivider(thickness = 0.5.dp, color = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder)
                }
                if (showsCloud && cloud?.cursor != null && !cloud.listError) item(key = "search.more") {
                    Text(t("搜索范围为已加载的云端任务"), Modifier.padding(vertical = 8.dp),
                        style = LobsterTypography.Caption, color = colors.secondary)
                    TextButton(onClick = {
                        AppAnalytics.record(RLogAction.HISTORY, "operation" to "load_more", "page" to "cloud_search")
                        coroutine.launch { cloud.list(more = true) }
                    }, enabled = !cloud.listBusy) {
                        if (cloud.listBusy) LobsterActivityIndicator() else Text(t("加载更多"))
                    }
                }
                if (!showsCloud && state.results.isNotEmpty()) item(key = "search.scope") { Text(t("仅搜索本地已同步任务"),
                    Modifier.fillMaxWidth().padding(24.dp), style = LobsterTypography.Caption, color = colors.secondary, textAlign = TextAlign.Center) }
            }
        }
    }
    state.openError?.let { message -> LobsterAlertDialog(onDismissRequest = { state.openError = null },
        title = { Text(t("暂时无法打开任务")) }, text = { Text(t(message)) },
        confirmButton = { TextButton(onClick = { state.openError = null }) { Text(t("确定")) } }) }
}
}
