package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteDeviceRefreshTest {
    private fun desktop(status: String) = RemoteDesktop(
        id = "device-a", name = "电脑", hostName = null, instanceLabel = null,
        connectionStatus = status, blockReason = null, remoteEnabled = true,
        grantActive = true, hasReadAccess = true, hasControlAccess = true,
        protocolVersion = 1, capabilities = setOf("session.continue"),
    )

    @Test fun authoritativeRefreshReplacesStaleOfflineState() {
        val cached = RemoteDesktopSnapshot(listOf(desktop("offline")), null)
        val refreshed = RemoteDeviceSelection.refreshedSnapshot(
            RemoteDesktopSnapshot(listOf(desktop("online")), null),
        )

        assertFalse(cached.items.single().isOnline)
        assertTrue(refreshed.items.single().isOnline)
    }
}
