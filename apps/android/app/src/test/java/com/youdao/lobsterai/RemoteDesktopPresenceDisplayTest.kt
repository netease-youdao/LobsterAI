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

    @Test fun listAndDetailIgnoreOneToThreeSecondDropsAndRequireANewOfflineSample() {
        for (gap in listOf(1_000L, 2_000L, 3_000L)) {
            val available = online.copy(hasControlAccess = true, protocolVersion = 1, capabilities = setOf("session.create"))
            val missing = available.copy(connectionStatus = "offline")
            val initial = RemoteDesktopPresenceDisplay().update(listOf(available), 0)
            val pending = initial.update(listOf(missing), 1_000)
            assertTrue(pending.needsConfirmation)
            assertFalse(missing.availableForHomeTask)
            assertEquals("正在确认电脑连接状态", conversationLockedMessage(missing, true, true))
            val recovered = pending.update(listOf(available), 1_000 + gap)
            assertFalse(recovered.needsConfirmation)
            assertEquals("online", recovered.status(available))
            assertNull(conversationLockedMessage(available, true))
            assertEquals("online", pending.expire(5_000).status(missing))
            assertEquals("unknown", pending.expire(13_000).status(missing))
            assertEquals("offline", pending.update(listOf(missing), 5_000).status(missing))
        }
    }

    @Test fun historyNoticesDistinguishSyncDelayFromUnavailabilityAndNeverPromiseControlWithoutIt() {
        assertEquals("可正常发任务，最新记录可能稍后同步", RemoteDesktopVisualState.STALE.historyNotice(true))
        assertEquals("电脑端最新记录可能稍后同步", RemoteDesktopVisualState.STALE.historyNotice(false))
        assertEquals("仍可发任务，记录暂未更新", RemoteDesktopVisualState.SYNC_ERROR.historyNotice(true))
        assertEquals("电脑端最近记录暂未更新", RemoteDesktopVisualState.SYNC_ERROR.historyNotice(false))
        assertEquals("仍可发任务，请刷新查看历史同步进度", RemoteDesktopVisualState.SYNC_UNKNOWN.historyNotice(true))
        assertEquals("请刷新查看历史同步进度", RemoteDesktopVisualState.SYNC_UNKNOWN.historyNotice(false))
        for (state in listOf(RemoteDesktopVisualState.OFFLINE_AUTHORIZED, RemoteDesktopVisualState.OFFLINE,
            RemoteDesktopVisualState.UNAVAILABLE, RemoteDesktopVisualState.NEEDS_ACCESS)) assertNull(state.historyNotice(true))
    }
}
