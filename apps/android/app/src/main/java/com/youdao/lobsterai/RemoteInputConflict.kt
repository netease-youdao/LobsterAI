package com.youdao.lobsterai

import org.json.JSONObject

internal data class RemoteInputConflict(
    val sessionId: String, val deviceId: String, val input: String, val control: String,
) {
    companion object {
        const val REASON = "INPUT_VERSION_CONFLICT"
        const val CODE = 47033
        const val SEND_TIMEOUT_MS = 10_000L
        val retryDelays = listOf(1_000L, 3_000L, 6_000L, 10_000L)

        fun from(session: RemoteSessionSummary) = RemoteInputConflict(
            session.id, session.deviceId, session.inputVersion ?: "0", session.controlVersion ?: "",
        )

        // A recovered command may belong to an older snapshot than the visible one.
        fun from(pending: RemotePendingSend): RemoteInputConflict? = runCatching {
            val body = JSONObject(pending.requestBody)
            RemoteInputConflict(pending.sessionId, body.getString("deviceId"),
                body.getString("expectedInputVersion"), body.getString("expectedControlVersion"))
        }.getOrNull()
    }

    fun matches(session: RemoteSessionSummary?) = session?.id == sessionId && session.deviceId == deviceId

    fun resolvedBy(session: RemoteSessionSummary?): Boolean {
        if (session == null || !matches(session)) return false
        val nextInput = session.inputVersion ?: "0"
        val nextControl = session.controlVersion ?: return false
        if (listOf(input, control, nextInput, nextControl).any { it.isEmpty() || it.any { digit -> digit !in '0'..'9' } }) return false
        val inputChange = nextInput.toBigInteger().compareTo(input.toBigInteger())
        val controlChange = nextControl.toBigInteger().compareTo(control.toBigInteger())
        return inputChange >= 0 && controlChange >= 0 && (inputChange > 0 || controlChange > 0)
    }
}
