package com.youdao.lobsterai

import org.json.JSONObject

internal data class RemoteResponseSection(val message: RemoteMessageItem?, val blocks: List<RemoteResponseBlock>) {
    val activity: Boolean get() = message == null
    val key: String get() = (if (activity) "activity:" else "message:") + blocks.firstOrNull()?.let {
        "${it.messageId}:${it.block.blockId ?: it.block.toolCallId ?: it.block.type}"
    }.orEmpty().ifEmpty { message?.id.orEmpty() }
}

internal object RemoteActivityLayout {
    fun sections(messages: List<RemoteMessageItem>): List<RemoteResponseSection> {
        val inputs = messages.flatMap { it.blocks }.filter { it.type == "tool_input" }.mapNotNull { it.toolCallId }.toSet()
        val result = mutableListOf<RemoteResponseSection>()
        for (message in messages) {
            if (message.isReference || message.contentState == "desktop_only" || message.blocks.isEmpty()) {
                // Older desktop versions sent raw tool output in the preview.
                if (!message.isReference && message.role == "tool") continue
                if (message.isReference || message.contentState == "desktop_only" || message.preview.isNotBlank() || message.status == "error")
                    result += RemoteResponseSection(message, emptyList())
                continue
            }
            for (block in message.blocks) {
                if (block.type in setOf("artifact", "tool") || RemoteConversationTimeline.isLegacyUpgradePlaceholder(block)) continue
                if (block.type in setOf("text", "markdown") && block.contentRef == null && block.text.isNullOrBlank()) continue
                if (block.type == "tool_output" && block.toolCallId != null && block.toolCallId in inputs) continue
                val activity = block.type in setOf("thinking", "tool_input", "tool_output")
                val row = RemoteResponseBlock(message.id, block)
                val last = result.lastOrNull()
                if (last != null && last.activity == activity && (activity || last.message?.id == message.id &&
                        last.blocks.lastOrNull()?.block?.let(::processNotice) == processNotice(block)))
                    result[result.lastIndex] = last.copy(blocks = last.blocks + row)
                else result += RemoteResponseSection(if (activity) null else message, listOf(row))
            }
        }
        return result
    }

    fun requiresAction(block: RemoteContentBlock, tools: List<RemoteToolState>): Boolean =
        block.toolCallId != null && tools.any { it.id == block.toolCallId && it.status in setOf("waiting_user", "waiting_approval") }

    fun transient(block: RemoteContentBlock): Boolean {
        if (block.type !in setOf("tool_input", "tool_output")) return false
        val name = normalize(block.toolName.orEmpty())
        if (name in setOf("todowrite", "updateplan", "progresscard")) return true
        return name == "process" && runCatching { JSONObject(block.text.orEmpty()).optString("action").trim().lowercase(java.util.Locale.ROOT) in setOf("poll", "log", "list") }.getOrDefault(false)
    }

    data class Window(val recent: Set<Int>, val earlier: Set<Int>, val count: Int)
    fun window(blocks: List<RemoteContentBlock>, tools: List<RemoteToolState>, limit: Int = 5): Window {
        val steps = blocks.indices.filter { blocks[it].type != "thinking" && !transient(blocks[it]) }
        val hiddenCount = (steps.size - limit.coerceAtLeast(1)).coerceAtLeast(0)
        var start = if (hiddenCount > 0) steps[hiddenCount] else 0
        while (start > 0 && blocks[start - 1].type == "thinking") start--
        val recent = blocks.indices.filterTo(mutableSetOf()) {
            requiresAction(blocks[it], tools) || it >= start && (!transient(blocks[it]) || it == blocks.lastIndex)
        }
        val earlier = (0 until start).toSet() - recent
        return Window(recent, earlier, steps.count { it in earlier })
    }

    fun shouldFoldGroup(blocks: List<RemoteContentBlock>): Boolean {
        val seen = mutableSetOf<String>()
        return blocks.count { it.type != "thinking" && (it.toolCallId == null || seen.add(it.toolCallId)) } > 1
    }

    private fun processNotice(block: RemoteContentBlock): Boolean =
        block.type == "notice" && (block.displayKind == "model_reconnect" ||
            block.displayKind == "context_compaction" && block.displayMode != "manual")

    private fun answerStart(sections: List<RemoteResponseSection>): Int = sections.indexOfLast { section ->
        section.activity || section.blocks.isNotEmpty() && section.blocks.all { processNotice(it.block) }
    } + 1

    data class Partition(val folded: List<RemoteResponseSection>, val visible: List<RemoteResponseSection>)
    fun partition(sections: List<RemoteResponseSection>, inProgress: Boolean, tools: List<RemoteToolState>, hasTerminalNotice: Boolean = false): Partition {
        val start = answerStart(sections)
        if (inProgress || start == 0 || start == sections.size && !hasTerminalNotice &&
            sections.none { section -> section.blocks.any { it.block.type == "error" } }) return Partition(emptyList(), sections)
        val folded = mutableListOf<RemoteResponseSection>()
        val visible = mutableListOf<RemoteResponseSection>()
        sections.forEachIndexed { index, section ->
            if (index >= start) visible += section
            else if (section.blocks.isEmpty()) {
                if (section.message?.let { !it.isReference && it.status != "error" } == true) folded += section
                else visible += section
            } else {
                val (attention, ordinary) = section.blocks.partition { it.block.type == "error" || requiresAction(it.block, tools) }
                if (ordinary.isNotEmpty()) folded += section.copy(blocks = ordinary)
                if (attention.isNotEmpty()) visible += section.copy(blocks = attention)
            }
        }
        return Partition(folded, visible)
    }

    // Only text after the last execution step is a final answer. Never fall back
    // to a message whose text has been folded into the completed process.
    fun footerMessage(sections: List<RemoteResponseSection>, inProgress: Boolean): RemoteMessageItem? {
        if (inProgress) return null
        return sections.drop(answerStart(sections)).lastOrNull { section ->
            val message = section.message
            if (message == null || message.role != "assistant" || message.isReference) return@lastOrNull false
            if (section.blocks.isEmpty()) message.status != "error" && message.preview.isNotBlank()
            else section.blocks.any { (_, block) ->
                block.type in setOf("text", "markdown") && (!block.text.isNullOrBlank() || block.contentRef != null)
            }
        }?.message
    }

    fun stoppedFooterAnchor(entries: List<RemoteConversationEntry>, notice: RemoteRunFailureNotice,
                            user: RemoteMessageItem?, tools: List<RemoteToolState>): RemoteMessageItem? {
        val runId = notice.terminalRunId ?: return null
        if (user == null || user.runId != runId) return null
        val lastEntry = entries.lastOrNull { it.messageIds.isNotEmpty() }
        var assistant: RemoteMessageItem? = null
        for (entry in entries.asReversed()) {
            if (user.id in entry.messageIds) break
            if (entry !is RemoteConversationEntry.Response || !notice.concludes(entry.values, user)) continue
            if (assistant == null) assistant = entry.values.lastOrNull { it.role == "assistant" && !it.isReference }
            val layout = partition(sections(entry.values), false, tools, entry == lastEntry)
            val answer = footerMessage(layout.visible, false)
            if (answer != null && RemoteConversationTimeline.copyText(answer).isNotEmpty()) return null
        }
        return assistant ?: user
    }

    fun header(blocks: List<RemoteContentBlock>, tools: List<RemoteToolState>): String {
        val all = blocks.filter { it.type in setOf("tool_input", "tool_output") }.distinctBy { it.toolCallId ?: it.blockId }
        val work = all.filterNot(::transient).ifEmpty { all.takeLast(1) }
        return if (work.size == 1) work.single().let { RemoteActivityPresentation.toolLabel(
            it.toolName ?: tools.firstOrNull { tool -> tool.id == it.toolCallId }?.name, it.text.orEmpty(), false)
        } else RemoteActivityPresentation.summary(work, tools)
    }

    enum class Kind { Command, Read, Edit, Search, Web, Media, Agent, Todo, Schedule, Tool, Thinking }
    private fun normalize(value: String) = value.lowercase(java.util.Locale.ROOT).filter { !it.isWhitespace() && it != '_' }
    fun kind(name: String?, displayKind: String? = null): Kind = when (normalize(name.orEmpty())) {
        "cloudexec", "exec", "bash", "shell", "process" -> Kind.Command
        "read", "readfile" -> Kind.Read
        "write", "writefile", "edit", "editfile", "multiedit", "applypatch" -> Kind.Edit
        "glob", "grep", "find", "ls", "search", "searchfiles", "filesearch", "listdir", "memorysearch", "memoryget" -> Kind.Search
        "cloudsearch", "cloudwebfetch", "websearch", "searchweb", "webfetch", "fetch", "fetchurl", "fetchpage", "browser", "agentbrowser" -> Kind.Web
        "lobsteraivideogenerate", "lobsteraiimagegenerate", "image", "viewimage" -> Kind.Media
        "sessionsspawn", "sessionsyield", "sessionssend", "sessionsread", "sessionshistory", "sessionslist", "sessionsresume" -> Kind.Agent
        "progresscard", "updateplan", "todowrite" -> Kind.Todo
        "cron" -> Kind.Schedule
        else -> if (name?.contains("__") == true && normalize(name.substringAfterLast("__")).contains("search")) Kind.Web
            else when (displayKind) { "media" -> Kind.Media; "subagent" -> Kind.Agent; "diff" -> Kind.Edit; "todo" -> Kind.Todo; else -> Kind.Tool }
    }
    fun groupKind(blocks: List<RemoteContentBlock>, tools: List<RemoteToolState>): Kind {
        val all = blocks.filter { it.type in setOf("tool_input", "tool_output") }
        val kinds = all.filterNot(::transient).ifEmpty { all }.map { kind(it.toolName ?: tools.firstOrNull { tool -> tool.id == it.toolCallId }?.name, it.displayKind) }
        return listOf(Kind.Command, Kind.Read, Kind.Edit).firstOrNull { it in kinds } ?: kinds.firstOrNull() ?: Kind.Thinking
    }
    fun notice(text: String, block: RemoteContentBlock): String {
        if (block.displayKind != "context_compaction" || (block.displayMode == "manual" && text.isNotBlank())) return text
        return when (block.displayStatus) {
            "running" -> "正在整理上下文"; "retrying" -> "正在重试整理上下文"; "failed" -> "上下文整理失败"; "completed" -> "上下文已整理"
            else -> text.ifBlank { "上下文整理" }
        }
    }
}
