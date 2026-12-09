package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeDevicePresentationTest {
    private fun device(name: String = "MacBook Pro", host: String? = null, status: String = "offline") = RemoteDesktop(
        id = "device", name = name, hostName = host, instanceLabel = null,
        connectionStatus = status, blockReason = null, remoteEnabled = true,
        grantActive = true, hasReadAccess = true, capabilities = emptySet(),
    )

    @Test fun noDeviceUsesLocalizedCopyAndNoOnlineIndicator() {
        val english = HomeDevicePresentation.from(null, AppLanguage.ENGLISH)
        assertEquals("No Device", english.title)
        assertEquals("", english.status)
        assertFalse(english.isOnline)
        assertEquals("暂无设备", HomeDevicePresentation.from(null, AppLanguage.SIMPLIFIED_CHINESE).title)
    }

    @Test fun loadingAndFailureNeverMasqueradeAsAnEmptyDeviceList() {
        val language = AppLanguage.SIMPLIFIED_CHINESE
        assertEquals("正在查找设备", HomeDevicePresentation.from(null, language, loading = true).title)
        val failed = HomeDevicePresentation.from(null, language, error = "登录验证失败")
        assertEquals("设备加载失败", failed.title)
        assertEquals("登录验证失败", failed.status)
        assertFalse(failed.isOnline)
        assertEquals("Unable to load devices", HomeDevicePresentation.from(null, AppLanguage.ENGLISH, error = "Failed").title)
        assertEquals("MacBook Pro", HomeDevicePresentation.from(device(), language, error = "Failed").title)
    }

    @Test fun missingAndWhitespaceNamesAreLocalizedInsteadOfShowingChineseFallback() {
        for (computer in listOf(device(""), device("", "  "), device("  "))) {
            assertEquals("Unnamed Computer", HomeDevicePresentation.from(computer, AppLanguage.ENGLISH).title)
            assertEquals("未命名电脑", HomeDevicePresentation.from(computer, AppLanguage.SIMPLIFIED_CHINESE).title)
        }
    }

    @Test fun actualDeviceAndHostNamesArePreserved() {
        assertEquals("研发设备", HomeDevicePresentation.from(device("  研发设备  "), AppLanguage.ENGLISH).title)
        assertEquals("Workstation", HomeDevicePresentation.from(device("", "Workstation"), AppLanguage.ENGLISH).title)
        assertEquals("未命名电脑", HomeDevicePresentation.from(device("未命名电脑"), AppLanguage.ENGLISH).title)
    }

    @Test fun onlyExplicitOnlineStatusGetsGreenIndicator() {
        assertTrue(HomeDevicePresentation.from(device(status = "online"), AppLanguage.ENGLISH).isOnline)
        assertEquals("Online", HomeDevicePresentation.from(device(status = "online"), AppLanguage.ENGLISH).status)
        for (status in listOf("offline", "", "unknown", "unexpected")) {
            assertFalse(HomeDevicePresentation.from(device(status = status), AppLanguage.ENGLISH).isOnline)
        }
        assertEquals("Computer Offline", HomeDevicePresentation.from(device(), AppLanguage.ENGLISH).status)
        assertEquals("Status Unknown", HomeDevicePresentation.from(device(status = "unknown"), AppLanguage.ENGLISH).status)
    }
}
