package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteCommandMessagesTest {
    @Test fun offlineErrorsDoNotExposeHostnamesEvenWhenWrapped() {
        val dns = java.net.UnknownHostException("Unable to resolve host private.example")
        assertEquals("网络不可用，请检查网络连接。", RemoteCommandMessages.forError(dns))
        assertEquals("网络不可用，请检查网络连接。",
            RemoteCommandMessages.forError(java.io.IOException("Upload failed", dns)))
        assertEquals("网络不可用，请检查网络连接。",
            RemoteCommandMessages.forError(java.net.NoRouteToHostException("No route")))
    }

    @Test fun timeoutRemainsDistinctFromOffline() {
        assertEquals("请求超时，请稍后重试。",
            RemoteCommandMessages.forError(IllegalStateException("private host", java.net.SocketTimeoutException())))
        assertEquals("请求超时，请稍后重试。",
            RemoteCommandMessages.forError(java.net.SocketTimeoutException("timeout")))
    }

    @Test fun wrappedTransportErrorDoesNotExposeDiagnosticText() {
        assertEquals("网络请求失败，请稍后重试。",
            RemoteCommandMessages.forError(IllegalStateException("private host", java.io.IOException("host"))))
    }

    @Test fun commandErrorsMatchIosCopy() {
        val expected = mapOf(
            47001 to "电脑当前离线，请上线后重试。",
            47002 to "远程控制授权已失效。",
            47003 to "电脑当前尚未准备好。",
            47004 to "任务仍在运行，请稍后再试。",
            47005 to "会话状态已变化，请确认最新内容后再次提交。",
            47006 to "命令一致性校验失败，请重新发起操作。",
            47007 to "该审批已处理或内容已变化。",
        )
        expected.forEach { (code, message) ->
            assertEquals(message, RemoteCommandMessages.forError(
                RemoteApiException(409, code, "服务端原文")))
        }
    }

    @Test fun unknownCodeUsesIosReasonDetailBeforeServerMessage() {
        assertEquals("更多上下文", RemoteCommandMessages.forError(
            RemoteApiException(409, 47019, "服务端原文", "更多上下文")))
        assertEquals("服务端原文", RemoteCommandMessages.forError(
            RemoteApiException(409, 47019, "服务端原文")))
    }

    @Test fun previousLocalRejectionIsMigratedToIosCopy() {
        assertEquals("任务仍在运行，请稍后再试。",
            RemoteCommandMessages.forLegacyLocalFailure("会话有尚未核对的启动命令"))
    }

    @Test fun uncertainSubmissionMatchesIosReconciliationPolicy() {
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(
            RemoteApiException(500, 50000, "PREPARATION_FAILED")))
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(
            RemoteApiException(409, 47011, "命令状态不确定")))
        assertFalse(RemoteCommandSubmissionPolicy.shouldReconcile(
            RemoteApiException(409, 47004, "任务仍在运行")))
    }

    @Test fun preparationFailureResponseIsQueriedBeforeShowingFailure() {
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteCommandResult(
            id = "command", status = "rejected", statusVersion = "1",
            error = "PREPARATION_FAILED", sessionId = null,
        )))
        assertFalse(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteCommandResult(
            id = "command", status = "applied", statusVersion = "2",
            error = null, sessionId = "session",
        )))
    }
}
