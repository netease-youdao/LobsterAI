package com.youdao.lobsterai

/** Presentation only: never use this state to authorize actions or send commands. */
internal data class RemoteDesktopPresenceDisplay(
    private val statuses: Map<String, String> = emptyMap(),
    private val pendingSince: Map<String, Long> = emptyMap(),
    private val sync: Boolean = false,
) {
    val needsConfirmation: Boolean get() = pendingSince.isNotEmpty()

    fun status(device: RemoteDesktop): String = statuses[device.id] ?: raw(device)

    private fun raw(device: RemoteDesktop) = if (sync) device.syncStatus else device.connectionStatus

    fun update(devices: List<RemoteDesktop>, now: Long): RemoteDesktopPresenceDisplay {
        val ids = devices.map { it.id }.toSet()
        val next = statuses.filterKeys { it in ids }.toMutableMap()
        val pending = pendingSince.filterKeys { it in ids }.toMutableMap()
        devices.forEach { device ->
            val id = device.id
            val previous = next[id]
            val needsHold = if (sync) device.isOnline && device.syncStatus == "stale" &&
                previous != null && previous != "stale" && previous != "error"
            else device.connectionStatus == "offline" && previous == "online"
            if (device.remoteEnabled && device.blockReason == null && device.hasReadAccess &&
                needsHold) {
                val since = pending[id]
                if (since == null) pending[id] = now
                else if (now - since >= CONFIRMATION_DELAY_MS) {
                    next[id] = raw(device)
                    pending.remove(id)
                }
            } else {
                next[id] = raw(device)
                pending.remove(id)
            }
        }
        return copy(statuses = next, pendingSince = pending)
    }

    fun expire(now: Long): RemoteDesktopPresenceDisplay {
        val expired = pendingSince.filterValues { now - it >= MAXIMUM_HOLD_MS }.keys
        return copy(statuses = statuses + expired.associateWith { if (sync) "stale" else "unknown" },
            pendingSince = pendingSince - expired)
    }

    fun confirmationFailed(): RemoteDesktopPresenceDisplay = copy(
        statuses = statuses + pendingSince.keys.associateWith { if (sync) "stale" else "unknown" },
        pendingSince = emptyMap(),
    )

    companion object {
        fun forSync() = RemoteDesktopPresenceDisplay(sync = true)

        const val CONFIRMATION_DELAY_MS = 4_000L
        const val MAXIMUM_HOLD_MS = 12_000L
    }
}
