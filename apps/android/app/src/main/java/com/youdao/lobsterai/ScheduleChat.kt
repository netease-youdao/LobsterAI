package com.youdao.lobsterai

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.speech.RecognizerIntent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant

private val rephrase get() = scheduleText("请补充完整的周期、时间和任务指令，或使用自定义创建。",
    "Specify the frequency, time and instructions, or use the custom form.")
private val conflict get() = scheduleText("任务已更新，请核对最新设置后再操作。", "The schedule changed. Check its latest settings first.")
private val pendingNotice get() = scheduleText("提交待核对，请勿重复提交。", "Check the previous request before submitting again.")

/** The read-only interpretation endpoint may propose content, never identity, model, target, or version. */
internal fun interpretedDraft(value: JSONObject, source: String, base: ScheduleDraft, now: Instant): ScheduleDraft? {
    if (value.opt("action") != "create") return null
    val raw = value.optJSONObject("rule") ?: return null
    val rule = runCatching { ScheduleRule.fromJson(raw) }.getOrNull() ?: return null
    if (rule.timeZone != base.timeZone) return null
    val title = value.opt("title") as? String ?: return null
    val prompt = value.opt("prompt") as? String ?: return null
    if (title.isBlank() || prompt.isBlank()) return null
    val draft = ScheduleDraft.restore(rule, now) ?: return null
    if (draft.rule != rule || raw.has("dayOfMonth") && raw.opt("dayOfMonth") !is Int) return null
    if (raw.keys().asSequence().toSet() != rule.toJson().keys().asSequence().toSet()) return null
    return draft.copy(title = title, prompt = prompt, original = source, modelRef = base.modelRef)
}

internal enum class ScheduleQuestion { TIME, PROMPT, CLARIFY }
internal data class ScheduleReview(val draft: ScheduleDraft, val first: String, val warnings: List<String>, val duplicate: Boolean)
internal data class ScheduleLine(val text: String, val user: Boolean)

/** Scoped to the dedicated legacy composer. It never rewrites an ordinary cloud message. */
internal class ScheduleChatState(private val store: CloudScheduleStore, private val base: ScheduleDraft) {
    private val identity = store.scheduleIdentity
    val lines = mutableStateListOf<ScheduleLine>()
    var cards by mutableStateOf(emptyList<CloudSchedule>())
    var review by mutableStateOf<ScheduleReview?>(null)
    var fallback by mutableStateOf<ScheduleDraft?>(null)
    var form by mutableStateOf<Pair<ScheduleDraft, CloudSchedule?>?>(null)
    var busy by mutableStateOf(false)
    var question by mutableStateOf<ScheduleQuestion?>(null)
    private var previous: String? = null
    private var submitted: Pair<ScheduleDraft, CloudSchedule?>? = null
    val pending get() = submitted?.let { (_, target) -> store.pending.firstOrNull { it.scheduleId == target?.id } }

    private fun answer(message: String) { lines.add(ScheduleLine(message, false)) }

    private suspend fun current() {
        currentCoroutineContext().ensureActive()
        if (!store.visible || identity != store.scheduleIdentity) throw CancellationException("Schedule dialog closed")
    }

    suspend fun dispatch(block: suspend ScheduleChatState.() -> Unit) {
        if (busy || pending != null) return
        busy = true
        try {
            current()
            if (!store.canShowList || store.failure != null) answer(store.failure ?: rephrase) else block()
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            current()
            answer(if (pending != null) pendingNotice else error.scheduleMessage)
        } finally { busy = false }
    }

    fun cancelReview() {
        review = null
        question = null
        previous = null
        fallback = null
        answer(scheduleText("已取消，未创建任务。", "Cancelled. No schedule was created."))
    }

    suspend fun submit(input: String) {
        val now = store.clock?.now ?: return
        lines.add(ScheduleLine(input, true))
        if ((review != null || question != null) && input.lowercase() in setOf("取消", "算了", "cancel")) {
            cancelReview()
            return
        }
        val last = previous
        val followUp = question
        question = null
        previous = null
        review = null
        fallback = null
        if (manage(input, now)) return
        cards = emptyList()
        val raw = ScheduleChatInput.parse(input, now, base)
        val request = when {
            last == null || raw.rule != null -> input
            followUp == ScheduleQuestion.TIME -> ScheduleChatInput.addingTime(input, last) ?: input
            followUp == ScheduleQuestion.PROMPT -> "$last $input"
            else -> input
        }
        val draft = if (request == input) raw else ScheduleChatInput.parse(request, now, base)
        when {
            ScheduleChatInput.refersToContext(request) -> answer(scheduleText("请写出完整任务指令，这里无法引用其他会话的内容。",
                "Include the full instructions. This dialog can't access other conversations."))
            draft.rule != null && draft.prompt.isBlank() -> {
                previous = request
                question = ScheduleQuestion.PROMPT
                answer(scheduleText("每次执行时希望我做什么？", "What should I do each time?"))
            }
            draft.rule != null -> prepare(draft)
            ScheduleChatInput.addingTime("08:00", request) != null -> {
                previous = request
                question = ScheduleQuestion.TIME
                answer(scheduleText("希望几点执行？", "What time should it run?"))
            }
            store.policy?.supportsDialogInterpretation == true -> {
                fallback = draft
                if (listOfNotNull(input, last).any { it.codePointCount(0, it.length) > 2000 || '\u0000' in it }) {
                    return answer(scheduleText("请将对话内容缩短到 2000 个字符以内，或使用自定义创建。",
                        "Shorten your message to 2,000 characters or use the custom form."))
                }
                val result = store.interpret(cloudObject("text" to input, "timeZone" to base.timeZone,
                    "language" to if (L10n.languageTag.startsWith("en")) "en" else "zh", "previousText" to last))
                current()
                if (result.opt("action") == "clarify") {
                    question = ScheduleQuestion.CLARIFY
                    previous = last ?: input
                    answer((result.opt("question") as? String)?.takeIf(String::isNotBlank) ?: rephrase)
                } else {
                    val proposed = interpretedDraft(result, request, base, now)
                    if (proposed == null) answer(rephrase) else prepare(proposed, needsReview = true)
                }
            }
            else -> { fallback = draft; answer(rephrase) }
        }
    }

    private suspend fun manage(input: String, now: Instant): Boolean {
        if (input.any { it in "?？“”\n" }) return false
        val management = Regex("""^(暂停|恢复|编辑|查看|列出)(?:我的)?定时任务\s*(.*)$""").matchEntire(input)
        val change = Regex("""^把定时任务(.+?)(改成.+)$""").matchEntire(input)
        val list = input.lowercase() in setOf("我的定时任务", "show my schedules", "list schedules")
        if (management != null || list || change != null) {
            val title = management?.groupValues?.get(2)?.trim() ?: change?.groupValues?.get(1)?.trim().orEmpty()
            cards = store.plans.filter { title.isEmpty() || it.title == title }
            val action = when (management?.groupValues?.get(1)) {
                "暂停" -> ScheduleOperation.PAUSE
                "恢复" -> ScheduleOperation.RESUME
                "编辑" -> ScheduleOperation.UPDATE
                else -> if (change != null) ScheduleOperation.UPDATE else null
            }
            if (cards.size == 1 && title.isNotBlank() && action != null) act(cards.single(), action, change?.groupValues?.get(2))
            else answer(if (cards.isEmpty()) scheduleText("未找到匹配的任务。", "No matching schedules.")
                else scheduleText("请选择要管理的任务。", "Choose a schedule to manage."))
            return true
        }
        val card = cards.singleOrNull() ?: return false
        val action = when (input.lowercase()) {
            "暂停", "暂停任务", "暂停这个任务", "pause", "pause it" -> ScheduleOperation.PAUSE
            "恢复", "恢复任务", "恢复这个任务", "resume", "resume it" -> ScheduleOperation.RESUME
            "编辑", "编辑任务", "edit" -> ScheduleOperation.UPDATE
            else -> {
                val draft = ScheduleDraft.restore(card.rule, now) ?: return false
                if (ScheduleChatInput.changingTime(input, draft, now) == null) return false
                act(card, ScheduleOperation.UPDATE, input)
                return true
            }
        }
        act(card, action)
        return true
    }

    suspend fun act(card: CloudSchedule, action: ScheduleOperation, change: String? = null) {
        val plan = store.getDetail(card.id)
        current()
        cards = listOf(plan)
        val now = store.clock?.now ?: return
        val draft = ScheduleDraft.fromDetail(plan, now)
        if (plan.version != card.version || draft == null || plan.status !in setOf(ScheduleStatus.ACTIVE, ScheduleStatus.PAUSED)) {
            answer(conflict)
            return
        }
        when {
            action == ScheduleOperation.UPDATE && change == null -> form = draft to plan
            action == ScheduleOperation.PAUSE && plan.status == ScheduleStatus.ACTIVE -> send(ScheduleOperation.PAUSE, draft, plan, JSONObject())
            plan.requiresAttention || plan.lastOccurrence?.unknownState == true -> answer(conflict)
            action == ScheduleOperation.RESUME && plan.status == ScheduleStatus.PAUSED -> {
                val preview = store.preview(plan.rule)
                current()
                send(ScheduleOperation.RESUME, draft, plan, cloudObject("confirmedNextFireAt" to preview.fireTimes.first()))
            }
            action == ScheduleOperation.UPDATE && change != null -> {
                val changed = ScheduleChatInput.changingTime(change, draft, now)
                if (changed == null) answer(rephrase) else prepare(changed, plan)
            }
            else -> answer(conflict)
        }
    }

    suspend fun prepare(draft: ScheduleDraft, target: CloudSchedule? = null, needsReview: Boolean = false, approved: ScheduleReview? = null) {
        current()
        review = null
        if (target == null) fallback = draft
        if (!store.allowsActivation) return answer(store.activationMessage ?: rephrase)
        if (store.locked(target?.id)) return answer(pendingNotice)
        if (target == null && store.plans.size >= (store.policy?.maxSchedules ?: 20)) {
            return answer(scheduleText("计划数量已达上限，请删除不再需要的计划。", "Schedule limit reached. Delete an unused schedule first."))
        }
        draft.validation(store.policy, store.mode)?.let { return answer(it) }
        val rule = draft.rule ?: return answer(rephrase)
        val preview = store.preview(rule)
        current()
        val first = preview.fireTimes.first()
        if (ScheduleClock.parse(first)?.isAfter(store.clock?.now ?: return) != true) return answer(rephrase)
        val duplicate = target == null && store.plans.any { it.rule == rule &&
            (it.title == draft.effectiveTitle || it.promptPreview == draft.prompt || it.prompt == draft.prompt) }
        val candidate = ScheduleReview(draft, first, preview.warnings, duplicate)
        if (target == null && approved != candidate && (approved != null || duplicate || needsReview || preview.warnings.isNotEmpty() ||
                ScheduleChatInput.needsReview(draft.original ?: draft.prompt))) {
            review = candidate
            fallback = null
            answer(when {
                duplicate -> scheduleText("已有相似的任务，仍要创建吗？", "A similar schedule exists. Create another one?")
                approved != null -> scheduleText("计划时间或提示已变化，请再次核对。", "The time or warnings changed. Check the schedule again.")
                else -> scheduleText("请核对时间和完整执行指令。", "Check the time and full instructions.")
            })
            return
        }
        val command = draft.command(first, store.mode, store.catalog?.field("catalogVersion")) ?: return answer(rephrase)
        send(if (target == null) ScheduleOperation.CREATE else ScheduleOperation.UPDATE, draft, target, command)
    }

    private suspend fun send(operation: ScheduleOperation, draft: ScheduleDraft, target: CloudSchedule?, body: JSONObject) {
        current()
        if (store.locked(target?.id)) return answer(pendingNotice)
        submitted = draft to target
        val receipt = store.send(operation, target, body)
        current()
        checked(receipt)
    }

    fun checked(receipt: ScheduleReceipt?) {
        val (draft, target) = submitted ?: return
        submitted = null
        val rule = draft.rule
        if (receipt?.version == null || rule == null || receipt.resourceState == "deleted") {
            answer(scheduleText("请在定时任务列表核对结果。", "Check the schedules list for the result."))
            return
        }
        fallback = null
        val model = draft.selected(store.mode)
        cards = listOf(CloudSchedule(receipt.scheduleId, draft.effectiveTitle, receipt.version, ScheduleStatus.from(receipt.status),
            rule, nextFireAt = receipt.nextFireAt, prompt = draft.prompt, model = model))
        answer(if (target == null) scheduleText("已创建定时任务。", "Schedule created.") else scheduleText("已更新定时任务。", "Schedule updated."))
    }
}

@Composable
internal fun ColumnScope.ScheduleChat(store: CloudScheduleStore, base: ScheduleDraft, seed: String, onBack: () -> Unit, onSaved: (String) -> Unit) {
    val chat = remember(store, store.scheduleIdentity, store.visible) { ScheduleChatState(store, base) }
    val form = chat.form
    if (form != null) ScheduleForm(store, form.first, form.second, onBack = { chat.form = null }, onSaved = onSaved)
    else ScheduleDialog(store, base, seed, onBack, chat = chat, onSaved = onSaved)
}

@Composable
internal fun ColumnScope.ScheduleDialog(store: CloudScheduleStore, draft: ScheduleDraft, seed: String,
    onBack: () -> Unit, replace: (ScheduleDraft) -> Unit) {
    ScheduleDialog(store, draft, seed, onBack, replace = replace, chat = null, onSaved = {})
}

@Composable
private fun ColumnScope.ScheduleDialog(store: CloudScheduleStore, draft: ScheduleDraft, seed: String, onBack: () -> Unit,
    replace: ((ScheduleDraft) -> Unit)? = null, chat: ScheduleChatState?, onSaved: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    var phrase by remember { mutableStateOf(seed) }
    var discard by remember { mutableStateOf(false) }
    var suggestion by remember { mutableStateOf<String?>(null) }
    var replacement by remember { mutableStateOf<ScheduleDraft?>(null) }
    var focusRequest by remember { mutableIntStateOf(0) }
    var voiceError by remember { mutableStateOf(false) }
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let {
                phrase += it
                focusRequest++
            }
        }
    }
    val busy = chat?.busy == true
    val enabled = !busy && chat?.pending == null && store.visible && store.clock != null
    fun back() {
        if (phrase.isNotBlank() && phrase != seed) discard = true else onBack()
    }
    fun submit(text: String) {
        if (!enabled || text.isBlank()) return
        focus.clearFocus()
        if (chat == null) replacement = ScheduleChatInput.parse(text, store.clock?.now ?: return, draft)
        else {
            phrase = ""
            scope.launch { chat.dispatch { this.submit(text.trim()) } }
        }
    }
    BackHandler { back() }
    ScheduleEditorHeader(scheduleText("对话创建", "Create in chat"), ::back)
    val scroll = rememberScrollState()
    LaunchedEffect(chat?.lines?.size, chat?.cards, chat?.review, busy) {
        if (chat?.lines?.isNotEmpty() == true) {
            withFrameNanos { }
            scroll.scrollTo(scroll.maxValue)
        }
    }
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically)) {
        if (chat == null || chat.lines.isEmpty()) {
            Text(scheduleText("想定时做什么？", "What would you like to schedule?"),
                style = LobsterTypography.SectionTitle, modifier = Modifier.semantics { heading() })
            scheduleExamples.forEach { example ->
                Row(Modifier.fillMaxWidth().profileCard().clickable(enabled = enabled) {
                    if (phrase.isBlank() || phrase == example) { phrase = example; focusRequest++ } else suggestion = example
                }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(example, Modifier.weight(1f), style = LobsterTypography.Body)
                    LobsterIcon(LobsterIconName.ArrowDownLeft, 16.dp)
                }
            }
        } else {
            chat.lines.forEach { line ->
                Text(line.text, if (line.user) Modifier.align(Alignment.End).profileCard().padding(12.dp) else Modifier,
                    style = LobsterTypography.Body)
            }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            chat.pending?.let { SchedulePendingAction(store, it, chat::checked) }
            if (chat.question == ScheduleQuestion.TIME) {
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    listOf("08:00", "12:00", "18:00").forEach { time ->
                        TextButton({ submit(time) }, enabled = enabled) { Text(time) }
                    }
                }
            }
            chat.cards.forEach { plan ->
                Column(Modifier.fillMaxWidth().profileCard().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(plan.title + " · " + plan.status.label, style = LobsterTypography.CardTitle)
                    Text(plan.rule.summary + " · " + plan.rule.timeZone, style = LobsterTypography.SecondaryBody)
                    plan.nextFireAt?.let { Text(ScheduleClock.display(it, plan.rule.timeZone), style = LobsterTypography.SecondaryBody) }
                    plan.model?.let { Text(it.scheduleModelLabel(), style = LobsterTypography.Caption) }
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        TextButton({ onSaved(plan.id) }, enabled = enabled) { Text(scheduleText("任务详情", "Details")) }
                        if (plan.status in setOf(ScheduleStatus.ACTIVE, ScheduleStatus.PAUSED)) {
                            val active = plan.status == ScheduleStatus.ACTIVE
                            TextButton({ scope.launch { chat.dispatch { act(plan, if (active) ScheduleOperation.PAUSE else ScheduleOperation.RESUME) } } },
                                enabled = enabled && (active || !plan.requiresAttention)) {
                                Text(if (active) scheduleText("暂停", "Pause") else scheduleText("恢复", "Resume"))
                            }
                            TextButton({ scope.launch { chat.dispatch { act(plan, ScheduleOperation.UPDATE) } } }, enabled = enabled) {
                                Text(scheduleText("编辑", "Edit"))
                            }
                        }
                    }
                }
            }
            chat.review?.let { review ->
                val plan = review.draft
                Column(Modifier.fillMaxWidth().profileCard().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(plan.effectiveTitle, style = LobsterTypography.CardTitle)
                    Text(plan.rule?.summary.orEmpty() + " · " + plan.timeZone)
                    plan.startDate?.let { Text("$it – ${plan.endDate}") }
                    Text(ScheduleClock.display(review.first, plan.timeZone), style = LobsterTypography.SecondaryBody)
                    plan.selected(store.mode)?.let { Text(it.scheduleModelLabel()) }
                    Text(plan.prompt)
                    review.warnings.mapNotNull(::scheduleWarningMessage).forEach { Text(it) }
                    LobsterPrimaryButton({ scope.launch { chat.dispatch { prepare(plan, approved = review) } } },
                        Modifier.fillMaxWidth(), enabled = enabled) { Text(scheduleText("确认创建", "Confirm creation")) }
                    Row {
                        TextButton({ chat.form = plan to null }, enabled = enabled) { Text(scheduleText("编辑", "Edit")) }
                        TextButton(chat::cancelReview, enabled = enabled) { Text(scheduleText("取消", "Cancel")) }
                    }
                }
            }
            chat.fallback?.let { fallback ->
                TextButton({ chat.form = fallback to null }, enabled = enabled) { Text(scheduleText("自定义创建", "Custom schedule")) }
            }
        }
    }
    if (voiceError) Text(scheduleText("设备语音输入不可用，请改用键盘输入。", "Speech recognition is unavailable. Use the keyboard."),
        Modifier.padding(horizontal = 16.dp), style = LobsterTypography.Caption)
    TaskComposerField(modifier = Modifier.padding(horizontal = 12.dp), text = phrase, onTextChange = { phrase = it },
        placeholder = scheduleText("例如，每天早上 8 点播报天气", "For example, every day at 08:00 report the weather"),
        canSend = enabled, onAttachment = {}, attachmentEnabled = false, onVoice = {
            voiceError = false
            try {
                voice.launch(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, L10n.languageTag))
            } catch (_: ActivityNotFoundException) { voiceError = true }
            catch (_: SecurityException) { voiceError = true }
        }, textFocusRequest = focusRequest, onSend = { submit(phrase) },
        contextHeader = { ScheduleComposerHeader(store.visible, ::back) })
    Text(if (replace != null) scheduleText("发送仅生成草稿，确认前不会创建任务或扣费", "Sending fills the form. It won't create or charge.")
        else scheduleText("明确的请求将直接创建，执行可能消耗积分。", "Clear requests create schedules directly. Runs may use credits."),
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), textAlign = TextAlign.Center,
        color = drawerPalette().secondary, style = LobsterTypography.Caption)
    if (discard && store.visible) ScheduleDiscardDialog({ discard = false }, onBack)
    suggestion?.takeIf { enabled }?.let { example ->
        LobsterConfirmationDialog(scheduleText("替换已有文字？", "Replace your text?"), cancelTitle = scheduleText("取消", "Cancel"),
            confirmTitle = scheduleText("替换", "Replace"), onCancel = { suggestion = null },
            onConfirm = { phrase = example; focusRequest++; suggestion = null })
    }
    replacement?.takeIf { enabled }?.let { parsed ->
        LobsterAlertDialog(onDismissRequest = { replacement = null }, title = { Text(scheduleText("使用这份草稿？", "Use this draft?")) },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(parsed.rule?.summary ?: (parsed.timeIssue ?: DraftTimeIssue.CHOOSE).label)
                Text(parsed.prompt)
                if (parsed.frequency == ScheduleFrequency.ONCE && draft.startDate != null) {
                    Text(scheduleText("单次执行将移除原有效期。", "A one-time run removes the existing date range."))
                }
            } },
            dismissButton = { TextButton({ replacement = null }) { Text(scheduleText("取消", "Cancel")) } },
            confirmButton = { TextButton({ replace?.invoke(parsed) }) { Text(scheduleText("使用草稿", "Use draft")) } })
    }
}
