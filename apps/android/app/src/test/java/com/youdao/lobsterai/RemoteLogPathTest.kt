package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteLogPathTest {
    @Test fun redactsRemoteResourceIdentifiersAndQueryValues() {
        assertEquals(
            "/api/remote/v1/sessions/:id/artifacts/:id",
            RemoteLogPath.redacted(
                "/api/remote/v1/sessions/session-secret/artifacts/artifact-secret?version=7",
            ),
        )
        assertEquals(
            "/api/remote/v1/commands/:id",
            RemoteLogPath.redacted("/api/remote/v1/commands/command-secret"),
        )
    }

    @Test fun preservesStaticDeviceRegistrationRoute() {
        assertEquals(
            "/api/remote/v1/devices/register",
            RemoteLogPath.redacted("/api/remote/v1/devices/register"),
        )
    }
}
