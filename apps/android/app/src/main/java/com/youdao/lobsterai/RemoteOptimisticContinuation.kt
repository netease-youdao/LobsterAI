package com.youdao.lobsterai

import com.youdao.lobsterai.RemoteMessageMerge.numericOrder

/** A receipt, user message and response can arrive independently. Old reply updates are not acknowledgements. */
internal data class RemoteOptimisticContinuation(
    val sessionId: String,
    val text: String,
    val attachmentIds: Set<String>,
    val baselineUserMessageIds: Set<String>,
    val baselineResponseMessageIds: Set<String>,
    val baselineRunId: String?,
    val baselineDisplayOrdinal: String? = null,
    val commandId: String? = null,
    val runId: String? = null,
    val submissionId: String = java.util.UUID.randomUUID().toString(),
) {
    fun effectiveRunId(messages: List<RemoteMessageItem>): String? = runId ?: commandId?.let { command ->
        messages.firstNotNullOfOrNull {
            if (!it.isReference && it.commandId == command && it.id !in baselineUserMessageIds &&
                it.id !in baselineResponseMessageIds) it.runId else null
        }
    }

    private fun authoritativeResponse(messages: List<RemoteMessageItem>, visibleOnly: Boolean = false): RemoteMessageItem? {
        val expected = effectiveRunId(messages)
        return messages.filter {
            !it.isReference && it.role != "user" && !isPreviousResponse(it) &&
                (!visibleOnly || RemoteConversationTimeline.isVisible(it)) &&
                (if (commandId != null && it.commandId != null) it.commandId == commandId
                 else expected != null && it.runId == expected)
        }.earliestDisplay()
    }

    private fun afterBaseline(message: RemoteMessageItem) =
        baselineDisplayOrdinal == null || numericOrder(ordinal(message), baselineDisplayOrdinal) == 1

    // The server's user row supplies the turn boundary for anonymous fragments.
    // Only defer new fragments for display; the sync cache retains every revision.
    private fun deferredUntilUser(message: RemoteMessageItem): Boolean =
        !message.isReference && message.role != "user" && message.runId == null && message.commandId == null &&
            message.id !in baselineResponseMessageIds && afterBaseline(message)

    fun messagesForDisplay(messages: List<RemoteMessageItem>): List<RemoteMessageItem> =
        if (projectedUser(messages) == null) messages.filterNot(::deferredUntilUser) else messages

    fun placementResponseId(messages: List<RemoteMessageItem>): String? {
        if (projectedUser(messages) != null) return null
        authoritativeResponse(messages, visibleOnly = true)?.let { return it.id }
        if (effectiveRunId(messages) != null) return null
        val users = messages.filter { !it.isReference && it.role == "user" && it.id !in baselineUserMessageIds }
        return messages.filter { reply ->
            !reply.isReference && reply.role != "user" && !isPreviousResponse(reply) && !deferredUntilUser(reply) &&
                RemoteConversationTimeline.isVisible(reply) && afterBaseline(reply) &&
                (commandId == null || reply.commandId == null || reply.commandId == commandId) &&
                users.none { user ->
                    (reply.runId != null && reply.runId == user.runId) ||
                        (afterBaseline(user) && numericOrder(ordinal(user), ordinal(reply)) != 1)
                }
        }.earliestDisplay()?.id
    }

    fun projectedUser(messages: List<RemoteMessageItem>): RemoteMessageItem? {
        val candidates = messages.filter { !it.isReference && it.role == "user" && it.id !in baselineUserMessageIds }
        if (commandId != null) candidates.firstOrNull { it.commandId == commandId }?.let { return it }
        val expected = effectiveRunId(messages)
        val compatible = candidates.filter {
            !(commandId != null && it.commandId != null && commandId != it.commandId) &&
                !(expected != null && it.runId != null && expected != it.runId)
        }
        if (expected != null) compatible.firstOrNull { it.runId == expected }?.let { return it }
        // Some desktop versions omit commandId and project the new run before its receipt.
        compatible.filter {
            it.commandId == null && (it.runId == null || it.runId != baselineRunId) &&
                afterBaseline(it) &&
                text.isNotBlank() && it.blocks.filter { block -> block.type in setOf("text", "markdown") }.mapNotNull { block -> block.text }
                    .joinToString("\n\n").ifEmpty { it.preview }.trim() == text.trim()
        }.singleOrNull()?.let { return it }
        val response = authoritativeResponse(messages) ?: return null
        val nearest = compatible.filter { it.commandId == null && it.runId == null && afterBaseline(it) &&
            numericOrder(ordinal(it), ordinal(response)) == -1
        }.reduceOrNull { best, item -> if (numericOrder(ordinal(best), ordinal(item)) == -1) item else best } ?: return null
        return nearest.takeUnless { user -> candidates.any {
            numericOrder(ordinal(it), ordinal(user)) == 1 && numericOrder(ordinal(it), ordinal(response)) == -1
        } }
    }

    fun isPreviousResponse(message: RemoteMessageItem): Boolean = message.role != "user" &&
        (message.id in baselineResponseMessageIds ||
            (baselineRunId != null && message.runId == baselineRunId && message.runId != runId))

    fun hasResponse(messages: List<RemoteMessageItem>): Boolean {
        val user = projectedUser(messages)
        val expectedRunId = effectiveRunId(messages) ?: user?.runId
        return messages.any { message ->
            if (message.isReference || message.role == "user" || isPreviousResponse(message)) return@any false
            if (commandId != null && message.commandId != null) return@any commandId == message.commandId
            if (expectedRunId != null && message.runId != null) return@any expectedRunId == message.runId
            if (user == null || message.commandId != null || message.runId != null ||
                numericOrder(ordinal(message), ordinal(user)) != 1) return@any false
            // An unlinked response cannot cross a newer user turn from another device.
            messages.none { next -> !next.isReference && next.role == "user" &&
                numericOrder(ordinal(next), ordinal(user)) == 1 &&
                numericOrder(ordinal(next), ordinal(message)) == -1 }
        }
    }

    fun hasTerminalRun(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): Boolean =
        session.id == sessionId && RemoteActivityPresentation.hasTerminalRun(
            commandId, effectiveRunId(messages) ?: projectedUser(messages)?.runId, session, messages)

    fun awaitsRunProjection(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): Boolean {
        if (session.id != sessionId || session.runId == null) return true
        val expected = effectiveRunId(messages) ?: projectedUser(messages)?.runId
        return if (expected != null) expected != session.runId else session.runId == baselineRunId
    }

    fun canRetire(session: RemoteSessionSummary, messages: List<RemoteMessageItem>): Boolean =
        session.id == sessionId && projectedUser(messages) != null &&
            (hasResponse(messages) || hasTerminalRun(session, messages))

    companion object {
        fun latestOrdinal(messages: List<RemoteMessageItem>): String? =
            messages.map(::ordinal).reduceOrNull { best, next -> if (numericOrder(best, next) == -1) next else best }

        private fun ordinal(message: RemoteMessageItem): String = message.displayOrdinal ?: message.ordinal

        private fun List<RemoteMessageItem>.earliestDisplay(): RemoteMessageItem? =
            reduceOrNull { best, item -> if (numericOrder(ordinal(item), ordinal(best)) == -1) item else best }
    }
}
