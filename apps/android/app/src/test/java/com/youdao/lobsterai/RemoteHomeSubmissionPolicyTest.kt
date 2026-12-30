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

    @Test fun switchBetweenCloudAndSameNamedComputersRequiresCurrentGrantAndKeepsFilesScoped() {
        val a = RemoteDesktop("a", "Office", null, null, "online", null, true, true, true, true,
            protocolVersion = 1, grantId = "grant", capabilities = setOf("session.read", "session.create"))
        val b = a.copy(id = "b")
        val syncOnly = a.copy(capabilities = setOf("session.read"))
        val policy = RemoteHomeSubmissionPolicy
        fun scope(cloud: Boolean, device: RemoteDesktop?) = policy.fileScope(cloud, device,
            if (cloud) null else DesktopTaskAvailability.resolve(device, true, false, false, true))
        assertEquals("本次在云端运行。请上传需要使用的本地文件。", scope(true, a))
        assertEquals("本次在云端运行。当前电脑仅同步，云端不能直接读取电脑文件。", scope(true, syncOnly))
        assertEquals("此电脑仅同步历史，开启手机远控后才能执行任务。", scope(false, syncOnly))
        assertEquals("本次在所选电脑运行。请上传需要使用的手机文件。", scope(false, b))
        assertEquals("此电脑尚未授权手机执行任务，请先确认远控权限。", scope(false, a.copy(grantActive = false)))
        assertNull(RemoteDeviceSelection.homeExecutionDevice(null, listOf(a, b)))
        for (current in listOf(null, b, syncOnly, a.copy(connectionStatus = "offline"), a.copy(grantActive = false),
            a.copy(hasReadAccess = false), a.copy(hasControlAccess = false), a.copy(grantId = "new"))) {
            assertEquals(false, policy.currentTarget(a, current, true, false, true))
        }
        assertEquals(false, policy.currentTarget(a, a, false, false, true))
        assertEquals(false, policy.currentTarget(a, a, true, true, true))
        assertEquals(false, policy.currentTarget(a, a, true, false, false))
        assertEquals(true, policy.currentTarget(b, b, true, false, true))
    }

    @Test fun stalePickerAndVoiceResultsCannotEnterAnotherDesktopDraft() {
        fun destination(device: String?, revision: Int = 1, owner: String = "owner", generation: Int = 4) =
            RemoteHomeSubmissionPolicy.desktopDestination("TEST", owner, "HOME", generation, device, revision)
        val original = destination("a")
        assertEquals(original, destination("a"))
        for (other in listOf(destination("b"), destination(null), destination("a", revision = 3),
            destination("a", owner = "other"), destination("a", generation = 5))) {
            org.junit.Assert.assertNotEquals(original, other)
        }
    }
}
