package com.youdao.lobsterai

/** The original request fixes the cancel protocol across retries; never downgrade a submitted command. */
internal object RemoteCancellationPolicy {
    fun canRequestStop(runStatus: String?, hasExpiredQuestion: Boolean = false): Boolean =
        runStatus in setOf("queued", "running", "reconciling") || (runStatus == "waiting_local" && hasExpiredQuestion)

    fun stopBlocksRetry(commandStatus: String, runStatus: String?): Boolean = when (commandStatus) {
        "rejected", "expired" -> false
        "applied" -> runStatus != "reconciling"
        else -> true
    }

    fun canForgetRequest(commandStatus: String?, runStatus: String?): Boolean =
        runStatus in setOf("succeeded", "failed", "cancelled", "interrupted") ||
            (commandStatus == "applied" && runStatus in setOf("cancelling", "reconciling"))

    fun controlVersion(capabilities: Collection<String>, version: String?): String? =
        version.takeIf { "history_independent_cancel_v1" in capabilities }

    // Legacy cancel requests never carried expectedControlVersion.
    fun path(type: String, sessionId: String, controlVersion: String?): String {
        if (type != "cancel_run" || controlVersion == null) return "/api/remote/v1/commands"
        val encodedId = java.net.URLEncoder.encode(sessionId, "UTF-8").replace("+", "%20")
        return "/api/remote/v4/sessions/$encodedId/run-cancellations"
    }

    fun body(commandId: String, deviceId: String, runId: String, controlVersion: String, expiresAt: String): Map<String, String> =
        mapOf("commandId" to commandId, "deviceId" to deviceId, "runId" to runId,
            "expectedControlVersion" to controlVersion, "expiresAt" to expiresAt)
}

/** In-memory and scoped by session/run; never persists a new stop command across accounts. */
internal data class RemoteStopRequest(val commandId: String, val status: String = "submitting") {
    fun blocksRetry(runStatus: String?): Boolean = RemoteCancellationPolicy.stopBlocksRetry(status, runStatus)
    val needsConfirmation: Boolean get() = status !in setOf("submitting", "applied", "rejected", "expired")
}
