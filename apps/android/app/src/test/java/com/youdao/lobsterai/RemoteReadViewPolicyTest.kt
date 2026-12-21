package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteReadViewPolicyTest {
    @Test fun incompleteDisplayAllowsAnswersWhenDecisionStateIsReady() {
        val view = RemoteReadViewState("complete", "ready", "complete", "partial")
        assertTrue(view.decisionsReady)
        assertFalse(view.complete)
        assertTrue(view.copy(display = "complete").complete)
        assertFalse(view.copy(session = "unavailable").decisionsReady)
        assertFalse(view.copy(display = "").decisionsReady)
        assertFalse(view.copy(display = "unknown").decisionsReady)
        assertFalse(view.copy(control = "reconciling").decisionsReady)
        assertFalse(view.copy(decisions = "partial").decisionsReady)
    }

    @Test fun approvalPagesMustBelongToTheSameRead() {
        val version = RemoteReadViewVersion("10", "1", "2", "3")
        val first = RemoteReadViewResult(RemoteMessagePage(emptyList(), null),
            RemoteReadViewState("complete", "ready", "complete", "partial"), 2000, "next", version = version)
        assertTrue(first.acceptsDecisionPage(first.copy(approvalsNextCursor = null)))
        assertFalse(first.acceptsDecisionPage(first.copy(version = version.copy(readSeq = "11"))))
        assertFalse(first.acceptsDecisionPage(first.copy(version = version.copy(controlCheckpointVersion = "4"))))
        assertFalse(first.acceptsDecisionPage(first.copy(routeGeneration = 1)))
        assertFalse(first.acceptsDecisionPage(first.copy(state = first.state.copy(control = "reconciling"))))
        val legacy = first.copy(version = null)
        assertTrue(legacy.acceptsDecisionPage(legacy))
        assertFalse(first.acceptsDecisionPage(legacy))
    }
}
