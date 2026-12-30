package com.youdao.lobsterai

import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Row-level vertical insets for conversation transcripts, aligned with iOS
 * `ConversationMessageSpacing` and `remoteConversationRow`.
 */
internal object ConversationMessageSpacing {
    val UserTop: Dp = 18.dp
    val UserBottom: Dp = 14.dp
    val AssistantTop: Dp = 10.dp
    val AssistantBottom: Dp = 22.dp
    val DefaultTop: Dp = 10.dp
    val DefaultBottom: Dp = 10.dp
    val AssistantContentVertical: Dp = 6.dp
    val ModelChangeTop: Dp = 10.dp
    val ModelChangeBottom: Dp = 14.dp
    val LoadingTop: Dp = 10.dp
    val LoadingBottom: Dp = 18.dp
    val NoticeVertical: Dp = 8.dp
    val ResponseSectionGap: Dp = 2.dp
    val CloudResponseSectionGap: Dp = 8.dp

    fun top(role: String?): Dp = when (role) {
        "user" -> UserTop
        null -> DefaultTop
        else -> AssistantTop
    }

    fun bottom(role: String?): Dp = when (role) {
        "assistant" -> AssistantBottom
        null -> DefaultBottom
        else -> UserBottom
    }

    internal fun isCloudResponseSection(section: String, role: String?): Boolean = when (section) {
        "process", "activity", "artifacts" -> true
        "messages" -> role != "user"
        else -> false
    }

    private fun toolBeforeAnswer(tool: CloudTimelineRow?, question: CloudTimelineRow?): Boolean =
        tool?.section == "activity" && tool.steps.lastOrNull()?.section == "tools" &&
            question?.section == "questions" && question.item.isAnsweredCloudQuestion() &&
            tool.runId != null && tool.runId == question.runId

    internal fun cloudRowSpacing(
        entries: List<CloudTimelineRow>,
        index: Int,
        activeRunId: String? = null,
    ): Pair<Dp, Dp> {
        val current = entries[index]
        val role = if (current.section == "messages") current.item.field("role") else null
        if (current.section == "messages" && role == "user") {
            return UserTop to UserBottom
        }
        val prev = entries.getOrNull(index - 1)
        val next = entries.getOrNull(index + 1)
        if (current.section == "questions" && current.item.isAnsweredCloudQuestion()) {
            val beforeStatus = next == null && activeRunId != null && current.runId == activeRunId
            return (if (toolBeforeAnswer(prev, current)) 0.dp else DefaultTop) to
                (if (beforeStatus) 0.dp else DefaultBottom)
        }
        if (!isCloudResponseSection(current.section, role)) {
            return DefaultTop to DefaultBottom
        }
        val sameResponseAsPrev = prev != null &&
            isCloudResponseSection(prev.section, if (prev.section == "messages") prev.item.field("role") else null) &&
            (prev.runId == null || current.runId == null || prev.runId == current.runId)
        val sameResponseAsNext = next != null &&
            isCloudResponseSection(next.section, if (next.section == "messages") next.item.field("role") else null) &&
            (next.runId == null || current.runId == null || next.runId == current.runId)
        val top = when {
            !sameResponseAsPrev -> AssistantTop
            prev.section == "process" -> ResponseSectionGap
            else -> CloudResponseSectionGap
        }
        val bottom = when {
            toolBeforeAnswer(current, next) -> 4.dp
            sameResponseAsNext -> 0.dp
            else -> AssistantBottom
        }
        return top to bottom
    }
}
