package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteReadRouteTest {
    @Test fun unsupportedRequiresNewBaselineAndStaysUntilReset() {
        val route = RemoteReadRoute()
        val original = route.generation
        assertFalse(route.requiresBaseline(false, null))
        assertTrue(route.requiresBaseline(true, null))
        assertFalse(route.requiresBaseline(true, original))
        assertTrue(route.reject(400, 47017, original))
        assertTrue(route.unavailable)
        assertTrue(route.requiresBaseline(true, original))
        assertFalse(route.requiresBaseline(true, route.generation))
        assertFalse(route.reject(400, 47017, original))
        route.reset()
        assertFalse(route.unavailable)
        assertTrue(route.requiresBaseline(true, original))
    }
    @Test fun errorsDoNotBecomePermissionToFallback() {
        listOf(403 to 47002, 404 to 47010, 404 to 404, 429 to 47011,
            503 to 47003, 503 to 47017, 426 to 47009).forEach { (status, code) ->
            val route = RemoteReadRoute()
            assertFalse(route.reject(status, code, route.generation))
            assertFalse(route.unavailable)
            assertEquals(0, route.generation)
        }
    }
    @Test fun lateFailureCannotDisableNewIdentity() {
        val route = RemoteReadRoute()
        val old = route.generation
        route.reset()
        assertFalse(route.reject(400, 47017, old))
        assertFalse(route.unavailable)
    }
}
