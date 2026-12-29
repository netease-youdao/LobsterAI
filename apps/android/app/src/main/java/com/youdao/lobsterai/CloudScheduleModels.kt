package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject
import java.time.DayOfWeek
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import java.util.UUID

private val scheduleLocale get() = Locale.forLanguageTag(L10n.languageTag)
private val unknownScheduleState get() = scheduleText("状态待更新", "Status pending")
private val scheduleIdPattern = Regex("[A-Za-z0-9_-]{1,64}")
private fun String?.validScheduleId() = this != null && matches(scheduleIdPattern)
private fun JSONObject.number(key: String) = opt(key) as? Int
private fun JSONArray.strings() = List(length()) { get(it) as String }

internal data class CloudSchedulePolicy(
    val version: Int? = null,
    val serverNow: String? = null,
    val reason: String? = null,
    val canActivate: Boolean = false,
    val dispatchEnabled: Boolean? = null,
    val supportsDateRange: Boolean = false,
    val supportsResultFeed: Boolean = false,
    val supportsAgentTools: Boolean = false,
    val supportsDialogInterpretation: Boolean = false,
    val maxSchedules: Int? = null,
    val maxTitleCodePoints: Int? = null,
    val maxPromptBytes: Int? = null,
    val frequencies: List<String>? = null,
    val failureNoticeThreshold: Int? = null,
) {
    val allowsActivation get() = version == 1 && canActivate

    companion object {
        fun fromJson(json: JSONObject) = with(json) {
            CloudSchedulePolicy(
                version = number("version"), serverNow = field("serverNow"), reason = field("reason"),
                canActivate = opt("canActivate") == true, dispatchEnabled = opt("dispatchEnabled") as? Boolean,
                supportsDateRange = opt("supportsDateRange") == true, supportsResultFeed = opt("supportsResultFeed") == true,
                supportsAgentTools = opt("supportsAgentTools") == true,
                supportsDialogInterpretation = opt("supportsDialogInterpretation") == true,
                maxSchedules = number("maxSchedules"), maxTitleCodePoints = number("maxTitleCodePoints"),
                maxPromptBytes = number("maxPromptBytes"), frequencies = optJSONArray("frequencies")?.strings(),
                failureNoticeThreshold = optJSONObject("recoveryPolicy")?.number("failureNoticeThreshold"),
            )
        }
    }
}

internal enum class ScheduleFrequency(val rawValue: String) {
    DAILY("daily"), WEEKLY("weekly"), MONTHLY("monthly"), ONCE("once"), UNKNOWN("unknown");

    val label get() = when (this) {
        DAILY -> scheduleText("每天", "Daily")
        WEEKLY -> scheduleText("每周", "Weekly")
        MONTHLY -> scheduleText("每月", "Monthly")
        ONCE -> scheduleText("仅一次", "Once")
        UNKNOWN -> unknownScheduleState
    }

    companion object {
        fun from(raw: String?) = entries.firstOrNull { it.rawValue == raw } ?: UNKNOWN
    }
}

internal data class ScheduleRule(
    val frequency: ScheduleFrequency,
    val localTime: String,
    val timeZone: String,
    val weekdays: List<Int>? = null,
    val dayOfMonth: Int? = null,
    val date: String? = null,
    val startDate: String? = null,
    val endDate: String? = null,
) {
    val summary: String get() {
        val repeat = when (frequency) {
            ScheduleFrequency.WEEKLY -> when (weekdays) {
                listOf(1, 2, 3, 4, 5) -> scheduleText("周一至周五", "Mon–Fri")
                listOf(6, 7) -> scheduleText("周末", "Weekends")
                else -> weekdays.orEmpty().joinToString(" ") { weekday(it) }
            }
            ScheduleFrequency.MONTHLY -> dayOfMonth?.let { scheduleText("每月 $it 日", "Day $it of each month") } ?: unknownScheduleState
            ScheduleFrequency.ONCE -> date ?: unknownScheduleState
            else -> frequency.label
        }
        return "$repeat $localTime"
    }

    fun toJson() = cloudObject(
        "frequency" to frequency.rawValue, "localTime" to localTime, "timeZone" to timeZone,
        "weekdays" to weekdays?.takeIf { frequency == ScheduleFrequency.WEEKLY }?.let { JSONArray(it) },
        "dayOfMonth" to dayOfMonth?.takeIf { frequency == ScheduleFrequency.MONTHLY },
        "date" to date?.takeIf { frequency == ScheduleFrequency.ONCE },
        "startDate" to startDate?.takeUnless { frequency == ScheduleFrequency.ONCE },
        "endDate" to endDate?.takeUnless { frequency == ScheduleFrequency.ONCE },
    )

    companion object {
        fun weekday(isoDay: Int, long: Boolean = false): String =
            if (isoDay !in 1..7) "" else DayOfWeek.of(isoDay).getDisplayName(
                if (long) TextStyle.FULL else TextStyle.SHORT, scheduleLocale,
            )

        fun fromJson(json: JSONObject) = with(json) {
            ScheduleRule(
                ScheduleFrequency.from(field("frequency")), get("localTime") as String, get("timeZone") as String,
                optJSONArray("weekdays")?.let { a -> List(a.length()) { a.get(it) as Int } },
                number("dayOfMonth"), field("date"), field("startDate"), field("endDate"),
            )
        }
    }
}

internal enum class ScheduleStatus(val rawValue: String) {
    ACTIVE("active"), PAUSED("paused"), BLOCKED("blocked"), FINISHED("finished"), DELETED("deleted"), UNKNOWN("unknown");

    val label get() = when (this) {
        ACTIVE -> scheduleText("已启用", "Enabled")
        PAUSED -> scheduleText("已暂停", "Paused")
        BLOCKED -> scheduleText("需处理", "Needs attention")
        FINISHED -> scheduleText("已结束", "Finished")
        DELETED -> scheduleText("已删除", "Deleted")
        UNKNOWN -> unknownScheduleState
    }

    companion object {
        fun from(raw: String?) = entries.firstOrNull { it.rawValue == raw } ?: UNKNOWN
    }
}

internal data class CloudSchedule(
    val id: String,
    val title: String,
    val version: String,
    val status: ScheduleStatus,
    val rule: ScheduleRule,
    val reason: String? = null,
    val updatedAt: String? = null,
    val promptPreview: String? = null,
    val nextFireAt: String? = null,
    val lastOccurrence: ScheduleOccurrence? = null,
    val inFlight: ScheduleOccurrence? = null,
    val needsReview: Boolean = false,
    val needsReauthorization: Boolean = false,
    val consecutiveFailures: Int? = null,
    val serverNow: String? = null,
    val prompt: String? = null,
    val catalogVersion: String? = null,
    val reauthorizationToken: String? = null,
    val model: JSONObject? = null,
) {
    val requiresAttention get() = needsReview || needsReauthorization || status == ScheduleStatus.BLOCKED
    val canRun get() = (status == ScheduleStatus.ACTIVE || status == ScheduleStatus.PAUSED) && !requiresAttention &&
        inFlight == null && lastOccurrence?.unknownState != true && rule.frequency != ScheduleFrequency.UNKNOWN

    fun merging(fresh: CloudSchedule): CloudSchedule {
        if (id != fresh.id || version.toULong() > fresh.version.toULong()) return this
        fun merge(item: ScheduleOccurrence?): ScheduleOccurrence? {
            if (item == null) return null
            val old = lastOccurrence?.takeIf { it.id == item.id } ?: inFlight?.takeIf { it.id == item.id }
            return old?.merging(item) ?: item
        }
        return fresh.copy(lastOccurrence = merge(fresh.lastOccurrence), inFlight = merge(fresh.inFlight))
    }

    fun toggled(receipt: ScheduleReceipt, operation: ScheduleOperation): CloudSchedule {
        val next = when (operation) {
            ScheduleOperation.PAUSE -> ScheduleStatus.PAUSED
            ScheduleOperation.RESUME -> ScheduleStatus.ACTIVE
            else -> return this
        }
        if (id != receipt.scheduleId || receipt.status != next.rawValue || receipt.deleted ||
            receipt.version == null || (receipt.version.toULongOrNull() ?: 0uL) <= version.toULong()) return this
        return copy(version = receipt.version, status = next, nextFireAt = receipt.nextFireAt.takeIf { next == ScheduleStatus.ACTIVE },
            needsReview = next == ScheduleStatus.PAUSED && needsReview,
            needsReauthorization = next == ScheduleStatus.PAUSED && needsReauthorization)
    }

    companion object {
        val ordered = compareByDescending<CloudSchedule> { it.requiresAttention }
            .thenByDescending { it.status == ScheduleStatus.ACTIVE }
            .thenBy { if (it.status == ScheduleStatus.ACTIVE) ScheduleClock.parse(it.nextFireAt) ?: Instant.MAX else null }
            .thenByDescending { ScheduleClock.parse(it.updatedAt) }
            .thenBy { it.id }

        fun fromJson(json: JSONObject): CloudSchedule = with(json) {
            val id = cloudId(get("id") as String)
            fun occurrence(key: String) = optJSONObject(key)?.let { ScheduleOccurrence.fromJson(it) }
                ?.also { require(it.scheduleId == id) }
            CloudSchedule(
                id = id, title = get("title") as String, version = (get("version") as String).also { it.toULong() },
                status = ScheduleStatus.from(field("status")), rule = ScheduleRule.fromJson(getJSONObject("rule")),
                reason = field("reason"), updatedAt = field("updatedAt"), promptPreview = field("promptPreview"),
                nextFireAt = field("nextFireAt"), lastOccurrence = occurrence("lastOccurrence"), inFlight = occurrence("inFlight"),
                needsReview = optBoolean("needsReview"), needsReauthorization = optBoolean("needsReauthorization"),
                consecutiveFailures = number("consecutiveFailures"), serverNow = field("serverNow"), prompt = field("prompt"),
                catalogVersion = field("catalogVersion"), reauthorizationToken = field("reauthorizationToken"), model = optJSONObject("model"),
            )
        }
    }
}

internal data class ScheduleOccurrence(
    val id: String,
    val scheduleId: String,
    val timeZone: String,
    val kind: String,
    val createdAt: String,
    val outcome: String,
    val scheduleVersion: String? = null,
    val scheduledAt: String? = null,
    val missedThrough: String? = null,
    val endedAt: String? = null,
    val reason: String? = null,
    val taskId: String? = null,
    val runId: String? = null,
    val runStatus: String? = null,
    val runVersion: String? = null,
    val runPhase: String? = null,
    val runReason: String? = null,
    val needsReview: Boolean = false,
    val resultUnavailable: Boolean = false,
    val task: JSONObject? = null,
    val recovery: Recovery? = null,
    val scheduleTitle: String? = null,
    val resultPreview: String? = null,
    val resultTruncated: Boolean = false,
    val artifactAvailable: Boolean = false,
    val previewPending: Boolean = false,
) {
    data class Recovery(val retryCount: Int?, val retryLimit: Int?, val retryAt: String?, val queueExpiresAt: String?, val resumeBefore: String?)

    private enum class RunState(val wire: String, val finished: Boolean = false) {
        QUEUED("queued"), PREPARING("preparing"), RUNNING("running"), WAITING("waiting_user"),
        PERSISTING("persisting"), CANCELLING("cancelling"), RECONCILING("reconciling"),
        SUCCEEDED("succeeded", true), FAILED("failed", true), CANCELLED("cancelled", true),
    }
    private val state = RunState.entries.firstOrNull { it.wire == runStatus }
    private val skipped get() = outcome == "skipped"
    private val rejected get() = outcome == "rejected"
    val accepted get() = outcome == "accepted"
    val waitingForAnswer get() = state == RunState.WAITING
    val canOpen get() = accepted && !resultUnavailable && taskId.validScheduleId() && runId.validScheduleId()
    val terminal get() = skipped || rejected || state?.finished == true
    val unknownState get() = !resultUnavailable && !terminal && (!accepted || state == null)
    val visibleText get() = resultPreview?.takeIf { canOpen && state == RunState.SUCCEEDED && it.isNotBlank() }

    fun unavailable() = copy(
        resultUnavailable = true, taskId = null, runId = null, task = null, runStatus = null, runReason = null, recovery = null,
        resultPreview = null, resultTruncated = false, artifactAvailable = false, previewPending = false,
    )

    fun merging(fresh: ScheduleOccurrence): ScheduleOccurrence = when {
        id != fresh.id || scheduleId != fresh.scheduleId || resultUnavailable -> this
        fresh.resultUnavailable -> fresh
        runId != fresh.runId || terminal && !fresh.terminal -> this
        (runVersion?.toULongOrNull() ?: 0uL) > (fresh.runVersion?.toULongOrNull() ?: 0uL) -> this
        else -> fresh
    }

    fun statusText(now: Instant?): String {
        if (resultUnavailable) return scheduleText("结果已删除", "Result deleted")
        if (skipped || rejected) {
            return reasonMessage(reason) ?: if (skipped) scheduleText("已跳过", "Skipped")
                else scheduleText("本次未受理", "Not accepted")
        }
        if (!accepted) return unknownScheduleState
        return when (state) {
            RunState.QUEUED -> scheduleText("排队中", "Queued")
            RunState.PREPARING -> scheduleText("启动中", "Starting")
            RunState.RUNNING -> scheduleText("运行中", "Running")
            RunState.WAITING -> scheduleText("等待回答", "Awaiting response")
            RunState.PERSISTING -> scheduleText("保存中", "Saving")
            RunState.CANCELLING -> scheduleText("正在停止", "Stopping")
            RunState.RECONCILING -> {
                if (runPhase != "retry_wait") return scheduleText("正在核对执行结果", "Checking execution results")
                val retry = ScheduleClock.parse(recovery?.retryAt)
                val count = recovery?.retryCount
                if (retry == null || now == null || now >= retry || count == null) return scheduleText("等待云端恢复", "Waiting for recovery")
                val stamp = ScheduleClock.display(recovery.retryAt, timeZone)
                scheduleText("等待第 $count 次重试 · 最早 $stamp", "Retry $count · No earlier than $stamp")
            }
            RunState.FAILED -> if (needsReview) review else reasonMessage(runReason, canOpen) ?: scheduleText("执行失败", "Failed")
            RunState.CANCELLED -> scheduleText("已停止", "Stopped")
            RunState.SUCCEEDED -> when {
                previewPending -> scheduleText("摘要整理中", "Preparing preview")
                artifactAvailable -> scheduleText("已生成文件", "Files available")
                scheduleTitle == null -> scheduleText("已完成", "Completed")
                else -> scheduleText("已完成，暂无文字结果", "Completed without a text result")
            }
            null -> unknownScheduleState
        }
    }

    val openLabel get() = when {
        waitingForAnswer -> scheduleText("去回答", "Respond")
        !terminal -> scheduleText("查看进度", "View progress")
        artifactAvailable && visibleText == null -> scheduleText("查看产物", "View files")
        else -> scheduleText("打开会话", "Open conversation")
    }

    companion object {
        fun fromJson(json: JSONObject) = with(json) {
            ScheduleOccurrence(
                id = cloudId(get("id") as String), scheduleId = cloudId(get("scheduleId") as String),
                timeZone = getString("timeZone"), kind = getString("kind"), createdAt = getString("createdAt"),
                outcome = getString("outcome"), scheduleVersion = field("scheduleVersion"), scheduledAt = field("scheduledAt"),
                missedThrough = field("missedThrough"), endedAt = field("endedAt"), reason = field("reason"),
                taskId = field("taskId"), runId = field("runId"), runStatus = field("runStatus"),
                runVersion = field("runVersion"), runPhase = field("runPhase"), runReason = field("runReason"),
                needsReview = optBoolean("needsReview"), resultUnavailable = optBoolean("resultUnavailable"),
                task = optJSONObject("task"), recovery = optJSONObject("recovery")?.run {
                    Recovery(number("retryCount"), number("retryLimit"), field("retryAt"), field("queueExpiresAt"), field("resumeBefore"))
                },
                scheduleTitle = field("scheduleTitle"), resultPreview = field("resultPreview"),
                resultTruncated = optBoolean("resultTruncated"), artifactAvailable = optBoolean("artifactAvailable"),
                previewPending = optBoolean("previewPending"),
            )
        }

        private val review get() = scheduleText("需检查上次结果", "Review the previous result")
        fun reasonMessage(reason: String?, canOpen: Boolean = false): String? = when (reason) {
            "MISSED" -> scheduleText("已错过", "Missed")
            "OVERLAP" -> scheduleText("上一次还在运行，本次已跳过", "Skipped while the previous run was in progress")
            "QUEUE_TIMEOUT" -> scheduleText("排队超时", "Queue timeout")
            "UPSTREAM_TIMEOUT" -> if (canOpen) scheduleText("模型响应超时，可打开会话查看进度。",
                "The model timed out. Open the conversation to check progress.")
            else scheduleText("模型响应超时", "The model timed out.")
            "RUN_BUDGET_EXCEEDED" -> scheduleText("已达到执行时长上限", "Run time limit reached")
            "RECOVERY_DISABLED", "RECOVERY_DEADLINE_EXCEEDED", "RECOVERY_EXHAUSTED", "RECOVERY_WINDOW_EXPIRED", "RECOVERY_LIMIT_EXCEEDED" ->
                scheduleText("未能恢复本次执行", "Run could not be recovered")
            "QUEUE_FULL", "RESOURCE_BUDGET_EXCEEDED" -> scheduleText("当前云端资源繁忙，本次未受理。", "Cloud is busy. Run not accepted.")
            "RESULT_REVIEW_REQUIRED", "EXTERNAL_RESULT_UNCONFIRMED", "TOOL_OUTCOME_UNKNOWN" -> review
            "MODEL_UNAVAILABLE" -> scheduleText("任务的模型或工具配置不可用", "Model or tool configuration unavailable")
            "CATALOG_CHANGED", "MODEL_CHANGED", "MODEL_NOT_FOUND" -> scheduleText("请选择可用模型", "Choose an available model")
            "OWNER_UNAVAILABLE", "AUTHORIZATION_REQUIRED", "AUTHORIZATION_CHANGED", "REAUTHORIZATION_REQUIRED", "IDENTITY_CHANGED",
            "CLOUD_UNAUTHORIZED", "AUTHORIZATION_REVOKED", "SCOPE_CHANGED" -> scheduleText("需重新授权", "Reauthorization required")
            "INSUFFICIENT_CREDITS", "FREE_QUOTA_EXCEEDED", "MONTHLY_QUOTA_EXCEEDED", "BILLING_CONTEXT_DENIED",
            "ENTERPRISE_MEMBER_QUOTA_EXCEEDED", "ENTERPRISE_POOL_EXCEEDED", "ENTERPRISE_CREDITS_EXPIRED",
            "UPSTREAM_BALANCE_INSUFFICIENT", "CREDITS_INSUFFICIENT" ->
                scheduleText("可用积分不足，请检查当前空间的额度。", "Insufficient credits. Check your workspace quota.")
            else -> null
        }
    }
}

internal class ScheduleClock private constructor(private val reference: Instant) {
    private val start = System.nanoTime()
    val now: Instant get() = reference.plusNanos(System.nanoTime() - start)

    companion object {
        fun parse(timestamp: String?): Instant? = timestamp?.let { runCatching { Instant.parse(it) }.getOrNull() }
        fun from(timestamp: String?) = parse(timestamp)?.let(::ScheduleClock)
        fun utc(date: Instant): String = Instant.ofEpochMilli(date.toEpochMilli()).toString()

        fun display(timestamp: String?, zone: String, seconds: Boolean = false): String {
            val date = parse(timestamp) ?: return unknownScheduleState
            val tz = runCatching { ZoneId.of(zone) }.getOrDefault(ZoneOffset.UTC)
            val local = ZoneId.systemDefault()
            val pattern = scheduleText("yyyy年M月d日 E HH:mm", "MMM d, yyyy E HH:mm") + if (seconds) ":ss" else ""
            val formatter = DateTimeFormatter.ofPattern(pattern, scheduleLocale)
            val primary = date.atZone(tz).format(formatter)
            if (tz == local) return primary
            return "$primary ${tz.id}\n" + scheduleText("本地时间 ", "Local time ") + date.atZone(local).format(formatter)
        }

        fun nextDay(timestamp: String?, zone: String, now: Instant): String {
            val date = parse(timestamp) ?: return unknownScheduleState
            val local = ZoneId.systemDefault()
            if (zone != local.id) return display(timestamp, zone)
            val here = now.atZone(local).toLocalDate()
            return when (val day = date.atZone(local).toLocalDate()) {
                here -> scheduleText("今天", "Today")
                here.plusDays(1) -> scheduleText("明天", "Tomorrow")
                else -> day.format(DateTimeFormatter.ofPattern(
                    if (here.year == day.year) scheduleText("M月d日", "MMM d") else scheduleText("yyyy年M月d日", "MMM d, yyyy"),
                    scheduleLocale,
                ))
            }
        }
    }
}

internal data class ScheduleResultText(val text: String, val nextCursor: String?)
internal data class SchedulePreview(val serverNow: String, val fireTimes: List<String>, val warnings: List<String>) {
    fun isValid(rule: ScheduleRule): Boolean {
        var previous = ScheduleClock.parse(serverNow) ?: return false
        if (fireTimes.size !in 1..(if (rule.frequency == ScheduleFrequency.ONCE) 1 else 3)) return false
        for (stamp in fireTimes) {
            val next = ScheduleClock.parse(stamp) ?: return false
            if (next <= previous) return false
            previous = next
        }
        return true
    }

    companion object {
        fun fromJson(json: JSONObject) = SchedulePreview(
            json.getString("serverNow"), json.getJSONArray("fireTimes").strings(), json.getJSONArray("warnings").strings(),
        )
    }
}

internal enum class ScheduleOperation(val rawValue: String) {
    CREATE("create"), UPDATE("update"), PAUSE("pause"), RESUME("resume"), DELETE("delete"), RUN_NOW("run_now");

    val isToggle get() = this == PAUSE || this == RESUME
    val path get() = if (this == RUN_NOW) "run-now" else rawValue
    val label get() = when (this) {
        CREATE -> scheduleText("创建并启用", "Create and enable")
        UPDATE -> scheduleText("编辑任务", "Edit task")
        PAUSE -> scheduleText("暂停", "Pause")
        RESUME -> scheduleText("恢复", "Resume")
        DELETE -> scheduleText("删除", "Delete")
        RUN_NOW -> scheduleText("立即运行", "Run now")
    }
}

internal data class ScheduleIntent(
    val id: String,
    val operation: ScheduleOperation,
    val scheduleId: String?,
    val command: JSONObject? = null,
) {
    init {
        require(UUID.fromString(id).toString() == id)
        require((operation == ScheduleOperation.CREATE) == (scheduleId == null))
        require(scheduleId == null || scheduleId.validScheduleId())
    }

    val path get() = if (scheduleId == null) "schedules" else "schedules/$scheduleId/${operation.path}"
    val check get() = cloudObject("operation" to operation.rawValue, "scheduleId" to scheduleId)
    val redacted get() = copy(command = null)

    companion object {
        fun create(operation: ScheduleOperation, target: CloudSchedule?, command: JSONObject): ScheduleIntent {
            val id = cloudUuid()
            val body = JSONObject(command.toString()).apply {
                if (target == null) put("requestId", id)
                else put("commandId", id).put("expectedVersion", target.version)
            }
            return ScheduleIntent(id, operation, target?.id, body)
        }

        fun fromJson(json: JSONObject) = ScheduleIntent(
            json.getString("id"), ScheduleOperation.entries.first { it.rawValue == json.getString("operation") },
            json.field("scheduleId"),
        )
    }
}

internal data class ScheduleReceipt(
    val scheduleId: String,
    val requestId: String? = null,
    val commandId: String? = null,
    val status: String? = null,
    val version: String? = null,
    val nextFireAt: String? = null,
    val resourceState: String? = null,
    val occurrenceId: String? = null,
    val taskId: String? = null,
    val runId: String? = null,
) {
    val deleted get() = resourceState == ScheduleStatus.DELETED.rawValue

    fun matches(intent: ScheduleIntent): Boolean {
        if (!scheduleId.validScheduleId() || intent.scheduleId != null && scheduleId != intent.scheduleId) return false
        if (intent.operation == ScheduleOperation.CREATE) {
            if (requestId != intent.id || commandId != null) return false
        } else if (commandId != intent.id || requestId != null) return false
        if (deleted) return true
        if (intent.operation == ScheduleOperation.DELETE || version?.toULongOrNull() == null || status == null) return false
        return intent.operation != ScheduleOperation.RUN_NOW || occurrenceId.validScheduleId()
    }

    companion object {
        fun fromJson(json: JSONObject) = with(json) {
            ScheduleReceipt(
                scheduleId = get("scheduleId") as String, requestId = field("requestId"), commandId = field("commandId"),
                status = field("status"), version = opt("version") as? String, nextFireAt = field("nextFireAt"),
                resourceState = field("resourceState"), occurrenceId = field("occurrenceId"), taskId = field("taskId"), runId = field("runId"),
            )
        }
    }
}
