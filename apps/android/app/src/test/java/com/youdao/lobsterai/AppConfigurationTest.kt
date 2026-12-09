package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class AppConfigurationTest {
    @Test
    fun configuredEnvironmentsUseExpectedApiHosts() {
        assertEquals(BuildConfig.TEST_API_ORIGIN, AppEnvironment.TEST.apiBaseUrl.toString())
        assertEquals("https://lobsterai-server.youdao.com", AppEnvironment.PRODUCTION.apiBaseUrl.toString())
    }

    @Test
    fun environmentResolutionNormalizesConfiguredValue() {
        assertEquals(AppEnvironment.TEST, AppEnvironment.resolve(" TEST "))
        assertEquals(AppEnvironment.PRODUCTION, AppEnvironment.resolve("production"))
    }

    @Test
    fun invalidEnvironmentAlwaysDefaultsToProduction() {
        assertEquals(AppEnvironment.PRODUCTION, AppEnvironment.resolve("preview"))
        assertEquals(AppEnvironment.PRODUCTION, AppEnvironment.resolve(null))
    }
}
