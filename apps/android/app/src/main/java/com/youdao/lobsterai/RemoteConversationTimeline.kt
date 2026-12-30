package com.youdao.lobsterai

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal data class RemoteConversationScrollAnchor(
    val messageId: String, val entryKey: String, val entryIndex: Int,
    val listIndex: Int, val scrollOffset: Int,
)

internal sealed interface RemoteConversationEntry {
    val key: String
    val messageIds: List<String> get() = when (this) {
        is Message -> listOf(value.id)
        is Response -> values.map { it.id }
        is Tools, is ModelChange, is PendingUser -> emptyList()
    }
    data class PendingUser(
        override val key: String, val sessionId: String, val text: String, val attachmentCount: Int, val isCreate: Boolean,
    ) : RemoteConversationEntry
    data class ModelChange(val notice: RemoteLocalModelChanges.Notice) : RemoteConversationEntry {
        override val key = "model-change:${notice.id}"
    }
    data class Message(val value: RemoteMessageItem) : RemoteConversationEntry {
        override val key: String = "message:${value.id}"
    }
    data class Response(val values: List<RemoteMessageItem>) : RemoteConversationEntry {
        override val key: String = "response:${values.first().id}"
    }
    data class Tools(val anchorId: String, val values: List<RemoteToolState>) : RemoteConversationEntry {
        override val key: String = "tools:$anchorId"
    }
}

internal object RemoteConversationArtifacts {
    fun blocks(messages: List<RemoteMessageItem>): List<RemoteContentBlock> {
        val seen = mutableSetOf<String>()
        return messages.flatMap { message ->
            if (message.role == "user") return@flatMap emptyList()
            message.blocks.filter { block ->
                val identity = block.artifactId?.let { id ->
                    if (block.referenceMode == "pinned") "$id:${block.artifactVersion}" else id
                } ?: block.blockId
                    ?: listOf(block.name, block.artifactVersion, block.assetId).joinToString(":")
                block.type == "artifact" && seen.add(identity)
            }
        }
    }
}

internal object RemoteConversationTimeline {
    /** Only long earlier turns fold. The user question and deliverables remain in the transcript. */
    fun earlierLongTurns(entries: List<RemoteConversationEntry>): Set<String> =
        entries.filterIsInstance<RemoteConversationEntry.Response>().dropLast(2).filter { turn ->
            turn.values.sumOf { maxOf(it.body.length, it.blocks.sumOf { block -> block.text?.length ?: 0 }) } >= 3_000
        }.mapTo(hashSetOf()) { it.key }

    fun isVisible(message: RemoteMessageItem): Boolean =
        !isLegacyUpgradePlaceholder(message) &&
            (message.isReference || message.blocks.isEmpty() || message.blocks.any { it.type != "tool" })

    @Suppress("UNUSED_PARAMETER")
    fun entries(messages: List<RemoteMessageItem>, tools: List<RemoteToolState>,
                modelChanges: List<RemoteLocalModelChanges.Notice> = emptyList(),
                pendingUser: RemoteConversationEntry.PendingUser? = null,
                placementResponseId: String? = null): List<RemoteConversationEntry> {
        val visible = messages.filter(::isVisible)
        val groups = mutableListOf<MutableList<RemoteMessageItem>>()
        visible.forEach { message ->
            val previous = groups.lastOrNull()?.lastOrNull()
            val groupRun = groups.lastOrNull()?.firstNotNullOfOrNull { it.runId }
            val sameResponse = message.id != placementResponseId && previous != null && !previous.isReference && !message.isReference &&
                previous.role != "user" && message.role != "user" &&
                (groupRun == null || message.runId == null || groupRun == message.runId)
            if (sameResponse) {
                groups.last().add(message)
            } else groups.add(mutableListOf(message))
        }
        val entries = groups.map { group ->
            if (group.first().isReference || group.first().role == "user") RemoteConversationEntry.Message(group.single())
            else RemoteConversationEntry.Response(group)
        }
        if (modelChanges.isEmpty() && pendingUser == null) return entries
        val result = mutableListOf<RemoteConversationEntry>()
        var noticeIndex = 0
        entries.forEach { entry ->
            val first = when (entry) {
                is RemoteConversationEntry.Message -> entry.value
                is RemoteConversationEntry.Response -> entry.values.first()
                else -> null
            }
            val ordinal = first?.let { it.displayOrdinal ?: it.ordinal }
            while (noticeIndex < modelChanges.size && ordinal != null &&
                RemoteMessageMerge.numericOrder(modelChanges[noticeIndex].afterOrdinal, ordinal) == -1) {
                result += RemoteConversationEntry.ModelChange(modelChanges[noticeIndex++])
            }
            result += entry
        }
        result += modelChanges.drop(noticeIndex).map { RemoteConversationEntry.ModelChange(it) }
        if (pendingUser != null) {
            val index = result.indexOfFirst {
                it is RemoteConversationEntry.Response && (pendingUser.isCreate || placementResponseId in it.messageIds)
            }
            result.add(if (index >= 0) index else result.size, pendingUser)
        }
        return result
    }

    fun isLegacyUpgradePlaceholder(block: RemoteContentBlock): Boolean =
        (block.type == "text" || block.type == "markdown") &&
            block.text?.trim() == "请升级 App 查看完整内容"

    private fun isLegacyUpgradePlaceholder(message: RemoteMessageItem): Boolean =
        message.blocks.isNotEmpty() && message.blocks.all(::isLegacyUpgradePlaceholder)

    fun hasTerminalResponseContent(message: RemoteMessageItem): Boolean {
        if (message.status == "error") return true
        return message.blocks.filterNot(::isLegacyUpgradePlaceholder).any { block ->
            block.type == "error" || ((block.type == "text" || block.type == "markdown") &&
                (block.contentRef != null || !block.text.isNullOrBlank()))
        }
    }

    fun groupsThinkingBlocks(messages: List<RemoteMessageItem>): Boolean =
        messages.sumOf { message -> message.blocks.count { it.type == "thinking" } } > 1

    fun displayedMessages(
        messages: List<RemoteMessageItem>, activityBlocks: Set<RemoteResponseBlock>,
    ): List<RemoteMessageItem> =
        if (activityBlocks.isEmpty()) messages else messages.filter { message ->
            message.contentState == "desktop_only" || message.blocks.isEmpty() ||
                message.status == "streaming" || message.blocks
                    .filterNot(::isLegacyUpgradePlaceholder).any { RemoteResponseBlock(message.id, it) !in activityBlocks }
        }

    fun containsProjectedResponse(messages: List<RemoteMessageItem>): Boolean = messages.any { message ->
        !message.isReference && (message.role == "assistant" || message.role == "tool" || message.status == "error" ||
            message.blocks.any { it.type == "error" })
    }

    fun mergeTools(current: List<RemoteToolState>, incoming: List<RemoteToolState>): List<RemoteToolState> {
        val byId = current.associateByTo(linkedMapOf()) { it.id }
        incoming.forEach { tool ->
            val previous = byId[tool.id]
            if (previous == null || compareRevision(tool.revision, previous.revision) >= 0) byId[tool.id] = tool
        }
        return byId.values.toList()
    }

    fun copyText(message: RemoteMessageItem): String = message.blocks
        .filter { it.type == "text" || it.type == "markdown" }
        .mapNotNull { it.text }
        .joinToString("\n\n")
        .ifBlank { message.preview }
        .trim()

    private val timeFormatter = DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm", Locale.CHINA)
    fun messageTime(value: String, zone: ZoneId = ZoneId.systemDefault()): String =
        runCatching { timeFormatter.withZone(zone).format(Instant.parse(value)) }.getOrDefault("时间未知")

    private fun compareRevision(left: String, right: String): Int {
        val a = left.trimStart('0').ifEmpty { "0" }
        val b = right.trimStart('0').ifEmpty { "0" }
        return if (a.length != b.length) a.length.compareTo(b.length) else a.compareTo(b)
    }
}
