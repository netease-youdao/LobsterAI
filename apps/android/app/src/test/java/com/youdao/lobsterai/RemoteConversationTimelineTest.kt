package com.youdao.lobsterai

import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteConversationTimelineTest {
    @Test fun onlyEarlierLongRepliesCanFoldAndPinnedImagesRemainOrderedByTurn() {
        val image = RemoteContentBlock("artifact", null, "output.gif", artifactId = "shared",
            referenceMode = "pinned", availability = "ready")
        val replies = (1..3).map { n ->
            RemoteConversationEntry.Response(listOf(RemoteMessageItem("a$n", "$n", "1", "assistant", "x".repeat(3000),
                false, blocks = listOf(image.copy(artifactVersion = "$n")), runId = "r$n")))
        }
        assertEquals(setOf("response:a1"), RemoteConversationTimeline.earlierLongTurns(replies))
        assertEquals(listOf("1", "2", "3"), RemoteGallery.images(replies, "session", emptyList()).map { it.artifactVersion })
        val unavailable = replies.first().values.single().copy(blocks = listOf(image.copy(availability = "missing")))
        assertTrue(RemoteGallery.images(listOf(RemoteConversationEntry.Response(listOf(unavailable))),
            "session", emptyList()).isEmpty())
    }

    @Test fun quoteStylingRequiresAnExplicitTextBlock() {
        for (heading in listOf("引用原文", "Quoted text")) {
            val text = "$heading\nLine one\nLine two"
            val plain = RemoteContentBlock("text", text, null)
            assertEquals(false, plain.isDesktopQuote)
            val quote = plain.copy(blockId = "quote_example")
            assertTrue(quote.isDesktopQuote)
            assertEquals(text, quote.text)
            assertEquals(false, quote.copy(type = "attachment").isDesktopQuote)
        }
    }

    @Test fun processNoticeDisappearsFromBodyWithoutHidingIdenticalTrailingNotice() {
        val notice = RemoteContentBlock("notice", "本次生成超时，积分已退回。", null)
        val middle = message("middle", "1", "notice").copy(blocks = listOf(notice))
        val tool = message("tool", "2", "tool").copy(blocks = listOf(RemoteContentBlock("tool_input", "重试", null)))
        val answer = message("answer", "3", "assistant").copy(blocks = listOf(RemoteContentBlock("markdown", "完成", null)))
        val trailing = message("trailing", "4", "notice").copy(blocks = listOf(notice))
        val messages = listOf(middle, tool, answer, trailing)
        val process = RemoteActivityPresentation.activityBlocks(messages.flatMap { item ->
            item.blocks.map { RemoteResponseBlock(item.id, it) }
        }).toSet()
        assertEquals(listOf("answer", "trailing"),
            RemoteConversationTimeline.displayedMessages(messages, process).map { it.id })
        assertEquals(listOf(middle, tool), messages.filter { item ->
            item.blocks.any { RemoteResponseBlock(item.id, it) in process }
        })
    }

    @Test fun mixedMessageKeepsAnswerAndErrorWhileOnlyNoticeMovesIntoProcess() {
        val notice = RemoteContentBlock("notice", "过程提示", null)
        val error = RemoteContentBlock("error", "需要处理的错误", null)
        val answer = RemoteContentBlock("markdown", "回复", null)
        val mixed = message("mixed", "1", "assistant").copy(blocks = listOf(notice, error, answer))
        val tool = message("tool", "2", "tool").copy(blocks = listOf(RemoteContentBlock("tool_input", "继续", null)))
        val messages = listOf(mixed, tool)
        val process = RemoteActivityPresentation.activityBlocks(messages.flatMap { item ->
            item.blocks.map { RemoteResponseBlock(item.id, it) }
        }).toSet()
        assertEquals(listOf(mixed), RemoteConversationTimeline.displayedMessages(messages, process))
        assertEquals(listOf(error, answer), mixed.blocks.filterNot { RemoteResponseBlock(mixed.id, it) in process })
    }


    @Test fun optimisticCreateEndsWhenToolProjectionArrivesBeforeAssistantText() {
        val tool = message("tool", "2", role = "tool").copy(blocks = listOf(
            RemoteContentBlock("tool_input", "{}", null)))

        assertTrue(RemoteConversationTimeline.containsProjectedResponse(listOf(tool)))
        assertTrue(!RemoteConversationTimeline.containsProjectedResponse(
            listOf(message("user", "1", role = "user"))))
    }
    private fun message(
        id: String,
        ordinal: String,
        role: String,
        runId: String? = null,
        revision: String = "1",
    ) = RemoteMessageItem(id, ordinal, revision, role, id, false, runId = runId)
    private fun tool(id: String, runId: String, revision: String = "1") =
        RemoteToolState(id, runId, revision, id, "succeeded", id, null, null)

    @Test fun rendersToolStateInlineInsteadOfSeparateSummary() {
        val entries = RemoteConversationTimeline.entries(
            listOf(message("user", "1", "user"), message("answer", "2", "assistant", "run")),
            listOf(tool("a", "run"), tool("b", "run")))
        assertEquals(listOf("message:user", "response:answer"), entries.map { it.key })
    }

    @Test fun responseIdentitySurvivesStreamingFragmentsAndCompletion() {
        val thinking = message("thinking", "1", "assistant", "run")
        val answer = message("answer", "2", "assistant", "run")
        val initial = RemoteConversationTimeline.entries(listOf(thinking), emptyList()).single()
        val updated = RemoteConversationTimeline.entries(listOf(thinking.copy(revision = "2"), answer), emptyList()).single()
        assertTrue(initial is RemoteConversationEntry.Response)
        assertEquals(initial.key, updated.key)
    }

    @Test fun keepsNewerToolStateAndCopiesOnlyVisibleText() {
        val merged = RemoteConversationTimeline.mergeTools(listOf(tool("a", "run", "12")), listOf(tool("a", "run", "9")))
        assertEquals("12", merged.single().revision)
        val answer = message("answer", "1", "assistant").copy(blocks = listOf(
            RemoteContentBlock("markdown", "**回答**", null), RemoteContentBlock("tool", "hidden", null)))
        assertEquals("**回答**", RemoteConversationTimeline.copyText(answer))
    }

    @Test fun formatsMessageTimeLikeIos() {
        assertEquals("2026/09/08 15:59", RemoteConversationTimeline.messageTime(
            "2026-09-08T07:59:00.000Z", ZoneId.of("Asia/Shanghai")))
        assertTrue(RemoteConversationTimeline.messageTime("bad").contains("未知"))
    }

    @Test fun groupsConsecutiveAssistantMessagesFromSameRun() {
        val entries = RemoteConversationTimeline.entries(listOf(
            message("user", "1", "user"),
            message("thinking", "2", "assistant", "run"),
            message("answer", "3", "assistant", "run"),
        ), emptyList())
        assertEquals(listOf("message:user", "response:thinking"), entries.map { it.key })
    }

    @Test fun groupsAdjacentAssistantFragmentsWhenRunIdIsTemporarilyMissing() {
        val entries = RemoteConversationTimeline.entries(listOf(
            message("thinking", "1", "assistant", null),
            message("answer", "2", "assistant", "run"),
        ), emptyList())
        assertEquals(listOf("response:thinking"), entries.map { it.key })
    }

    @Test fun keepsProjectedToolRoleActivityInsideAssistantResponse() {
        val thinking = message("thinking", "1", "assistant", "run").copy(blocks = listOf(
            RemoteContentBlock("thinking", "分析中", null)))
        val input = message("tool-input", "2", "tool", "run").copy(blocks = listOf(
            RemoteContentBlock("tool_input", "{\"path\":\"/tmp/a.md\"}", null,
                "input", "call-1", "Write")))
        val output = message("tool-output", "3", "tool", "run").copy(blocks = listOf(
            RemoteContentBlock("tool_output", "ok", null, "output", "call-1", "Write")))
        val answer = message("answer", "4", "assistant", "run").copy(blocks = listOf(
            RemoteContentBlock("markdown", "完成", null)))

        val entry = RemoteConversationTimeline.entries(
            listOf(thinking, input, output, answer), emptyList()).single()

        assertTrue(entry is RemoteConversationEntry.Response)
        assertEquals(listOf("thinking", "tool-input", "tool-output", "answer"),
            (entry as RemoteConversationEntry.Response).values.map { it.id })
    }

    @Test fun stillHidesLegacyToolOnlyProjectionMessage() {
        val legacyTool = message("legacy-tool", "1", "tool", "run").copy(blocks = listOf(
            RemoteContentBlock("tool", "hidden", null)))
        val answer = message("answer", "2", "assistant", "run")

        assertEquals(listOf("response:answer"),
            RemoteConversationTimeline.entries(listOf(legacyTool, answer), emptyList()).map { it.key })
    }

    @Test fun hidesLegacyUpgradeOnlyMessage() {
        val placeholder = message("thinking", "2", "assistant", "run").copy(blocks = listOf(
            RemoteContentBlock("text", "请升级 App 查看完整内容", null)))
        val answer = message("answer", "3", "assistant", "run")
        assertEquals(listOf("response:answer"),
            RemoteConversationTimeline.entries(listOf(placeholder, answer), emptyList()).map { it.key })
    }

    @Test fun shortHistoryCountsOnlyVisibleMessages() {
        val legacyTool = message("legacy-tool", "1", "tool").copy(blocks = listOf(
            RemoteContentBlock("tool", "hidden", null)))
        val placeholder = message("placeholder", "2", "assistant").copy(blocks = listOf(
            RemoteContentBlock("text", "请升级 App 查看完整内容", null)))
        val user = message("user", "3", "user")
        val answer = message("answer", "4", "assistant")
        assertEquals(2, listOf(legacyTool, placeholder, user, answer)
            .count(RemoteConversationTimeline::isVisible))
    }

    @Test fun detectsTerminalReplyButNotThinking() {
        val thinking = message("thinking", "1", "assistant").copy(blocks = listOf(
            RemoteContentBlock("thinking", "分析中", null)))
        val answer = message("answer", "2", "assistant").copy(blocks = listOf(
            RemoteContentBlock("markdown", "完成", null)))
        assertTrue(!RemoteConversationTimeline.hasTerminalResponseContent(thinking))
        assertTrue(RemoteConversationTimeline.hasTerminalResponseContent(answer))
    }

    @Test fun groupsMultipleThinkingFragmentsAndKeepsFinalAnswer() {
        val first = message("thinking-1", "1", "assistant", null).copy(blocks = listOf(
            RemoteContentBlock("thinking", "步骤一", null)))
        val second = message("thinking-2", "2", "assistant", "run").copy(blocks = listOf(
            RemoteContentBlock("thinking", "步骤二", null)))
        val answer = message("answer", "3", "assistant", "run").copy(blocks = listOf(
            RemoteContentBlock("markdown", "完成", null)))
        val messages = listOf(first, second, answer)
        assertTrue(RemoteConversationTimeline.groupsThinkingBlocks(messages))
        assertEquals(listOf("answer"),
            RemoteConversationTimeline.displayedMessages(messages, RemoteActivityPresentation.activityBlocks(
                messages.flatMap { message -> message.blocks.map { RemoteResponseBlock(message.id, it) } }
            ).toSet()).map { it.id })
    }

    @Test fun keepsGeneratedFilesWithinTheirResponseAndDeduplicatesThem() {
        fun artifact(blockId: String, artifactId: String, name: String) =
            RemoteContentBlock("artifact", null, name, blockId, artifactId = artifactId)
        val first = message("first", "1", "assistant", "run-1").copy(blocks = listOf(
            artifact("a1", "artifact-md", "report.md")))
        val second = message("second", "2", "assistant", "run-2").copy(blocks = listOf(
            artifact("a2", "artifact-pdf", "report.pdf"),
            artifact("a3", "artifact-docx", "report.docx"),
            artifact("a2-duplicate", "artifact-pdf", "report.pdf")))

        assertEquals(listOf("report.md"),
            RemoteConversationArtifacts.blocks(listOf(first)).map { it.name })
        assertEquals(listOf("report.pdf", "report.docx"),
            RemoteConversationArtifacts.blocks(listOf(second)).map { it.name })
    }

    @Test fun doesNotPromoteUserArtifactsToGeneratedFiles() {
        val upload = message("user", "1", "user").copy(blocks = listOf(
            RemoteContentBlock("artifact", null, "upload.pdf", "a1", artifactId = "uploaded")))

        assertTrue(RemoteConversationArtifacts.blocks(listOf(upload)).isEmpty())
    }
}
