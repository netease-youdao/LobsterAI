package com.youdao.lobsterai

import android.util.Log
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import java.io.File
import java.time.LocalDate

private const val UsageDisclosureDurationMillis = 240

@Composable private fun usagePalette(): DrawerPalette = drawerPalette().copy(
    secondary = if (isSystemInDarkTheme()) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun UsageScreen(api: UsageApi, name: String, language: AppLanguage, modifier: Modifier = Modifier,
    focusRecords: Boolean = false, onRecordsFocused: () -> Unit = {},
    activityOnly: Boolean = false, initialBalance: String? = null, onUpgrade: (() -> Unit)? = null,
    onTrial: (() -> Unit)? = null,
    state: UsageState = remember(api) { UsageState(api, { Log.i("LobsterUsage", it) }) },
    onBalanceChanged: (String) -> Unit = {}, onLogin: () -> Unit) {
    LaunchedEffect(state.balance) {
        state.balance?.let { onBalanceChanged(UsageFormat.credits(it.total)) }
    }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var mode by rememberSaveable { mutableStateOf(UsageMode.DAILY) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var hidden by rememberSaveable { mutableStateOf(true) }
    var creditsOpen by rememberSaveable { mutableStateOf(false) }
    var unlinkedOpen by rememberSaveable { mutableStateOf(false) }
    var expanded by rememberSaveable { mutableStateOf<String?>(null) }
    var peakInfo by remember { mutableStateOf(false) }
    var recordsInfo by remember { mutableStateOf(false) }
    var sharing by remember { mutableStateOf(false) }
    var shareFile by remember { mutableStateOf<File?>(null) }
    var shareError by remember { mutableStateOf(false) }
    val colors = usagePalette()
    fun text(key: String, vararg args: Any) = usageText(key, language, *args)
    LaunchedEffect(state) {
        AppAnalytics.record(RLogAction.USAGE, "operation" to "view", "activity_mode" to mode.name.lowercase(java.util.Locale.ROOT))
        Log.i("LobsterRenderer","Usage screen opened")
    }
    val sections = if (activityOnly) listOf(UsageSection.ACTIVITY) else listOf(UsageSection.BALANCE, UsageSection.STATS, UsageSection.RECORDS)
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner, state, activityOnly) {
        // Adding the observer also delivers ON_RESUME when this page opens while active.
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) scope.launch { state.refresh(sections) }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    LaunchedEffect(focusRecords, activityOnly) {
        if (focusRecords && !activityOnly) {
            // The balance and credit breakdown cards precede the records header.
            listState.scrollToItem(2)
            onRecordsFocused()
        }
    }
    val metrics = remember(state.days) { UsageMetrics.from(state.days) }
    LobsterPullToRefresh(isRefreshing=state.refreshing, onRefresh={AppAnalytics.record(RLogAction.USAGE, "operation" to "refresh"); scope.launch { state.refresh(sections) }}, modifier=modifier.fillMaxSize().background(profileCanvas())) {
        LazyColumn(Modifier.widthIn(max=720.dp).fillMaxSize().align(Alignment.TopCenter), state = listState, contentPadding=PaddingValues(start=16.dp, end=16.dp, top=LocalNavigationContentTop.current + 12.dp, bottom=28.dp),
            verticalArrangement=Arrangement.spacedBy(0.dp)) {
            if (!activityOnly) {
                item("balance") { UsageCard {
                    // Flow the action below the balance when a large number or text size needs the width.
                    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Column(Modifier.align(Alignment.CenterVertically).padding(end = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(text("balance"), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                            Text(state.balance?.total?.let(UsageFormat::credits) ?: initialBalance ?: "—", style = LobsterTypography.DisplayTitle)
                        }
                        if (onTrial != null) {
                            Box(Modifier.align(Alignment.CenterVertically)) {
                                TrialEntry(language, compact = true, onClick = onTrial)
                            }
                        } else if (onUpgrade != null) {
                            Button(onClick = onUpgrade, modifier = Modifier.align(Alignment.CenterVertically).heightIn(min = 36.dp),
                                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
                                colors = primaryActionButtonColors()) {
                                Text(storageText("升级", "Upgrade", language),
                                    style = LobsterTypography.Emphasis.copy(fontWeight = FontWeight.SemiBold))
                            }
                        }
                    }
                    if (onTrial == null && onUpgrade != null) {
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(profileCanvas())
                            .clickable(role = Role.Button, onClick = onUpgrade).heightIn(min = 44.dp).padding(horizontal = 12.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            LobsterIcon(LobsterIconName.Sparkles, 13.5.dp, tint = colors.primary)
                            Text(storageText("升级解锁更多积分与权益", "Upgrade for more credits and benefits", language),
                                Modifier.weight(1f), style = LobsterTypography.Caption)
                            LobsterIcon(LobsterIconName.ProfileDisclosure, 11.dp, tint = colors.tertiary)
                        }
                    }
                    HorizontalDivider(thickness = .5.dp, color = colors.separator)
                    val todayLabel: @Composable (Modifier) -> Unit = { modifier ->
                        Text(text("today_credits"), modifier, color = colors.secondary, style = LobsterTypography.Caption)
                    }
                    val todayValue: @Composable () -> Unit = {
                        state.stats?.let {
                            Text("${UsageFormat.credits(it.todayCredits)} ${text("credits")} · ${UsageFormat.today(it.todayTokens)} ${text("tokens_unit")}", style = LobsterTypography.Caption)
                        } ?: if (UsageSection.STATS in state.errors) Text("—") else UsageSkeletonBar(132)
                    }
                    if (LocalDensity.current.fontScale > 1.3f) {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            todayLabel(Modifier)
                            todayValue()
                        }
                    } else Row(Modifier.fillMaxWidth().heightIn(min = 22.dp), verticalAlignment = Alignment.CenterVertically) {
                        todayLabel(Modifier.weight(1f))
                        todayValue()
                    }
                    UsageError(state, UsageSection.STATS, language, onLogin)
                } }
                item("credits") { UsageCard(grouped = true) {
                    Text(text("credit_details"), Modifier.padding(top = 14.dp, bottom = 10.dp), color = colors.secondary, style = LobsterTypography.Emphasis)
                    HorizontalDivider(color = colors.separator)
                    val balance = state.balance
                    if (balance == null) {
                        if (UsageSection.BALANCE in state.errors) UsageError(state, UsageSection.BALANCE, language, onLogin)
                        else UsageSkeletonRows(listOf(116, 92))
                    } else {
                        val credits = balance.availableCredits
                        val visibleCredits = if (creditsOpen) credits else credits.take(3)
                        visibleCredits.forEachIndexed { index, credit ->
                            Row(Modifier.fillMaxWidth().heightIn(min = 60.dp), verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f).padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(if (language == AppLanguage.ENGLISH) credit.labelEn ?: credit.label else credit.label, style = LobsterTypography.SecondaryBody)
                                    Text(credit.expires?.let { text("expires", it.take(10)) } ?: text("no_expiry"), color = colors.secondary, style = LobsterTypography.Caption)
                                }
                                Text(UsageFormat.credits(credit.remaining), style = LobsterTypography.Emphasis)
                            }
                            if (index < visibleCredits.lastIndex || credits.size > 3) HorizontalDivider(thickness = .5.dp, color = colors.separator)
                        }
                        if (credits.isEmpty()) Box(Modifier.heightIn(min = 60.dp), contentAlignment = Alignment.CenterStart) {
                            Text(text("no_credits"), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                        }
                        if (credits.size > 3) {
                            val label = if (creditsOpen) storageText("收起", "Show less", language)
                                else storageText("展开全部 (${credits.size})", "Show all (${credits.size})", language)
                            Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { creditsOpen = !creditsOpen }.heightIn(min = 44.dp),
                                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.CenterVertically) {
                                Text(label, color = colors.secondary, style = LobsterTypography.Caption)
                                LobsterIcon(LobsterIconName.ProfileDisclosure, 12.dp, Modifier.rotate(if (creditsOpen) -90f else 90f), tint = colors.secondary)
                            }
                        }
                    }
                } }
            } else {
                item("overview") { UsageCard {
                val waiting = state.days.isEmpty() && UsageSection.ACTIVITY !in state.errors
                UsageMetricPair(first = {
                    UsageMetric(text("overview.total"),if(state.days.isEmpty()) "—" else UsageFormat.compact(metrics.total,language), waiting = waiting)
                }, second = {
                    UsageMetric(text("overview.peak"),if(state.days.isEmpty()) "—" else UsageFormat.compact(metrics.peak,language),info={peakInfo=true}, waiting = waiting)
                })
                HorizontalDivider(thickness = .5.dp, color = colors.separator)
                UsageMetricPair(first = {
                    UsageMetric(text("overview.current"),if(state.days.isEmpty()) "—" else metrics.current.toString(),text("day_unit"), waiting = waiting)
                }, second = {
                    UsageMetric(text("overview.longest"),if(state.days.isEmpty()) "—" else metrics.longest.toString(),text("day_unit"), waiting = waiting)
                })
                } }
            item("activity") { UsageCard {
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                    Text(text("activity"), modifier=Modifier.weight(1f), style = LobsterTypography.NavigationTitle)
                    IconButton(enabled=state.days.isNotEmpty() && state.errors[UsageSection.ACTIVITY]==null && !sharing,onClick={
                        AppAnalytics.record(RLogAction.USAGE, "operation" to "generate_share_image", "activity_mode" to mode.name.lowercase(java.util.Locale.ROOT))
                        sharing=true; shareError=false
                        scope.launch {
                            try {
                                val days=state.days; val chosen=mode
                                shareFile=withContext(Dispatchers.Default) { UsageShare.render(context.applicationContext,days,chosen,name,language) }
                                Log.i("LobsterRenderer","Usage share image ready mode=$chosen")
                            } catch(cancelled: CancellationException) { throw cancelled }
                            catch(error: Exception) { shareError=true; Log.w("LobsterUsage","Share failed kind=${error.javaClass.simpleName}") }
                            finally { sharing=false }
                        }
                    }) {
                        Box(Modifier.fillMaxSize(),contentAlignment=Alignment.CenterEnd) {
                            if(sharing) LobsterActivityIndicator(color=colors.secondary)
                            else LobsterIcon(LobsterIconName.Share,18.dp,tint=colors.primary,contentDescription=text("share"))
                        }
                    }
                }
                fun chooseMode(choice: UsageMode) {
                    if (mode != choice) {
                        AppAnalytics.record(RLogAction.USAGE, "operation" to "change_mode", "activity_mode" to choice.name.lowercase(java.util.Locale.ROOT))
                        mode = choice
                    }
                }
                if (LocalDensity.current.fontScale > 1.3f) {
                    var menuOpen by remember { mutableStateOf(false) }
                    Box {
                        TextButton(onClick = { menuOpen = true }) {
                            Text(text("mode.${mode.name.lowercase()}"), color = colors.primary)
                            Spacer(Modifier.width(6.dp))
                            LobsterIcon(LobsterIconName.ChevronDown, 12.dp, tint = colors.secondary)
                        }
                        LobsterActionMenu(menuOpen, { menuOpen = false }) {
                            UsageMode.entries.forEachIndexed { index, choice ->
                                if (index > 0) LobsterActionMenuDivider()
                                ProfilePickerMenuRow(text("mode.${choice.name.lowercase()}"), mode == choice) {
                                    menuOpen = false
                                    chooseMode(choice)
                                }
                            }
                        }
                    }
                } else {
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(50)).background(if(isLobsterInDarkTheme()) ProfileVisuals.themeTrackDark else ProfileVisuals.themeTrackLight).padding(2.dp)) {
                        UsageMode.entries.forEach { choice ->
                            val label=text("mode.${choice.name.lowercase()}")
                            Box(Modifier.weight(1f).heightIn(min=28.dp).clip(RoundedCornerShape(50))
                                .background(if(mode==choice) colors.iconSurface else Color.Transparent)
                                .clickable(role=Role.RadioButton) { chooseMode(choice) }
                                .semantics { this.selected=mode==choice }.padding(horizontal=6.dp,vertical=2.dp),contentAlignment=Alignment.Center) {
                                Text(label, style = LobsterTypography.Emphasis)
                            }
                        }
                    }
                }
                Column(Modifier.fillMaxWidth().heightIn(min = 218.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (state.days.isNotEmpty()) UsageHeatmap(state.days, mode, selected, language) { selected = it.toString() }
                    else if (UsageSection.ACTIVITY in state.errors) UsageError(state, UsageSection.ACTIVITY, language, onLogin)
                    else {
                        Spacer(Modifier.fillMaxWidth().height(168.dp).background(colors.separator, RoundedCornerShape(10.dp)))
                        UsageSkeletonBar(140)
                    }
                }
                if(shareError) Text(text("share_failed"), color=colors.secondary, style = LobsterTypography.SecondaryBody)
            } }
            }
            val records=state.records
            if(!activityOnly) {
                item("records-header") { UsageCard(top=true,bottom=false,separated=false,compact=true) {
                    if(LocalDensity.current.fontScale>1.3f) {
                        Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
                            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                                Text(text("recent"), modifier=Modifier.weight(1f), style = LobsterTypography.NavigationTitle)
                                IconButton(onClick={hidden=!hidden; AppAnalytics.record(RLogAction.USAGE, "operation" to "toggle_titles", "outcome" to if (hidden) "hidden" else "visible")}) { UsageEye(hidden,text(if(hidden) "show_titles" else "hide_titles")) }
                            }
                            UsageRecordsDateRange(language, Modifier.align(Alignment.End)) { recordsInfo=true }
                        }
                    } else {
                        Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
                            Text(text("recent"), style = LobsterTypography.NavigationTitle)
                            IconButton(onClick={hidden=!hidden; AppAnalytics.record(RLogAction.USAGE, "operation" to "toggle_titles", "outcome" to if (hidden) "hidden" else "visible")}) { UsageEye(hidden,text(if(hidden) "show_titles" else "hide_titles")) }
                            Spacer(Modifier.weight(1f))
                            UsageRecordsDateRange(language) { recordsInfo=true }
                        }
                    }
                    HorizontalDivider(thickness = .5.dp, color = colors.separator)
                    UsageError(state,UsageSection.RECORDS,language,onLogin)
                    if (state.sessions.isEmpty() && state.legacy.isEmpty() && UsageSection.RECORDS !in state.errors) {
                        if (records == null) UsageSkeletonRows(listOf(156, 128, 142))
                        else Box(Modifier.fillMaxWidth().heightIn(min = 72.dp), contentAlignment = Alignment.Center) {
                            Text(storageText("暂无消耗记录", "No usage records", language), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                        }
                    }
                } }
                items(state.sessions,key={"session:${it.id}"}) { group -> UsageCard(top=false,bottom=false,separated=false,grouped=true) {
                    val snapshot=records?.snapshot.orEmpty()
                    UsageSessionRow(api,group,snapshot,state.query,language,hidden,expanded==group.id) {
                        expanded=if(expanded==group.id) null else group.id
                        AppAnalytics.record(RLogAction.USAGE, "operation" to "expand_record", "outcome" to if (expanded != null) "expanded" else "collapsed")
                        Log.d("LobsterRenderer","Usage row toggled expanded=${expanded!=null}")
                    }
                    HorizontalDivider(color=colors.separator)
                } }
                if(records!=null && (state.sessions.isNotEmpty() || records.sessions.hasMore)) item("more") {
                    UsageCard(top=false,bottom=false,separated=false,compact=true) {
                        UsagePaginationFooter("${state.generation}:${records.snapshot}:sessions:${records.sessions.page}",
                            records.sessions.hasMore,state.paging && state.pagingUnlinked==false,
                            !state.paging && !state.refreshing && state.pending.isEmpty() && state.errors[UsageSection.RECORDS]==null,
                            state.pageErrors[false],language,analyticsCategory="sessionsPage") {
                            if(state.pageErrors[false]?.login==true) onLogin() else scope.launch { state.more(false) }
                        }
                    }
                }
                if(state.legacy.isNotEmpty()) item("legacy") { UsageCard(top=false,bottom=false,separated=false) {
                    UsageDisclosure(text("unlinked",records?.legacy?.total ?: state.legacy.size),unlinkedOpen) { unlinkedOpen=!unlinkedOpen; AppAnalytics.record(RLogAction.USAGE, "operation" to "toggle_legacy", "outcome" to if (unlinkedOpen) "expanded" else "collapsed") }
                    if(unlinkedOpen) {
                        state.legacy.forEach { call ->
                            UsageRecordRow(if(hidden) text("hidden") else call.message ?: text("model_call"),
                                UsageFormat.time(call.time)+" · "+(call.model ?: "—"),"−"+UsageFormat.credits(call.credits))
                            Text(text("token_detail",call.input.toString(),call.output.toString()), color=colors.secondary, style = LobsterTypography.Caption)
                            HorizontalDivider(color=colors.separator)
                        }
                        if(records!=null) UsagePaginationFooter("${state.generation}:${records.snapshot}:legacy:${records.legacy.page}",
                            records.legacy.hasMore,state.paging && state.pagingUnlinked==true,
                            !state.paging && !state.refreshing && state.pending.isEmpty() && state.errors[UsageSection.RECORDS]==null,
                            state.pageErrors[true],language,analyticsCategory="legacyPage") {
                            if(state.pageErrors[true]?.login==true) onLogin() else scope.launch { state.more(true) }
                        }
                    }
                } }
                item("records-footer") { UsageCard(top=false,bottom=true,separated=false) {} }
            }
        }
    }
    if(peakInfo) UsagePeakDialog(language) { peakInfo=false }
    if(recordsInfo) UsageInfoDialog(language,"recent","records_web_hint") { recordsInfo=false }
    shareFile?.let { file -> UsageSharePreview(file,language) { shareFile=null } }
}

@Composable
private fun UsageRecordsDateRange(language: AppLanguage, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val colors = usagePalette()
    Row(
        modifier = modifier
            .clickable(role=Role.Button, onClickLabel=usageText("records_web_hint",language), onClick=onClick)
            .sizeIn(minWidth=48.dp,minHeight=48.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(usageText("seven_days",language), color=colors.secondary, style=LobsterTypography.Emphasis)
        LobsterIcon(LobsterIconName.InfoCircle,12.dp,tint=colors.secondary,contentDescription=null)
    }
}

@Composable private fun UsageCard(top: Boolean=true,bottom: Boolean=true,separated: Boolean=true,compact: Boolean=false,grouped: Boolean=false,content: @Composable ColumnScope.() -> Unit) {
    val colors=usagePalette()
    Surface(color=colors.iconSurface,contentColor=colors.primary,shape=RoundedCornerShape(topStart=if(top) 18.dp else 0.dp,topEnd=if(top) 18.dp else 0.dp,bottomStart=if(bottom) 18.dp else 0.dp,bottomEnd=if(bottom) 18.dp else 0.dp),modifier=Modifier.fillMaxWidth().padding(bottom=if(separated) 16.dp else 0.dp)) {
        Column(Modifier.padding(horizontal=18.dp,vertical=if(grouped) 0.dp else if(compact || (!top && bottom)) 6.dp else 18.dp),verticalArrangement=Arrangement.spacedBy(if(grouped || compact) 0.dp else 14.dp),content=content)
    }
}
@Composable
private fun UsageSkeletonRows(widths: List<Int>) {
    val colors = usagePalette()
    widths.forEachIndexed { index, width ->
        Row(Modifier.fillMaxWidth().height(60.dp), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                UsageSkeletonBar(width)
                UsageSkeletonBar(84)
            }
            UsageSkeletonBar(54)
        }
        if (index < widths.lastIndex) HorizontalDivider(thickness = .5.dp, color = colors.separator)
    }
}

@Composable
private fun UsageSkeletonBar(width: Int, height: Int = 12) {
    Spacer(Modifier.size(width.dp, height.dp).background(usagePalette().separator, RoundedCornerShape(6.dp)))
}

@Composable private fun UsageMetricPair(first: @Composable () -> Unit, second: @Composable () -> Unit) {
    if(LocalDensity.current.fontScale>1.3f) Column(verticalArrangement=Arrangement.spacedBy(20.dp)) { first(); second() }
    else Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(24.dp)) {
        Box(Modifier.weight(1f)) { first() }; Box(Modifier.weight(1f)) { second() }
    }
}
@Composable private fun UsageMetric(title: String,value: String,unit: String="",info: (() -> Unit)?=null, waiting: Boolean = false) {
    Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        Row(Modifier.heightIn(min=36.dp),verticalAlignment=Alignment.CenterVertically) {
            Text(title, color=usagePalette().secondary, modifier=Modifier.weight(1f,false), style = LobsterTypography.Caption)
            if(info!=null) IconButton(onClick=info,modifier=Modifier.size(20.dp)) { LobsterIcon(LobsterIconName.InfoCircle,12.dp,tint=usagePalette().secondary,contentDescription=title) }
        }
        if (waiting) Box(Modifier.heightIn(min = 28.dp), contentAlignment = Alignment.CenterStart) { UsageSkeletonBar(64, 22) }
        else UsageMetricValue(value,unit)
    }
}
/** Measure the complete value and unit before layout; never ellipsize a usage amount. */
@Composable private fun UsageMetricValue(value: String, unit: String) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val style = LobsterTypography.PageTitle
    val secondary = usagePalette().secondary
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val available = constraints.maxWidth
        val gap = with(density) { 5.dp.roundToPx() }
        fun width(text: String, size: Int, base: androidx.compose.ui.text.TextStyle = style) =
            measurer.measure(text, base.copy(fontSize = size.sp), softWrap = false).size.width
        val unitWidth = if(unit.isEmpty()) 0 else width(unit, LobsterTypography.Caption.fontSize.value.toInt(), LobsterTypography.Caption) + gap
        val inlineSize = (LobsterTypography.PageTitle.fontSize.value.toInt() downTo LobsterTypography.NavigationTitle.fontSize.value.toInt()).firstOrNull { width(value,it) + unitWidth <= available }
        val size = inlineSize ?: (LobsterTypography.PageTitle.fontSize.value.toInt() downTo LobsterTypography.NavigationTitle.fontSize.value.toInt()).firstOrNull { width(value,it) <= available } ?: 18
        if(inlineSize != null) Row(horizontalArrangement=Arrangement.spacedBy(5.dp)) {
            Text(value, softWrap=false, modifier=Modifier.alignByBaseline(), style = style.copy(fontSize = size.sp))
            if(unit.isNotEmpty()) Text(unit, color=secondary, modifier=Modifier.alignByBaseline(), style = LobsterTypography.Caption)
        } else Column(verticalArrangement=Arrangement.spacedBy(3.dp)) {
            Text(value, style = style.copy(fontSize = size.sp))
            if(unit.isNotEmpty()) Text(unit, color=secondary, style = LobsterTypography.Caption)
        }
    }
}

/** Only a visible footer can fetch another page; composition alone can be lazy prefetch. */
@Composable private fun UsagePaginationFooter(requestKey: String,hasMore: Boolean,loading: Boolean,enabled: Boolean,
    failure: UsageFailure?,language: AppLanguage,showsStatus: Boolean=true,modifier: Modifier=Modifier,analyticsCategory: String?=null,onLoad: () -> Unit) {
    val colors=usagePalette()
    var visible by remember { mutableStateOf(false) }
    var lastAutomaticRequestKey by remember { mutableStateOf<String?>(null) }
    val latestLoad by rememberUpdatedState(onLoad)
    LaunchedEffect(requestKey,visible,hasMore,loading,enabled,failure) {
        // A sibling footer may own the shared paging lock; allow this page once it is released.
        if(!enabled && !loading) lastAutomaticRequestKey=null
        if(visible && hasMore && !loading && enabled && failure==null && lastAutomaticRequestKey!=requestKey) {
            lastAutomaticRequestKey=requestKey
            latestLoad()
        }
    }
    Column(modifier.fillMaxWidth().heightIn(min=if(showsStatus) 32.dp else 1.dp).onGloballyPositioned { coordinates ->
        // boundsInWindow is clipped by the scrolling parent, including nested legacy/turn lists.
        val bounds=coordinates.boundsInWindow()
        visible=bounds.width>0 && bounds.height>0
    },horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) {
        if(showsStatus) {
            if(failure!=null) {
                val message: @Composable () -> Unit = {
                    Text(usageText(failure.key,language),
                        color=colors.secondary,
                        textAlign=androidx.compose.ui.text.style.TextAlign.Center,
                        style = LobsterTypography.Caption)
                }
                val retry: @Composable () -> Unit = {
                    TextButton(onClick={ analyticsCategory?.let { AppAnalytics.record(RLogAction.USAGE, "operation" to "retry", "category" to it) }; onLoad() },enabled=enabled && !loading,modifier=Modifier.heightIn(min=48.dp),
                        contentPadding=PaddingValues(horizontal=8.dp,vertical=0.dp),
                        colors=ButtonDefaults.textButtonColors(contentColor=colors.secondary)) {
                        Text(usageText(if(failure.login) "login" else "retry",language), style = LobsterTypography.Caption)
                    }
                }
                if(LocalDensity.current.fontScale>1.3f) Column(horizontalAlignment=Alignment.CenterHorizontally) { message(); retry() }
                else Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                    Box(Modifier.weight(1f,false)) { message() }; retry()
                }
            } else if(hasMore || loading) {
                Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(6.dp)) {
                    if(loading) LobsterActivityIndicator(color=colors.secondary)
                    Text(usageText("loading_more",language), color=colors.secondary, style = LobsterTypography.Caption)
                }
            } else Text(usageText("all_loaded",language), color=colors.secondary, style = LobsterTypography.Caption)
        }
    }
}

@Composable private fun UsageError(state: UsageState,section: UsageSection,language: AppLanguage,onLogin: () -> Unit) {
    val scope=rememberCoroutineScope()
    val hasContent=when(section) {
        UsageSection.BALANCE -> state.balance!=null
        UsageSection.STATS -> state.stats!=null
        UsageSection.ACTIVITY -> state.days.isNotEmpty()
        UsageSection.RECORDS -> state.records!=null
    }
    if(section in state.pending && !state.refreshing && !hasContent) LobsterActivityIndicator()
    else state.errors[section]?.let { failure -> Column {
        Text(usageText(failure.key,language), color=usagePalette().secondary, style = LobsterTypography.SecondaryBody)
        TextButton(onClick={AppAnalytics.record(RLogAction.USAGE, "operation" to "retry", "category" to section.name.lowercase(java.util.Locale.ROOT)); if(failure.login) onLogin() else scope.launch { state.retry(section) }}) {
            Text(usageText(if(failure.login) "login" else "retry",language), style = LobsterTypography.ButtonLabel)
        }
    } }
}
@Composable private fun UsageDisclosure(title: String,expanded: Boolean,onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp).clickable(interactionSource=remember { MutableInteractionSource() },indication=null,onClick=onClick),verticalAlignment=Alignment.CenterVertically) {
        Text(title, modifier=Modifier.weight(1f), style = LobsterTypography.SecondaryBody); LobsterIcon(if(expanded) LobsterIconName.ChevronDown else LobsterIconName.ChevronRight,16.dp,tint=usagePalette().primary)
    }
}
@Composable private fun UsageRecordRow(title: String,subtitle: String,amount: String,expanded: Boolean?=null,source: String?=null,onClick: (() -> Unit)?=null) {
    val modifier=if(onClick!=null) Modifier.clickable(interactionSource=remember { MutableInteractionSource() },indication=null,onClick=onClick) else Modifier
    val large=LocalDensity.current.fontScale>1.3f
    Row(modifier.fillMaxWidth().heightIn(min=58.dp).padding(vertical = 10.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(7.dp)) {
            Text(title,
                maxLines=if(large) Int.MAX_VALUE else 2,
                overflow=TextOverflow.Ellipsis,
                style = LobsterTypography.CardTitle)
            if(source!=null) Text(source, color=usagePalette().secondary, style = LobsterTypography.Caption)
            Text(if(large) subtitle.replace(" · ", "\n") else subtitle, color=usagePalette().secondary, style = LobsterTypography.Caption)
            if(large) Text(amount, style = LobsterTypography.CardTitle)
        }
        if(!large) Text(amount, style = LobsterTypography.CardTitle)
        if(expanded!=null) {
            val rotation by animateFloatAsState(
                targetValue=if(expanded) 90f else 0f,
                animationSpec=tween(UsageDisclosureDurationMillis,easing=FastOutSlowInEasing),
                label="Usage disclosure arrow"
            )
            LobsterIcon(LobsterIconName.ProfileDisclosure,13.dp,modifier=Modifier.rotate(rotation),
                tint=if(isLobsterInDarkTheme()) LobsterColors.DarkSupportingIcon else LobsterColors.SupportingIcon)
        }
    }
}

@Composable private fun UsageHeatmap(days: List<UsageDay>, mode: UsageMode, selected: String?, language: AppLanguage, onSelect: (LocalDate)->Unit) {
    val cells=remember(days,mode) { UsageCalendar.cells(days,mode) }
    val maximum=remember(cells) { cells.maxOfOrNull { it.value } ?: 0 }
    val columns=remember(cells) { cells.groupBy { it.column } }
    val scroll=rememberScrollState()
    var positioned by remember { mutableStateOf(false) }
    LaunchedEffect(scroll.maxValue) { if(!positioned && scroll.maxValue>0) { scroll.scrollTo(scroll.maxValue); positioned=true } }
    val firstFullMonth=remember(cells) { cells.firstOrNull { it.day.date.dayOfMonth==1 }?.column ?: 3 }
    Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(horizontal=4.dp,vertical=3.dp),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        columns.forEach { (column,week) -> Column(verticalArrangement=Arrangement.spacedBy(4.dp)) {
            Box(Modifier.width(18.dp).height((18 * LocalDensity.current.fontScale).dp)) {
                val first=week.firstOrNull { it.day.date.dayOfMonth==1 } ?: if(column==0 && firstFullMonth>=3) week.first() else null
                if(first!=null) Text(first.day.date.toString().take(7),
                    color=usagePalette().secondary,
                    modifier=Modifier.wrapContentWidth(Alignment.Start,unbounded=true).requiredWidth(56.dp),
                    maxLines=1,
                    style = LobsterTypography.Caption)
            }
            (0..6).forEach { row ->
                val cell=week.firstOrNull { it.row==row }
                if(cell==null) Spacer(Modifier.size(18.dp))
                else Box(Modifier.size(18.dp)
                    .then(if(selected==cell.day.date.toString()) Modifier.border(2.dp,Color(0xFFFF9800),RoundedCornerShape(3.dp)).padding(2.dp).border(1.dp,Color.White,RoundedCornerShape(2.dp)) else Modifier)
                    .background(Color(UsageShare.colors[UsageCalendar.level(cell.colorValue,maximum)]),RoundedCornerShape(3.dp))
                    .clickable(interactionSource=remember { MutableInteractionSource() },indication=null) { onSelect(cell.day.date) }
                    .semantics { contentDescription=cell.description(mode,language); this.selected=selected==cell.day.date.toString() })
            }
        } }
    }
    val chosen=cells.firstOrNull { it.day.date.toString()==selected } ?: cells.lastOrNull()
    Text(chosen?.description(mode,language) ?: "—", style = LobsterTypography.Emphasis)
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(5.dp,Alignment.End),verticalAlignment=Alignment.CenterVertically) {
        Text(usageText("less",language), style = LobsterTypography.Caption)
        UsageShare.colors.forEach { Box(Modifier.size(9.dp).background(Color(it),RoundedCornerShape(2.dp))) }
        Text(usageText("more_intense",language), style = LobsterTypography.Caption)
    }
}
@Composable private fun UsageEye(hidden: Boolean,label: String) {
    Icon(
        painter = androidx.compose.ui.res.painterResource(if (hidden) R.drawable.usage_eye_hidden else R.drawable.usage_eye),
        contentDescription = label,
        tint = usagePalette().secondary,
        modifier = Modifier.size(20.dp, 16.dp),
    )
}
@Composable private fun UsageSessionRow(api: UsageApi,group: UsageGroup,snapshot: String,query: Map<String,String>,language: AppLanguage,
    hidden: Boolean,expanded: Boolean,onToggle: ()->Unit) {
    key(snapshot,group.id) {
        var turns by remember { mutableStateOf(emptyList<UsageGroup>()) }
        var page by remember { mutableIntStateOf(0) }
        var hasMore by remember { mutableStateOf(true) }
        var loading by remember { mutableStateOf(false) }
        var failure by remember { mutableStateOf<UsageFailure?>(null) }
        val scope=rememberCoroutineScope()
        val context=LocalContext.current
        val currentlyExpanded by rememberUpdatedState(expanded)
        suspend fun load() {
            if(loading || !hasMore) return
            loading=true; failure=null
            try {
                val response=UsageParser.turns(api.get("/api/user/usage-conversations/turns",query+mapOf("snapshotId" to snapshot,"sessionId" to group.sessionId,"page" to (page+1).toString())))
                check(response.isValidNextPage(page,response.items.any { item -> turns.none { it.id==item.id } })) { "Usage turn page did not advance" }
                turns=(turns+response.items).distinctBy { it.id }; page=response.page; hasMore=response.hasMore
            } catch(cancelled: CancellationException) { throw cancelled }
            catch(error: Exception) {
                val problem=UsageFailure.from(error)
                failure=problem
                if(currentlyExpanded) Toast.makeText(context,usageText(problem.key,language),Toast.LENGTH_SHORT).show()
                Log.w("LobsterUsage","Turns failed kind=${error.javaClass.simpleName}")
            }
            finally { loading=false }
        }
        Column(Modifier.fillMaxWidth()) {
            UsageRecordRow(if(hidden) usageText("hidden",language) else group.title(language),
                UsageFormat.time(group.time)+" · "+usageText("calls",language,group.calls),"−"+UsageFormat.credits(group.credits),expanded,group.sourceLabel(language)) {
                if(!expanded) failure=null
                onToggle()
            }
            // Include the gap in the reveal so the divider does not jump at the end.
            // Compose animations also honor the system animator duration scale.
            AnimatedVisibility(
                visible=expanded,
                enter=expandVertically(tween(UsageDisclosureDurationMillis,easing=FastOutSlowInEasing),expandFrom=Alignment.Top,clip=true),
                exit=shrinkVertically(tween(UsageDisclosureDurationMillis,easing=FastOutSlowInEasing),shrinkTowards=Alignment.Top,clip=true),
                modifier=if(expanded) Modifier else Modifier.clearAndSetSemantics {}
            ) {
                Box {
                    Column(
                        Modifier.fillMaxWidth().padding(bottom = 10.dp)
                            .background(if (isLobsterInDarkTheme()) Color(0xFF141720) else LobsterColors.Surface, HomePanelShape(12.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        if(page==0 && hasMore && failure==null) {
                            Box(Modifier.fillMaxWidth().height(24.dp),contentAlignment=Alignment.Center) {
                                LobsterActivityIndicator(Modifier.semantics { contentDescription=usageText("loading_more",language) },
                                    color=usagePalette().secondary)
                            }
                        }
                        turns.forEachIndexed { index,turn ->
                            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                                Row(horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
                                    Text(usageText("turn_number",language,index+1), color=usagePalette().secondary, style = LobsterTypography.Caption)
                                    Text(if(hidden) usageText("hidden",language) else turn.turnTitle(language),
                                        maxLines=2,
                                        overflow=TextOverflow.Ellipsis,
                                        modifier=Modifier.weight(1f).offset(y=if(hidden) 3.dp else 0.dp),
                                        style = LobsterTypography.SecondaryBody)
                                }
                                Text(listOf(turn.models.joinToString("、"),UsageFormat.time(turn.time),usageText("calls",language,turn.calls)).filter { it.isNotEmpty() }.joinToString(" · "), color=usagePalette().secondary, style = LobsterTypography.Caption)
                                Text(UsageFormat.credits(turn.credits)+" "+usageText("credits",language), modifier=Modifier.align(Alignment.End), style = LobsterTypography.SecondaryBody)
                            }
                            if(index<turns.lastIndex) HorizontalDivider(color=usagePalette().separator)
                        }
                    }
                    UsagePaginationFooter("$snapshot:${group.id}:$page",hasMore,loading,expanded,failure,language,
                        showsStatus=false,modifier=Modifier.align(Alignment.BottomCenter)) {
                        scope.launch { load() }
                    }
                }
            }
        }
    }
}
