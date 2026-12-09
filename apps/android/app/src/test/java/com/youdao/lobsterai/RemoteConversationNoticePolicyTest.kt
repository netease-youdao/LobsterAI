package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteConversationNoticePolicyTest {
    private val pending = RemotePendingSend("c", "s", "draft", "{}", "accepted", "1")

    @Test fun onlyNewTerminalFailuresOpenAnAlert() {
        val rejected = pending.copy(status = "rejected", statusVersion = "2")
        val expired = pending.copy(status = "expired", statusVersion = "2")
        assertTrue(RemoteConversationNoticePolicy.isNewFailure(pending, rejected))
        assertTrue(RemoteConversationNoticePolicy.isNewFailure(pending, expired))
        assertFalse(RemoteConversationNoticePolicy.isNewFailure(rejected, rejected))
        assertFalse(RemoteConversationNoticePolicy.isNewFailure(expired, expired))
        for (status in listOf("submitting", "accepted", "received", "applied", "reconciling")) {
            assertFalse(RemoteConversationNoticePolicy.isNewFailure(pending, pending.copy(status = status)))
        }
    }

    @Test fun aNewFailureRevisionCanShowItsUpdatedReason() {
        val rejected = pending.copy(status = "rejected", statusVersion = "2")
        assertTrue(RemoteConversationNoticePolicy.isNewFailure(rejected,
            rejected.copy(statusVersion = "3", error = "新的具体原因")))
    }
}
