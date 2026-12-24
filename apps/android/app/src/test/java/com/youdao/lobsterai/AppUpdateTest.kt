package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppUpdateTest {
    @Test fun checksTheSelectedEnvironment() {
        val base = "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai"
        assertEquals("$base/prod/mobile-version", AppEnvironment.PRODUCTION.mobileVersionUrl)
        assertEquals("$base/test/mobile-version", AppEnvironment.TEST.mobileVersionUrl)
    }

    @Test fun usesTheSameStorePriorityAsTheUpdateLink() {
        for ((installer, channel) in mapOf(
            "com.xiaomi.market" to "xiaomi", "com.huawei.appmarket" to "huawei",
            "com.oppo.market" to "oppo", "com.heytap.market" to "oppo",
            "com.bbk.appstore" to "vivo", "com.hihonor.appmarket" to "honor",
            "com.tencent.android.qqdownloader" to "yingyongbao",
            "com.lenovo.leos.appstore" to "lenovo",
        )) {
            assertEquals(channel, appUpdateChannel(installer, "official"))
            assertEquals(channel, appUpdateChannel(null, channel))
        }
        assertEquals("xiaomi", appUpdateChannel("com.xiaomi.market", "huawei"))
        assertEquals("vivo", appUpdateChannel("com.android.shell", "vivo"))
        assertEquals("official", appUpdateChannel(null, "official"))
        assertEquals("official", appUpdateChannel(null, "ios"))
    }

    @Test fun comparesOnlyTheSelectedChannelAndUsesNumericVersionParts() {
        val body = """{"code":0,"data":{"value":{"xiaomi":" 1.10.0 ","official":"1.2","ios":"3.0"}}}"""
        assertEquals("1.10.0", availableAppVersion(body, "xiaomi", "1.9.9"))
        assertEquals("1.2", availableAppVersion(body, "official", "1"))
        assertNull(availableAppVersion(body, "xiaomi", "1.10"))
        assertNull(availableAppVersion(body, "official", "1.2.0"))
        assertNull(availableAppVersion(body, "official", "2.0.0"))
        assertNull(availableAppVersion(body, "honor", "1.0.0"))
        assertNull(availableAppVersion(body, "xiaomi", "unknown"))
    }

    @Test fun rejectsInvalidResponsesAndVersions() {
        for (bad in listOf("not JSON", "{}", """{"code":1,"data":{"value":{"official":"2"}}}""",
            """{"code":0,"data":{"value":{"official":2}}}""")) {
            assertNull(availableAppVersion(bad, "official", "1.0.0"))
        }
        for (version in listOf("", "2.", "2..1", "2.1.0.3", "2.0-beta", "2.+1", "2.１２", "99999999999")) {
            val body = """{"code":0,"data":{"value":{"official":"$version"}}}"""
            assertNull(version, availableAppVersion(body, "official", "1.0.0"))
        }
    }
}
