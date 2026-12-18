package com.youdao.lobsterai

import android.content.SharedPreferences
import org.junit.Assert.*
import org.junit.Test
import java.lang.reflect.Proxy
import java.time.Instant

class AttributionObservationQueueTest {
    private val first = Instant.parse("2026-12-08T15:58:00Z").toEpochMilli()
    private val d1 = Instant.parse("2026-12-08T16:03:00Z").toEpochMilli()
    private val d2 = Instant.parse("2026-12-09T16:00:00Z").toEpochMilli()
    private val oaid = BusinessIdentifiers(oaid = "oaid")
    private val umid = BusinessIdentifiers(umid = "umid")
    private val rows = mutableMapOf<String, Any>()
    private val queue get() = AttributionObservationQueue(preferences(rows))

    @Test fun legacyProgressSurvivesAndPromotionResendsOnlyTheNewPayload() {
        for (sent in -1..1) rows["${first + sent}_A"] = sent
        val old = queue.entries()
        assertTrue(old.none { it.foreground })
        assertEquals(listOf(-1, 0, 1), old.map { it.sent })
        queue.deliver(old.last(), first, umid, true) { error("legacy UMID already delivered") }
        queue.record(first + 1, "A", false, first)
        assertEquals(old, queue.entries())

        queue.record(first + 1, "A", true, first)
        queue.record(first + 1, "B", false, first)
        fun promoted() = queue.entries().single { it.observedAt == first + 1 && it.owner == "A" }
        assertTrue(promoted().foreground)
        assertEquals(-1, promoted().sent)
        queue.deliver(promoted(), first, umid, true) { assertTrue(it); ObservationDelivery.ACCEPTED }
        queue.record(first + 1, "A", false, first)
        queue.record(first + 1, "A", true, first)
        assertEquals(1, promoted().sent)
        assertFalse(queue.entries().single { it.owner == "B" }.foreground)
    }

    @Test fun earliestBeijingNextDaySurvivesAFullQueueAndOaidBackfillAfterRestart() {
        val guest = AttributionObservationQueue.ANONYMOUS
        repeat(64) { queue.record(first + it, guest, true, first) }
        queue.record(d1 + 1, guest, true, first)
        queue.record(d1, guest, true, first) // earlier occurrence enqueued out of order
        queue.record(d1 - 1, guest, false, first)
        fun retained() = queue.entries().single { it.observedAt == d1 }
        queue.deliver(retained(), first, umid, false) { assertFalse(it); ObservationDelivery.ACCEPTED }
        repeat(150) { queue.record(d2 + it, guest, it % 2 == 0, first) }
        assertEquals(64, queue.entries().size)
        assertEquals(d1, queue.entries().first().observedAt)
        assertEquals(1, retained().sent)
        assertTrue(retained().foreground)
        queue.deliver(retained(), first, umid, false) { error("duplicate UMID delivery") }
        queue.deliver(retained(), first, oaid, false) { assertFalse(it); ObservationDelivery.ACCEPTED }
        assertFalse(queue.entries().any { it.observedAt == d1 })
    }

    @Test fun missingOwnerAndUnauthorizedRetryDeliverD1WithoutBindingAnotherAccount() {
        queue.record(d1, "A", true, first)
        fun entry() = queue.entries().single()
        val attempts = mutableListOf<Boolean>()
        queue.deliver(entry(), first, umid, false) {
            attempts.add(it); ObservationDelivery.ACCEPTED
        }
        assertEquals(listOf(false), attempts)
        assertEquals(-1, entry().sent)
        assertEquals(1, entry().installationSent)
        queue.deliver(entry(), first, umid, false) { error("already acknowledged without a token") }
        attempts.clear()
        queue.deliver(entry(), first, oaid, true) {
            attempts.add(it)
            if (it) ObservationDelivery.UNAUTHORIZED else ObservationDelivery.ACCEPTED
        }
        assertEquals(listOf(true, false), attempts)
        assertEquals(-1, entry().sent)
        assertEquals(2, entry().installationSent)
        repeat(80) { queue.record(d2 + it, "B", true, first) }
        val original = queue.entries().first()
        assertEquals(d1, original.observedAt)
        assertEquals("A", original.owner)
        queue.deliver(original, first, oaid, false) { error("OAID already delivered for the installation") }
        // Identifiers can be unavailable on the next process start. The owner binding is still required.
        queue.deliver(original, first, BusinessIdentifiers(), true) { assertTrue(it); ObservationDelivery.ACCEPTED }
        assertFalse(queue.entries().any { it.owner == "A" })
    }

    @Test fun accountAckBeforeLogoutOnlyNeedsInstallationEnrichment() {
        queue.record(d1, "A", true, first)
        queue.deliver(queue.entries().single(), first, umid, true) { assertTrue(it); ObservationDelivery.ACCEPTED }
        queue.deliver(queue.entries().single(), first, umid, false) { error("installation already saw this UMID") }
        queue.deliver(queue.entries().single(), first, oaid, false) { assertFalse(it); ObservationDelivery.ACCEPTED }
        assertTrue(queue.entries().isEmpty())
    }

    @Test fun ordinaryAndNonD1AccountRecordsWaitForTheOriginalAccount() {
        queue.record(d1, "login", false, first)
        queue.record(d2, "later", true, first)
        queue.record(d1, "upgrade", true, null)
        for (entry in queue.entries()) {
            val opened = if (entry.owner == "upgrade") null else first
            val result = queue.deliver(entry, opened, oaid, false) { error("unexpected installation fallback") }
            assertEquals(ObservationDelivery.UNAUTHORIZED, result)
        }
        assertEquals(3, queue.entries().size)
    }

    private fun preferences(values: MutableMap<String, Any>): SharedPreferences {
        val editor = Proxy.newProxyInstance(SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java)) { proxy, method, args ->
            when (method.name) {
                "putInt", "putString" -> { values[args!![0] as String] = args[1]; proxy }
                "remove" -> { values.remove(args!![0] as String); proxy }
                "commit" -> true
                else -> error(method.name)
            }
        } as SharedPreferences.Editor
        return Proxy.newProxyInstance(SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java)) { _, method, _ ->
            when (method.name) {
                "getAll" -> values.toMap()
                "edit" -> editor
                else -> error(method.name)
            }
        } as SharedPreferences
    }
}
