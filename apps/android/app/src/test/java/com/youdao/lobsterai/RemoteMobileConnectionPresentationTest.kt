package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteMobileConnectionPresentationTest {
    @Test fun existingConnectionsAreNotBlockedAtCapacity() {
        assertFalse(snapshot(3, occupiesSlot = true).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(4, occupiesSlot = true).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(3, occupiesSlot = true, state = "recovering").isCurrentDeviceBlockedByCapacity)
    }

    @Test fun newConnectionsRespectTheServerLimit() {
        assertTrue(snapshot(3).isCurrentDeviceBlockedByCapacity)
        assertTrue(snapshot(4).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(2).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(3, limit = 5).isCurrentDeviceBlockedByCapacity)
        assertTrue(snapshot(5, limit = 5).isCurrentDeviceBlockedByCapacity)
    }

    @Test fun unknownPresenceDoesNotClaimCapacityIsFull() {
        assertFalse(snapshot(null).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(3, presenceAvailable = false).isCurrentDeviceBlockedByCapacity)
        assertFalse(snapshot(3, limit = 0).isCurrentDeviceBlockedByCapacity)
    }

    private fun snapshot(
        used: Int?, limit: Int = 3, occupiesSlot: Boolean = false,
        presenceAvailable: Boolean = true, state: String = "not_connected",
    ) = RemoteMobileConnectionSnapshot(
        limit = limit, used = used, presenceAvailable = presenceAvailable,
        managementAvailable = true,
        currentDevice = RemoteMobileConnection(
            deviceId = "current", displayName = "This Device", platform = "android",
            shortLabel = "ABC123", state = state, connectionToken = null,
            occupiesSlot = occupiesSlot, canDisconnect = false,
        ), items = emptyList(),
    )
}
