package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteInputPreparationFailureTest {
    @Test fun unavailableAgentExplainsHowToRecover() {
        val message = RemoteInputPreparationFailure.message("AGENT_UNAVAILABLE")
        assertEquals("当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。", message)
        // Home submission wraps preparation failures before presenting the notice.
        assertEquals(message, RemoteCommandMessages.forError(IllegalStateException(message)))
    }

    @Test fun existingPreparationErrorsKeepTheirMessages() {
        val messages = mapOf(
            "MODEL_VERSION_CONFLICT" to "所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。",
            "MODEL_UNAVAILABLE" to "所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。",
            "INPUT_UNSUPPORTED" to "当前模型或输入格式不受支持，请更换模型或移除附件后重试。",
            "ASSET_NOT_READY" to "附件尚未准备完成，请确认电脑在线后重试。",
            "WORKSPACE_UNAVAILABLE" to "电脑上的工作区当前不可用，请回电脑检查后重试。",
            "INPUT_VERSION_CONFLICT" to "会话内容已更新，请刷新后重新发送。",
            "PREPARATION_FAILED" to "电脑端准备输入失败，请检查电脑状态后重试。",
        )
        messages.forEach { (reason, message) -> assertEquals(message, RemoteInputPreparationFailure.message(reason)) }
    }

    @Test fun distinguishesUnreadableAndInvalidAttachments() {
        assertEquals("电脑端未能读取或验证附件，请确认电脑在线后重试。",
            RemoteInputPreparationFailure.message("ASSET_UNAVAILABLE"))
        assertEquals("附件格式或内容无法处理，请更换附件后重试。",
            RemoteInputPreparationFailure.message("ATTACHMENT_INVALID"))
    }

    @Test fun unknownReasonDoesNotExposeServerDetail() {
        for (reason in listOf(null, "", "UNKNOWN")) {
            assertEquals("输入准备失败，请重试。", RemoteInputPreparationFailure.message(reason))
        }
    }
}
