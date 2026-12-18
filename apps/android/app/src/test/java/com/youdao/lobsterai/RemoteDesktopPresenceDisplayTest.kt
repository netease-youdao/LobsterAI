package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteDesktopPresenceDisplayTest {
    private val online = RemoteDesktop("a", "Computer", null, null, "online", null,
        true, true, true, capabilities = emptySet())
    private val offline = online.copy(connectionStatus = "offline")

    @Test fun transientSyncDelayRecoversAndPersistentDelayIsConfirmed() {
        val healthy = online.copy(syncStatus = "ready")
        val stale = online.copy(syncStatus = "stale")
        val initial = RemoteDesktopPresenceDisplay.forSync().update(listOf(healthy), 0)
        val pending = initial.update(listOf(stale), 1000)
        assertEquals("ready", pending.status(stale))
        assertFalse(pending.update(listOf(healthy), 1500).needsConfirmation)
        assertEquals("stale", pending.update(listOf(stale), 5000).status(stale))
        assertEquals("stale", pending.confirmationFailed().status(stale))
        assertEquals("stale", pending.expire(13000).status(stale))
        val error = stale.copy(syncStatus = "error")
        assertEquals("error", pending.update(listOf(error), 2000).status(error))
    }

    @Test fun transientOfflineKeepsDisplayAndDoesNotChangeRawState() {
        var state = RemoteDesktopPresenceDisplay().update(listOf(online), 0)
        state = state.update(listOf(offline), 1_000)
        assertEquals("online", state.status(offline))
        assertFalse(offline.isOnline)
        assertTrue(state.needsConfirmation)
        state = state.update(listOf(online), 2_000)
        assertEquals("online", state.status(online))
        assertFalse(state.needsConfirmation)
    }

    @Test fun repeatedEventsDoNotPostponeConfirmation() {
        var state = RemoteDesktopPresenceDisplay().update(listOf(online), 0)
            .update(listOf(offline), 1_000)
            .update(listOf(offline), 4_999)
        assertEquals("online", state.status(offline))
        state = state.update(listOf(offline), 5_000)
        assertEquals("offline", state.status(offline))
        assertFalse(state.needsConfirmation)
        assertEquals("online", state.update(listOf(online), 5_001).status(online))
    }

    @Test fun initialOfflineIsImmediate() {
        val state = RemoteDesktopPresenceDisplay().update(listOf(offline), 0)
        assertEquals("offline", state.status(offline))
        assertFalse(state.needsConfirmation)
    }

    @Test fun revokedAccessDisabledRemoteAndExplicitBlocksBypassBuffer() {
        listOf(offline.copy(hasReadAccess = false), offline.copy(remoteEnabled = false),
            offline.copy(blockReason = "DEVICE_RETIRED")).forEach { device ->
            val state = RemoteDesktopPresenceDisplay().update(listOf(online), 0)
                .update(listOf(device), 1_000)
            assertEquals("offline", state.status(device))
            assertFalse(state.needsConfirmation)
        }
    }

    @Test fun failureAndTimeoutProduceUnknownInsteadOfInventingOffline() {
        val pending = RemoteDesktopPresenceDisplay().update(listOf(online), 0)
            .update(listOf(offline), 1_000)
        assertEquals("online", pending.expire(12_999).status(offline))
        listOf(pending.expire(13_000), pending.confirmationFailed()).forEach { state ->
            assertEquals("unknown", state.status(offline))
            assertFalse(state.needsConfirmation)
            assertEquals("online", state.update(listOf(online), 14_000).status(online))
        }
    }

    @Test fun missingDevicesAndResetDiscardHistoryWithoutAffectingOtherDevices() {
        val other = online.copy(id = "b")
        var state = RemoteDesktopPresenceDisplay().update(listOf(online, other), 0)
            .update(listOf(offline, other), 1_000)
        assertEquals("online", state.status(other))
        state = state.update(listOf(other), 2_000)
        assertFalse(state.needsConfirmation)
        state = state.update(listOf(offline, other), 3_000)
        assertEquals("offline", state.status(offline))
        assertEquals("offline", RemoteDesktopPresenceDisplay().status(offline))
    }
}
