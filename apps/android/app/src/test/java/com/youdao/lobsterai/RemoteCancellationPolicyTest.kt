package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteCancellationPolicyTest {
    @Test fun newProtocolRequiresExplicitServerCapability() {
        assertNull(RemoteCancellationPolicy.controlVersion(listOf("run.cancel"), "8"))
        assertNull(RemoteCancellationPolicy.controlVersion(listOf("history_independent_cancel_v1"), null))
        assertEquals("8", RemoteCancellationPolicy.controlVersion(listOf("history_independent_cancel_v1"), "8"))
    }

    @Test fun originalRequestFixesRouteAndOtherCommandsStayOnV1() {
        assertEquals("/api/remote/v1/commands", RemoteCancellationPolicy.path("cancel_run", "s", null))
        assertEquals("/api/remote/v1/commands", RemoteCancellationPolicy.path("send_message", "s", "8"))
        assertEquals("/api/remote/v4/sessions/s%2F%20x/run-cancellations",
            RemoteCancellationPolicy.path("cancel_run", "s/ x", "8"))
    }

    @Test fun cancellationKeepsExactTargetVersionAndDeadline() {
        val expected = mapOf("commandId" to "c", "deviceId" to "d", "runId" to "r",
            "expectedControlVersion" to "8", "expiresAt" to "deadline")
        assertEquals(expected, RemoteCancellationPolicy.body("c", "d", "r", "8", "deadline"))
        assertEquals(expected, RemoteCancellationPolicy.body("c", "d", "r", "8", "deadline"))
    }
    @Test fun unresolvedRunAllowsManualRetryOnlyAfterThePreviousCommandSettles() {
        for (state in listOf("queued", "running", "reconciling")) {
            assertTrue(RemoteCancellationPolicy.canRequestStop(state))
        }
        for (state in listOf(null, "cancelling", "succeeded", "failed", "cancelled", "interrupted")) {
            assertFalse(RemoteCancellationPolicy.canRequestStop(state))
        }
        for (state in listOf("submitting", "accepted", "executing")) {
            assertTrue(RemoteStopRequest("c", state).blocksRetry("reconciling"))
        }
        assertFalse(RemoteStopRequest("c", "applied").blocksRetry("reconciling"))
        assertTrue(RemoteStopRequest("c", "applied").blocksRetry("running"))
        assertFalse(RemoteStopRequest("c", "rejected").blocksRetry("running"))
        assertFalse(RemoteStopRequest("c", "expired").blocksRetry("running"))
    }

    @Test fun pendingCommandIsQueriedUntilReceiptSettles() {
        assertFalse(RemoteStopRequest("c").needsConfirmation)
        assertTrue(RemoteStopRequest("c", "accepted").needsConfirmation)
        assertTrue(RemoteStopRequest("c", "executing").needsConfirmation)
        for (state in listOf("applied", "rejected", "expired")) {
            assertFalse(RemoteStopRequest("c", state).needsConfirmation)
        }
    }

    @Test fun terminalProjectionCanReleaseAnInflightStopButUnresolvedProjectionCannot() {
        assertTrue(RemoteCancellationPolicy.canForgetRequest("submitting", "cancelled"))
        assertTrue(RemoteCancellationPolicy.canForgetRequest("accepted", "succeeded"))
        assertFalse(RemoteCancellationPolicy.canForgetRequest("accepted", "reconciling"))
        assertFalse(RemoteCancellationPolicy.canForgetRequest("accepted", "cancelling"))
        assertFalse(RemoteCancellationPolicy.canForgetRequest("applied", "running"))
        assertTrue(RemoteCancellationPolicy.canForgetRequest("applied", "reconciling"))
        assertTrue(RemoteCancellationPolicy.canForgetRequest("applied", "cancelling"))
    }


}
