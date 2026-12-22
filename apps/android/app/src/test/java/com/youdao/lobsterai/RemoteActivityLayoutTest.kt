package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteActivityLayoutTest {
    @Test fun newStatusAndEarlierLabelsSupportEnglishWithoutChangingChinese() {
        assertEquals("Thinking", L10n.source("正在思考", AppLanguage.ENGLISH))
        assertEquals("Running", L10n.source("正在执行", AppLanguage.ENGLISH))
        assertEquals("Show 12 earlier steps", L10n.source("显示更早的 12 步", AppLanguage.ENGLISH))
        assertEquals("Context compacted", L10n.source("上下文已整理", AppLanguage.ENGLISH))
        assertEquals("显示更早的 12 步", L10n.source("显示更早的 12 步", AppLanguage.SIMPLIFIED_CHINESE))
    }

    private fun block(type: String, id: String, name: String? = null, text: String? = null) =
        RemoteContentBlock(type, text, null, id, if (type.startsWith("tool_")) id else null, name)
    private fun message(id: String, blocks: List<RemoteContentBlock>) =
        RemoteMessageItem(id, "1", "1", "assistant", "", false, blocks, "complete")
    @Test fun toolPreviewsNeverSplitActivityOrBecomeTheAnswer() {
        val read = message("read", listOf(block("tool_input", "call", "read"))).copy(role = "tool")
        val output = message("output", emptyList()).copy(role = "tool", contentState = "desktop_only",
            preview = "<path>filler.txt</path>")
        val empty = output.copy(id = "empty", contentState = "complete")
        val answer = message("answer", emptyList()).copy(contentState = "desktop_only", preview = "Final answer")
        val sections = RemoteActivityLayout.sections(listOf(read, output, empty, answer))
        assertEquals(2, sections.size)
        val partition = RemoteActivityLayout.partition(sections, false, emptyList())
        assertEquals("read", partition.folded.single().blocks.single().messageId)
        assertEquals(answer, partition.visible.single().message)
    }

    @Test fun stoppedTurnUsesOneFooterEvenWithoutAnAnswer() {
        val user = message("user", emptyList()).copy(role = "user", runId = "run")
        val thought = message("thinking", listOf(block("thinking", "work"))).copy(runId = "run")
        val answer = message("answer", listOf(block("markdown", "text", text = "Done"))).copy(runId = "run")
        val notice = RemoteRunFailureNotice("", null, terminalRunId = "run")
        fun anchor(vararg replies: RemoteMessageItem, owner: RemoteMessageItem = user): RemoteMessageItem? {
            val entries = listOf(RemoteConversationEntry.Message(owner)) + if (replies.isEmpty()) emptyList()
                else listOf(RemoteConversationEntry.Response(replies.toList()))
            return RemoteActivityLayout.stoppedFooterAnchor(entries, notice, owner, emptyList())
        }
        assertSame(thought, anchor(thought))
        assertSame(user, anchor())
        assertNull(anchor(thought, answer))
        assertNull(anchor(thought, owner = user.copy(runId = "other")))
    }

    @Test fun weatherOrderPairsOutOfOrderOutputsAndDoesNotSplitOnEmptyText() {
        val command = block("tool_input", "command", "exec")
        val automation = block("tool_input", "automation", "automations")
        val messages = listOf(message("one", listOf(block("thinking", "t1"), command, block("markdown", "blank", text = " "))),
            message("two", listOf(automation)), message("three", listOf(automation.copy(type = "tool_output"), command.copy(type = "tool_output"))),
            message("four", listOf(block("thinking", "t2"))), message("five", listOf(block("markdown", "answer", text = "天气结果"))))
        val sections = RemoteActivityLayout.sections(messages)
        assertEquals(listOf(true, false), sections.map { it.activity })
        assertEquals(listOf("t1", "command", "automation", "t2"), sections.first().blocks.map { it.block.blockId })
        assertEquals("运行了 1 个命令、调用了 1 次工具", RemoteActivityLayout.header(sections.first().blocks.map { it.block }, emptyList()))
        assertEquals(listOf(sections.first()), RemoteActivityLayout.partition(sections, false, emptyList()).folded)
        assertEquals(listOf(sections.last()), RemoteActivityLayout.partition(sections, false, emptyList()).visible)
        assertTrue(RemoteActivityLayout.partition(sections, true, emptyList()).folded.isEmpty())
    }
    @Test fun oldFailuresAgeIntoHistoryButWaitingDecisionsRemainVisible() {
        val blocks = (0..6).map { block("tool_input", "$it", "exec") } + block("thinking", "thinking")
        val tools = listOf(RemoteToolState("0", "run", "1", "exec", "failed", "", null),
            RemoteToolState("1", "run", "1", "exec", "waiting_user", "", null))
        val window = RemoteActivityLayout.window(blocks, tools, 3)
        assertEquals(setOf(1, 4, 5, 6, 7), window.recent)
        assertEquals(setOf(0, 2, 3), window.earlier)
        assertEquals(3, window.count)
        assertEquals(setOf(1, 2, 3, 4, 5, 6, 7), RemoteActivityLayout.window(blocks, tools).recent)
    }
    @Test fun fileOnlyCompletionFoldsWhileErrorsAndDecisionsRemainAccessible() {
        val failed = block("tool_input", "failed", "exec")
        val waiting = block("tool_input", "waiting", "exec")
        val sections = RemoteActivityLayout.sections(listOf(message("one", listOf(failed, waiting, block("error", "error", text = "失败详情")))))
        val tools = listOf(RemoteToolState("waiting", "run", "1", "exec", "waiting_approval", "", null))
        val partition = RemoteActivityLayout.partition(sections, false, tools)
        assertEquals(listOf("failed"), partition.folded.flatMap { it.blocks }.map { it.block.blockId })
        assertEquals(setOf("waiting", "error"), partition.visible.flatMap { it.blocks }.map { it.block.blockId }.toSet())
    }
    @Test fun matchingTerminalNoticeFoldsToolOnlyTurnAndKeepsPendingActionVisible() {
        val messages = listOf(message("m", listOf(block("tool_input", "done", "exec"), block("tool_input", "wait", "ask"))).copy(runId = "r"))
        val notice = RemoteRunFailureNotice("已中断", null, terminalRunId = "r")
        assertTrue(notice.concludes(messages, null))
        assertFalse(notice.copy(terminalRunId = "previous").concludes(messages, null))
        val result = RemoteActivityLayout.partition(RemoteActivityLayout.sections(messages), false,
            listOf(RemoteToolState("wait", "r", "1", "ask", "waiting_user", "", null)), hasTerminalNotice = true)
        assertEquals("done", result.folded.single().blocks.single().block.blockId)
        assertEquals("wait", result.visible.single().blocks.single().block.blockId)
    }

    @Test fun runningTurnHasNoFooterEvenWhenTextMessageIsComplete() {
        val answer = message("answer", listOf(block("text", "answer", text = "Done")))
        val sections = RemoteActivityLayout.sections(listOf(answer))
        assertNull(RemoteActivityLayout.footerMessage(sections, true))
        assertSame(answer, RemoteActivityLayout.footerMessage(sections, false))
    }

    @Test fun completedToolsWithoutFinalAnswerNeverUseIntermediateTextForFooter() {
        val intro = message("intro", listOf(block("text", "intro", text = "I will read the file.")))
        val work = message("work", listOf(block("tool_input", "read", "Read")))
        val sections = RemoteActivityLayout.sections(listOf(intro, work))
        assertEquals(sections, RemoteActivityLayout.partition(sections, false, emptyList()).visible)
        assertNull(RemoteActivityLayout.footerMessage(sections, false))
        // Keeping an error visible must not restore the preceding intermediate footer.
        val error = message("error", listOf(block("error", "failure", text = "Failed")))
        assertNull(RemoteActivityLayout.footerMessage(RemoteActivityLayout.sections(listOf(intro, work, error)), false))
    }

    @Test fun finalFooterPreservesOriginalMessageMetadataAndCopyText() {
        val intro = message("intro", listOf(block("text", "intro", text = "Checking"), block("tool_input", "read", "Read")))
        val answer = message("answer", listOf(block("markdown", "answer", text = "Final answer")))
            .copy(modelDisplayName = "Final model", createdAt = "2026-11-10T08:31:00Z")
        val sections = RemoteActivityLayout.sections(listOf(intro, answer))
        val footer = RemoteActivityLayout.footerMessage(sections, false)
        assertSame(answer, footer)
        assertEquals("Final answer", RemoteConversationTimeline.copyText(footer!!))
        assertEquals("Final model", footer.modelDisplayName)
        assertEquals("2026-11-10T08:31:00Z", footer.createdAt)
        assertEquals(listOf("intro", "read"), RemoteActivityLayout.partition(sections, false, emptyList()).folded.flatMap { it.blocks }.map { it.block.blockId })
    }

    @Test fun mixedMessageNeedsTextAfterItsLastToolToReceiveFooter() {
        val intro = block("text", "intro", text = "Checking")
        val work = block("tool_input", "read", "Read")
        val unfinished = message("mixed", listOf(intro, work))
        assertNull(RemoteActivityLayout.footerMessage(RemoteActivityLayout.sections(listOf(unfinished)), false))
        val finished = unfinished.copy(blocks = unfinished.blocks + block("text", "answer", text = "Done"))
        assertSame(finished, RemoteActivityLayout.footerMessage(RemoteActivityLayout.sections(listOf(finished)), false))
    }

    @Test fun textOnlyTurnUsesLastAnswerAndIgnoresEmptyFragments() {
        val intro = message("intro", listOf(block("text", "intro", text = "Checking")))
        val answer = message("answer", listOf(block("text", "answer", text = "Done")))
        val empty = message("empty", listOf(block("text", "empty", text = " ")))
        assertSame(answer, RemoteActivityLayout.footerMessage(RemoteActivityLayout.sections(listOf(intro, answer, empty)), false))
        assertNull(RemoteActivityLayout.footerMessage(emptyList(), false))
    }

    @Test fun desktopKindsAndAuxiliaryWorkUseSafeFallbacks() {
        val kinds = mapOf("exec_command" to RemoteActivityLayout.Kind.Tool, "process" to RemoteActivityLayout.Kind.Command,
            "read_file" to RemoteActivityLayout.Kind.Read, "apply_patch" to RemoteActivityLayout.Kind.Edit,
            "memory_search" to RemoteActivityLayout.Kind.Search, "tavily__tavily_search" to RemoteActivityLayout.Kind.Web,
            "view_image" to RemoteActivityLayout.Kind.Media, "sessions_spawn" to RemoteActivityLayout.Kind.Agent,
            "progress_card" to RemoteActivityLayout.Kind.Todo, "cron" to RemoteActivityLayout.Kind.Schedule,
            "automations" to RemoteActivityLayout.Kind.Tool, "custom_search_backup" to RemoteActivityLayout.Kind.Tool)
        kinds.forEach { (name, expected) -> assertEquals(name, expected, RemoteActivityLayout.kind(name)) }
        assertEquals(RemoteActivityLayout.Kind.Media, RemoteActivityLayout.kind(null, "media"))
        assertEquals(RemoteActivityLayout.Kind.Tool, RemoteActivityLayout.kind(null, "future"))
        val blocks = listOf(block("tool_input", "plan", "progress_card"), block("tool_input", "read", "Read", "{\"file_path\":\"/tmp/a.md\"}"))
        assertEquals("读取了 a.md", RemoteActivityLayout.header(blocks, emptyList()))
        assertEquals(RemoteActivityLayout.Kind.Read, RemoteActivityLayout.groupKind(blocks, emptyList()))
        assertEquals("上下文已整理", RemoteActivityLayout.notice("", block("notice", "notice").copy(displayKind = "context_compaction", displayStatus = "completed")))
        assertEquals("手动说明", RemoteActivityLayout.notice("手动说明", block("notice", "notice").copy(displayKind = "context_compaction", displayMode = "manual")))
    }
}
