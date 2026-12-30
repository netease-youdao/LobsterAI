package com.youdao.lobsterai

import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

internal data class RemoteResponseBlock(val messageId: String, val block: RemoteContentBlock)

internal data class RemoteRunFailureNotice(val title: String, val detail: String?, val informational: Boolean = false,
    val terminalRunId: String? = null) {
    fun concludes(messages: List<RemoteMessageItem>, latestUser: RemoteMessageItem?): Boolean {
        val id = terminalRunId ?: return false
        messages.firstOrNull { it.runId != null }?.let { return it.runId == id }
        return latestUser?.runId == id && messages.firstOrNull()?.let {
            RemoteActivityPresentation.isAfter(it, latestUser)
        } == true
    }
}

internal object RemoteActivityPresentation {
    const val SYNC_WARNING_DELAY_SECONDS = 90L

    fun ownsPendingDecision(session: RemoteSessionSummary, decisionRunId: String): Boolean =
        session.runId == null || session.runId == decisionRunId && session.runStatus !in terminalRunStatuses

    fun projectionWaitingMessage(waitingForProjection: Boolean, networkAvailable: Boolean,
                                 noProgressSeconds: Long, desktopOffline: Boolean = false): String? =
        if (waitingForProjection && networkAvailable && !desktopOffline && noProgressSeconds >= SYNC_WARNING_DELAY_SECONDS)
            "任务状态暂未更新，请稍后查看。" else null

    // Startup may fail before either a run or a message is published.
    fun hasStartupFailure(session: RemoteSessionSummary): Boolean =
        session.runPresence == RemoteRunPresence.EXPLICIT_NULL &&
            session.runId == null && session.runStatus == null && session.localStatus == "error"

    /** A terminal run may have no projected error. Never hide it because of an older run's error. */
    fun runFailureNotice(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): RemoteRunFailureNotice? {
        if (hasStartupFailure(session) && messages.isEmpty()) {
            return RemoteRunFailureNotice("执行失败", "尚未获取错误详情，请在电脑查看。")
        }
        if (session.runStatus !in setOf("failed", "timed_out", "interrupted")) return null
        if (hasVisibleRunError(session, messages)) return null
        return RemoteRunFailureNotice(
            if (session.runStatus == "interrupted") "已中断" else "执行失败",
            session.runErrorMessage?.trim()?.takeIf(String::isNotEmpty)
                ?: "尚未获取错误详情，请在电脑查看。".takeUnless { session.runStatus == "interrupted" },
            terminalRunId = session.runId,
        )
    }

    private fun hasVisibleRunError(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): Boolean =
        messages.any { message ->
            !message.isReference && session.runId != null && message.runId == session.runId &&
                message.role != "user" && message.contentState != "desktop_only" &&
                RemoteConversationTimeline.isVisible(message) && message.blocks.any { it.type == "error" }
        }

    /** Display-only fallback for the latest turn; never changes command/run state. */
    fun conversationStatusNotice(
        session: RemoteSessionSummary, messages: List<RemoteMessageItem>,
        approvals: List<RemoteApproval>, questions: List<RemoteQuestion>,
        awaitingNewRun: Boolean = false, hasInterruptionNotice: Boolean = false,
    ): RemoteRunFailureNotice? {
        if (awaitingNewRun) return null
        runFailureNotice(session, messages)?.let { return it }
        if (RemoteDetailRefreshPolicy.needsFinalReply(session, messages)) return RemoteRunFailureNotice(
            "执行已结束，正在取回结果", "如果结果仍未显示，请下拉刷新或在电脑查看。", true, session.runId)
        val hasAction = approvals.any { ownsPendingDecision(session, it.runId) && it.pendingForDisplay } ||
            questions.any { ownsPendingDecision(session, it.runId) && it.pendingForDisplay }
        return when (session.statusPresentation?.title) {
            "已停止" -> if (hasVisibleRunError(session, messages)) null else
                RemoteRunFailureNotice("本次任务已停止", "已生成的内容已保留。", true, session.runId)
            "待确认" -> if (hasAction) null else RemoteRunFailureNotice("任务正在等待确认",
                if (session.runStatus == "waiting_local") "请在电脑端查看并处理确认事项。"
                else "正在获取确认内容，请稍候；也可在电脑端查看。", true)
            "未知状态", "状态待确认" -> if (hasInterruptionNotice || hasAction || hasVisibleRunError(session, messages)) null
                else RemoteRunFailureNotice("暂时无法确认任务状态", "请稍后查看，或在电脑端确认任务进展。")
            else -> null
        }
    }

    fun allowsLiveActivity(session: RemoteSessionSummary, statusNotice: RemoteRunFailureNotice?,
                           interrupted: Boolean): Boolean =
        !interrupted && session.runStatus !in terminalRunStatuses && session.runStatus != "reconciling" &&
            (statusNotice == null || session.runStatus == "waiting_approval" || session.runStatus == "waiting_local")

    fun createDeliveryLabel(commandId: String?, status: String?, runId: String?, session: RemoteSessionSummary,
                            messages: List<RemoteMessageItem>): String? {
        if (commandId == null || status in setOf("expired", "rejected")) return null
        val input = messages.firstOrNull { it.role == "user" && it.commandId == commandId }
        val expected = runId ?: input?.runId
        if (session.runId != null && (expected == null || expected == session.runId)) return null
        return when {
            status == "received" || status == "applied" || input != null -> "电脑已接收，正在同步进度"
            status == "reconciling" -> "正在核对任务状态"
            status == "accepted" -> "已提交，等待电脑接收"
            else -> "正在创建会话…"
        }
    }

    fun inputAwaitsRunProjection(commandId: String, runId: String?, session: RemoteSessionSummary,
                                messages: List<RemoteMessageItem>): Boolean {
        if (session.runId == null) return true
        val expected = runId ?: messages.firstOrNull { it.role == "user" && it.commandId == commandId }?.runId
        return expected != session.runId
    }

    fun awaitsUpdate(hasPendingInput: Boolean, runStatus: String?, hasStreaming: Boolean): Boolean {
        if (hasPendingInput) return true
        if (runStatus in terminalRunStatuses) return false
        return runStatus in setOf("starting", "queued", "running", "reconciling") || hasStreaming
    }

    // A soft presentation deadline is independent of command expiry and run results.
    fun interruptionMessage(networkAvailable: Boolean, syncInterrupted: Boolean,
                            runStatus: String?, noProgressSeconds: Long,
                            isCreatingSession: Boolean = false, desktopOffline: Boolean = false): String? = when {
        !networkAvailable -> "连接中断，任务状态暂未更新。"
        // Presence changes presentation only, never the command or run state.
        desktopOffline -> "电脑离线"
        isCreatingSession -> null
        noProgressSeconds < SYNC_WARNING_DELAY_SECONDS -> null
        syncInterrupted -> "消息同步中断，任务状态暂未更新。"
        runStatus == "reconciling" -> "任务状态暂未更新，请稍后查看。"
        // Long thinking and tool calls can legitimately produce no projected progress.
        // Require a synchronization or run-state problem before showing a warning.
        else -> null
    }

    fun latestUserMessage(messages: List<RemoteMessageItem>): RemoteMessageItem? = messages
        .asSequence().filter { !it.isReference && it.role == "user" }
        .maxWithOrNull { a, b -> compareOrdinal(a, b) }

    fun isSuperseded(message: RemoteMessageItem, latestUser: RemoteMessageItem?): Boolean =
        latestUser != null && message.role != "user" &&
            (message.runId == null || latestUser.runId == null || message.runId != latestUser.runId) &&
            compareOrdinal(message, latestUser) < 0

    fun isAfter(message: RemoteMessageItem, user: RemoteMessageItem): Boolean = compareOrdinal(message, user) > 0

    private fun compareOrdinal(a: RemoteMessageItem, b: RemoteMessageItem): Int =
        RemoteMessageMerge.numericOrder(a.displayOrdinal ?: a.ordinal, b.displayOrdinal ?: b.ordinal) ?: 0

    fun hasTerminalRun(commandId: String?, runId: String?, session: RemoteSessionSummary,
                       messages: List<RemoteMessageItem>): Boolean {
        if (session.runId == null || session.runStatus !in terminalRunStatuses) return false
        val correlatedRun = runId ?: messages.firstNotNullOfOrNull {
            if (!it.isReference && commandId != null && it.role == "user" && it.commandId == commandId) it.runId else null
        }
        return correlatedRun == session.runId
    }

    fun shouldStreamReply(message: RemoteMessageItem, session: RemoteSessionSummary): Boolean =
        message.status == "streaming" && session.runStatus != null && session.runStatus !in terminalRunStatuses &&
            (message.runId == null || message.runId == session.runId)

    fun showsStreamingIndicator(message: RemoteMessageItem, session: RemoteSessionSummary,
                                latestUser: RemoteMessageItem? = null,
                                continuation: RemoteOptimisticContinuation? = null): Boolean =
        continuation?.isPreviousResponse(message) != true && message.status == "streaming" && !isSuperseded(message, latestUser) && !(session.runStatus in terminalRunStatuses &&
            session.runId != null && (message.runId == session.runId ||
                message.runId == null && latestUser?.runId == session.runId))

    private val terminalRunStatuses = setOf("succeeded", "failed", "cancelled", "interrupted", "timed_out")
    fun isTerminal(status: String?) = status in terminalRunStatuses
    private val terminalToolStatuses = setOf("succeeded", "failed", "cancelled", "interrupted")

    private fun isWorkBlock(block: RemoteContentBlock): Boolean =
        block.type == "thinking" || block.type == "tool_input" || block.type == "tool_output"

    /** Match desktop/iOS: intermediate notices fold with later work; trailing notices and errors stay visible. */
    fun activityBlocks(blocks: List<RemoteResponseBlock>): List<RemoteResponseBlock> {
        val lastWorkIndex = blocks.indexOfLast { isWorkBlock(it.block) }
        return blocks.filterIndexed { index, value ->
            isWorkBlock(value.block) || (value.block.type == "notice" && index < lastWorkIndex)
        }
    }

    fun rows(blocks: List<RemoteResponseBlock>): List<RemoteResponseBlock> = blocks.filter { candidate ->
        candidate.block.type != "tool_output" || candidate.block.toolCallId == null || blocks.none {
            it.block.type == "tool_input" && it.block.toolCallId == candidate.block.toolCallId
        }
    }

    fun isActive(messages: List<RemoteMessageItem>, session: RemoteSessionSummary,
                 latestUser: RemoteMessageItem? = null,
                 continuation: RemoteOptimisticContinuation? = null): Boolean {
        val current = messages.filterNot { isSuperseded(it, latestUser) || continuation?.isPreviousResponse(it) == true }
        if (current.any { showsStreamingIndicator(it, session, latestUser, continuation) }) return true
        val runIds = current.mapNotNullTo(mutableSetOf()) { it.runId }
        return session.runId in runIds && session.runStatus !in terminalRunStatuses
    }

    fun summary(blocks: List<RemoteContentBlock>, tools: List<RemoteToolState>): String {
        val seen = mutableSetOf<String>()
        var commands = 0
        var reads = 0
        var edits = 0
        var others = 0
        blocks.filter { it.type == "tool_input" || it.type == "tool_output" }.forEach { block ->
            val identity = block.toolCallId ?: block.blockId ?: return@forEach
            if (!seen.add(identity)) return@forEach
            val stateName = block.toolCallId?.let { id -> tools.firstOrNull { it.id == id }?.name }
            when (normalized(block.toolName ?: stateName.orEmpty())) {
                "exec", "bash", "shell" -> commands += 1
                "read", "readfile" -> reads += 1
                "write", "writefile", "edit", "editfile", "multiedit" -> edits += 1
                else -> others += 1
            }
        }
        return buildList {
            if (commands > 0) add("运行了 ${commands} 个命令")
            if (reads > 0) add("读取了 ${reads} 个文件")
            if (edits > 0) add("进行了 ${edits} 次编辑")
            if (others > 0) add("调用了 ${others} 次工具")
        }.joinToString("、").ifEmpty { "深度思考" }
    }

    fun header(
        blocks: List<RemoteContentBlock>,
        messages: List<RemoteMessageItem>,
        tools: List<RemoteToolState>,
        active: Boolean,
        fallback: String,
    ): String {
        val latest = blocks.lastOrNull() ?: return fallback
        if (!active) return fallback
        if (latest.type == "thinking") {
            val streaming = messages.any { message ->
                message.status == "streaming" && message.blocks.any {
                    it.blockId != null && it.blockId == latest.blockId
                }
            }
            return if (streaming) "思考中…" else fallback
        }
        val toolCallId = latest.toolCallId ?: return fallback
        val tool = tools.firstOrNull { it.id == toolCallId } ?: return fallback
        if (tool.status in terminalToolStatuses) return fallback
        val input = blocks.firstOrNull {
            it.type == "tool_input" && it.toolCallId == toolCallId
        }?.text.orEmpty()
        return currentAction(
            latest.toolName ?: tool.name,
            if (latest.type == "tool_input") latest.text.orEmpty() else input,
        )
    }

    fun startMillis(
        messages: List<RemoteMessageItem>,
        tools: List<RemoteToolState>,
        conversationMessages: List<RemoteMessageItem>,
    ): Long? = turnDates(messages, tools, conversationMessages).minOrNull()

    fun duration(
        messages: List<RemoteMessageItem>,
        tools: List<RemoteToolState>,
        conversationMessages: List<RemoteMessageItem>,
    ): String? {
        val dates = turnDates(messages, tools, conversationMessages)
        val start = dates.minOrNull() ?: return null
        val finish = dates.maxOrNull() ?: return null
        return formatDuration(start, finish)
    }

    fun completedProcessTitle(timestamps: List<Long>, language: AppLanguage, terminalNotice: Boolean = false): String {
        val span = ((timestamps.maxOrNull() ?: 0L) - (timestamps.minOrNull() ?: 0L)) / 1000
        if (span < 1) return L10n.source("执行过程", language)
        val value = when {
            span >= 3600 -> L10n.source("%d小时 %d分钟", language).format(span / 3600, span / 60 % 60)
            span >= 60 -> L10n.source("%d分钟 %d秒", language).format(span / 60, span % 60)
            else -> L10n.source("%d秒", language).format(span)
        }
        return L10n.source(if (terminalNotice) "执行过程 · %s" else "耗时 %s", language).format(value)
    }

    fun formatDuration(startMillis: Long, finishMillis: Long): String? {
        if (finishMillis < startMillis) return null
        val seconds = (finishMillis - startMillis) / 1_000
        if (seconds < 60) return "耗时 ${seconds}秒"
        val minutes = seconds / 60
        val remainder = seconds % 60
        return if (remainder == 0L) "耗时 ${minutes}分钟" else "耗时 ${minutes}分${remainder}秒"
    }

    /** Match desktop/iOS: the turn's user and response timestamps, not run lifecycle times. */
    internal fun turnDates(
        messages: List<RemoteMessageItem>,
        tools: List<RemoteToolState>,
        conversationMessages: List<RemoteMessageItem>,
    ): List<Long> {
        val first = messages.minWithOrNull(::compareOrdinal) ?: return emptyList()
        val user = conversationMessages.asSequence()
            .filter { !it.isReference && it.role == "user" && compareOrdinal(it, first) < 0 }
            .maxWithOrNull(::compareOrdinal)
        val replies = messages.filterNot { it.isReference }
        val timestamps = replies.map { it.createdAt } + listOfNotNull(user?.createdAt)
        // These tool timestamps are projected from the original tool-use/result messages.
        val ids = replies.flatMap { it.blocks }.mapNotNullTo(mutableSetOf()) { it.toolCallId }
        val toolDates = tools.filter { it.id in ids }
            .flatMap { listOfNotNull(it.startedAt, it.finishedAt) }
        return (timestamps + toolDates).mapNotNull(::parseMillis).filter { it > 0 }
    }

    private fun currentAction(toolName: String, text: String): String = toolLabel(toolName, text, active = true)

    /** A missing/stale tool projection must not revive a finished or superseded response. */
    fun isToolActive(block: RemoteContentBlock, output: RemoteContentBlock?, tool: RemoteToolState?,
                     responseIsActive: Boolean): Boolean {
        if (!responseIsActive) return false
        if (tool != null) return tool.status in setOf("pending", "queued", "starting", "running", "waiting_user", "waiting_approval")
        return block.type == "tool_input" && output == null
    }

    /** Same phrases as desktop/iOS; raw commands remain available in the expanded detail. */
    fun toolLabel(toolName: String?, text: String, active: Boolean): String {
        val input = runCatching { JSONObject(text) }.getOrNull()
        fun value(vararg keys: String): String? = keys.firstNotNullOfOrNull { key ->
            (input?.opt(key) as? String)?.trim()?.takeIf(String::isNotEmpty)
        }
        fun fileAction(specific: String, generic: String): String {
            val path = value("file_path", "path", "filePath", "target_file", "targetFile")
                ?: value("content")?.let { preview(it.substringBefore('\n'), 120) } ?: return generic
            val file = basename(path).substringBefore('\n').trim()
            return if (file.isEmpty()) generic else "$specific ${preview(file, 96)}"
        }
        val name = normalized(toolName.orEmpty())
        val webSearch = name in setOf("websearch", "searchweb") ||
            (toolName?.contains("__") == true && normalized(toolName.substringAfterLast("__")).contains("search"))
        if (webSearch) value("query", "q", "searchQuery", "keyword", "keywords")?.let {
            val target = preview(it.replace(Regex("\\s+"), " "), 40)
            return if (active) "正在搜索「$target」" else "搜索了「$target」"
        }
        when (name) {
            "exec", "bash", "shell" -> return value("description")?.let {
                preview(it.replace(Regex("\\s+"), " "), 80)
            } ?: if (active) "正在运行命令" else "运行了命令"
            "read", "readfile" -> return fileAction(if (active) "正在读取" else "读取了", if (active) "正在读取文件" else "读取了文件")
            "write", "writefile" -> return fileAction(if (active) "正在写入" else "写入了", if (active) "正在写入文件" else "写入了文件")
            "edit", "editfile", "multiedit" -> return fileAction(if (active) "正在修改" else "修改了", if (active) "正在修改文件" else "修改了文件")
            "progresscard", "updateplan", "todowrite" -> {
                if (active) return "正在更新任务清单"
                val todo = name == "todowrite"
                val array = input?.optJSONArray(if (todo) "todos" else "plan")
                val steps = (0 until (array?.length() ?: 0)).mapNotNull { array?.optJSONObject(it) }
                    .filter { step -> todo || listOf("step", "content", "title").any { (step.opt(it) as? String)?.isNotBlank() == true } }
                if (steps.isEmpty()) return "更新了任务进度"
                val completed = steps.count { (it.opt("status") as? String)?.trim()?.lowercase(java.util.Locale.ROOT) == "completed" }
                return "更新了任务进度 $completed/${steps.size}"
            }
            "process" -> return if (value("action")?.lowercase(java.util.Locale.ROOT) in setOf("poll", "log", "list")) {
                if (active) "正在等待命令输出" else "查看了命令输出"
            } else if (active) "正在操作后台命令" else "操作了后台命令"
            "image", "viewimage" -> {
                val array = input?.optJSONArray("paths")
                val paths = if (array != null) (0 until array.length()).mapNotNull { array.opt(it) as? String }.filter(String::isNotBlank)
                    else listOfNotNull(value("path", "file_path", "filePath", "url"))
                return when {
                    paths.size > 1 -> if (active) "正在查看 ${paths.size} 张图片" else "查看了 ${paths.size} 张图片"
                    paths.size == 1 -> (if (active) "正在查看图片 " else "查看了图片 ") + basename(paths.single())
                    else -> if (active) "正在查看图片" else "查看了图片"
                }
            }
            "lobsteraivideogenerate", "lobsteraiimagegenerate" -> {
                val video = name == "lobsteraivideogenerate"
                if (!active) return if (video) "生成了视频" else "生成了图片"
                if (value("action") == "status" && input?.opt("taskId") is String)
                    return if (video) "视频生成中..." else "图片生成中..."
            }
            "webfetch", "fetch", "fetchurl", "fetchpage" -> {
                val url = value("url") ?: return if (active) "正在读取网页" else "读取了网页"
                val uri = runCatching { java.net.URI(url) }.getOrNull()
                val host = uri?.host?.takeIf(String::isNotEmpty)
                val target = if (uri?.scheme != null && host != null) {
                    val port = uri.port
                    val defaultPort = (uri.scheme.equals("https", true) && port == 443) || (uri.scheme.equals("http", true) && port == 80)
                    host.lowercase(java.util.Locale.ROOT) + if (port >= 0 && !defaultPort) ":$port" else ""
                } else preview(url, 40)
                return (if (active) "正在读取网页 " else "读取了网页 ") + target
            }
            "sessionsyield" -> return if (active) "正在等待子 Agent 完成" else "等待子 Agent 完成"
            "sessionsspawn" -> return if (active) "正在启动子 Agent" else "启动了子 Agent"
        }
        val displayName = when {
            toolName.isNullOrEmpty() -> "Tool"
            name == "cron" -> "Cron"
            toolName.contains("__") -> toolName.substringAfterLast("__").replace(Regex("[_-]+"), " ").trim().ifEmpty { toolName }
            else -> toolName
        }
        return (if (active) "正在使用 " else "使用了 ") + displayName
    }

    fun thinkingBody(text: String): String {
        if (!text.startsWith("<signature>")) return text
        return text.substringAfter("</signature>", "").trimStart('\r', '\n')
    }

    private val thinkingWhitespace = Regex("[\\s\\p{Z}]+")
    private val thinkingHeading = Regex("^#{1,6}(?=[\\s\\p{Z}])")

    fun thinkingSummary(body: String): String? = body.lineSequence()
        .map { it.replace("**", "").replace(thinkingHeading, "").replace(thinkingWhitespace, " ").trim() }
        .firstOrNull { it.isNotEmpty() }?.let { preview(it, 160) }

    fun thinkingTail(body: String): String {
        val line = body.replace(thinkingWhitespace, " ").trim()
        if (line.length <= 220) return line
        val iterator = java.text.BreakIterator.getCharacterInstance(java.util.Locale.ROOT)
        iterator.setText(line)
        var start = iterator.last()
        repeat(220) {
            start = iterator.previous()
            if (start == java.text.BreakIterator.DONE) return line
        }
        return if (start == 0) line else "…" + line.substring(start)
    }

    private fun basename(value: String) = value.replace('\\', '/').substringAfterLast('/')

    /** Match iOS limits without splitting emoji or combining-character sequences. */
    private fun preview(value: String, limit: Int): String {
        val characters = Regex("\\X").findAll(value).map { it.value }.take(limit + 1).toList()
        return if (characters.size > limit) characters.take(limit - 3).joinToString("") + "..." else value
    }

    data class FileChange(val before: String?, val after: String)

    data class DiffStats(val added: Int, val removed: Int)

    fun diffStats(changes: List<FileChange>): DiffStats? {
        var added = 0
        var removed = 0
        for (change in changes) {
            // Kotlin split retains trailing empty lines, like desktop's String.split.
            val newLines = change.after.split('\n')
            val before = change.before
            if (before == null) { added += newLines.size; continue }
            val oldLines = before.split('\n')
            var common = 0
            if (oldLines.size.toLong() * newLines.size <= 500_000) {
                val row = IntArray(newLines.size + 1)
                for (old in oldLines) {
                    var diagonal = 0
                    for (j in newLines.indices) {
                        val previous = row[j + 1]
                        row[j + 1] = if (old == newLines[j]) diagonal + 1 else maxOf(row[j], previous)
                        diagonal = previous
                    }
                }
                common = row[newLines.size]
            } else {
                // Match desktop's greedy fallback and old-line-first tie breaking.
                var i = 0
                var j = 0
                while (i < oldLines.size && j < newLines.size) {
                    if (oldLines[i] == newLines[j]) {
                        common++; i++; j++
                    } else {
                        val ahead = minOf(10, maxOf(oldLines.size - i, newLines.size - j))
                        var matched = false
                        for (distance in 1..ahead) {
                            if (i + distance < oldLines.size && oldLines[i + distance] == newLines[j]) {
                                i += distance; matched = true; break
                            }
                            if (j + distance < newLines.size && oldLines[i] == newLines[j + distance]) {
                                j += distance; matched = true; break
                            }
                        }
                        if (!matched) { i++; j++ }
                    }
                }
            }
            added += newLines.size - common
            removed += oldLines.size - common
        }
        return if (added > 0 || removed > 0) DiffStats(added, removed) else null
    }

    /** Both Edit and MultiEdit may carry batches in the remote projection. */
    fun fileChanges(toolName: String?, text: String): List<FileChange> {
        val name = normalized(toolName.orEmpty())
        if (name !in setOf("edit", "editfile", "multiedit", "write", "writefile")) return emptyList()
        val input = runCatching { JSONObject(text) }.getOrNull() ?: return emptyList()
        fun replacement(value: JSONObject): FileChange? {
            fun string(vararg keys: String) = keys.firstNotNullOfOrNull { value.opt(it) as? String }
            val before = string("old_string", "oldText", "old_text") ?: return null
            val after = string("new_string", "newText", "new_text") ?: return null
            return if (before == after) null else FileChange(before, after)
        }
        if (name == "write" || name == "writefile") {
            val content = input.opt("content") as? String ?: return emptyList()
            return if (content.isEmpty()) emptyList() else listOf(FileChange(null, content))
        }
        val edits = input.optJSONArray("edits")
        return if (edits != null) (0 until edits.length()).mapNotNull { index ->
            edits.optJSONObject(index)?.let(::replacement)
        } else listOfNotNull(replacement(input))
    }

    /** Details must retain the complete command/path, independent of the short row label. */
    fun toolInputDisplay(toolName: String?, text: String): String {
        val input = runCatching { JSONObject(text) }.getOrNull() ?: return text
        val keys = when (normalized(toolName.orEmpty())) {
            "exec", "execcommand", "bash", "shell" -> listOf("command", "cmd", "script")
            "read", "readfile", "write", "writefile", "edit", "editfile", "multiedit" ->
                listOf("file_path", "path", "filePath", "target_file", "targetFile")
            else -> emptyList()
        }
        return keys.firstNotNullOfOrNull { (input.opt(it) as? String)?.takeIf(String::isNotBlank) }
            ?: stableToolJSON(input)
    }

    fun toolOutputDisplay(text: String): String {
        val value = runCatching { JSONObject(text) }.getOrNull() ?: return text
        listOf("result", "output", "message", "text").forEach { key ->
            value.optString(key).takeIf(String::isNotBlank)?.let { extracted ->
                return when (val field = value.opt(key)) {
                    is JSONObject, is JSONArray -> stableToolJSON(field)
                    else -> extracted
                }
            }
        }
        return stableToolJSON(value)
    }

    /** Object order is presentation-only; preserve array order and literal text.
     * Write sorted keys directly: JSONObject iteration differs between Android and JVM tests.
     */
    private fun stableToolJSON(value: Any?, indent: String = ""): String {
        val childIndent = indent + "  "
        return when (value) {
            is JSONObject -> {
                val keys = value.keys().asSequence().sorted().toList()
                if (keys.isEmpty()) "{}" else keys.joinToString(
                    separator = ",\n", prefix = "{\n", postfix = "\n$indent}",
                ) { key -> "$childIndent${JSONObject.quote(key)}: ${stableToolJSON(value.get(key), childIndent)}" }
            }
            is JSONArray -> if (value.length() == 0) "[]" else (0 until value.length()).joinToString(
                separator = ",\n", prefix = "[\n", postfix = "\n$indent]",
            ) { index -> childIndent + stableToolJSON(value.get(index), childIndent) }
            null, JSONObject.NULL -> "null"
            is Number -> JSONObject.numberToString(value)
            is Boolean -> value.toString()
            else -> JSONObject.quote(value.toString())
        }
    }

    private fun normalized(value: String): String = value.lowercase(java.util.Locale.ROOT).filter { !it.isWhitespace() && it != '_' }

    private fun parseMillis(value: String?): Long? = value?.let {
        runCatching { Instant.parse(it).toEpochMilli() }.getOrNull()
    }
}
