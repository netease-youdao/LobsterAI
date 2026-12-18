package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteSyncTargetTest {
    private val target = RemoteSyncTarget(
        version = 1,
        dataSpaceId = "space_1",
        dataGeneration = "9007199254740993",
    )

    @Test fun validatesStrictAsciiContractAndPreservesLargeGeneration() {
        assertTrue(target.isValid)
        assertInvalid(target.copy(version = 2))
        assertInvalid(target.copy(dataSpaceId = "同步空间"))
        assertInvalid(target.copy(dataSpaceId = "invalid space"))
        assertInvalid(target.copy(dataGeneration = "01"))
        assertInvalid(target.copy(dataGeneration = "１"))
    }

    @Test fun capabilityAndRegistrationMustAdvertiseTheSameTarget() {
        assertEquals(target, RemoteSyncTargetPolicy.discover(setOf("sync_target_v1"), target))
        assertEquals(target, RemoteSyncTargetPolicy.verify(target, target))
        assertThrows(IllegalStateException::class.java) {
            RemoteSyncTargetPolicy.discover(emptySet(), null as RemoteSyncTarget?)
        }
        assertThrows(IllegalStateException::class.java) {
            RemoteSyncTargetPolicy.verify(target, target.copy(dataGeneration = "2"))
        }
    }

    @Test fun protectedHeadersCannotBeOverridden() {
        val headers = RemoteSyncTargetHeaders.protected(
            mapOf(
                "X-Remote-Data-Space-Id" to "attacker",
                "X-Remote-Data-Generation" to "2",
                "X-Custom" to "kept",
            ),
            target,
        )
        assertEquals("space_1", headers["X-Remote-Data-Space-Id"])
        assertEquals("9007199254740993", headers["X-Remote-Data-Generation"])
        assertEquals("kept", headers["X-Custom"])
    }

    @Test fun cacheNamespaceIsolatedBySpaceAndGeneration() {
        fun namespace(value: RemoteSyncTarget) = RemoteCacheNamespace.compose(
            "api.example.com", "owner", "personal", "mobile", 5, value,
        )
        assertNotEquals(namespace(target), namespace(target.copy(dataGeneration = "2")))
        assertNotEquals(namespace(target), namespace(target.copy(dataSpaceId = "space_2")))
    }

    @Test fun errorClassificationAndChangeEventAreStable() {
        assertTrue(RemoteApiException(409, 47039, "changed").isSyncTargetChanged)
        var notified = false
        RemoteSyncTargetEvents.listener = { notified = true }
        try {
            RemoteSyncTargetEvents.notifyChanged()
            assertTrue(notified)
        } finally {
            RemoteSyncTargetEvents.listener = null
        }
    }

    private fun assertInvalid(value: RemoteSyncTarget) {
        assertTrue(!value.isValid)
    }
}
