package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteHomeSubmissionPolicyTest {
    @Test fun disconnectedNetworkTakesPriorityOverStaleOrMissingComputer() {
        for (hasDevice in listOf(false, true)) {
            assertEquals("网络未连接，请检查网络连接后重试。",
                RemoteHomeSubmissionPolicy.connectionError(false, hasDevice, true, true))
        }
    }

    @Test fun missingComputerIsDistinguishedFromDisconnectedComputer() {
        assertEquals("请先连接并选择一台可远程控制的电脑。",
            RemoteHomeSubmissionPolicy.connectionError(true, false, false, true))
        assertEquals("电脑未连接，请确认电脑在线并重新连接后重试。",
            RemoteHomeSubmissionPolicy.connectionError(true, true, false, false))
        assertEquals("暂时无法连接电脑，请检查电脑连接后重试。",
            RemoteHomeSubmissionPolicy.connectionError(true, true, true, true))
    }

    @Test fun readyComputerDoesNotBlockNormalSubmission() {
        assertNull(RemoteHomeSubmissionPolicy.connectionError(true, true, true, false))
    }

    @Test fun submissionErrorsHaveEnglishTranslations() {
        assertEquals("No network connection. Check your connection and try again.",
            L10n.source("网络未连接，请检查网络连接后重试。", AppLanguage.ENGLISH))
        assertEquals("Computer not connected. Make sure it is online, reconnect, and try again.",
            L10n.source("电脑未连接，请确认电脑在线并重新连接后重试。", AppLanguage.ENGLISH))
    }
}
