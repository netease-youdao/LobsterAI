package com.youdao.lobsterai

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

internal val scheduleReviewMessage get() = scheduleText(
    "上次执行可能已经产生外部操作。请先核对结果，避免重复发送或重复操作。",
    "The last run may have made external changes. Check its result to avoid repeating an action."
)
internal val scheduleStopHint get() = scheduleText("本次仍在进行，可在会话中单独停止。", "The current run continues. Stop it in the conversation.")
internal val scheduleCopyLabel get() = scheduleText("复制为新任务", "Copy as new task")
private val changedMessage get() = scheduleText("任务状态已变化，请核对最新设置。", "The task changed. Review its latest settings.")

internal data class ScheduleEditorRoute(
    val initial: CloudSchedule? = null,
    val copy: Boolean = false,
    val chat: String? = null,
    val recovered: JSONObject? = null,
)

internal data class ScheduleConfirmation(
    val title: String, val message: String, val label: String, val destructive: Boolean = false, val confirm: () -> Unit,
)

/** A command is always tied to the version the user reviewed, even during a background refresh. */
internal class ScheduleActions(
    val store: CloudScheduleStore,
    private val navigation: ScheduleNavigation,
    private val scope: CoroutineScope,
    val open: (ScheduleOccurrence) -> Unit,
) {
    var editor by mutableStateOf<ScheduleEditorRoute?>(null)
    var confirmation by mutableStateOf<ScheduleConfirmation?>(null)
    var creating by mutableStateOf(false)
    var order by mutableStateOf(emptyList<String>())
    var fetching by mutableStateOf<String?>(null); private set
    private var revision = 0

    val full get() = store.plans.size >= (store.policy?.maxSchedules ?: 20)
    val canCreate get() = store.allowsActivation && !full && !store.locked(null) && fetching == null
    fun enabled(item: CloudSchedule) = store.canManage && fetching != item.id && !store.locked(item.id) &&
        item.status != ScheduleStatus.UNKNOWN && item.rule.frequency != ScheduleFrequency.UNKNOWN

    fun dismiss() {
        revision++
        fetching = null
        confirmation = null
        creating = false
        order = emptyList()
    }

    fun detail(id: String, focus: String? = null) {
        dismiss()
        navigation.history = LazyListState()
        scope.launch { store.showDetail(id, focus) }
    }

    fun closeDetail() {
        dismiss()
        store.closeDetail()
    }

    fun saved(id: String) {
        val new = editor?.let { it.initial == null || it.copy } == true
        editor = null
        if (new) {
            store.filter = null
            detail(id)
        } else store.requestRefresh()
    }

    fun resolved(receipt: ScheduleReceipt?) {
        if (receipt == null || receipt.deleted) return
        if (receipt.occurrenceId != null || receipt.requestId != null) detail(receipt.scheduleId, receipt.occurrenceId)
    }

    fun recover(intent: ScheduleIntent) {
        val command = intent.command ?: return
        val id = intent.scheduleId
        if (id == null) {
            if (canCreate) editor = ScheduleEditorRoute(recovered = command)
            return
        }
        fetch(id) { current ->
            val route = ScheduleEditorRoute(initial = current, recovered = command)
            when {
                current.status == ScheduleStatus.FINISHED -> store.notice = changedMessage
                current.version == command.field("expectedVersion") -> editor = route
                else -> confirmation = ScheduleConfirmation(current.title, changedMessage + "\n" +
                    scheduleText("用未提交的草稿继续编辑？", "Continue editing with the unsent draft?"),
                    scheduleText("恢复草稿", "Recover draft")) { editor = route }
            }
        }
    }

    fun edit(item: CloudSchedule) {
        val copy = item.status == ScheduleStatus.FINISHED
        if (!enabled(item) || !store.allowsActivation || copy && !canCreate) return
        fetch(item.id) { latest ->
            if ((latest.status == ScheduleStatus.FINISHED) != copy || latest.prompt == null || latest.model == null) {
                store.notice = changedMessage
                store.requestRefresh()
            } else {
                val route = ScheduleEditorRoute(latest, copy)
                if (copy && latest.needsReview) {
                    confirmation = ScheduleConfirmation(scheduleCopyLabel, scheduleReviewMessage, scheduleCopyLabel) { editor = route }
                } else editor = route
            }
        }
    }

    private fun fetch(id: String, block: suspend (CloudSchedule) -> Unit) {
        if (fetching == id || !store.canManage) return
        // A newer selection supersedes an older preview, without disabling unrelated rows.
        val token = ++revision
        fetching = id
        scope.launch {
            try {
                val latest = store.getDetail(id)
                if (token == revision && store.canManage) block(latest)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                if (token == revision) {
                    store.notice = error.scheduleMessage
                    store.requestRefresh()
                }
            } finally {
                if (token == revision) fetching = null
            }
        }
    }

    fun delete(item: CloudSchedule) {
        revision++
        fetching = null
        val hint = if (item.inFlight != null) "\n" + scheduleStopHint else ""
        confirmation = ScheduleConfirmation(item.title, scheduleDeleteMessage + hint, ScheduleOperation.DELETE.label, true) {
            submit(item, ScheduleOperation.DELETE)
        }
    }

    fun toggle(item: CloudSchedule) {
        if (item.status == ScheduleStatus.ACTIVE) submit(item, ScheduleOperation.PAUSE)
        else if (item.status in setOf(ScheduleStatus.PAUSED, ScheduleStatus.BLOCKED)) prepare(item, run = false)
    }

    fun prepare(item: CloudSchedule, run: Boolean) {
        if (!enabled(item) || !store.allowsActivation) return
        fetch(item.id) { latest ->
            val clock = ScheduleClock.from(latest.serverNow)
            if (clock == null || latest.version != item.version || latest.status != item.status ||
                run && !latest.canRun || latest.lastOccurrence?.unknownState == true) {
                store.notice = changedMessage
                store.requestRefresh()
            } else if (run) {
                confirmation = ScheduleConfirmation(latest.title, store.space + "\n" + scheduleRunMessage,
                    scheduleText("运行一次", "Run once")) {
                    submit(latest, ScheduleOperation.RUN_NOW,
                        cloudObject("validUntil" to ScheduleClock.utc(clock.now.plusSeconds(120))))
                }
            } else if (latest.needsReauthorization && latest.reauthorizationToken == null) {
                store.notice = scheduleText("请先重新授权当前企业身份。", "Reauthorize your enterprise account first.")
            } else {
                val token = revision
                val preview = store.preview(latest.rule)
                if (token != revision || !store.allowsActivation) return@fetch
                val first = preview.fireTimes.first()
                val auth = scheduleText("将以当前企业身份重新授权后续执行。", "Authorize future runs with your current enterprise account.")
                val message = buildList {
                    add(scheduleText("下次执行", "Next run") + " · " + ScheduleClock.display(first, latest.rule.timeZone))
                    add(store.space)
                    addAll(preview.warnings.mapNotNull(::scheduleWarningMessage))
                    if (latest.needsReview) add(scheduleReviewMessage)
                    if (latest.needsReauthorization) add(auth)
                }.joinToString("\n")
                val confirm = scheduleText("确认恢复", "Confirm resume")
                val body = cloudObject("confirmedNextFireAt" to first,
                    "reviewAcknowledged" to true.takeIf { latest.needsReview },
                    "reauthorizationToken" to latest.reauthorizationToken.takeIf { latest.needsReauthorization })
                val resume = { submit(latest, ScheduleOperation.RESUME, body) }
                confirmation = ScheduleConfirmation(latest.title, message,
                    if (latest.needsReview) scheduleText("已核对，恢复任务", "Reviewed, resume task") else confirm) {
                    if (latest.needsReview && latest.needsReauthorization) {
                        confirmation = ScheduleConfirmation(store.space, auth, confirm, confirm = resume)
                    } else resume()
                }
            }
        }
    }

    private fun submit(item: CloudSchedule, operation: ScheduleOperation, body: JSONObject = JSONObject()) {
        if (!enabled(item)) return
        val token = revision
        if (store.detailId == null && store.filter == null && operation.isToggle) {
            val ids = store.plans.map { it.id }
            if (order.toSet() != ids.toSet()) order = ids
        }
        scope.launch {
            try {
                val receipt = store.send(operation, item, body)
                if (token == revision && store.visible) resolved(receipt)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                if (token != revision || !store.visible) return@launch
                if (store.notice == null) store.notice = failure.scheduleMessage
                if (operation == ScheduleOperation.PAUSE && failure is CloudFailure && failure.code == 48014) {
                    fetch(item.id) { current ->
                        if (current.status == ScheduleStatus.ACTIVE) {
                            val message = if (current.inFlight != null) scheduleStopHint else changedMessage
                            confirmation = ScheduleConfirmation(current.title, message, operation.label) { toggle(current) }
                        }
                    }
                }
            }
        }
    }
}
