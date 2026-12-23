package com.youdao.lobsterai

import java.time.Instant

internal data class RemoteQuestionOption(val label: String, val description: String?)

internal data class RemoteQuestionItem(
    val id: String,
    val header: String,
    val question: String,
    val options: List<RemoteQuestionOption>,
    val multiSelect: Boolean,
    val isOther: Boolean,
    val allowSkip: Boolean,
) {
    fun answerValues(selected: Set<String>, otherText: String?): List<String> {
        val other = otherText?.trim()?.takeIf { isOther && it.isNotEmpty() }
        if (!multiSelect && other != null) return listOf(other)
        val choices = options.map { it.label }.filter { it in selected }
        if (!multiSelect) return choices.take(1)
        return if (other != null && other !in choices) choices + other else choices
    }

    fun accepts(values: List<String>): Boolean {
        if ((!allowSkip && values.isEmpty()) || (!multiSelect && values.size > 1) ||
            values.distinct().size != values.size || values.any { it.isBlank() || it.toByteArray().size > 4000 }) return false
        val labels = options.map { it.label }.toSet()
        return values.count { it !in labels } <= (if (isOther) 1 else 0)
    }
}

internal data class RemoteQuestionResolution(
    val phase: String,
    val source: String?,
    val answeredAt: String?,
    val answers: Map<String, List<String>>?,
)

internal data class RemoteQuestion(
    val id: String,
    val runId: String,
    val version: String,
    val operationDigest: String,
    val title: String,
    val status: String,
    val expiresAt: String,
    val remoteAllowed: Boolean,
    val requiresLocalAction: Boolean,
    val allowCancel: Boolean,
    val items: List<RemoteQuestionItem>,
    val resolution: RemoteQuestionResolution,
) {
    val pendingForDisplay: Boolean get() = status == "pending" && resolution.phase != "finished"

    val validForRemoteResponse: Boolean get() {
        if (items.size !in 1..4 || items.map { it.id }.toSet().size != items.size ||
            version.toBigIntegerOrNull() == null ||
            !operationDigest.matches(Regex("^[0-9a-f]{64}$")) ||
            runCatching { Instant.parse(expiresAt) }.isFailure) return false
        return items.all { item ->
            val labels = item.options.map { it.label }
            item.id.isNotBlank() && labels.toSet().size == labels.size &&
                labels.all { it.isNotBlank() } &&
                (item.options.isNotEmpty() || item.isOther || item.allowSkip)
        }
    }

    fun accepts(action: String, answers: Map<String, List<String>>): Boolean {
        if (!validForRemoteResponse) return false
        if (action == "cancel") return allowCancel && answers.isEmpty()
        if (action != "answer" || answers.keys != items.map { it.id }.toSet()) return false
        return items.all { item -> item.accepts(answers.getValue(item.id)) }
    }
}

internal data class RemoteQuestionPage(
    val items: List<RemoteQuestion>,
    val nextCursor: String?,
    val readSeq: String,
)

internal object RemoteQuestionPolicy {
    fun canRespond(
        question: RemoteQuestion,
        serverCapabilities: Set<String>,
        projectionVersion: Int,
        desktop: RemoteDesktop,
        currentRunId: String?,
        currentRunStatus: String?,
        hasPendingLocalCommand: Boolean,
        now: Instant = Instant.now(),
    ): Boolean =
        projectionVersion >= 5 && "question_response_v1" in serverCapabilities &&
            "question_response_v1" in desktop.capabilities && desktop.isOnline && desktop.remoteEnabled &&
            desktop.hasControlAccess && question.status == "pending" && question.resolution.phase == "idle" &&
            question.validForRemoteResponse && question.remoteAllowed && !question.requiresLocalAction &&
            question.runId == currentRunId && currentRunStatus !in setOf(
                "succeeded", "failed", "cancelled", "interrupted") && !hasPendingLocalCommand &&
            runCatching { Instant.parse(question.expiresAt).isAfter(now) }.getOrDefault(false)

    fun merge(current: List<RemoteQuestion>, incoming: List<RemoteQuestion>): List<RemoteQuestion> {
        val values = current.associateBy { it.id }.toMutableMap()
        incoming.forEach { candidate ->
            val existing = values[candidate.id]
            if (existing == null) values[candidate.id] = candidate
            else {
                val immutableMatches = existing.runId == candidate.runId &&
                    existing.operationDigest == candidate.operationDigest && existing.title == candidate.title &&
                    existing.expiresAt == candidate.expiresAt && existing.allowCancel == candidate.allowCancel &&
                    existing.items == candidate.items
                val terminalMatches = existing.status == "pending" ||
                    existing.status == candidate.status &&
                    existing.resolution.answeredAt == candidate.resolution.answeredAt &&
                    existing.resolution.answers == candidate.resolution.answers
                if (immutableMatches && terminalMatches &&
                    candidate.version.toBigIntegerOrNull()?.let { next ->
                        existing.version.toBigIntegerOrNull()?.let { next > it }
                    } == true && (existing.status == "pending" || candidate.status != "pending")) {
                    values[candidate.id] = candidate
                }
            }
        }
        return values.values.sortedBy { it.id }
    }

    fun expiredForStop(question: RemoteQuestion, runId: String?, now: Instant): Boolean =
        question.pendingForDisplay && question.runId == runId && question.resolution.phase == "idle" &&
            runCatching { !Instant.parse(question.expiresAt).isAfter(now) }.getOrDefault(false)

    fun statusLabel(
        question: RemoteQuestion, submitting: Boolean, now: Instant,
        capabilities: RemoteControlCapabilities?, desktop: RemoteDesktop?,
        decisionsReady: Boolean, networkAvailable: Boolean, canStop: Boolean = false,
    ): String {
        val deadline = runCatching { Instant.parse(question.expiresAt) }.getOrNull()
        return when {
            submitting || question.resolution.phase in setOf("submitting", "unknown") -> "正在核对回答，请勿重复提交"
            deadline == null -> "暂不支持手机回答，请在电脑处理"
            !deadline.isAfter(now) && canStop -> "已超时，可在电脑回答或停止本轮"
            !deadline.isAfter(now) -> "已超时，请在电脑回答"
            question.requiresLocalAction || !question.remoteAllowed -> "仅限在电脑上回答"
            !networkAvailable -> "手机已离线，请检查网络"
            desktop != null && !desktop.isOnline -> "电脑已离线，请检查连接"
            !decisionsReady || capabilities == null || desktop == null -> "正在同步问题…"
            else -> "暂不支持手机回答，请在电脑处理"
        }
    }
}
