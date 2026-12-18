package com.youdao.lobsterai

/** Main-thread state for a submitted selection, separate from the user's next draft. */
internal class RemoteSessionModelDraftSubmission {
    private data class Submission(
        val sessionId: String,
        val preparationId: String,
        val inputVersion: String,
        val modelRef: String,
        val thinking: String?,
        var commandId: String? = null,
        var applied: Boolean = false,
    )

    private var submission: Submission? = null

    fun selectionChanged() { submission = null }

    fun begin(sessionId: String, preparationId: String, inputVersion: String?, modelRef: String?, thinking: String?) {
        submission = if (inputVersion != null && modelRef != null) {
            Submission(sessionId, preparationId, inputVersion, modelRef, thinking)
        } else null
    }

    fun bind(preparationId: String, commandId: String) {
        submission?.takeIf { it.preparationId == preparationId }?.commandId = commandId
    }

    fun observe(commandId: String, status: String) {
        val current = submission?.takeIf { it.commandId == commandId } ?: return
        when (status) {
            "applied" -> current.applied = true
            "rejected", "expired" -> submission = null
        }
    }

    fun consumeIfSynced(sessionId: String, inputVersion: String?, model: RemoteInputModel?, userCommandIds: Set<String>): Boolean {
        val current = submission?.takeIf { it.sessionId == sessionId } ?: return false
        val commandId = current.commandId ?: return false
        if (!current.applied && commandId !in userCommandIds) return false
        if (model == null) return false
        val before = decimal(current.inputVersion) ?: return false
        val after = decimal(inputVersion) ?: return false
        // Wait for the submitted model or a newer desktop selection, not an old snapshot.
        if (after < before || (after == before &&
                (model.ref != current.modelRef || model.thinkingLevel.orEmpty() != current.thinking.orEmpty()))) return false
        submission = null
        return true
    }

    private fun decimal(value: String?) = value?.takeIf {
        it.isNotEmpty() && it.all { character -> character in '0'..'9' }
    }?.toBigIntegerOrNull()
}
