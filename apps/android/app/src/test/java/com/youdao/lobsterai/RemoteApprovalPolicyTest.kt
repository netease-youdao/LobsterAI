package com.youdao.lobsterai

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteApprovalPolicyTest {
    private val resolution = RemoteApprovalResolution("idle", null, null, null)
    private val approval = RemoteApproval("approval-a", "run-a", "1", "允许操作", "风险摘要", "digest",
        true, false, "2099-01-01T00:00:00Z", "pending", resolution)
    private val desktop = RemoteDesktop("device-a", "电脑", null, null, "online", null, true, true, true,
        hasControlAccess = true, capabilities = setOf("approval_dual_control_v1", "approval.respond"))

    @Test fun dualCapabilityAndIdleResolutionAreBothRequired() {
        assertTrue(RemoteApprovalPolicy.canRespond(approval, setOf("approval_dual_control_v1"), desktop,
            true, true, "run-a", false, Instant.parse("2026-01-01T00:00:00Z")))
        assertFalse(RemoteApprovalPolicy.canRespond(approval, emptySet(), desktop,
            true, true, "run-a", false, Instant.parse("2026-01-01T00:00:00Z")))
        assertFalse(RemoteApprovalPolicy.canRespond(approval.copy(resolution = null), setOf("approval_dual_control_v1"), desktop,
            true, true, "run-a", false, Instant.parse("2026-01-01T00:00:00Z")))
    }

    @Test fun onlyCompleteSnapshotsCloseMissingRequestsAndTerminalDecisionsStayClosed() {
        val resolved = approval.copy(id = "resolved", version = "2", status = "denied")
        val current = listOf(approval, resolved)
        assertEquals(current, RemoteApprovalPolicy.merge(current, emptyList()))
        val complete = RemoteApprovalPolicy.merge(current, emptyList(), completeSnapshot = true)
        assertEquals(listOf(resolved), complete)
        assertEquals(complete, RemoteApprovalPolicy.merge(complete, listOf(approval.copy(id = resolved.id))))
    }

    @Test fun incompleteSummariesCannotBeApprovedAndReadOnlyCardsExplainWhy() {
        val now = Instant.parse("2026-01-01T00:00:00Z")
        assertFalse(RemoteApprovalPolicy.canRespond(approval.copy(summaryTruncated = true), setOf("approval_dual_control_v1"),
            desktop, true, true, "run-a", false, now))
        val local = approval.copy(remoteAllowed = false, requiresLocalAction = true)
        assertEquals("请在电脑处理", RemoteApprovalPolicy.statusLabel(local, "run-a", now))
        assertEquals("审批已失效", RemoteApprovalPolicy.statusLabel(approval, "old-run", now))
        assertEquals("已过期，等待电脑更新", RemoteApprovalPolicy.statusLabel(approval, "run-a", Instant.parse(approval.expiresAt)))
    }

    @Test fun malformedResolutionAndPendingCommandCloseTheGate() {
        val malformed = approval.copy(resolution = RemoteApprovalResolution("finished", "mobile", "approve", null))
        assertFalse(RemoteApprovalPolicy.canRespond(malformed, setOf("approval_dual_control_v1"), desktop,
            true, true, "run-a", false))
        assertFalse(RemoteApprovalPolicy.canRespond(approval, setOf("approval_dual_control_v1"), desktop,
            true, true, "run-a", true))
    }

    @Test fun terminalWatermarkCannotBeResurrectedByNewerPendingData() {
        val finished = approval.copy(version = "2", status = "approved",
            resolution = RemoteApprovalResolution("finished", "mobile", "approve", "2026-01-01T00:00:00Z"))
        val stalePending = approval.copy(version = "99")
        assertEquals(finished, RemoteApprovalPolicy.merge(listOf(finished), listOf(stalePending)).single())
    }

    @Test fun statusUsesResolutionInsteadOfCommandReceipt() {
        assertEquals("正在提交", RemoteApprovalPolicy.statusLabel(approval.copy(
            resolution = RemoteApprovalResolution("submitting", null, null, null))))
        assertEquals("正在核对处理结果", RemoteApprovalPolicy.statusLabel(approval.copy(
            resolution = RemoteApprovalResolution("unknown", null, null, null))))
    }
}
