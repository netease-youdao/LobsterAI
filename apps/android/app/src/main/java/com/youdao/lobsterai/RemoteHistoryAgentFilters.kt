package com.youdao.lobsterai

/** History-only metadata. Filtered or empty pages must not remove other Agent options.
 * Immutable snapshots let Compose observe changes even when the session list stays empty.
 */
internal data class RemoteHistoryAgentFilters(
    private val namesByDevice: Map<String, Map<String, String>> = emptyMap(),
) {
    fun observe(sessions: List<RemoteSessionSummary>): RemoteHistoryAgentFilters {
        val updated = namesByDevice.toMutableMap()
        for (session in sessions) {
            val agentId = session.agentId ?: continue
            updated[session.deviceId] = updated[session.deviceId].orEmpty() +
                (agentId to (session.agentName ?: "当前 Agent"))
        }
        return RemoteHistoryAgentFilters(updated)
    }

    fun names(deviceId: String?): Map<String, String> = namesByDevice[deviceId].orEmpty()

    fun retainDevices(readableIds: Set<String>): RemoteHistoryAgentFilters =
        RemoteHistoryAgentFilters(namesByDevice.filterKeys { it in readableIds })

    fun removeAgents(deviceId: String, agentIds: Set<String>): RemoteHistoryAgentFilters {
        if (agentIds.isEmpty()) return this
        val existing = namesByDevice[deviceId] ?: return this
        val remaining = existing.filterKeys { it !in agentIds }
        val updated = namesByDevice.toMutableMap()
        if (remaining.isEmpty()) updated.remove(deviceId) else updated[deviceId] = remaining
        return RemoteHistoryAgentFilters(updated)
    }

    fun retainAgents(deviceId: String, allowedAgentIds: Set<String>): RemoteHistoryAgentFilters {
        val existing = namesByDevice[deviceId] ?: return this
        val remaining = existing.filterKeys { it in allowedAgentIds }
        val updated = namesByDevice.toMutableMap()
        if (remaining.isEmpty()) updated.remove(deviceId) else updated[deviceId] = remaining
        return RemoteHistoryAgentFilters(updated)
    }
}
