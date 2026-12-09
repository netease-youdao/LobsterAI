package com.youdao.lobsterai

import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import org.junit.Assert.*
import org.junit.Test

class BusinessIdentifierCacheTest {
    private var permitted = true
    private var elapsed = 1000L
    private var umidReads = 0
    private val work = ArrayDeque<() -> Unit>()
    private val callbacks = ArrayDeque<(String?) -> Unit>()
    private val cache = BusinessIdentifierCache({ elapsed }, work::addLast)
    private val readUmid = { umidReads++; "umid-$umidReads" }

    private fun lookup(initialized: Boolean = true) =
        cache.lookup({ permitted }, if (initialized) readUmid else null, callbacks::addLast)

    @Test fun deniedAndQueuedLookupsSkipBothSdkAccessors() {
        permitted = false
        assertEquals(BusinessIdentifiers(), lookup())
        assertTrue(work.isEmpty())
        permitted = true
        lookup()
        permitted = false
        work.removeFirst().invoke()
        assertEquals(0, umidReads)
        assertTrue(callbacks.isEmpty())
    }

    @Test fun optOutDuringUmidReadDiscardsTheValueAndSkipsOaid() {
        cache.lookup({ permitted }, { permitted = false; "old-umid" }, callbacks::addLast)
        work.removeFirst().invoke()
        assertTrue(callbacks.isEmpty())
        permitted = true
        assertEquals(BusinessIdentifiers(), lookup())
        assertEquals(1, work.size)
    }

    @Test fun disabledRequestsStripCachedIdsAndLateCallbacksCannotRefillTheCacheAfterOptIn() {
        lookup()
        work.removeFirst().invoke()
        val delayed = callbacks.removeFirst()
        elapsed += 60_000
        lookup()
        work.removeFirst().invoke()
        callbacks.removeFirst().invoke("old-oaid")
        val original = "https://lobsterai-server.youdao.com/api/plans?cursor=next".toHttpUrl()
        val enriched = lookup().let { appendBusinessQuery(original, it.umid, it.oaid) }
        assertEquals("umid-2", enriched.queryParameter("umid"))
        assertEquals("old-oaid", enriched.queryParameter("umoaid"))

        permitted = false
        val stripped = lookup().let { appendBusinessQuery(enriched, it.umid, it.oaid) }
        assertNull(stripped.queryParameter("umid"))
        assertNull(stripped.queryParameter("umoaid"))
        assertEquals("next", stripped.queryParameter("cursor"))
        assertEquals(BuildConfig.UMENG_CHANNEL, stripped.queryParameter("app_channel"))
        assertTrue(work.isEmpty())

        permitted = true
        delayed("stale-oaid")
        assertEquals(BusinessIdentifiers(), lookup())
        work.removeFirst().invoke()
        callbacks.removeFirst().invoke("new-oaid")
        assertEquals(BusinessIdentifiers("umid-3", "new-oaid"), lookup())
    }

    @Test fun revokingAndReenablingBetweenRequestsInvalidatesQueuedWorkAndPendingOaid() {
        lookup(initialized = false)
        work.removeFirst().invoke()
        val delayed = callbacks.removeFirst()
        assertEquals(0, umidReads)
        elapsed += 60_000
        lookup()

        val originalGeneration = cache.generation
        cache.clear() // The usage switch was turned off and on with no request in between.
        assertNotEquals(originalGeneration, cache.generation)
        work.removeFirst().invoke()
        delayed("stale-oaid")
        assertEquals(0, umidReads)
        assertTrue(callbacks.isEmpty())
        assertEquals(BusinessIdentifiers(), lookup(initialized = false))
        work.removeFirst().invoke()
        callbacks.removeFirst().invoke("provider-oaid")
        assertEquals(BusinessIdentifiers(oaid = "provider-oaid"), lookup(initialized = false))
    }

    @Test fun cloudRequestRetryRebuildsTheBusinessQueryWhenIdentifiersAreUnavailable() {
        val scope = EnvironmentScope(AppEnvironment.TEST)
        val base = Request.Builder().url("${scope.apiBaseUrl}/api/cloud/v1/tasks?umid=old&umoaid=old&cursor=next").build()
        val retry = base.authenticatedCloudRequest("test", scope, "owner", null)
        assertNull(retry.url.queryParameter("umid"))
        assertNull(retry.url.queryParameter("umoaid"))
        assertEquals("next", retry.url.queryParameter("cursor"))
        assertEquals("android", retry.url.queryParameter("client_platform"))
    }
}
