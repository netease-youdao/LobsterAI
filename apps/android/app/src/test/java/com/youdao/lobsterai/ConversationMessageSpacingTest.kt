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
    fun cloudRowSpacingSeparatesResponsesFromDifferentRuns() {
        val entries = listOf(
            row("messages", "m1", role = "assistant", runId = "r1"),
            row("messages", "m2", role = "assistant", runId = "r2"),
        )

        assertEquals(10.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 0))
        assertEquals(10.dp to 22.dp, ConversationMessageSpacing.cloudRowSpacing(entries, 1))
    }
}
