package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PublicConfigurationTest {
    @Test fun remoteConfigurationUsesHttps() {
        assertTrue(AppConfiguration.apiBaseUrl.toString().startsWith("https://"))
        RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
    }

    @Test fun publicBuildHasNoAccountSdk() {
        if (BuildConfig.APPLICATION_ID == "com.example.lobsterai") {
            assertFalse(LoginGateway.isAvailable)
        }
    }
}
