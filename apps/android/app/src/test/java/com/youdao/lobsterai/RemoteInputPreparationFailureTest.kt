package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteInputPreparationFailureTest {
    @Test
    fun conflictRequiresNewerVersionsOnSameSessionAndDevice() {
        val session = RemoteSessionSummary("s", "d", "", "", "", "", null, controlVersion = "9", inputVersion = "10")
        val conflict = RemoteInputConflict.from(session)
        assertFalse(conflict.resolvedBy(session))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "010")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "11", deviceId = "other")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "11", id = "other")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "11", controlVersion = "8")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "invalid", controlVersion = "10")))
        assertTrue(conflict.resolvedBy(session.copy(controlVersion = "10")))
        assertTrue(conflict.resolvedBy(session.copy(inputVersion = "100000000000000000000")))
        assertEquals(listOf(1000L, 3000L, 6000L, 10000L), RemoteInputConflict.retryDelays)
    }

    @Test
    fun rejectedCommandOnlyTriggersSyncForExplicitVersionConflicts() {
        val receipt = JSONObject().put("commandId", "c").put("sessionId", "s")
            .put("status", "rejected").put("statusVersion", "2")
        fun isConflict(error: JSONObject) =
            RemoteCommandParser.parse(receipt.put("error", error)).inputVersionConflict
        assertTrue(isConflict(JSONObject().put("reason", "INPUT_VERSION_CONFLICT")))
        assertTrue(isConflict(JSONObject().put("code", 47033)))
        assertFalse(isConflict(JSONObject().put("code", 47011).put("message", "INPUT_VERSION_CONFLICT")))
        assertFalse(isConflict(JSONObject().put("reason", "MODEL_VERSION_CONFLICT")))
    }

    @Test
    fun recoveryUsesOriginalCommandVersionsAndIgnoresMalformedRequests() {
        val request = JSONObject().put("deviceId", "d").put("expectedInputVersion", "8")
            .put("expectedControlVersion", "2")
        val pending = RemotePendingSend("c", "s", "draft", request.toString())
        assertEquals(RemoteInputConflict("s", "d", "8", "2"), RemoteInputConflict.from(pending))
        assertEquals(null, RemoteInputConflict.from(pending.copy(requestBody = "{")))
    }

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
