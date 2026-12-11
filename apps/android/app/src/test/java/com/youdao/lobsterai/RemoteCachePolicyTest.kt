package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

class RemoteCachePolicyTest {
    @Test fun cacheOnlyAppearsForTemporaryFailures() {
        assertTrue(RemoteCachePolicy.mayShowAfter(IOException("offline")))
        assertTrue(RemoteCachePolicy.mayShowAfter(RemoteApiException(503, 0, "busy")))
        assertTrue(RemoteCachePolicy.mayShowAfter(RemoteApiException(409, 47014, "syncing")))
        assertFalse(RemoteCachePolicy.mayShowAfter(RemoteApiException(403, 47002, "denied")))
        assertFalse(RemoteCachePolicy.mayShowAfter(RemoteApiException(410, 47010, "deleted")))
        assertFalse(RemoteCachePolicy.mayShowAfter(IllegalArgumentException("bad snapshot")))
        assertTrue(RemoteCachePolicy.accessRevoked(RemoteApiException(403, 47002, "denied")))
    }

    @Test fun malformedTimeoutKeepsCommandReconciliationAndCachePolicies() {
        for (status in listOf(408, 504)) {
            val error = RemoteTimeoutResponseException(status, IllegalArgumentException("Missing envelope"))
            assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(error))
            assertFalse(RemoteCachePolicy.mayShowAfter(error))
        }
    }

    @Test fun projectionUpgradeOnlyDeletesThePreviousDistinctCacheScope() {
        assertEquals("scope-v4", RemoteCacheMigrationPolicy.staleScope("scope-v4", "scope-v5"))
        assertNull(RemoteCacheMigrationPolicy.staleScope("scope-v5", "scope-v5"))
        assertNull(RemoteCacheMigrationPolicy.staleScope(null, "scope-v5"))
        assertNull(RemoteCacheMigrationPolicy.staleScope("", "scope-v5"))
    }

    @Test fun technicalServiceIdentityErrorsUseReadinessMessage() {
        assertEquals("服务尚未就绪，请稍后重试。", RemoteApiErrorPresentation.message(
            "服务数据身份尚未就绪，请稍后重试", "fallback"))
        assertEquals("服务尚未就绪，请稍后重试。", RemoteApiErrorPresentation.message(
            "Service data identity is not ready", "fallback"))
        assertEquals("fallback", RemoteApiErrorPresentation.message("", "fallback"))
    }
}
