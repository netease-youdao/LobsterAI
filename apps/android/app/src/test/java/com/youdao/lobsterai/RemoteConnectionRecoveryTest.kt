package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteConnectionRecoveryTest {
    private fun snapshot(state: String, version: String) = RemoteDeviceConnectionSnapshot(
        observedAt = "now", presenceAvailable = true, onlineSlotsUsed = 0, maxOnlineDesktops = 5,
        connections = listOf(RemoteDeviceConnection("desktop", state, version, "allowed", false,
            "released", false, false)),
    )

    @Test fun missingPresenceKeepsConfirmedRemoval() {
        val receipt = mapOf("desktop" to "4")
        assertEquals(receipt, reconcileDisconnectedDevices(receipt, null))
        assertEquals(receipt, reconcileDisconnectedDevices(receipt, snapshot("removed", "4").copy(connections = emptyList())))
    }

    @Test fun resumedVersionClearsRemovalButSameVersionDoesNot() {
        val receipt = mapOf("desktop" to "4")
        assertEquals(receipt, reconcileDisconnectedDevices(receipt, snapshot("online", "4")))
        assertTrue(reconcileDisconnectedDevices(receipt, snapshot("online", "5")).isEmpty())
    }

    @Test fun removedSnapshotAddsReceiptWithoutChangingOtherDevices() {
        assertEquals(mapOf("other" to "2", "desktop" to "4"),
            reconcileDisconnectedDevices(mapOf("other" to "2"), snapshot("removed", "4")))
    }
}
