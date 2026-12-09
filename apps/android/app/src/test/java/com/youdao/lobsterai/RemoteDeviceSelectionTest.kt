package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteDeviceSelectionTest {
    private fun device(id: String, readable: Boolean) = RemoteDesktop(
        id = id, name = id, hostName = null, instanceLabel = null,
        connectionStatus = "offline", blockReason = null, remoteEnabled = true,
        grantActive = readable, hasReadAccess = readable, capabilities = emptySet(),
    )

    @Test fun selectionDefaultsToFirstReadableAndPreservesValidChoice() {
        val devices = listOf(device("unreadable", false), device("first", true), device("second", true))
        assertEquals("first", RemoteDeviceSelection.resolvedDeviceId(null, devices))
        assertEquals("second", RemoteDeviceSelection.resolvedDeviceId("second", devices))
        assertEquals("first", RemoteDeviceSelection.resolvedDeviceId("unreadable", devices))
        assertEquals("first", RemoteDeviceSelection.resolvedDeviceId("removed", devices))
        assertNull(RemoteDeviceSelection.resolvedDeviceId(null, devices.take(1)))
    }

    @Test fun homeUsesAnExecutableTargetAndHistoryKeepsItsReadableSelection() {
        val ready = device("ready", true).copy(connectionStatus = "online", hasControlAccess = true,
            protocolVersion = 1, capabilities = setOf("session.create"))
        val offline = ready.copy(id = "offline", connectionStatus = "offline")
        val unavailable = listOf(offline, ready.copy(remoteEnabled = false), ready.copy(hasReadAccess = false),
            ready.copy(hasControlAccess = false), ready.copy(grantActive = false), ready.copy(blockReason = "REMOTE_DISABLED"),
            ready.copy(protocolVersion = 0), ready.copy(capabilities = setOf("session.continue")))
        assertNull(RemoteDeviceSelection.homeExecutionDevice(offline.id, unavailable))
        val choices = listOf(offline, ready.copy(id = "other"), ready)
        assertEquals(ready, RemoteDeviceSelection.homeExecutionDevice(ready.id, choices))
        assertNull(RemoteDeviceSelection.homeExecutionDevice(offline.id, choices))
        assertEquals("other", RemoteDeviceSelection.resolvedDeviceId(null, choices))
        assertEquals(listOf("other", "ready", "offline"), RemoteDeviceSelection.sortedForSwitcher(choices).map { it.id })
        assertEquals(offline.id, RemoteDeviceSelection.resolvedDeviceId(offline.id, choices))
    }

    @Test fun filterKeepsReadableDeviceWithoutSessions() {
        val devices = listOf(device("first", true), device("private", false))
        assertEquals(listOf("first" to "first"), RemoteDeviceSelection.filterOptions(devices, emptyList()))
    }
}
