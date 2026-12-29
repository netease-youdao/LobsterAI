package com.youdao.lobsterai

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

internal const val CLOUD_DOWNLOAD_ONLY = "downloadOnly"

internal fun JSONObject.cloudFileName(): String? {
    val original = field("originalFileName")?.trim()
    if (!original.isNullOrEmpty() && original !in setOf(".", "..") &&
        original.none { it == '/' || it == '\\' || it.isISOControl() }) return original

    val name = field("fileName") ?: return null
    // Older cloud outputs only have a transport name. Never unwrap arbitrary text files.
    val suffix = ".download.txt"
    if (field("artifactId") != null && name.endsWith(suffix, ignoreCase = true) &&
        (field("previewMode") == null || cloudPreviewKind() == CLOUD_DOWNLOAD_ONLY)) {
        val candidate = name.dropLast(suffix.length)
        if (deliverableKind(candidate) == "压缩包") return candidate
    }
    return name
}

internal fun JSONObject.cloudLinkNames(): List<String> =
    listOfNotNull(cloudFileName(), field("fileName")).distinctBy { it.substringAfterLast('/').lowercase() }

internal fun JSONObject.cloudPreviewKind(): String? =
    CLOUD_DOWNLOAD_ONLY.takeIf { field("previewMode") == it }

internal fun JSONObject.cloudMimeType(name: String): String? = when {
    name.endsWith(".zip", ignoreCase = true) -> "application/zip"
    deliverableKind(name) == "压缩包" && field("mimeType")?.startsWith("text/") == true -> "application/octet-stream"
    else -> field("mimeType")
}

internal fun JSONObject.isCloudInlineImage(): Boolean {
    val name = cloudFileName().orEmpty()
    return cloudPreviewKind() == null && inlineDeliverable(name, cloudMimeType(name), field("sizeBytes")?.toLongOrNull())
}

internal fun JSONObject.isCloudInputThumbnail(): Boolean {
    val bytes = field("sizeBytes")?.toLongOrNull() ?: return false
    return bytes > 0 && isCloudInlineImage()
}

@Composable
internal fun CloudInputFileLabel(name: String, mimeType: String?, busy: Boolean, open: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier.clip(shape)
            .background(if (isLobsterInDarkTheme()) Color(0xFF383C49) else Color.White)
            .border(.5.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .heightIn(min = 44.dp)
            .clickable(enabled = !busy, onClick = open)
            .padding(10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        RemoteUserAttachmentIcon(name, mimeType)
        Text(name, Modifier.weight(1f, fill = false), maxLines = 2,
            overflow = TextOverflow.Ellipsis, style = LobsterTypography.SecondaryBody)
        if (busy) LobsterActivityIndicator()
    }
}

internal fun JSONObject.cloudArtifact(task: String): RemoteArtifact {
    val id = getString("artifactId")
    val name = cloudFileName() ?: id
    val version = getString("version")
    val file = RemoteArtifactVersion(version, id, version, name, cloudMimeType(name).orEmpty(),
        optString("sizeBytes"), optString("sha256"), optString("createdAt"), previewKind = cloudPreviewKind())
    return RemoteArtifact(id, task, name, version, version, "ready", "", null, file, null, null)
}

internal fun JSONObject.cloudQuestionExpiry(): Instant? = field("expiresAt")?.let { runCatching { Instant.parse(it) }.getOrNull() }

private val imageQuoteHeader = Regex(
    """^是否使用\s*(.+?)\s*生成一张\s*[^？?\n]+图片[？?]\s*本次最多使用\s*(\d+(?:\.\d+)?)\s*积分。?[ \t]*(?:$|[\r\n])"""
)

internal fun JSONObject.isAnsweredCloudQuestion() = field("status") == "answered"

internal fun JSONObject.cloudAnsweredSummary(translate: (String) -> String): String? {
    if (!isAnsweredCloudQuestion()) return null
    // Only shorten the known quote format. An answer can also be a refusal.
    val header = field("prompt").orEmpty().take(256).trim().replace("**", "")
    val quote = imageQuoteHeader.find(header)
    if (quote != null) {
        return translate("生成图片 · %s · 最多 %s 积分").format(quote.groupValues[1], quote.groupValues[2])
    }
    return header.lineSequence().first().ifBlank { translate("任务提问") }
}

internal fun JSONObject.cloudQuestionPending(run: JSONObject?, now: Instant): Boolean =
    run?.field("status") == "waiting_user" && run.field("id") != null && field("runId") == run.field("id") &&
        field("questionId") != null && field("version") != null && field("status") == "pending" && cloudQuestionExpiry()?.isAfter(now) == true

internal fun JSONObject.cloudQuestionStatus(now: Instant): String? = when (field("status")) {
    "answered" -> "已回答"
    "cancelled" -> "已取消"
    "expired" -> "问题已过期"
    "pending" -> "问题已过期".takeIf { cloudQuestionExpiry()?.isAfter(now) == false }
    else -> null
}

internal fun JSONObject.cloudAnswer(input: String, selected: Set<String>): JSONObject? {
    val text = input.trim()
    val policy = optJSONObject("inputPolicy")
    if (text.isEmpty() && selected.isEmpty() || text.isNotEmpty() && policy?.optBoolean("allowText", true) == false ||
        selected.size > 1 && policy?.optBoolean("multiple", true) == false) return null
    if (!cloudRows("options").mapNotNull { it.field("id") }.containsAll(selected)) return null
    return cloudObject("text" to text.ifEmpty { null }, "optionIds" to selected.takeIf { it.isNotEmpty() }?.let { JSONArray(it.sorted()) })
}

internal fun JSONObject.cloudSummary(): RemoteSessionSummary {
    val title = field("title").orEmpty()
    val status = optJSONObject("run")?.field("status")
    return RemoteSessionSummary(getString("id"), "", "", title,
        (field("latestMessagePreview") ?: field("preview"))?.trim()?.takeUnless { it == title.trim() }.orEmpty(), optString("updatedAt"),
        status)
}

internal const val SCHEDULE_CARD_SECTION = "scheduleCard"

internal data class CloudTimelineRow(val section: String, val key: String, val item: JSONObject, val files: List<JSONObject> = emptyList(),
    val steps: List<CloudTimelineRow> = emptyList(), val folded: List<CloudTimelineRow> = emptyList(),
    val runId: String? = item.field("runId"), val timestamps: List<Long> = emptyList(), val liveActivity: Boolean = false,
    val scheduleCard: ScheduleCardReference? = null, val isProcessMessage: Boolean = false)

private fun CloudTimelineRow.hasAnswerContent(body: String? = null): Boolean =
    item.optJSONObject("contentRef") != null || (body ?: item.cloudMessage().body).isNotBlank() ||
        files.isNotEmpty() || item.cloudRows("assets").isNotEmpty()

private fun CloudTimelineRow.isAssistantReply(): Boolean =
    section == "messages" && item.field("role") == "assistant" && item.optJSONObject("contentRef") == null &&
        item.field("status") != "error" && (files.isNotEmpty() || item.cloudMessage().body.isNotBlank())

private fun List<CloudTimelineRow>.answerStartIndex(): Int {
    val start = indexOfLast { it.section == "activity" } + 1
    if (start == 0 || this[start - 1].steps.none { it.section == "tools" }) return start
    // Progress can follow the last tool. Keep all blocks of the last consecutive reply together.
    var answer = start
    for (index in start until size) {
        if (!this[index].isAssistantReply()) break
        answer = index
    }
    return answer
}

private fun JSONObject.replacesCloudOutput(current: JSONObject): Boolean {
    val seq = field("firstSeq")?.toULongOrNull()
    val priorSeq = current.field("firstSeq")?.toULongOrNull()
    if (seq != null && priorSeq != null && seq != priorSeq) return seq > priorSeq
    if (field("artifactId") != null && field("artifactId") == current.field("artifactId")) {
        val version = field("version")?.toULongOrNull()
        val priorVersion = current.field("version")?.toULongOrNull()
        if (version != null && priorVersion != null && version != priorVersion) return version > priorVersion
    }
    // Loading older pages can append legacy files without sequence numbers.
    if (seq != priorSeq) return seq != null
    fun JSONObject.created() = field("createdAt")?.let { runCatching { Instant.parse(it) }.getOrNull() }
    return compareValues(created(), current.created()) > 0
}

// Rewrites can change artifact IDs. Resolve them before assigning files to messages or standalone rows.
private fun JSONObject.timelineOutputs(assistants: Map<String, JSONObject>): List<JSONObject> {
    val outputs = mutableListOf<JSONObject>()
    val positions = mutableMapOf<Pair<String, String>, Int>()
    for (file in optJSONObject("artifacts")?.cloudRows("items").orEmpty()) {
        val run = file.field("runId") ?: assistants[file.field("messageId")]?.field("runId")
        val name = file.cloudFileName()
        if (run == null || name == null) {
            outputs.add(file)
            continue
        }
        val index = positions.getOrPut(run to name) { outputs.size }
        if (index == outputs.size) outputs.add(file)
        else if (file.replacesCloudOutput(outputs[index])) outputs[index] = file
    }
    return outputs
}

internal fun JSONObject.cloudTimeline(): List<CloudTimelineRow> {
    val assistants = optJSONObject("messages")?.cloudRows("items").orEmpty()
        .filter { it.field("role") == "assistant" && it.field("messageId") != null }.associateBy { it.getString("messageId") }
    val assistantIds = assistants.keys
    val outputs = timelineOutputs(assistants)
    val filesByMessage = outputs
        .filter { it.field("messageId") in assistantIds }.groupBy { it.field("messageId") }
    val rows = mutableListOf<CloudTimelineRow>()
    val unassigned = mutableListOf<CloudTimelineRow>()
    for ((section, id) in listOf("messages" to "messageId", "tools" to "toolCallId", "questions" to "questionId", "artifacts" to "artifactId")) {
        val items = if (section == "artifacts") outputs else optJSONObject(section)?.cloudRows("items").orEmpty()
        items.forEach { item ->
            val key = item.field(id) ?: return@forEach
            if (section == "artifacts" && item.field("messageId") in assistantIds) return@forEach
            val files = if (section == "messages") filesByMessage[key].orEmpty() else emptyList()
            val row = CloudTimelineRow(section, section + "/" + key + (if (section == "artifacts") "/" + item.field("version") else ""), item, files)
            if (section == "artifacts" && item.field("runId") == null) unassigned.add(row) else rows.add(row)
        }
    }
    return rows.sortedBy { it.item.field("firstSeq")?.toLongOrNull() ?: Long.MAX_VALUE } + unassigned
}

private fun JSONObject.cloudConversationRows(): List<CloudTimelineRow> {
    val rows = cloudTimeline()
    val answers = mutableMapOf<String, String>()
    val toolRuns = mutableSetOf<String>()
    for (row in rows) {
        if (row.section == "tools" && row.runId != null) toolRuns.add(row.runId)
        // A file-only result after a tool must not move back onto folded progress text.
        if (row.section == "messages" && row.runId != null && row.item.field("role") == "assistant" &&
            (row.item.optJSONObject("contentRef") != null || row.item.cloudMessage().body.isNotBlank() ||
                row.files.isNotEmpty() && row.runId in toolRuns)) {
            answers[row.runId] = row.key
        }
    }
    val files = mutableMapOf<String, MutableList<JSONObject>>()
    for (row in rows) {
        val answer = answers[row.runId] ?: continue
        if (row.section == "artifacts") files.getOrPut(answer) { mutableListOf() }.add(row.item)
        else if (row.files.isNotEmpty()) files.getOrPut(answer) { mutableListOf() }.addAll(row.files)
    }
    return rows.mapNotNull { row ->
        when {
            row.section == "artifacts" && (row.runId == null || row.runId in answers) -> null
            row.section == "messages" && row.runId in answers -> row.copy(files = files[row.key].orEmpty())
            else -> row
        }
    }
}

internal fun JSONObject.nextCloudHistorySection(): String? =
    listOf("messages", "tools", "questions").firstOrNull { section ->
        optJSONObject(section)?.let { it.field("beforeCursor") ?: it.field("nextCursor") } != null
    }

internal fun JSONObject.liveToolLabel() = when (field("name")) {
    "read" -> "正在读取文件"
    "write" -> "正在写入文件"
    "edit" -> "正在修改文件"
    "cloud_search" -> "正在搜索网页"
    "cloud_web_fetch" -> "正在读取网页"
    "ask_user_question" -> "正在准备提问"
    "cloud_exec", "bash", "exec", "shell" -> "正在运行命令"
    else -> "正在调用工具"
}

internal fun JSONObject.isExecutingCloudTool() = field("status") == "running" && field("outcome") == null

internal fun JSONObject.cloudTimelineEntries(): List<CloudTimelineRow> {
    val entries = mutableListOf<CloudTimelineRow>()
    val sections = mutableListOf<CloudTimelineRow>()
    val steps = mutableListOf<CloudTimelineRow>()
    val run = optJSONObject("run")
    val timeline = cloudConversationRows()
    // Unassigned files, user messages, and questions are independent of a response.
    val lastResponseRow = timeline.lastOrNull { row ->
        when (row.section) {
            "messages" -> row.item.field("role") != "user"
            "artifacts" -> row.runId != null
            "tools" -> true
            else -> false
        }
    }
    var containsLastResponse = false
    var runId: String? = null
    val timestamps = mutableListOf<Long>()
    var userTime: Long? = null
    fun time(value: String?) = value?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

    fun flushSteps() {
        if (steps.isEmpty()) return
        val first = steps.first()
        sections += CloudTimelineRow("activity", "activity/" + first.key, first.item, steps = steps.toList(), runId = runId)
        steps.clear()
    }
    fun flushTurn() {
        flushSteps()
        val answerStart = sections.answerStartIndex()
        for (index in 0 until answerStart) {
            val row = sections[index]
            if (row.section == "messages") sections[index] = row.copy(isProcessMessage = true)
        }
        val live = run?.cloudActive() == true && (runId == run.field("id") || runId == null && containsLastResponse)
        val tail = sections.lastOrNull()
        if (live && tail?.section == "activity") {
            val hasRunningTool = tail.steps.any { it.section == "tools" && it.item.isExecutingCloudTool() }
            sections[sections.lastIndex] = tail.copy(liveActivity = run?.field("status") != "waiting_user" || hasRunningTool)
        }
        if (!live && answerStart in 1 until sections.size) {
            val first = sections.first()
            entries += CloudTimelineRow("process", "process/" + first.key, first.item, folded = sections.take(answerStart),
                timestamps = listOfNotNull(userTime) + timestamps)
            entries += sections.drop(answerStart)
        } else entries += sections
        sections.clear()
        timestamps.clear()
        userTime = null
        runId = null
        containsLastResponse = false
    }

    for (row in timeline) {
        val item = row.item
        val owner = item.field("runId")
        if (row.section == "questions" || row.section == "messages" && item.field("role") == "user" ||
            row.section == "artifacts" && owner == null) {
            flushTurn()
            entries += row
            if (row.section == "messages") userTime = time(item.field("createdAt"))
            continue
        }
        if (runId != null && owner != null && runId != owner) flushTurn()
        if (runId == null) runId = owner
        if (row === lastResponseRow) containsLastResponse = true
        listOf("createdAt", "startedAt", "finishedAt", "updatedAt").mapNotNullTo(timestamps) { time(item.field(it)) }
        when (row.section) {
            "tools" -> steps += row
            "messages" -> {
                val rawThoughts = item.cloudRows("blocks").filter {
                    it.field("type") == "thinking" && !it.field("text").isNullOrBlank()
                }
                val thoughts = if (rawThoughts.any { it.field("displayKind") == "summary" }) {
                    rawThoughts.filterNot { it.field("displayKind") == "activity" }
                } else rawThoughts
                thoughts.forEachIndexed { index, block ->
                    val previous = steps.lastOrNull()
                    if (block.field("displayKind") == "activity" && previous?.section == "thinking" &&
                        previous.runId == owner && previous.item.field("displayKind") == "activity" &&
                        previous.item.field("text")?.trim() == block.field("text")?.trim()
                    ) return@forEachIndexed
                    val id = block.field("blockId") ?: block.field("id") ?: index.toString()
                    steps += CloudTimelineRow("thinking", row.key + "/thinking/" + id, block, runId = owner)
                }
                if (row.hasAnswerContent()) {
                    flushSteps()
                    sections += row
                }
            }
            else -> { flushSteps(); sections += row }
        }
    }
    flushTurn()
    // Cards belong to the turn, outside the collapsible tool process. Never parse assistant text for actions.
    val task = optJSONObject("task")?.field("id") ?: return entries
    val cards = timeline.mapNotNull { row ->
        if (row.section != "tools") return@mapNotNull null
        val card = ScheduleCardReference.from(task, row.item) ?: return@mapNotNull null
        CloudTimelineRow(SCHEDULE_CARD_SECTION, "$SCHEDULE_CARD_SECTION/${card.run}/${card.call}", row.item, scheduleCard = card)
    }
    if (cards.isEmpty()) return entries
    val grouped = cards.groupBy { it.runId }
    val ends = entries.associateBy { it.runId }
    return buildList {
        for (entry in entries) {
            add(entry)
            if (entry === ends[entry.runId]) grouped[entry.runId]?.let { addAll(it) }
        }
    }
}

/** Maps each runId to the last visible assistant message row key that can host the turn's footer credits. */
internal fun JSONObject.cloudLastVisibleAssistantKeyByRun(entries: List<CloudTimelineRow>): Map<String, String> {
    val currentRunId = optJSONObject("run")?.field("id")
    val result = mutableMapOf<String, String>()
    for (entry in entries) {
        if (entry.section != "messages" || entry.isProcessMessage) continue
        val item = entry.item
        if (item.field("role") != "assistant" || item.optJSONObject("contentRef") != null) continue
        if (item.cloudMessage().body.isBlank()) continue
        val owner = entry.runId ?: item.field("runId") ?: currentRunId ?: continue
        result[owner] = entry.key
    }
    return result
}

internal fun JSONObject.cloudToolTitle(run: JSONObject?, translate: (String) -> String): String {
    val name = field("name")
    val title = when (name) {
        "read" -> translate("读取文件")
        "write", "edit" -> translate("更新文件")
        "cloud_search" -> translate("联网搜索")
        "cloud_web_fetch" -> translate("读取网页")
        "ask_user_question" -> translate("询问用户")
        "cloud_exec", "bash", "exec", "shell" -> translate("运行命令")
        else -> ScheduleAgentOperation.entries.firstOrNull { it.tool == name }?.label ?: name ?: translate("工具调用")
    }
    val state = cloudToolStatus(run)
    if (isExecutingCloudTool() && run?.field("status") == "running" && liveToolLabel() != "正在调用工具") {
        return translate(liveToolLabel())
    }
    if (state == "已完成") return title
    return listOfNotNull(title, state?.let(translate)).joinToString(" · ")
}

internal fun JSONObject.cloudToolStatus(run: JSONObject?): String? {
    val status = field("status")
    return when (val outcome = field("outcome")) {
        "not_started" -> "未开始"
        "unknown" -> "结果待核对"
        else -> cloudStatus(outcome)?.title ?: if (run?.cloudActive() == false && status in setOf("queued", "running", "waiting_user"))
            "任务已结束，工具结果未确认" else cloudStatus(status)?.title
    }
}

internal fun JSONObject.cloudToolInputText(): String? =
    cloudRows("blocks").firstOrNull { it.field("type") == "tool_input" }?.field("text") ?: field("inputSummary")

internal fun JSONObject.cloudToolOutputText(): String? =
    cloudRows("blocks").firstOrNull { it.field("type") == "tool_output" }?.field("text") ?: field("outputSummary")

internal fun JSONObject.cloudToolContentRef(part: String): JSONObject? {
    val callId = field("toolCallId")
    return cloudRows("blocks").firstOrNull { block ->
        block.field("type") == "tool_$part" && (callId == null || block.field("toolCallId") in setOf(null, callId))
    }?.optJSONObject("contentRef")
}

internal fun JSONObject.cloudToolDetails(): String {
    val summary = field("summary")?.takeUnless { it in setOf("Tool failed", "Tool completed", "Tool did not start",
        "Outcome awaiting reconciliation", "Search outcome unknown; execution stopped for reconciliation", "Running " + field("name").orEmpty()) }
    return listOfNotNull(cloudToolInputText(), cloudToolOutputText(), summary, field("reason")).joinToString("\n")
}

internal fun cloudQueueLabel(info: JSONObject?, translate: (String) -> String): String {
    val reason = info?.field("reason")
    if (reason == "SANDBOX_STARTING") return translate("云端正在为任务做准备")
    if (reason == "SANDBOX_RECOVERING") return translate("正在等待云端服务恢复")
    val ahead = (info?.opt("aheadInScope") as? Number)?.toString()?.toLongOrNull()
    if (ahead == 1L) return translate("你还有 1 个任务排在前面")
    if (ahead != null && ahead > 1) return translate("你还有 %d 个任务排在前面").format(ahead)
    return translate(when (reason) {
        "CONCURRENCY_LIMIT", "SANDBOX_IN_USE" -> "正在等待其他任务结束"
        "SANDBOX_RESOURCE_LIMIT" -> "云端正忙，任务已排队"
        else -> "排队中"
    })
}

internal fun cloudStatus(status: String?): RemoteSessionStatusPresentation? {
    val label = when (status) {
        "queued" -> "排队中"
        "preparing", "starting_sandbox" -> "正在准备"
        "persisting" -> "正在保存"
        "reconciling" -> "正在核对结果"
        "starting", "running" -> "执行中"
        "waiting_user" -> "待回答"
        "succeeded" -> "已完成"
        "failed" -> "执行失败"
        "cancelling" -> "正在停止"
        "cancelled" -> "已停止"
        else -> return null
    }
    return RemoteSessionStatusPresentation(label, when (status) {
        "failed" -> RemoteSessionStatusPresentation.Tone.WARNING
        "succeeded" -> RemoteSessionStatusPresentation.Tone.SUCCESS
        "running", "starting" -> RemoteSessionStatusPresentation.Tone.ACTIVE
        else -> RemoteSessionStatusPresentation.Tone.NEUTRAL
    })
}

@Composable
internal fun CloudArtifactButton(item: JSONObject, videoName: String? = null, busy: Boolean = false, percent: Int? = null, onShare: (() -> Unit)? = null, onDownload: () -> Unit) {
    val name = videoName ?: item.cloudFileName() ?: L10n.source("文件")
    ConversationFileCard(name, item.field("sizeBytes")?.toLongOrNull(), busy = busy, percent = percent, mimeType = videoName?.let(DownloadedVideo::mime) ?: item.cloudMimeType(name), onShare = onShare, onOpen = onDownload)
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun ConversationFileCard(name: String, sizeBytes: Long?, status: String? = null, enabled: Boolean = true, busy: Boolean = false, percent: Int? = null, mimeType: String? = null, contextMenu: Boolean = true, shareLabel: String = L10n.source("分享文件"), remoteState: RemoteArtifactPresentation.DisplayState? = null, onShare: (() -> Unit)? = null, onOpen: () -> Unit) {
    val dark = isLobsterInDarkTheme()
    val compact = LocalCompactFileCard.current
    val size = sizeBytes?.takeIf { it > 0 }?.let { RemoteArtifactPresentation.fileSize(it, L10n.languageTag.startsWith("en")) }
    val transfer = if (percent != null) L10n.source("正在下载 %d%%").format(percent) else L10n.source("正在下载…")
    val detail = listOfNotNull(L10n.source(deliverableKind(name, mimeType)), if (busy) transfer else status ?: size).joinToString(" · ")
    val shape = RoundedCornerShape(if (compact) 12.dp else 16.dp)
    var menu by remember(name) { mutableStateOf(false) }
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    Box {
        Surface(modifier = Modifier.fillMaxWidth(), shape = shape,
            color = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface,
            border = androidx.compose.foundation.BorderStroke(.75.dp, if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder)) {
            Row(Modifier.combinedClickable(enabled = enabled && !busy, role = androidx.compose.ui.semantics.Role.Button,
                onClick = onOpen, onLongClick = if (contextMenu) ({ menu = true }) else null).padding(start = if (compact) 10.dp else 12.dp, end = if (compact) 8.dp else 10.dp,
                top = if (compact) 8.dp else 11.dp, bottom = if (compact) 8.dp else 11.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (compact) 10.dp else 12.dp)) {
                ArtifactFileIcon(name, compact, mimeType)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(if (compact) 2.dp else 3.dp)) {
                    ArtifactTitle(name, Modifier.fillMaxWidth(), if (compact) 13.5f else 15f)
                    Text(detail, style = LobsterTypography.Caption.copy(fontSize = if (compact) 11.5.sp else 12.5.sp), maxLines = 1,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (busy) LobsterActivityIndicator()
                else if (onShare != null) IconButton(onClick = onShare, modifier = Modifier.size(36.dp), enabled = enabled) {
                    LobsterIcon(LobsterIconName.Share, if (compact) 13.5.dp else 15.dp, tint = supportingIconColor(), contentDescription = shareLabel)
                } else if (remoteState == RemoteArtifactPresentation.DisplayState.DesktopOnly) {
                    LobsterIcon(LobsterIconName.Computer, 15.dp, tint = supportingIconColor())
                } else if (remoteState == null) Box(Modifier.size(30.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape), contentAlignment = Alignment.Center) {
                    LobsterIcon(LobsterIconName.ArrowUp, 13.dp, modifier = Modifier.rotate(45f), tint = supportingIconColor())
                }
            }
        }
        LobsterActionMenu(menu, { menu = false }) {
            if (onShare != null) {
                LobsterActionMenuItem(L10n.source("预览文件"), LobsterIconName.DocumentText) { menu = false; onOpen() }
                LobsterActionMenuItem(L10n.source("分享文件"), LobsterIconName.Share) { menu = false; onShare() }
            }
            LobsterActionMenuItem(L10n.source("复制文件名"), LobsterIconName.Copy) {
                clipboard.setText(androidx.compose.ui.text.AnnotatedString(name))
                menu = false
            }
        }
    }
}

@Composable
internal fun CloudDrawerTaskActions(
    ws: CloudWorkspace, row: JSONObject, busy: Boolean,
    onDelete: ((JSONObject) -> Unit)?, content: @Composable () -> Unit,
) {
    val parent = LocalSessionListDeletionActions.current
    val actions = onDelete?.let { delete ->
        SessionListDeletionActions(
            scopeKey = listOf(parent?.scopeKey, ws, ws.api.environment, ws.api.identity, row.field("version"), row.optJSONObject("run")?.cloudActive()),
            unavailableReason = {
                val reason = if (busy) "暂时无法完成操作，请稍后重试" else ws.listDeletionReason(row)
                reason?.let { L10n.source(it) }
            },
            delete = { delete(row) }, analyticsEntry = "drawer",
            confirmationMessage = L10n.source("删除后将无法再查看这个云端任务的聊天记录"),
        )
    }
    CompositionLocalProvider(LocalSessionListDeletionActions provides actions, content = content)
}

@Composable
internal fun CloudDrawerTasks(
    ws: CloudWorkspace, active: Boolean, selectedId: String?,
    onOpen: (String) -> Unit, onRetry: () -> Unit, onMore: () -> Unit,
    busy: Boolean = false, onDelete: ((JSONObject) -> Unit)? = null,
) {
    val auxiliary = if (isLobsterInDarkTheme()) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 20.dp)
            .semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(11.dp)) {
            Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.requiredSize(36.dp).background(drawerPalette().selectedSurface, CircleShape),
                    contentAlignment = Alignment.Center) {
                    LobsterIcon(LobsterIconName.Cloud, 18.dp, tint = supportingIconColor())
                }
            }
            DrawerGroupTitle(L10n.source("云端任务"))
        }
        val now by produceState(java.time.Instant.now(), active) {
            while (active) { value = java.time.Instant.now(); kotlinx.coroutines.delay(30_000) }
        }
        DrawerDatedRows(ws.tasks, now, { it.cloudSummary() }) { row ->
            val id = row.getString("id")
            key(id) {
                CloudDrawerTaskActions(ws, row, busy, onDelete) {
                    DrawerRecentTaskRow(title = row.field("title") ?: L10n.source("未命名会话"), selected = id == selectedId,
                        loading = row.optJSONObject("run")?.field("status") in cloudDrawerLoadingStates,
                        needsAttention = row.cloudSummary().needsDrawerAttention, session = row.cloudSummary(), active = active) { onOpen(id) }
                }
            }
        }
        val failed = ws.listError || ws.api.environment == null && ws.discoveryError
        val loading = ws.listBusy || ws.discovering
        if (ws.tasks.isEmpty() && ws.cursor == null) {
            Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (failed || ws.tasksLoaded) {
                    Box(Modifier.size(44.dp).background(auxiliary, CircleShape).border(.5.dp, drawerPalette().separator, CircleShape),
                        contentAlignment = Alignment.Center) {
                        LobsterIcon(if (failed) LobsterIconName.AlertCircle else LobsterIconName.Cloud, 22.dp, tint = supportingIconColor())
                    }
                }
                when {
                    failed -> {
                        Text(L10n.source("暂时无法加载云端任务，请重试"), style = LobsterTypography.SecondaryBody,
                            color = drawerPalette().secondary, textAlign = TextAlign.Center)
                        val shape = RoundedCornerShape(10.dp)
                        TextButton(onClick = onRetry, enabled = !loading, modifier = Modifier.heightIn(min = 44.dp)
                            .background(auxiliary, shape).border(.5.dp, drawerPalette().separator, shape),
                            contentPadding = PaddingValues(horizontal = 16.dp)) {
                            if (loading) LobsterActivityIndicator() else LobsterIcon(LobsterIconName.Refresh, 14.dp)
                            Spacer(Modifier.width(6.dp))
                            Text(L10n.source("重试"), style = LobsterTypography.Emphasis, color = drawerPalette().primary)
                        }
                    }
                    loading && !ws.tasksLoaded -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        LobsterActivityIndicator()
                        Text(L10n.source("正在同步任务…"), style = LobsterTypography.SecondaryBody, color = drawerPalette().secondary)
                    }
                    ws.tasksLoaded -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(L10n.source("暂无云端任务"), style = LobsterTypography.Emphasis)
                        Text(L10n.source("在首页发起对话即可创建任务"), style = LobsterTypography.Caption,
                            textAlign = TextAlign.Center, color = drawerPalette().secondary)
                    }
                }
            }
        } else if (failed || ws.cursor != null) {
            if (failed) Text(L10n.source("暂时无法加载云端任务，请重试"), modifier = Modifier.padding(start = 10.dp, top = 4.dp),
                style = LobsterTypography.SecondaryBody, color = drawerPalette().secondary)
            DrawerPageButton(if (failed) "重试" else "显示更多", loading, if (failed) onRetry else onMore)
        }
    }
}

internal val cloudDrawerLoadingStates = setOf("preparing", "queued", "starting", "running", "cancelling", "reconciling", "persisting")

internal fun CloudWorkspace.shareRows(): List<ConversationShareRow> =
    snapshot?.cloudShareRows(originalFiles, runs).orEmpty()

internal fun JSONObject.cloudShareRows(
    originalFiles: Map<String, List<JSONObject>>,
    runs: Map<String, JSONObject>,
): List<ConversationShareRow> {
    val run = optJSONObject("run")
    return cloudTimelineEntries().mapNotNull { row ->
        if (row.section != "messages" || row.isProcessMessage) return@mapNotNull null
        val item = row.item
        val message = item.cloudMessage()
        val user = message.role == "user"
        if (!user && (message.role != "assistant" || !row.hasAnswerContent(message.body))) return@mapNotNull null
        val ownerRun = if (message.runId == null || message.runId == run?.field("id")) run else runs[message.runId]
        if (!user && ownerRun?.cloudActive() == true) return@mapNotNull null
        val refs = item.cloudRows("assets")
        val originals = originalFiles[message.id].orEmpty()
        val inputs = refs.mapNotNull { ref -> originals.firstOrNull { file ->
            listOf("assetId", "version", "sha256").all { file.field(it) == ref.field(it) }
        } }
        fun block(file: JSONObject, input: Boolean) = RemoteContentBlock(
            if (input) "attachment" else "artifact", null, file.cloudFileName(),
            blockId = (file.field("assetId").takeIf { input } ?: file.field("artifactId")) + "/" + file.field("version"),
            artifactId = file.field("artifactId"), assetId = file.field("assetId"), version = file.field("version"),
            mimeType = file.field("mimeType"), sizeBytes = file.field("sizeBytes"))
        val blocks = message.blocks + inputs.map { block(it, true) } + row.files.map { block(it, false) }
        val eligible = blocks.isNotEmpty() && item.optJSONObject("contentRef") == null && inputs.size == refs.size &&
            (user || ownerRun?.field("status") in setOf("failed", "succeeded", "cancelled"))
        ConversationShareRow(message.id, listOf(message.copy(blocks = blocks)), user, eligible)
    }
}

internal fun JSONObject?.cloudPickerRows(): List<JSONObject> {
    val models = this?.cloudRows("models").orEmpty()
    val available = models.mapNotNull { it.field("presetId") }.toSet()
    val disabled = this?.cloudRows("unavailablePresets").orEmpty().filter {
        it.field("displayName") != null && it.field("presetId") != null && it.field("presetId") !in available
    }.distinctBy { it.field("presetId") }
    return (disabled + models).sortedBy {
        when (it.field("presetId")) { "balanced" -> 0; "ultimate" -> 1; else -> 2 }
    }
}

internal fun JSONObject?.cloudReplyModel(legacy: String?): String? {
    val model = this?.optJSONObject("selection")?.optJSONObject("model") ?: return legacy
    val resolved = model.field("resolvedModelLabel")?.trim()
    val display = model.field("displayName") ?: return resolved ?: legacy
    if (model.field("presetId") == null) return resolved ?: legacy ?: display
    return if (resolved == null) display else "$display（$resolved）"
}
