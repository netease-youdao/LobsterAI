package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteProjectionPolicyTest {
    private fun successfulServerBaseline(
        projectionVersions: List<Int> = listOf(5),
        capabilities: Set<String> = setOf("reply_content_v1", "question_response_v1", "partial_read_view_v1"),
    ): Int? = RemoteProjectionPolicy.negotiate(projectionVersions, capabilities)

    @Test fun defaultSuccessBaselineIsProjection5() {
        assertEquals(5, successfulServerBaseline())
    }

    @Test fun oldProjectionsNeverBecomeACompatibilityFallback() {
        assertNull(successfulServerBaseline(projectionVersions = listOf(1, 2, 3)))
        assertNull(successfulServerBaseline(projectionVersions = listOf(1, 2, 3, 4), capabilities = emptySet()))
    }

    @Test fun extraHistoricalVersionsDoNotChangeTheRequestedProjection() {
        assertEquals(5, successfulServerBaseline(projectionVersions = listOf(1, 2, 3, 4, 5)))
    }

    @Test fun projectionNegotiatesLikeIOSWithoutRequiringOptionalReadView() {
        assertEquals(5, successfulServerBaseline(
            projectionVersions = listOf(4, 5),
            capabilities = setOf("reply_content_v1", "question_response_v1", "partial_read_view_v1"),
        ))
        assertEquals(5, successfulServerBaseline(
            projectionVersions = listOf(4, 5), capabilities = setOf("reply_content_v1", "question_response_v1"),
        ))
        assertEquals(4, successfulServerBaseline(
            projectionVersions = listOf(4, 5), capabilities = setOf("reply_content_v1"),
        ))
    }
}
