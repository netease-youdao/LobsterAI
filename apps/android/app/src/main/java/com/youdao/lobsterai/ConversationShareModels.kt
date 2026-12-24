package com.youdao.lobsterai

import java.math.BigInteger

internal data class ConversationShareRow(val id: String, val messages: List<RemoteMessageItem>, val isUser: Boolean, val eligible: Boolean)
internal data class ConversationShareBlock(val id: String, val text: String = "", val markdown: Boolean = false, val image: String? = null, val fileName: String? = null)
internal data class ConversationShareMessage(val id: String, val isUser: Boolean, val blocks: List<ConversationShareBlock>)
internal data class ConversationShareRequest(val session: RemoteSessionSummary, val rows: List<ConversationShareRow>, val initial: Set<String>)

internal object ConversationShareSelection {
    private val visible = setOf("text", "markdown", "attachment", "artifact", "error", "notice")
    private val process = setOf("thinking", "tool_input", "tool_output", "tool")
    private val known = visible + process
    private fun isProcessOnly(message: RemoteMessageItem) = message.blocks.isNotEmpty() && message.blocks.all { it.type in process }
    fun blocks(message: RemoteMessageItem) = message.blocks.filter { it.type in visible && !RemoteConversationTimeline.isLegacyUpgradePlaceholder(it) }
    fun rows(messages: List<RemoteMessageItem>, session: RemoteSessionSummary, earlier: Boolean, partial: Boolean): List<ConversationShareRow> {
        val entries = RemoteConversationTimeline.entries(messages, emptyList())
        var previous: RemoteMessageItem? = null
        return entries.mapNotNull { entry ->
            val values = when (entry) {
                is RemoteConversationEntry.Message -> listOf(entry.value)
                is RemoteConversationEntry.Response -> entry.values
                else -> return@mapNotNull null
            }
            val first = values.first()
            val boundary = previous
            previous = values.last()
            val ordinals = (listOfNotNull(boundary) + values).map { it.displayOrdinal ?: it.ordinal }
            val gap = ordinals.zipWithNext().any { (a, b) -> runCatching { BigInteger(a) + BigInteger.ONE != BigInteger(b) }.getOrDefault(true) }
            val incomplete = earlier && first.role != "user" && (boundary == null || gap)
            val eligible = !partial && !incomplete && !RemoteActivityPresentation.isActive(values, session, RemoteActivityPresentation.latestUserMessage(messages)) && values.all { value ->
                // Ended runs may retain streaming process fragments. They are not exported;
                // the active-response guard still blocks live or unknown runs.
                !value.isReference && value.contentState == "complete" && (value.status != "streaming" || isProcessOnly(value)) &&
                    value.blocks.all { it.type in known && !RemoteConversationTimeline.isLegacyUpgradePlaceholder(it) } &&
                    (value.preview.isEmpty() || blocks(value).isNotEmpty() || value.blocks.isNotEmpty())
            }
            if (values.none { blocks(it).isNotEmpty() || it.preview.isNotBlank() }) null
            else ConversationShareRow(first.id, values, first.role == "user", eligible)
        }
    }
    fun defaults(rows: List<ConversationShareRow>, messageId: String): Set<String> {
        val index = rows.indexOfFirst { row -> row.messages.any { it.id == messageId } }
        if (index < 0 || !rows[index].eligible) return emptySet()
        return buildSet {
            add(rows[index].id)
            if (!rows[index].isUser && index > 0 && rows[index-1].isUser && rows[index-1].eligible) {
                val a = rows[index-1].messages.first().runId; val b = rows[index].messages.first().runId
                if (a == null || b == null || a == b) add(rows[index-1].id)
            }
        }
    }
    fun preview(row: ConversationShareRow) = ConversationShareMessage(row.id, row.isUser,
        row.messages.flatMap { message ->
            val content = blocks(message)
            if (isProcessOnly(message)) emptyList()
            else if (content.isEmpty()) listOf(ConversationShareBlock("${message.id}:preview", message.preview))
            else content.mapIndexed { index, block ->
                ConversationShareBlock("${message.id}:${block.blockId ?: index}",
                    block.text ?: if (block.contentRef != null) message.preview.ifBlank { shareText("完整内容将在生成时加载", "Full content loads when generating") } else "",
                    markdown = !row.isUser && block.type in setOf("text", "markdown", "notice", "error"),
                    fileName = if (block.type in setOf("attachment", "artifact")) block.name ?: shareText("文件", "File") else null)
            }
        })
}

internal data class ConversationShareGeometry(val height: Int) {
    init { require(height in 1..32000) { "too_large" } }
    val scale = if (height * 2 <= 32000 && 540L * height * 4 <= 24_000_000) 2 else 1
    val pixelWidth = 540 * scale
    val pixelHeight = height * scale
    val strips get() = (0 until height step 600).map { it until minOf(it + 600, height) }
}

// Ignore isolated specks on an empty frame, but keep light, saturated colors.
internal fun hasShareHeader(pixels: IntArray): Boolean {
    var visiblePixels = 0
    for (argb in pixels) {
        val minChannel = minOf(argb shr 16 and 255, argb shr 8 and 255, argb and 255)
        if (argb ushr 24 >= 200 && minChannel < 200) {
            if (++visiblePixels >= 16) return true
        }
    }
    return false
}
