package com.youdao.lobsterai

/** Only the global computer scopes the drawer; every agent is included. */
internal object RemoteRecentSessionPolicy {
    const val LIMIT = 5

    fun hasMore(sessions: List<RemoteSessionSummary>, deviceId: String?, nextCursor: String?,
                readableDeviceIds: Set<String>? = null): Boolean {
        if (deviceId == null || readableDeviceIds?.contains(deviceId) == false) return false
        val count = sessions.filter { it.deviceId == deviceId }.distinctBy { it.id }.size
        return count >= LIMIT && (count > LIMIT || !nextCursor.isNullOrBlank())
    }

    fun visibleSessions(
        sessions: List<RemoteSessionSummary>, deviceId: String?, readableDeviceIds: Set<String>? = null,
    ): List<RemoteSessionSummary> {
        if (deviceId == null || readableDeviceIds?.contains(deviceId) == false) return emptyList()
        val seen = HashSet<String>()
        val visible = ArrayList<RemoteSessionSummary>(LIMIT)
        for (session in sessions) {
            if (session.deviceId != deviceId || !seen.add(session.id)) continue
            visible.add(session)
            if (visible.size == LIMIT) break
        }
        return visible
    }
}
