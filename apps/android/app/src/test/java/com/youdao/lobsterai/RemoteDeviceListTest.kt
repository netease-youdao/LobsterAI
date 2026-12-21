package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteDeviceListTest {
    private val ready = RemoteDesktop(
        id = "ready", name = "Laptop", hostName = null, instanceLabel = null,
        connectionStatus = "online", blockReason = null, remoteEnabled = true,
        grantActive = true, hasReadAccess = true, hasControlAccess = true,
        protocolVersion = 1, capabilities = setOf("session.create"),
    )
    private val offline = ready.copy(id = "history", connectionStatus = "offline")
    private val unpaired = ready.copy(id = "unpaired", grantActive = false, hasReadAccess = false, hasControlAccess = false)

    @Test fun onlineFirstKeepsServerOrderForSameNameComputersAndPreservesSelection() {
        val viewer = ready.copy(id = "viewer", capabilities = setOf("session.read"))
        val locked = unpaired.copy(id = "locked", connectionStatus = "offline")
        val other = ready.copy(id = "another", syncStatus = "syncing")
        val devices = listOf(locked, offline, unpaired, ready, viewer, other)
        val rows = orderedDeviceList(devices) {
            when (it.id) {
                locked.id -> RemoteDesktopVisualState.OFFLINE
                offline.id -> RemoteDesktopVisualState.OFFLINE_AUTHORIZED
                unpaired.id -> RemoteDesktopVisualState.NEEDS_ACCESS
                other.id -> RemoteDesktopVisualState.SYNCING
                else -> RemoteDesktopVisualState.AVAILABLE
            }
        }

        assertEquals(listOf(ready, other, viewer, unpaired, offline, locked), rows.map { it.device })
        assertEquals(locked, devices.first())
        assertEquals(offline.id, RemoteDeviceSelection.resolvedDeviceId(offline.id, devices))
        assertEquals(listOf(ready, other, viewer, offline, locked, unpaired), RemoteDeviceSelection.sortedForSwitcher(devices))
    }

    @Test fun onlyCurrentReadableComputerIsPinnedEvenWhenOffline() {
        val other = ready.copy(id = "another")
        val devices = listOf(offline, ready, unpaired, other)
        fun order(currentId: String?) = orderedDeviceList(devices, currentId) {
            when (it) {
                offline -> RemoteDesktopVisualState.OFFLINE_AUTHORIZED
                unpaired -> RemoteDesktopVisualState.NEEDS_ACCESS
                else -> RemoteDesktopVisualState.AVAILABLE
            }
        }.map { it.device }

        assertEquals(listOf(other, ready, unpaired, offline), order(other.id))
        assertEquals(listOf(ready, other, unpaired, offline), order(ready.id))
        assertEquals(listOf(offline, ready, other, unpaired), order(offline.id))
        assertEquals(order(null), order(unpaired.id))
    }

    @Test fun transientOfflineUsesDisplayedPresenceWithoutAllowingCommands() {
        val dropped = ready.copy(connectionStatus = "offline")
        val devices = listOf(unpaired, dropped)
        val pending = RemoteDesktopPresenceDisplay().update(listOf(ready), 0).update(devices, 1000)
        fun order(display: RemoteDesktopPresenceDisplay) = orderedDeviceList(devices) {
            when {
                !it.hasReadAccess -> RemoteDesktopVisualState.NEEDS_ACCESS
                display.status(it) == "online" -> RemoteDesktopVisualState.AVAILABLE
                else -> RemoteDesktopVisualState.OFFLINE_AUTHORIZED
            }
        }.map { it.device }

        assertEquals(listOf(dropped, unpaired), order(pending))
        assertNull(RemoteDeviceSelection.homeExecutionDevice(dropped.id, devices))
        assertEquals(listOf(unpaired, dropped), order(pending.update(devices, 5000)))
    }

    @Test fun unavailableRowsNeverJumpAheadOfOnlineComputersWithStaleServerFlags() {
        val unavailable = listOf(RemoteDesktopVisualState.REMOVED, RemoteDesktopVisualState.BLOCKED,
            RemoteDesktopVisualState.REMOTE_DISABLED, RemoteDesktopVisualState.ONLINE_LIMIT,
            RemoteDesktopVisualState.UNAVAILABLE)
        val devices = unavailable.map { ready.copy(id = it.name) } + unpaired + ready
        val rows = orderedDeviceList(devices) {
            when (it.id) {
                ready.id -> RemoteDesktopVisualState.SYNC_ERROR
                unpaired.id -> RemoteDesktopVisualState.NEEDS_ACCESS
                else -> RemoteDesktopVisualState.valueOf(it.id)
            }
        }
        assertEquals(listOf(ready, unpaired) + devices.dropLast(2), rows.map { it.device })
    }
}
