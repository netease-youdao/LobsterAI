package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.net.URLDecoder
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class RLogTests {
    private val installation = RLogInstallation(UUID.randomUUID().toString(), "official")
    private fun event(epoch: Long = 1, time: Long = System.currentTimeMillis(), operation: String = "open") =
        RLogEvent(RLogAction.NAVIGATION, mapOf("operation" to operation), RLogContext(epoch, emptyMap()), createdAt = time)
    private fun waitFor(predicate: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        while (!predicate() && System.nanoTime() < deadline) Thread.sleep(5)
        assertTrue("Condition timed out", predicate())
    }
    private class Transport(private val handler: (String) -> RLogResponse = { RLogResponse(204) }) : RLogTransport {
        val calls = AtomicInteger()
        val cancellations = AtomicInteger()
        val urls = java.util.Collections.synchronizedList(mutableListOf<String>())
        override fun send(url: String, permitted: () -> Boolean): RLogResponse {
            check(permitted()); calls.incrementAndGet(); urls.add(url); return handler(url)
        }
        override fun cancel() { cancellations.incrementAndGet() }
    }
    private fun reporter(transport: RLogTransport, store: () -> RLogInstallation = { installation },
                         diagnostics: (String) -> Unit = {}) = RLogReporter(transport, store, "official", diagnostics, retryDelay = { 0 })

    @Test fun urlsFollowCrossPlatformContractAndPreservePlus() {
        val value = event().copy(context = RLogContext(1, mapOf("user_id" to "id+with space")))
        val url = checkNotNull(value.url(installation, "huawei"))
        val params = url.substringAfter('?').split('&').associate { part -> part.substringBefore('=') to URLDecoder.decode(part.substringAfter('='), "UTF-8") }
        assertEquals("wisdom", params["_npid"]); assertEquals("actions", params["_ncat"])
        assertEquals("android", params["os_platform"]); assertEquals("lobsterai_android_navigation", params["action"])
        assertEquals("id+with space", params["user_id"]); assertTrue(url.contains("%2B"))
        assertEquals("official", params["firstKeyfrom"]); assertEquals("huawei", params["latestKeyfrom"])
        assertEquals(value.id, params["eventId"]); assertEquals(value.createdAt.toString(), params["uts"])
        assertEquals("lobsterai_android_app_started", RLogAction.APP_STARTED.wireName)
    }
    @Test fun unapprovedAndFreeTextFieldsAreRejected() {
        for (fields in listOf(mapOf("prompt" to "secret"), mapOf("operation" to "private message"),
            mapOf("operation" to "https://example.test"), mapOf("user_id" to "injected"), mapOf("operation" to "x".repeat(97)))) {
            assertFalse(event().copy(fields = fields).valid())
        }
        assertFalse(RLogEvent(RLogAction.MODEL, mapOf("decision" to "approve"), RLogContext(1, emptyMap())).valid())
    }
    @Test fun numericBooleanAndCommandFieldsAreStrict() {
        val base = RLogEvent(RLogAction.INPUT, emptyMap(), RLogContext(1, emptyMap()))
        assertFalse(base.copy(fields = mapOf("attachment_count" to "-1")).valid())
        assertFalse(base.copy(fields = mapOf("command_id" to "1-1-1-1-1")).valid())
        assertFalse(base.copy(fields = mapOf("duration_ms" to "9999999999999999999999")).valid())
        assertTrue(base.copy(fields = mapOf("command_id" to UUID.randomUUID().toString(), "attachment_count" to "0")).valid())
        val voice = base.copy(action = RLogAction.VOICE)
        assertFalse(voice.copy(fields = mapOf("has_transcript" to "yes")).valid())
        assertTrue(voice.copy(fields = mapOf("has_transcript" to "false")).valid())
    }
    @Test fun malformedInstallationAndOversizedUrlFailClosed() {
        assertNull(event().url(installation.copy(uuid = "broken"), "official"))
        assertNull(event().url(installation, "invalid channel"))
        assertNull(event().copy(context = RLogContext(1, mapOf("user_id" to "x".repeat(9000)))).url(installation, "official"))
    }
    @Test fun anonymousAndUnknownLoggedInIdentityStayDistinct() {
        val identity = RLogIdentity()
        assertEquals("anonymous", identity.fields(0)["user_identity_state"])
        assertEquals("false", identity.fields(0)["is_subscriber"])
        identity.select("local-owner")
        assertEquals("missing", identity.fields(0)["user_identity_state"])
        assertEquals("", identity.fields(0)["log_Usid"])
        assertNull(identity.fields(0)["user_id"]); assertNull(identity.fields(0)["is_subscriber"])
        assertFalse(identity.fields(0).values.contains("local-owner"))
    }
    @Test fun accountSwitchRejectsDelayedIdentityAndSubscriptionExpires() {
        val identity = RLogIdentity(); identity.select("A"); val stamp = identity.generation
        identity.select("B"); identity.confirm(stamp, "server-A", "active", false, 0)
        assertNull(identity.fields(0)["user_id"])
        identity.confirm(identity.generation, "server-B", "active", false, 0)
        assertEquals("subscription", identity.fields(299999)["identityType"])
        assertNull(identity.fields(300000)["subscriptionStatus"])
        assertEquals("server-B", identity.fields(300000)["user_id"])
        identity.select(null); assertNull(identity.fields(0)["user_id"])
    }
    @Test fun enterpriseAndUnavailableSubscriptionAreNotPaidSubscriber() {
        val identity = RLogIdentity(); identity.select("owner")
        identity.confirm(identity.generation, "yid", "active", true, 0)
        assertEquals("enterprise", identity.fields(0)["identityType"])
        assertEquals("false", identity.fields(0)["is_subscriber"])
        identity.confirm(identity.generation, "yid", null, false, 0)
        assertNull(identity.fields(0)["identityType"])
        assertEquals("available", identity.fields(0)["user_identity_state"])
    }
    @Test fun disabledAndBackgroundQueuesNeverTouchStorageOrNetwork() {
        val transport = Transport(); val reads = AtomicInteger()
        reporter(transport, { reads.incrementAndGet(); installation }).use {
            it.track(event()); assertEquals(0, it.pendingCount())
            it.configure(true, false, 1); it.track(event()); Thread.sleep(60)
            assertEquals(0, reads.get()); assertEquals(0, transport.calls.get()); assertEquals(1, it.pendingCount())
            it.configure(true, true, 1); waitFor { it.pendingCount() == 0 }
            assertEquals(1, reads.get()); assertEquals(1, transport.calls.get())
        }
    }
    @Test fun overflowDropsOldestWaitingAndNeverExceedsBound() {
        val transport = Transport()
        reporter(transport).use {
            it.configure(true, false, 1)
            repeat(700) { index -> it.track(event(operation = "event_$index")); assertTrue(it.pendingCount() <= 500) }
            it.configure(true, true, 1); waitFor { it.pendingCount() == 0 }
            assertEquals(500, transport.calls.get()); assertTrue(transport.urls.first().contains("operation=event_200"))
        }
    }
    @Test fun overflowPreservesOneInFlightAndOnlyRunsOneRequest() {
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        val concurrent = AtomicInteger(); val peak = AtomicInteger()
        val transport = Transport {
            val current = concurrent.incrementAndGet(); peak.updateAndGet { maxOf(it, current) }
            entered.countDown(); release.await(2, TimeUnit.SECONDS); concurrent.decrementAndGet(); RLogResponse(204)
        }
        reporter(transport).use { reporter ->
            reporter.configure(true, true, 1); reporter.track(event())
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            repeat(700) { reporter.track(event()); assertTrue(reporter.pendingCount() <= 500) }
            release.countDown(); waitFor { reporter.pendingCount() == 0 }; assertEquals(1, peak.get())
        }
    }
    @Test fun revocationAndEnvironmentEpochDropPendingAndDelayedCompletions() {
        val transport = Transport()
        reporter(transport).use {
            it.configure(true, false, 1); it.track(event())
            it.configure(false, false, 2); assertEquals(0, it.pendingCount())
            it.configure(true, true, 3); it.track(event()); assertEquals(0, it.pendingCount())
            it.track(event(epoch = 3)); waitFor { it.pendingCount() == 0 }; assertEquals(1, transport.calls.get())
        }
    }
    @Test fun inFlightFailureCannotResurrectRevokedEvent() {
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        val transport = Transport { entered.countDown(); release.await(2, TimeUnit.SECONDS); RLogResponse(503) }
        reporter(transport).use {
            it.configure(true, true, 1); it.track(event()); assertTrue(entered.await(2, TimeUnit.SECONDS))
            it.configure(false, false, 2); it.configure(true, true, 3); release.countDown()
            waitFor { it.pendingCount() == 0 }; assertEquals(1, transport.calls.get())
        }
    }
    @Test fun transientFailuresRetryAtMostThreeTimesWithFrozenIdAndTime() {
        val transport = Transport { RLogResponse(503) }
        reporter(transport).use {
            it.configure(true, true, 1); it.track(event()); waitFor { transport.calls.get() == 3 && it.pendingCount() == 0 }
            assertEquals(1, transport.urls.distinct().size)
        }
    }
    @Test fun permanentFailureAndRedirectAreNeverRetried() {
        for (status in listOf(301, 400, 401, 403, 404)) {
            val transport = Transport { RLogResponse(status) }
            reporter(transport).use {
                it.configure(true, true, 1); it.track(event()); waitFor { it.pendingCount() == 0 }; assertEquals(1, transport.calls.get())
            }
        }
    }
    @Test fun thrownTransportAndDiagnosticsDoNotEscapeOrLoop() {
        val transport = Transport { throw java.io.IOException("private information") }
        reporter(transport, diagnostics = { throw IllegalStateException("diagnostic unavailable") }).use {
            it.configure(true, true, 1); it.track(event()); waitFor { it.pendingCount() == 0 }; assertEquals(3, transport.calls.get())
        }
    }
    @Test fun brokenStorageDisablesReporterInsteadOfRotatingIdentity() {
        val reads = AtomicInteger(); val transport = Transport()
        reporter(transport, { reads.incrementAndGet(); throw java.io.IOException() }).use {
            it.configure(true, true, 1); it.track(event()); waitFor { it.pendingCount() == 0 }
            repeat(10) { _ -> it.track(event()) }; assertEquals(1, reads.get()); assertEquals(0, transport.calls.get())
        }
    }
    @Test fun expiredAndFutureEventsAreDropped() {
        val transport = Transport()
        reporter(transport).use {
            it.configure(true, false, 1); it.track(event(time = 0)); it.track(event(time = Long.MAX_VALUE))
            it.configure(true, true, 1); waitFor { it.pendingCount() == 0 }; assertEquals(0, transport.calls.get())
        }
    }
    @Test fun diagnosticsAreRateLimitedAndExcludePayload() {
        val diagnostics = mutableListOf<String>()
        reporter(Transport(), diagnostics = diagnostics::add).use {
            it.configure(true, false, 1); repeat(1000) { _ -> it.track(event()) }
            assertEquals(listOf("overflow"), diagnostics)
        }
    }
    @Test fun retryAfterIsHonoredAndBackgroundDoesNotWakeRetry() {
        val transport = Transport { RLogResponse(429, 300_000) }
        reporter(transport).use {
            it.configure(true, true, 1); it.track(event()); waitFor { transport.calls.get() == 1 }
            it.configure(true, false, 1); Thread.sleep(60); assertEquals(1, transport.calls.get())
            assertEquals(1, it.pendingCount())
        }
    }
    @Test fun closedReporterDiscardsNewWork() {
        val transport = Transport(); val reporter = reporter(transport)
        reporter.configure(true, false, 1); reporter.track(event()); reporter.close()
        reporter.configure(true, true, 1); reporter.track(event()); assertEquals(0, reporter.pendingCount()); assertEquals(0, transport.calls.get())
    }
    @Test fun cancelledRunnableCannotConsumeReplacementWakeup() {
        val oldStarted = CountDownLatch(1); val releaseOld = CountDownLatch(1)
        val sending = CountDownLatch(1); val releaseSend = CountDownLatch(1)
        val schedules = AtomicInteger()
        val executor = object : java.util.concurrent.ScheduledThreadPoolExecutor(1) {
            override fun schedule(command: Runnable, delay: Long, unit: TimeUnit): java.util.concurrent.ScheduledFuture<*> {
                val wrapped = if (schedules.incrementAndGet() == 1) Runnable {
                    oldStarted.countDown(); releaseOld.await(2, TimeUnit.SECONDS); command.run()
                } else command
                return super.schedule(wrapped, delay, unit)
            }
        }
        val transport = Transport { sending.countDown(); releaseSend.await(2, TimeUnit.SECONDS); RLogResponse(204) }
        RLogReporter(transport, { installation }, "official", executor = executor).use {
            try {
                it.configure(true, true, 1); it.track(event()); assertTrue(oldStarted.await(2, TimeUnit.SECONDS))
                it.configure(true, true, 1); releaseOld.countDown()
                assertTrue(sending.await(2, TimeUnit.SECONDS))
                assertTrue("A cancelled wakeup must not leave an orphan timer", executor.queue.isEmpty())
                releaseSend.countDown(); waitFor { it.pendingCount() == 0 }; assertEquals(1, transport.calls.get())
            } finally { releaseOld.countDown(); releaseSend.countDown() }
        }
    }
    @Test fun unknownCommandReceiptDoesNotCountAsAcceptance() {
        assertEquals("unknown", rlogCommandOutcome("future_server_state"))
        assertEquals("unknown", rlogCommandOutcome("unknown"))
        for (value in listOf("queued", "pending", "accepted", "applied", "running", "completed")) assertEquals("accepted", rlogCommandOutcome(value))
        for (value in listOf("rejected", "expired", "failed")) assertEquals("rejected", rlogCommandOutcome(value))
    }
}
