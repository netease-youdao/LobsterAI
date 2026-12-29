package com.youdao.lobsterai

import androidx.compose.ui.unit.dp
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationMessageSpacingTest {
    private fun row(section: String, key: String, role: String? = null, runId: String? = null): CloudTimelineRow {
        val item = JSONObject().apply {
            if (role != null) put("role", role)
        }
        return CloudTimelineRow(section = section, key = key, item = item, runId = runId)
    }

    @Test
    fun roleSpacingMatchesIosConversationMessageSpacing() {
        assertEquals(18.dp, ConversationMessageSpacing.top("user"))
        assertEquals(14.dp, ConversationMessageSpacing.bottom("user"))
        assertEquals(10.dp, ConversationMessageSpacing.top("assistant"))
        assertEquals(22.dp, ConversationMessageSpacing.bottom("assistant"))
        assertEquals(10.dp, ConversationMessageSpacing.top(null))
        assertEquals(10.dp, ConversationMessageSpacing.bottom(null))
    }

    @Test
    fun cloudRowSpacingSeparatesTurnsAndKeepsProcessTightlyGroupedWithAnswer() {
        val entries = listOf(
            row("messages", "m1", role = "user", runId = "r1"),
            row("process", "p1", runId = "r1"),
            row("messages", "m2", role = "assistant", runId = "r1"),
            row("messages", "m3", role = "user", runId = "r2"),
            row("activity", "a2", runId = "r2"),
            row("messages", "m4", role = "assistant", runId = "r2"),
            row("questions", "q2", runId = "r2"),
        )

        assertEquals(18.dp to 14.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 0))
        assertEquals(10.dp to 0.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 1))
        assertEquals(2.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 2))
        assertEquals(18.dp to 14.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 3))
        assertEquals(10.dp to 0.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 4))
        assertEquals(8.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 5))
        assertEquals(10.dp to 10.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 6))
    }

    @Test
    fun answeredQuestionShowsQuoteOrFirstLineWithoutChangingThePrompt() {
        val question = JSONObject().put("status", "answered")
        val prompt = "是否使用 Seedream 5.5 生成一张 2K PNG 图片？\n本次最多使用 23 积分。\n\n图片描述\nHeadphones"
        for (lineBreak in listOf("\n", "\r\n")) {
            val original = prompt.replace("\n", lineBreak)
            question.put("prompt", original)
            assertEquals("生成图片 · Seedream 5.5 · 最多 23 积分", question.cloudAnsweredSummary { it })
            assertEquals(original, question.getString("prompt"))
        }
        question.put("prompt", "**Which size?**\nDetails")
        assertEquals("Which size?", question.cloudAnsweredSummary { it })
        for (status in listOf("pending", "cancelled", "expired")) {
            assertEquals(null, question.put("status", status).cloudAnsweredSummary { it })
        }
    }

    @Test
    fun compactSpacingOnlyAppliesToAdjacentToolsAndAnsweredQuestionsInOneRun() {
        val tool = row("tools", "t", runId = "r")
        val activity = row("activity", "a", runId = "r").copy(steps = listOf(tool))
        val question = row("questions", "q", runId = "r")
        fun spacing(first: CloudTimelineRow, last: CloudTimelineRow, active: String? = null) =
            listOf(first, last).let { rows -> rows.indices.map { ConversationMessageSpacing.cloudRowSpacing(rows, it, active) } }
        val normal = listOf(10.dp to 22.dp, 10.dp to 10.dp)
        for (status in listOf("pending", "expired", "cancelled")) {
            question.item.put("status", status)
            assertEquals(normal, spacing(activity, question, "r"))
        }
        question.item.put("status", "answered")
        assertEquals(listOf(10.dp to 4.dp, 0.dp to 0.dp), spacing(activity, question, "r"))
        assertEquals(listOf(10.dp to 4.dp, 0.dp to 10.dp), spacing(activity, question))
        assertEquals(normal, spacing(activity, question.copy(runId = "other")))
        assertEquals(normal, spacing(row("messages", "m", "assistant", "r"), question))
        assertEquals(normal, spacing(activity.copy(steps = listOf(tool.copy(section = "thinking"))), question))
    }

    @Test
    fun cloudRowSpacingSeparatesResponsesFromDifferentRuns() {
        val entries = listOf(
            row("messages", "m1", role = "assistant", runId = "r1"),
            row("messages", "m2", role = "assistant", runId = "r2"),
        )

        assertEquals(10.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 0))
        assertEquals(10.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 1))
    }
}
