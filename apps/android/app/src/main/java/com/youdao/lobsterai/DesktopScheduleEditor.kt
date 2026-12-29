@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.youdao.lobsterai

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.LocalTime
import java.time.ZoneId

private enum class DesktopPicker { AGENT, MODEL, REPEAT, MONTH, DATE, TIME, ZONE }
private val inheritedModel get() = scheduleText("跟随助手默认模型", "Use agent default")
private val instruction get() = scheduleText("任务指令", "Instructions")
private val taskName get() = scheduleText("任务名称", "Task name")
private val modelLabel get() = scheduleText("模型", "Model")
private val timeLabel get() = scheduleText("执行时间", "Schedule")
private val enableNow get() = scheduleText("保存并启用", "Save and enable")
private val savePaused get() = scheduleText("保存为暂停", "Save paused")

@Composable
internal fun ColumnScope.DesktopScheduleForm(store: DesktopScheduleStore, editor: DesktopEditor) {
    val draft = store.draft ?: return
    val clock = store.access?.clock ?: return
    val conflict = store.conflict
    if (conflict != null) {
        DesktopConflict(editor, draft, conflict, store::rebase)
        return
    }
    var picker by remember { mutableStateOf<DesktopPicker?>(null) }
    val enabled = !store.busy
    val timing = draft.timing
    val modelName = if (draft.modelRef == null) inheritedModel else
        editor.models.firstOrNull { it.ref == draft.modelRef }?.displayName ?: editor.plan?.model ?: desktopReadOnly
    val agent = editor.agents.firstOrNull { it.id == draft.agentId }?.name ?: editor.plan?.agent
    val validation = remember(draft, editor) {
        when {
            draft.name.isNotEmpty() && !draft.validName -> scheduleText("名称需为 1 至 100 个字符。", "Use 1–100 characters.")
            draft.message.isNotEmpty() && !draft.validMessage -> scheduleText("指令不可为空或超过 16 KiB。", "Enter up to 16 KiB of instructions.")
            !draft.validMessage || !draft.validName || draft == editor.initial -> null
            runCatching { editor.intent(draft, clock.now) }.isFailure ->
                scheduleText("请检查时间、时区和规则。单次须在未来，夏令时跳过的时间不可选。",
                    "Check the rule, time and zone. Choose a future time for a single run. Skipped local times are invalid.")
            else -> null
        }
    }
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(draft.name, { store.draft = draft.copy(name = it) }, Modifier.fillMaxWidth(),
            enabled = enabled, singleLine = true, label = { Text(taskName) })
        OutlinedTextField(draft.message, { store.draft = draft.copy(message = it) }, Modifier.fillMaxWidth(),
            enabled = enabled, minLines = 4, maxLines = 12, label = { Text(instruction) })
        Column(Modifier.fillMaxWidth().profileCard().padding(horizontal = 16.dp)) {
            ScheduleChoice("Agent", agent ?: scheduleText("选择助手", "Choose agent"), enabled && editor.plan == null) {
                picker = DesktopPicker.AGENT
            }
            ScheduleChoice(modelLabel, modelName, enabled) { picker = DesktopPicker.MODEL }
            Text(editor.plan?.workspace ?: scheduleText("使用助手在电脑上的默认工作区", "Uses the agent’s default workspace on this computer"),
                Modifier.padding(bottom = 12.dp), style = LobsterTypography.Caption)
        }
        DesktopTimingFields(timing, enabled, { picker = it }) { store.draft = draft.copy(timing = it) }
        if (editor.plan == null) Row(verticalAlignment = Alignment.CenterVertically) {
            Text(if (draft.enabled) enableNow else savePaused, Modifier.weight(1f))
            Switch(draft.enabled, { store.draft = draft.copy(enabled = it) }, enabled = enabled)
        }
        if (validation != null) Text(validation, color = MaterialTheme.colorScheme.error)
    }
    LobsterPrimaryButton(store::review, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).imePadding(),
        enabled && draft != editor.initial && draft.validName && draft.validMessage && validation == null) {
        Text(scheduleText("下一步", "Next"))
    }
    val selected = picker
    if (selected != null) LobsterBottomSheet({ picker = null }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        fun apply(value: DesktopDraft) { store.draft = value; picker = null }
        fun change(value: DesktopTiming) = apply(draft.copy(timing = value))
        fun moment(value: DesktopMoment) = change(if (timing.period == DesktopPeriod.ONCE) timing.copy(once = value) else timing.copy(start = value))
        Column(Modifier.fillMaxWidth().padding(16.dp)) {
            when (selected) {
                DesktopPicker.AGENT -> LazyColumn {
                    items(editor.agents) { item -> PickerOption(item.name, item.id == draft.agentId) { apply(draft.copy(agentId = item.id)) } }
                }
                DesktopPicker.MODEL -> LazyColumn {
                    item { PickerOption(inheritedModel, draft.modelRef == null) { apply(draft.copy(modelRef = null)) } }
                    items(editor.models) { item ->
                        PickerOption(listOfNotNull(item.displayName, item.providerLabel).joinToString(" · "), item.ref == draft.modelRef) {
                            apply(draft.copy(modelRef = item.ref))
                        }
                    }
                }
                DesktopPicker.REPEAT -> DesktopRepeat.entries.forEach { item ->
                    PickerOption(item.label, timing.repeat == item) { change(timing.copy(repeat = item)) }
                }
                DesktopPicker.MONTH -> Column(Modifier.verticalScroll(rememberScrollState())) {
                    (1..31).chunked(6).forEach { row ->
                        Row(Modifier.fillMaxWidth()) {
                            row.forEach { day -> DayButton(day.toString(), timing.monthDay == day, true, Modifier.weight(1f)) {
                                change(timing.copy(monthDay = day))
                            } }
                            repeat(6 - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
                DesktopPicker.DATE -> CalendarPicker(timing.moment.date.toString(), clock.now.atZone(timing.zone).toLocalDate()) {
                    moment(timing.moment.copy(date = java.time.LocalDate.parse(it), offset = null))
                }
                DesktopPicker.TIME -> {
                    val calendar = timing.period == DesktopPeriod.CALENDAR
                    val current = if (calendar) timing.time else timing.moment.time
                    val time = rememberTimePickerState(current.hour, current.minute, true)
                    Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()),
                        horizontalAlignment = Alignment.CenterHorizontally) { TimePicker(time) }
                    LobsterPrimaryButton({
                        val value = LocalTime.of(time.hour, time.minute)
                        if (calendar) change(timing.copy(time = value))
                        else moment(timing.moment.copy(time = value, offset = null))
                    }, Modifier.fillMaxWidth()) { Text(scheduleText("确定", "OK")) }
                }
                DesktopPicker.ZONE -> {
                    var query by remember { mutableStateOf("") }
                    val zones = remember { listOf("UTC") + ZoneId.getAvailableZoneIds().filter { '/' in it }.sorted() }
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                        placeholder = { Text(scheduleText("搜索时区", "Search time zones")) })
                    LazyColumn {
                        items(zones.filter { it.contains(query.trim(), true) }) { zone ->
                            PickerOption(zone, timing.zone.id == zone) {
                                change(timing.copy(zone = ZoneId.of(zone), once = timing.once.copy(offset = null),
                                    start = timing.start.copy(offset = null)))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DesktopTimingFields(value: DesktopTiming, enabled: Boolean, present: (DesktopPicker) -> Unit,
    change: (DesktopTiming) -> Unit) {
    Column(Modifier.fillMaxWidth().profileCard().padding(16.dp)) {
        Text(timeLabel, Modifier.semantics { heading() }, style = LobsterTypography.NavigationTitle)
        Row(Modifier.fillMaxWidth()) {
            DesktopPeriod.entries.forEach { period ->
                DayButton(period.label, value.period == period, enabled, Modifier.weight(1f)) {
                    change(value.copy(period = period))
                }
            }
        }
        val calendar = value.period == DesktopPeriod.CALENDAR
        if (calendar) {
            ScheduleChoice(scheduleText("重复", "Repeat"), value.repeat.label, enabled) { present(DesktopPicker.REPEAT) }
            when (value.repeat) {
                DesktopRepeat.MONTHLY -> {
                    ScheduleChoice(scheduleText("每月日期", "Day of month"), value.monthDay.toString(), enabled) { present(DesktopPicker.MONTH) }
                    if (value.monthDay > 28) Text(scheduleText("没有这一天的月份会跳过。", "Months without this day are skipped."),
                        style = LobsterTypography.Caption)
                }
                DesktopRepeat.WEEKLY -> {
                    Row(Modifier.fillMaxWidth()) {
                        listOf((1..5).toSet(), setOf(6, 7)).forEachIndexed { index, days ->
                            DayButton(if (index == 0) scheduleText("周一至周五", "Weekdays") else scheduleText("周末", "Weekends"),
                                value.days == days, enabled, Modifier.weight(1f)) { change(value.copy(days = days)) }
                        }
                    }
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        (1..7).forEach { day ->
                            val selected = day in value.days
                            DayButton(ScheduleRule.weekday(day), selected, enabled, Modifier.widthIn(min = 48.dp).semantics {
                                contentDescription = ScheduleRule.weekday(day, long = true)
                            }) { change(value.copy(days = if (selected) value.days - day else value.days + day)) }
                        }
                    }
                }
                DesktopRepeat.CUSTOM -> OutlinedTextField(value.expression, { change(value.copy(expression = it)) },
                    Modifier.fillMaxWidth(), enabled = enabled, singleLine = true,
                    label = { Text(scheduleText("五段 cron 表达式", "Five-field cron")) })
                DesktopRepeat.HOURLY -> OutlinedTextField(value.time.minute.toString(), {
                    val minute = if (it.isEmpty()) 0 else it.toIntOrNull()
                    if (minute != null && minute in 0..59) change(value.copy(time = LocalTime.of(0, minute)))
                }, Modifier.fillMaxWidth(), enabled = enabled, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text(scheduleText("每小时第几分钟（0–59）", "Minute of each hour (0–59)")) })
                else -> Unit
            }
        } else {
            if (value.period == DesktopPeriod.INTERVAL) {
                OutlinedTextField(value.minutes, { if (it.length <= 6 && it.all(Char::isDigit)) change(value.copy(minutes = it)) },
                    Modifier.fillMaxWidth(), enabled = enabled, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    label = { Text(scheduleText("间隔分钟数（1–525600）", "Minutes (1–525600)")) })
                Text(scheduleText("以首次时间为起点，按固定间隔重复。", "Repeat at a fixed interval from the first time."),
                    style = LobsterTypography.Caption)
            }
            ScheduleChoice(scheduleText("日期", "Date"), value.moment.date.toString(), enabled) { present(DesktopPicker.DATE) }
        }
        if (!calendar || value.repeat !in setOf(DesktopRepeat.CUSTOM, DesktopRepeat.HOURLY)) {
            val time = if (calendar) value.time else value.moment.time
            ScheduleChoice(scheduleText("时间", "Time"), time.toString(), enabled) { present(DesktopPicker.TIME) }
        }
        ScheduleChoice(scheduleText("时区", "Time zone"), value.zone.id, enabled) { present(DesktopPicker.ZONE) }
        if (!calendar) {
            val offsets = value.moment.offsets(value.zone)
            if (offsets.size > 1) {
                Text(scheduleText("该时间会出现两次，请选择时差。", "This time occurs twice. Choose an offset."))
                offsets.forEach { offset ->
                    PickerOption("UTC$offset", value.moment.offset == offset) {
                        val moment = value.moment.copy(offset = offset)
                        change(if (value.period == DesktopPeriod.ONCE) value.copy(once = moment) else value.copy(start = moment))
                    }
                }
            }
        }
    }
}

@Composable
internal fun ColumnScope.DesktopPreviewPane(preview: DesktopPreview, store: DesktopScheduleStore) {
    val clock = store.access?.clock ?: return
    var expired by remember(preview) { mutableStateOf(clock.now >= preview.deadline) }
    LaunchedEffect(preview) {
        delay(Duration.between(clock.now, preview.deadline).toMillis().coerceAtLeast(0))
        expired = true
    }
    val run = preview.type == "runNow"
    val button = when (preview.type) {
        "runNow" -> desktopActionTitle("runNow")
        "setEnabled" -> desktopActionTitle("resume")
        "create" -> if (preview.enabled) enableNow else savePaused
        else -> scheduleText("确认保存", "Confirm changes")
    }
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text(store.draft?.name ?: store.detail?.name.orEmpty(), style = LobsterTypography.SectionTitle)
        Text(listOfNotNull(preview.agent ?: store.detail?.agent, preview.workspace ?: store.detail?.workspace,
            preview.model ?: store.detail?.model ?: inheritedModel).joinToString(" · "))
        Text(desktopRuleLabel(preview.rule, preview.zone) + " · " + preview.zone, style = LobsterTypography.Emphasis)
        Text(if (preview.enabled) DesktopFilter.ENABLED.title else DesktopFilter.PAUSED.title)
        if (run) Text(scheduleText("本次立即执行，原计划启停状态保持不变。", "Run once now, keeping the current schedule status."))
        else Text(if (preview.enabled) scheduleText("预计执行时间", "Upcoming runs")
            else scheduleText("恢复后预计", "After resuming"))
        if (!run) preview.times.forEach { time ->
            val offset = java.time.Instant.parse(time).atZone(ZoneId.of(preview.zone)).offset
            Text(ScheduleClock.display(time, preview.zone) + " · UTC$offset")
        }
        Text(scheduleText("请保持这台电脑开机并运行应用。任务可能使用本机完整权限访问文件、调用工具并消耗积分，执行时不会逐次询问。",
            "Keep this computer on with the app running. Tasks can access files with full permissions, use tools and spend credits without further prompts."),
            style = LobsterTypography.SecondaryBody)
        if (expired) Text(scheduleText("预览已过期，请返回重新确认。", "Preview expired. Go back and review again."),
            color = MaterialTheme.colorScheme.error)
    }
    LobsterPrimaryButton(store::confirm, Modifier.fillMaxWidth().padding(16.dp), enabled = store.writable && !store.busy && !expired) {
        Text(button)
    }
}

@Composable
private fun DesktopConflict(previous: DesktopEditor, draft: DesktopDraft, latest: DesktopEditor, merge: (DesktopDraft) -> Unit) {
    val computer = latest.initial
    val original = previous.initial
    var merged by remember(latest) { mutableStateOf(computer) }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(scheduleText("电脑当前设置", "Current settings"), style = LobsterTypography.SectionTitle)
        Text(listOf(computer.name, computer.message, computer.timing.summary(), latest.plan?.model ?: inheritedModel).joinToString("\n"))
        Text(scheduleText("选择要保留的修改", "Choose edits to keep"), style = LobsterTypography.SectionTitle)
        if (draft.name != original.name) PickerOption("$taskName · ${draft.name}", merged.name == draft.name) {
            merged = merged.copy(name = if (merged.name == draft.name) computer.name else draft.name)
        }
        if (draft.message != original.message) PickerOption("$instruction · ${draft.message}", merged.message == draft.message) {
            merged = merged.copy(message = if (merged.message == draft.message) computer.message else draft.message)
        }
        if (draft.timing != original.timing) PickerOption("$timeLabel · ${draft.timing.summary()}", merged.timing == draft.timing) {
            merged = merged.copy(timing = if (merged.timing == draft.timing) computer.timing else draft.timing)
        }
        if (draft.modelRef != original.modelRef) PickerOption("$modelLabel · " +
            (previous.models.firstOrNull { it.ref == draft.modelRef }?.displayName ?: inheritedModel), merged.modelRef == draft.modelRef) {
            merged = merged.copy(modelRef = if (merged.modelRef == draft.modelRef) computer.modelRef else draft.modelRef)
        }
        LobsterPrimaryButton({ merge(merged) }, Modifier.fillMaxWidth()) { Text(scheduleText("返回编辑并重新预览", "Review and edit")) }
    }
}
