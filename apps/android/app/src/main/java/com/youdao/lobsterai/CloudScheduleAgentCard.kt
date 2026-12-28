package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

internal val scheduleRunMessage get() = scheduleText(
    "本次运行可能消耗积分，不改变原定计划。如果下次计划时间到达时仍在运行，该次自动执行会跳过。",
    "This may use credits. The schedule stays unchanged. If this run is still active when the next one is due, that automatic run will be skipped.")

internal val scheduleDeleteMessage get() = scheduleText(
    "删除后不再自动执行，计划和关联记录将从这里移除，已生成的云端会话与文件仍会保留。",
    "This stops future runs and removes the schedule and its results from this page. Existing cloud conversations and files will remain.")

internal fun scheduleWarningMessage(reason: String): String? = when (reason) {
    "DST_GAP" -> scheduleText("夏令时切换时，不存在的时刻会跳过。", "Missing times during daylight saving changes are skipped.")
    "DST_OVERLAP" -> scheduleText("夏令时切换时，重复时刻只执行较早的一次。", "Repeated local times run only on the first occurrence.")
    "MISSING_MONTH_DAY" -> scheduleText("没有这一天的月份会跳过。", "Months without this date are skipped.")
    "TIME_ZONE_CHANGED" -> scheduleText("任务时区与当前设备不同，请核对执行时间。", "This task uses a different time zone. Check the run time before confirming.")
    "DUPLICATE" -> scheduleText("已有相似的定时任务。确定再创建一个吗？", "A similar schedule already exists. Create another one?")
    else -> null
}

private val ScheduleAgentResult.heading get() = when (action) {
    ScheduleAgentAction.REVIEW -> scheduleText("确认定时任务", "Review scheduled task")
    ScheduleAgentAction.CREATED -> scheduleText("定时任务已创建", "Schedule created")
    ScheduleAgentAction.CANCELLED -> scheduleText("操作已取消", "Cancelled")
    ScheduleAgentAction.APPLIED -> when (operation) {
        ScheduleAgentOperation.DELETE -> ScheduleStatus.DELETED.label
        ScheduleAgentOperation.RUN -> scheduleText("已受理本次运行", "Run request accepted")
        ScheduleAgentOperation.PAUSE -> ScheduleStatus.PAUSED.label
        ScheduleAgentOperation.RESUME -> ScheduleStatus.ACTIVE.label
        else -> scheduleText("定时任务已更新", "Schedule updated")
    }
    ScheduleAgentAction.DETAIL, ScheduleAgentAction.LIST -> scheduleTitle
}

@Composable
internal fun ScheduleBubbleLabel() {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        LobsterIcon(LobsterIconName.Clock, 15.dp, tint = secondary)
        Text(scheduleTitle, color = secondary, style = LobsterTypography.Emphasis)
    }
}

@Composable
internal fun CloudScheduleAgentCard(
    ws: CloudWorkspace, reference: ScheduleCardReference, visible: Boolean, showCreationHint: Boolean = false,
    showSchedule: (String) -> Unit,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val lifecycleState by lifecycle.currentStateFlow.collectAsState()
    val key = remember(ws, reference) { ws.scheduleDecisions.keyFor(ws.api, reference) }
    val interactive = visible && lifecycleState == Lifecycle.State.RESUMED && ws.taskId == reference.task &&
        ws.task?.field("id") == reference.task && key == ws.scheduleDecisions.keyFor(ws.api, reference)
    val open = { id: String ->
        if (interactive && lifecycle.currentState == Lifecycle.State.RESUMED && ws.taskId == reference.task &&
            key == ws.scheduleDecisions.keyFor(ws.api, reference) && runCatching { ws.api.checkScope() }.isSuccess) {
            showSchedule(id)
        }
    }
    val card = reference.card
    Surface(modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("schedule.agent.card"),
        shape = RoundedCornerShape(18.dp),
        border = BorderStroke(.5.dp, if (isLobsterInDarkTheme()) scheduleDarkDivider else modalBorderColor())) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val icon = when (card.action) {
                    ScheduleAgentAction.CREATED, ScheduleAgentAction.APPLIED -> LobsterIconName.CheckCircleFilled
                    ScheduleAgentAction.CANCELLED -> LobsterIconName.CloseCircleFilled
                    else -> LobsterIconName.Clock
                }
                LobsterIcon(icon, 17.dp)
                Text(card.heading, Modifier.semantics { heading() }, style = LobsterTypography.Emphasis)
            }
            if (card.action == ScheduleAgentAction.LIST) {
                ScheduleAgentList(card.items, interactive, open)
            } else if (card.plan != null) {
                val plan = card.plan
                Text(plan.title, style = LobsterTypography.NavigationTitle)
                if (card.action != ScheduleAgentAction.CANCELLED) {
                    ScheduleAgentDefinition(card, plan)
                    if (card.action == ScheduleAgentAction.REVIEW) {
                        ScheduleReviewActions(ws, key, reference, interactive, showCreationHint)
                    } else if (plan.scheduleId != null && card.operation != ScheduleAgentOperation.DELETE) {
                        Row(Modifier.fillMaxWidth().testTag("schedule.agent.detail")
                            .clickable(enabled = interactive, role = Role.Button) { open(plan.scheduleId) }
                            .heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(scheduleText("任务详情", "Task details"), Modifier.weight(1f), style = LobsterTypography.Emphasis)
                            LobsterIcon(LobsterIconName.ChevronRight, 16.dp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScheduleAgentDefinition(card: ScheduleAgentResult, plan: ScheduleAgentPlan) {
    val rule = plan.rule
    val info = listOfNotNull(
        "${rule.summary} · ${rule.timeZone}",
        rule.startDate?.let { scheduleText("开始日期 $it", "Starts $it") },
        rule.endDate?.let { scheduleText("结束日期 $it", "Ends $it") },
        card.model?.let { scheduleText("模型 · $it", "Model · $it") },
        card.nextFireAt?.takeUnless {
            card.operation == ScheduleAgentOperation.DELETE || card.operation == ScheduleAgentOperation.PAUSE
        }?.let {
            val time = ScheduleClock.display(it, rule.timeZone)
            if (card.operation == ScheduleAgentOperation.UPDATE && plan.status in setOf(ScheduleStatus.PAUSED, ScheduleStatus.BLOCKED))
                scheduleText("启用后预计首次执行 $time", "First run after enabling $time")
            else scheduleText("下次执行 $time", "Next run $time")
        },
        plan.status?.label?.takeIf { card.action == ScheduleAgentAction.DETAIL }
    )
    Text(info.joinToString("\n"), color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
    card.prompt?.let {
        if (card.action == ScheduleAgentAction.REVIEW) Text(it, style = LobsterTypography.Body)
        else ExpandableSchedulePrompt(it)
    }
    card.warnings.mapNotNull(::scheduleWarningMessage).forEach { Text(it, style = LobsterTypography.SecondaryBody) }
}

@Composable
private fun ScheduleAgentList(plans: List<ScheduleAgentPlan>, enabled: Boolean, open: (String) -> Unit) {
    var expanded by remember(plans) { mutableStateOf(false) }
    if (plans.isEmpty()) Text(scheduleText("没有找到匹配的定时任务。", "No matching schedules found."))
    for (plan in if (expanded) plans else plans.take(3)) {
        val id = plan.scheduleId ?: continue
        Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button) { open(id) }.heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(plan.title, style = LobsterTypography.Emphasis)
                Text(plan.rule.summary, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            plan.status?.let { Text(it.label, style = LobsterTypography.Caption) }
            LobsterIcon(LobsterIconName.ChevronRight, 14.dp)
        }
    }
    if (!expanded && plans.size > 3) TextButton(onClick = { expanded = true }) {
        Text(scheduleText("查看全部 ${plans.size} 个任务", "View all ${plans.size} tasks"))
    }
}

@Composable
private fun ScheduleReviewActions(
    ws: CloudWorkspace, key: ScheduleDecisions.Key, reference: ScheduleCardReference, interactive: Boolean,
    showCreationHint: Boolean,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val card = reference.card
    val pending = ws.scheduleDecisions[key]
    var error by remember(key) { mutableStateOf<String?>(null) }
    var confirmSensitive by remember(key, interactive) { mutableStateOf(false) }
    var now by remember(key, interactive) { mutableStateOf(Instant.now()) }
    LaunchedEffect(key, interactive) {
        while (interactive && card.valid(now)) {
            val expiry = requireNotNull(card.reviewDeadline)
            delay(if (expiry > now.plusSeconds(10)) 10_000L else (expiry.toEpochMilli() - now.toEpochMilli()).coerceAtLeast(1))
            now = Instant.now()
        }
    }
    val current = ws.run?.field("id") == reference.run
    val succeeded = ws.run?.field("status") == "succeeded"
    if (!current || (!succeeded && !ws.active) || !card.valid(now) && pending == null) {
        Text(if (current && card.operation == ScheduleAgentOperation.CREATE) scheduleCreationExpired
            else scheduleText("本次确认已失效，请在对话中重新提出请求。",
            "This request is no longer active. Ask again to review the latest settings."), style = LobsterTypography.Caption)
        return
    }
    val ready = interactive && succeeded && ws.supportsScheduleAgent && ws.skillSelectionEditable && pending?.submitting != true
    val cancel = scheduleText("取消", "Cancel")
    val operation = card.operation
    val deleting = operation == ScheduleAgentOperation.DELETE
    fun decide(approve: Boolean) {
        if (!ready) return
        scope.launch {
            if (lifecycle.currentState != Lifecycle.State.RESUMED) return@launch
            error = null
            error = ws.scheduleDecisions.decide(ws, key, reference, approve)
        }
    }
    val message = if (pending?.submitting == false)
        scheduleText("结果尚未确认，请重试同一操作或查看定时任务列表。", "Result unconfirmed. Retry the same action or check Scheduled tasks.")
    else error
    if (message != null) Text(message, style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.error)
    if (showCreationHint && ready && message == null) {
        Text(scheduleText("请点击下方「创建并启用」完成确认。", "Tap “Create and enable” below to confirm."),
            style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.onSurface)
    }
    val actions: @Composable (Modifier) -> Unit = { modifier ->
        PromptAction(cancel, false, ready && pending?.approve != true, modifier.testTag("schedule.agent.cancel"),
            borderColor = if (isLobsterInDarkTheme()) scheduleDarkOutline else modalBorderColor()) { decide(false) }
        PromptAction(operation.label, true, ready && pending?.approve != false, modifier.testTag("schedule.agent.confirm")) {
            if (deleting || operation == ScheduleAgentOperation.RUN) confirmSensitive = true else decide(true)
        }
    }
    if (LocalDensity.current.fontScale >= 1.5f) {
        actions(Modifier.fillMaxWidth())
    } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        actions(Modifier.weight(1f))
    }
    if (confirmSensitive && ready) {
        LobsterConfirmationDialog(operation.label, if (deleting) scheduleDeleteMessage else scheduleRunMessage,
            cancel, operation.label, onCancel = { confirmSensitive = false },
            onConfirm = { confirmSensitive = false; decide(true) }, confirmDestructive = deleting)
    }
}
