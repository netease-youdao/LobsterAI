@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.youdao.lobsterai

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset

@Composable
internal fun CloudScheduleEditor(
    store: CloudScheduleStore,
    initial: CloudSchedule?,
    copy: Boolean,
    conversational: Boolean,
    onBack: () -> Unit,
    onSaved: (String) -> Unit,
    initialText: String = "",
    recovered: JSONObject? = null
) = key(store, initial?.id, copy, conversational, recovered) {
    val scope = rememberCoroutineScope()
    // Keep the original server-relative day even if a refresh arrives after midnight.
    val now = remember { mutableStateOf(store.clock?.now) }
    if (now.value == null && store.clock != null) SideEffect { now.value = store.clock?.now }
    val base = remember(now.value) {
        now.value?.let { instant ->
            when {
                recovered != null -> ScheduleDraft.recover(recovered, instant)
                initial != null -> ScheduleDraft.fromDetail(initial, instant, copy)
                else -> ScheduleDraft.new(instant, store.mode)
            }
        }
    }
    Column(Modifier.fillMaxSize().background(profileCanvas()).statusBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxSize()) {
            when {
                base == null -> {
                    BackHandler(onBack = onBack)
                    ScheduleEditorHeader(scheduleText("定时任务", "Schedules"), onBack)
                    Text(store.failure ?: scheduleText("无法加载任务设置，请刷新后重试。", "Couldn't load the settings. Refresh and try again."),
                        Modifier.padding(16.dp))
                    TextButton(onClick = { scope.launch { store.refresh() } }, enabled = !store.loading) {
                        Text(scheduleText("刷新", "Refresh"))
                    }
                }
                conversational -> ScheduleChat(store, base, initialText, onBack, onSaved)
                else -> ScheduleForm(store, base, initial.takeUnless { copy }, onBack, onSaved)
            }
        }
    }
}

@Composable
internal fun ScheduleEditorHeader(title: String, onBack: () -> Unit, action: (@Composable () -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = onBack) {
            ProfileNavigationIcon(LobsterIconName.ChevronLeft, scheduleText("返回", "Back"))
        }
        Text(title, Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() },
            textAlign = if (action == null) TextAlign.Center else TextAlign.Start,
            style = LobsterTypography.NavigationTitle, color = titleTextColor())
        if (action == null) Spacer(Modifier.width(48.dp)) else action()
    }
}

@Composable
internal fun ScheduleDiscardDialog(cancel: () -> Unit, discard: () -> Unit) {
    LobsterConfirmationDialog(scheduleText("放弃本次修改？", "Discard changes?"),
        scheduleText("未保存的内容将丢失。", "Unsaved changes will be lost."),
        scheduleText("取消", "Cancel"), scheduleText("放弃", "Discard"), cancel, discard, confirmDestructive = true)
}

private enum class DraftPicker { FREQUENCY, TIME, DATE, MONTH_DAY, VALIDITY, ZONE, MODEL }

private class FormPreview(val value: SchedulePreview) {
    // Anchor immediately when the response arrives, even if composition is delayed.
    val clock = ScheduleClock.from(value.serverNow)
}

@Composable
internal fun ColumnScope.ScheduleForm(
    store: CloudScheduleStore,
    base: ScheduleDraft,
    initial: CloudSchedule?,
    onBack: () -> Unit,
    onSaved: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val titleFocus = remember { FocusRequester() }
    val promptFocus = remember { FocusRequester() }
    var original by remember { mutableStateOf(base) }
    var draft by remember { mutableStateOf(base) }
    var editing by remember { mutableStateOf(initial) }
    var conflict by remember { mutableStateOf<CloudSchedule?>(null) }
    var picker by remember { mutableStateOf<DraftPicker?>(null) }
    var discard by remember { mutableStateOf(false) }
    var helper by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var completed by remember { mutableStateOf<ScheduleReceipt?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var issue by remember { mutableStateOf<String?>(null) }
    val pending = store.pending.firstOrNull { it.scheduleId == editing?.id }
    val locked = pending != null || saving || !store.visible || completed != null
    LaunchedEffect(store.visible, completed) {
        if (!store.visible) {
            picker = null
            discard = false
        } else completed?.let { receipt ->
            completed = null
            if (receipt.resourceState != "deleted") onSaved(receipt.scheduleId) else onBack()
        }
    }
    if (helper) {
        ScheduleDialog(store, draft, draft.original ?: draft.prompt, onBack = { helper = false },
            replace = { draft = it; issue = null; helper = false })
        return
    }
    val displayedDraft = draft
    val rule = displayedDraft.rule
    val version = store.catalog?.field("catalogVersion")
    val available = store.visible && store.allowsActivation
    // Key the preview and its clock together. A stale response cannot unlock a newer rule.
    var response by remember(rule, version, available, retry) { mutableStateOf<FormPreview?>(null) }
    var failure by remember(rule, version, available, retry) { mutableStateOf<String?>(null) }
    val preview = response?.value
    val previewClock = response?.clock
    val first = preview?.fireTimes?.firstOrNull()
    val validation = draft.validation(store.policy, store.mode)
    val limit = editing == null && store.plans.size >= (store.policy?.maxSchedules ?: 20)
    val ready = available && first != null && previewClock != null && version != null &&
        !locked && conflict == null && !limit && validation == null
    LaunchedEffect(rule, version, available, retry) {
        if (rule != null && available) {
            delay(300)
            try {
                val current = store.preview(rule)
                ensureActive()
                response = FormPreview(current)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { failure = error.scheduleMessage }
        }
    }
    fun back() {
        if (!locked && original != draft) discard = true else onBack()
    }
    fun present(value: DraftPicker) {
        if (locked) return
        focus.clearFocus()
        picker = value
    }
    fun update(value: ScheduleDraft) {
        if (locked) return
        draft = value
        issue = null
    }
    fun save() {
        // A field or catalog can change between the last draw and the click.
        if (saving || !ready || displayedDraft != draft || !store.allowsActivation || store.locked(editing?.id) ||
            store.catalog?.field("catalogVersion") != version) return
        if (ScheduleClock.parse(first)?.isAfter(previewClock.now) != true) {
            issue = scheduleText("下次计划时间已变化，请重新确认。", "The next run has changed. Check it again.")
            retry++
            return
        }
        val command = draft.command(first, store.mode, version) ?: return
        val target = editing
        focus.clearFocus()
        saving = true
        issue = null
        scope.launch {
            try {
                val result = store.send(if (target == null) ScheduleOperation.CREATE else ScheduleOperation.UPDATE, target, command)
                ensureActive()
                completed = result
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                issue = error.scheduleMessage
                if (error is CloudFailure && error.code == 48030) retry++
                if (target != null && error is CloudFailure && error.code in setOf(48014, 48031)) {
                    try { conflict = store.getDetail(target.id) }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (failure: Exception) { issue = failure.scheduleMessage }
                }
            } finally { saving = false }
        }
    }
    BackHandler { back() }
    val action: (@Composable () -> Unit)? = if (editing != null) null else {
        {
            TextButton(onClick = { focus.clearFocus(); helper = true }, enabled = !locked) {
                Text(scheduleText("对话创建", "Create in chat"), style = LobsterTypography.Emphasis)
            }
        }
    }
    ScheduleEditorHeader(if (editing == null) scheduleText("新建定时任务", "New schedule") else scheduleText("编辑任务", "Edit schedule"),
        ::back, action)
    val colors = drawerPalette()
    Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.fillMaxWidth().profileCard().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            draft.original?.let { Text(scheduleText("原句：$it", "Original request · $it"), color = colors.secondary, style = LobsterTypography.SecondaryBody) }
            ScheduleInput(scheduleText("任务名称", "Name"), draft.title,
                draft.suggestedTitle.ifEmpty { scheduleText("可根据指令自动填写", "Leave blank to use the instructions") },
                titleFocus, true, !locked) { update(draft.copy(title = it)) }
            HorizontalDivider(color = colors.separator)
            ScheduleInput(scheduleText("任务指令", "Instructions"), draft.prompt,
                scheduleText("描述希望每次执行的内容，例如整理三条 AI 新闻并附上来源。", "For example, summarize three AI news stories and include sources."),
                promptFocus, false, !locked) { update(draft.copy(prompt = it)) }
            TextButton(onClick = { present(DraftPicker.MODEL) }, enabled = !locked, modifier = Modifier.testTag("schedule.model")) {
                LobsterIcon(LobsterIconName.Sparkles, 17.dp)
                Text(draft.selected(store.mode)?.scheduleModelLabel() ?: scheduleText("请选择可用模型", "Choose an available model"),
                    Modifier.padding(horizontal = 8.dp), style = LobsterTypography.Emphasis)
                LobsterIcon(LobsterIconName.ChevronDown, 14.dp)
            }
        }
        SchedulePeriod(draft, editing != null, store.policy?.supportsDateRange == true, !locked, preview, ::update, ::present)
    }
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp)) {
        if (pending != null) {
            SchedulePendingAction(store, pending) { receipt ->
                if (receipt != null && receipt.resourceState != "deleted") onSaved(receipt.scheduleId)
                else { issue = scheduleText("本次未提交，可重新确认。", "The change wasn't applied. Review it again."); retry++ }
            }
        } else {
            val hint = when {
                !available -> store.activationMessage ?: store.failure ?: scheduleText("暂时无法启用或修改任务。", "Scheduling is temporarily unavailable.")
                limit -> scheduleText("计划数量已达上限，请删除不再需要的计划。", "Schedule limit reached. Delete an unused schedule first.")
                issue != null -> issue
                validation != null && (draft.prompt.isNotEmpty() || draft.title.isNotEmpty() || draft.selected(store.mode) == null) -> validation
                else -> null
            }
            hint?.let {
                Text(it, Modifier.fillMaxWidth().clickable(enabled = !locked) {
                    when {
                        !available -> scope.launch { store.refresh() }
                        draft.selected(store.mode) == null -> present(DraftPicker.MODEL)
                        draft.effectiveTitle.length > (store.policy?.maxTitleCodePoints ?: 60) -> titleFocus.requestFocus()
                        else -> promptFocus.requestFocus()
                    }
                }, color = MaterialTheme.colorScheme.error, style = LobsterTypography.SecondaryBody)
            }
            if (first != null) {
                val label = ScheduleClock.display(first, draft.timeZone)
                val paused = editing?.status in setOf(ScheduleStatus.PAUSED, ScheduleStatus.BLOCKED)
                Column(Modifier.fillMaxWidth().clickable(enabled = !locked) { present(DraftPicker.TIME) }.testTag("schedule.nextTime")) {
                    Text(if (paused) scheduleText("启用后预计首次执行 $label", "Next run if enabled · $label")
                        else scheduleText("下次计划时间 $label", "Next run · $label"), style = LobsterTypography.Emphasis)
                    Text(scheduleText("云端运行 · 可能消耗${store.space}积分，以执行时计费为准。",
                        "Cloud runs may use credits from ${store.space} at the rate in effect when run."),
                        style = LobsterTypography.Caption, color = colors.secondary)
                    if (paused) Text(scheduleText("保存后仍暂停，需要另行确认恢复。", "Saving leaves it paused. Resume it separately."),
                        style = LobsterTypography.Caption, color = colors.secondary)
                }
            } else if (available) {
                val previewIssue = failure
                val message = when {
                    previewIssue != null -> "$previewIssue · " + scheduleText("重试", "Retry")
                    draft.localTime.isEmpty() -> (draft.timeIssue ?: DraftTimeIssue.CHOOSE).label
                    draft.frequency == ScheduleFrequency.WEEKLY && draft.weekdays.isEmpty() -> scheduleText("请至少选择一天", "Choose at least one day")
                    rule == null -> scheduleText("请检查日期、时间和有效期。", "Check the date, time and range.")
                    else -> scheduleText("正在计算下次时间…", "Calculating the next run…")
                }
                Text(message, Modifier.fillMaxWidth().clickable(enabled = !locked) {
                    if (previewIssue != null) retry++ else present(DraftPicker.TIME)
                }, style = LobsterTypography.SecondaryBody, color = colors.secondary)
            }
            LobsterPrimaryButton(::save, Modifier.fillMaxWidth().testTag("schedule.submit"), enabled = ready) {
                Text(when {
                    saving -> scheduleText("正在保存…", "Saving…")
                    editing == null -> scheduleText("创建并启用", "Create and enable")
                    editing?.status == ScheduleStatus.BLOCKED -> scheduleText("保存并保持暂停", "Save and keep paused")
                    else -> scheduleText("保存修改", "Save changes")
                })
            }
        }
    }
    if (discard) ScheduleDiscardDialog({ discard = false }, onBack)
    conflict?.takeIf { store.visible }?.let { latest ->
        val updated = ScheduleDraft.fromDetail(latest, store.clock?.now ?: Instant.now())
        fun rebase(keep: Boolean) {
            if (updated == null || latest.status in setOf(ScheduleStatus.FINISHED, ScheduleStatus.DELETED, ScheduleStatus.UNKNOWN)) {
                onBack()
                return
            }
            original = updated
            if (!keep) draft = updated
            editing = latest
            conflict = null
            issue = null
            retry++
        }
        LobsterAlertDialog(onDismissRequest = {}, title = { Text(scheduleText("任务已更新", "Schedule changed")) },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(latest.title + " · " + latest.rule.summary)
                Text(latest.prompt.orEmpty())
                HorizontalDivider(Modifier.padding(vertical = 10.dp))
                Text(scheduleText("我的修改", "My edits") + " · " + draft.rule?.summary.orEmpty())
                Text(draft.prompt)
            } },
            dismissButton = { TextButton(onClick = { rebase(false) }) { Text(scheduleText("重新加载", "Reload")) } },
            confirmButton = { TextButton(onClick = { rebase(true) }) { Text(scheduleText("保留我的修改，按新版本确认", "Keep edits and review again")) } })
    }
    picker?.takeIf { store.visible }?.let { choice ->
        SchedulePickerSheet(choice, draft, store, ScheduleClock.parse(first), dismiss = { picker = null }) {
            update(it)
            picker = null
        }
    }
}

@Composable
private fun ScheduleInput(label: String, text: String, hint: String, focus: FocusRequester, single: Boolean,
    enabled: Boolean, onChange: (String) -> Unit) {
    val colors = drawerPalette()
    Text(label, style = LobsterTypography.CardTitle, color = colors.primary)
    BasicTextField(text, onChange, Modifier.fillMaxWidth().heightIn(min = if (single) 46.dp else 100.dp)
        .focusRequester(focus).semantics { contentDescription = label }.testTag(if (single) "schedule.name" else "schedule.prompt"),
        enabled = enabled, singleLine = single, maxLines = if (single) 1 else 9, cursorBrush = SolidColor(colors.primary),
        textStyle = LobsterTypography.Body.copy(color = colors.primary), decorationBox = { field ->
            Box(Modifier.padding(vertical = 8.dp)) {
                if (text.isEmpty()) Text(hint, color = colors.secondary, style = LobsterTypography.Body, maxLines = if (single) 1 else 4)
                field()
            }
        })
}

@Composable
internal fun SchedulePendingAction(store: CloudScheduleStore, intent: ScheduleIntent, onResolved: (ScheduleReceipt?) -> Unit) {
    val scope = rememberCoroutineScope()
    var error by remember(intent.id) { mutableStateOf<String?>(null) }
    var resolving by remember(intent.id) { mutableStateOf(false) }
    val busy = resolving || intent.id in store.submitting
    Column(Modifier.fillMaxWidth().profileCard().padding(horizontal = 14.dp, vertical = 8.dp)) {
        Text(intent.operation.label + " · " + if (busy) scheduleText("正在核对", "Checking…")
            else scheduleText("提交待核对，请勿重复提交。", "Check the result before submitting again."), style = LobsterTypography.Emphasis)
        if (!busy) {
            Text(error ?: scheduleText("核对不会触发新的执行。", "Checking won't start another run."),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
            TextButton(onClick = {
                if (resolving) return@TextButton
                resolving = true
                scope.launch {
                    try {
                        val receipt = store.resolve(intent)
                        if (store.visible) onResolved(receipt)
                    }
                    catch (cancel: CancellationException) { throw cancel }
                    catch (failure: Exception) { error = failure.scheduleMessage }
                    finally { resolving = false }
                }
            }, enabled = store.visible && store.online) { Text(scheduleText("核对结果", "Check result")) }
        }
    }
}

@Composable
private fun SchedulePeriod(draft: ScheduleDraft, editing: Boolean, supportsRange: Boolean, enabled: Boolean,
    preview: SchedulePreview?, update: (ScheduleDraft) -> Unit, present: (DraftPicker) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val colors = drawerPalette()
    Column(Modifier.fillMaxWidth().profileCard().padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(scheduleText("执行周期", "Schedule"), style = LobsterTypography.NavigationTitle)
        ScheduleChoice(scheduleText("重复", "Repeat"), draft.frequency.label, enabled && (supportsRange || draft.startDate == null)) {
            present(DraftPicker.FREQUENCY)
        }
        when (draft.frequency) {
            ScheduleFrequency.WEEKLY -> {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf((1..5).toSet(), setOf(6, 7)).forEachIndexed { index, set ->
                        DayButton(if (index == 0) scheduleText("周一至周五", "Weekdays") else scheduleText("周末", "Weekends"),
                            set == draft.weekdays, enabled, Modifier.weight(1f)) { update(draft.copy(weekdays = set)) }
                    }
                }
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val wide = maxWidth >= 308.dp && LocalDensity.current.fontScale < 1.3f
                    Column {
                        (1..7).chunked(if (wide) 7 else 2).forEach { row ->
                            Row(Modifier.fillMaxWidth()) {
                                row.forEach { day ->
                                    val selected = day in draft.weekdays
                                    val full = ScheduleRule.weekday(day, long = true)
                                    DayButton(if (wide) ScheduleRule.weekday(day) else full, selected, enabled,
                                        Modifier.weight(1f).semantics { contentDescription = full }.testTag("schedule.weekday.$day")) {
                                        update(draft.copy(weekdays = if (selected) draft.weekdays - day else draft.weekdays + day))
                                    }
                                }
                            }
                        }
                    }
                }
            }
            ScheduleFrequency.MONTHLY -> {
                ScheduleChoice(scheduleText("日期", "Date"), scheduleText("每月 ${draft.dayOfMonth} 日", "Day ${draft.dayOfMonth}"), enabled) {
                    present(DraftPicker.MONTH_DAY)
                }
                if (draft.dayOfMonth > 28) Text(scheduleText("没有这一天的月份会跳过。", "Months without this day will be skipped."),
                    color = colors.secondary, style = LobsterTypography.Caption)
            }
            ScheduleFrequency.ONCE -> ScheduleChoice(scheduleText("日期", "Date"), draft.date, enabled) { present(DraftPicker.DATE) }
            else -> Unit
        }
        HorizontalDivider(color = colors.separator)
        ScheduleChoice(scheduleText("时间", "Time"), draft.localTime.ifEmpty { scheduleText("请选择", "Select") }, enabled) {
            present(DraftPicker.TIME)
        }
        if (editing) ScheduleChoice(scheduleText("时区", "Time zone"), draft.timeZone, enabled) { present(DraftPicker.ZONE) }
        if (draft.frequency != ScheduleFrequency.ONCE && (supportsRange || draft.startDate != null)) {
            HorizontalDivider(color = colors.separator)
            ScheduleChoice(scheduleText("有效期", "Date range"), draft.startDate?.let { "$it – ${draft.endDate.orEmpty()}" }
                ?: scheduleText("长期有效", "No end date"), enabled && supportsRange) { present(DraftPicker.VALIDITY) }
        }
        if ((preview?.fireTimes?.size ?: 0) > 1 || expanded && preview == null && draft.rule != null) {
            HorizontalDivider(color = colors.separator)
            ScheduleChoice(scheduleText("近期执行时间", "Upcoming runs"),
                if (expanded) scheduleText("收起", "Collapse") else scheduleText("展开", "Expand"), true) { expanded = !expanded }
            if (expanded) {
                preview?.fireTimes?.take(3)?.forEach { Text(ScheduleClock.display(it, draft.timeZone), style = LobsterTypography.SecondaryBody) }
                    ?: Spacer(Modifier.height(64.dp))
            }
        }
        preview?.warnings?.mapNotNull(::scheduleWarningMessage)?.forEach {
            Text(it, color = colors.secondary, style = LobsterTypography.Caption)
        }
    }
}

@Composable
internal fun ScheduleChoice(name: String, value: String, enabled: Boolean = true, click: () -> Unit) {
    val colors = drawerPalette()
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, role = Role.Button, onClick = click),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(name, style = LobsterTypography.Body)
        Text(value, modifier = Modifier.weight(1f), textAlign = TextAlign.End, color = colors.secondary, style = LobsterTypography.SecondaryBody)
        if (enabled) ProfileDisclosure(colors.secondary)
    }
}

@Composable
internal fun DayButton(text: String, selected: Boolean, enabled: Boolean, modifier: Modifier, click: () -> Unit) {
    Box(modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(22.dp))
        .selectable(selected, enabled = enabled, role = Role.Checkbox, onClick = click).padding(3.dp)
        .background(if (selected) primaryActionSurface() else profileCanvas(), RoundedCornerShape(20.dp))
        .heightIn(min = 40.dp), contentAlignment = Alignment.Center) {
        Text(text, color = if (selected) primaryActionText() else drawerPalette().primary, style = LobsterTypography.Emphasis)
    }
}

@Composable
private fun SchedulePickerSheet(picker: DraftPicker, draft: ScheduleDraft, store: CloudScheduleStore, first: Instant?,
    dismiss: () -> Unit, apply: (ScheduleDraft) -> Unit) {
    val now = store.clock?.now ?: return
    val today = remember(draft.timeZone) { now.atZone(ZoneId.of(draft.timeZone)).toLocalDate() }
    val title = when (picker) {
        DraftPicker.FREQUENCY -> scheduleText("选择重复周期", "Repeat")
        DraftPicker.MONTH_DAY -> scheduleText("选择每月日期", "Day of month")
        DraftPicker.DATE -> scheduleText("选择日期", "Date")
        DraftPicker.TIME -> scheduleText("选择时间", "Time")
        DraftPicker.MODEL -> scheduleText("选择模型", "Choose model")
        DraftPicker.VALIDITY -> scheduleText("有效期", "Date range")
        DraftPicker.ZONE -> scheduleText("时区", "Time zone")
    }
    LobsterBottomSheet(dismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Text(title, Modifier.padding(horizontal = 20.dp, vertical = 8.dp).semantics { heading() }, style = LobsterTypography.NavigationTitle)
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 12.dp)) {
            when (picker) {
                DraftPicker.FREQUENCY -> {
                    ScheduleFrequency.entries.filter { it != ScheduleFrequency.UNKNOWN && store.policy?.frequencies?.contains(it.rawValue) != false }
                        .forEach { frequency ->
                            PickerOption(frequency.label, frequency == draft.frequency) { apply(draft.copy(frequency = frequency)) }
                        }
                }
                DraftPicker.MONTH_DAY -> Column(Modifier.verticalScroll(rememberScrollState())) {
                    (1..31).chunked(6).forEach { row ->
                        Row(Modifier.fillMaxWidth()) {
                            row.forEach { day ->
                                DayButton(day.toString(), day == draft.dayOfMonth, true, Modifier.weight(1f)) { apply(draft.copy(dayOfMonth = day)) }
                            }
                            repeat(6 - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
                DraftPicker.MODEL -> LazyColumn {
                    items(store.mode?.cloudRows("models").orEmpty()) { model ->
                        val ref = model.field("modelRef")
                        PickerOption(model.scheduleModelLabel(), ref == draft.modelRef) { apply(draft.copy(modelRef = ref)) }
                    }
                }
                DraftPicker.ZONE -> {
                    var query by remember { mutableStateOf("") }
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                        placeholder = { Text(scheduleText("搜索时区或城市", "Search time zones or cities")) })
                    val choices = remember(first) {
                        (listOf("UTC") + ZoneId.getAvailableZoneIds().filter { '/' in it }.sorted()).associateWith { id ->
                            val zone = ZoneId.of(id)
                            val offset = zone.rules.getOffset(first ?: now).id.replace("Z", "+00:00")
                            "$id · UTC$offset"
                        }
                    }
                    LazyColumn {
                        items(choices.keys.filter { choices.getValue(it).contains(query.trim(), ignoreCase = true) }) { zone ->
                            PickerOption(choices.getValue(zone), zone == draft.timeZone) { apply(draft.copy(timeZone = zone)) }
                        }
                    }
                }
                DraftPicker.DATE -> CalendarPicker(draft.date, today) { apply(draft.copy(date = it)) }
                DraftPicker.TIME -> {
                    val time = runCatching { LocalTime.parse(draft.localTime) }.getOrDefault(LocalTime.of(9, 0))
                    val state = rememberTimePickerState(time.hour, time.minute, is24Hour = true)
                    Column(Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState()),
                        horizontalAlignment = Alignment.CenterHorizontally) { TimePicker(state) }
                    LobsterPrimaryButton({ apply(draft.copy(localTime = LocalTime.of(state.hour, state.minute).toString(), timeIssue = null)) },
                        Modifier.fillMaxWidth()) { Text(scheduleText("确定", "OK")) }
                }
                DraftPicker.VALIDITY -> ValidityPicker(draft, today, apply)
            }
        }
    }
}

@Composable
internal fun PickerOption(label: String, selected: Boolean, choose: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).selectable(selected, role = Role.RadioButton, onClick = choose).padding(10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(label, Modifier.weight(1f), style = LobsterTypography.Body)
        if (selected) LobsterIcon(LobsterIconName.Check, 18.dp)
    }
}

@Composable
internal fun ColumnScope.CalendarPicker(initial: String, minimum: LocalDate, apply: (String) -> Unit) {
    // Material date pickers use midnight UTC for a calendar day, independent of the phone's zone.
    fun millis(date: LocalDate) = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
    val begin = runCatching { LocalDate.parse(initial) }.getOrDefault(minimum).coerceAtLeast(minimum)
    val state = rememberDatePickerState(initialSelectedDateMillis = millis(begin), yearRange = minimum.year..maxOf(2100, begin.year),
        selectableDates = remember(minimum) { object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long) = utcTimeMillis >= millis(minimum)
        } })
    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
        DatePicker(state, title = null, headline = null, showModeToggle = false)
    }
    LobsterPrimaryButton({
        state.selectedDateMillis?.let { apply(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }
    }, Modifier.fillMaxWidth(), enabled = state.selectedDateMillis != null) { Text(scheduleText("确定", "OK")) }
}

@Composable
private fun ColumnScope.ValidityPicker(draft: ScheduleDraft, today: LocalDate, apply: (ScheduleDraft) -> Unit) {
    var custom by remember { mutableStateOf(draft.startDate != null) }
    var start by remember { mutableStateOf(draft.startDate ?: today.toString()) }
    var end by remember { mutableStateOf(draft.endDate ?: today.plusDays(7).toString()) }
    var editingStart by remember { mutableStateOf<Boolean?>(null) }
    if (editingStart != null) {
        CalendarPicker(if (editingStart == true) start else end, today) {
            if (editingStart == true) start = it else end = it
            editingStart = null
        }
    } else {
        Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
            PickerOption(scheduleText("长期有效", "No end date"), !custom) { custom = false }
            PickerOption(scheduleText("自定义", "Custom"), custom) { custom = true }
            if (custom) {
                ScheduleChoice(scheduleText("开始日期", "Start date"), start) { editingStart = true }
                ScheduleChoice(scheduleText("结束日期", "End date"), end) { editingStart = false }
                Text(if (start <= end) scheduleText("包含开始和结束日期，按计划时区计算。", "Both dates are included in the schedule's time zone.")
                    else scheduleText("结束日期不能早于开始日期。", "The end date must be on or after the start date."),
                    style = LobsterTypography.Caption, color = drawerPalette().secondary)
            }
            Spacer(Modifier.height(12.dp))
        }
        LobsterPrimaryButton({ apply(draft.copy(startDate = start.takeIf { custom }, endDate = end.takeIf { custom })) },
            Modifier.fillMaxWidth(), enabled = !custom || start <= end) { Text(scheduleText("确定", "OK")) }
    }
}
