package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionPermissionTest {
    @Test fun desktopDefaultRequiresOneRecognizedMarker() {
        for (preset in sessionPermissionLabels.keys) {
            assertTrue(desktopPermissionDefault(setOf("session.create", "permission.default.$preset")) == preset)
        }
        assertTrue(desktopPermissionDefault(emptySet()) == null)
        assertTrue(desktopPermissionDefault(setOf("permission.default.unknown")) == null)
        assertTrue(desktopPermissionDefault(setOf("permission.default.read-only", "permission.default.danger-full-access")) == null)
    }

    @Test fun onlyNewerMatchingSessionResolvesChange() {
        val target = RemoteSessionSummary("s", "d", "Mac", "title", "", "", null,
            controlVersion = "7", permissionPreset = "workspace-write")
        val updated = target.copy(controlVersion = "8", permissionPreset = "read-only")
        assertTrue(updated.reflectsPermissionChange(target, "read-only"))
        for (stale in listOf(updated.copy(id = "other"), updated.copy(deviceId = "other"),
            updated.copy(controlVersion = "7"), updated.copy(controlVersion = "6"),
            updated.copy(controlVersion = null), updated.copy(permissionPreset = "workspace-write"))) {
            assertFalse(stale.reflectsPermissionChange(target, "read-only"))
        }
    }
}
