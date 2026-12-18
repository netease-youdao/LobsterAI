package com.youdao.lobsterai

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AndroidAttributionTest {
    private val scope = EnvironmentScope(AppEnvironment.TEST)
    private val id = "ffe3cfb7-f0bd-4b89-97c1-a64d332064fa"

    @Test fun lateIdentifiersAndAccountAssociationKeepTheOriginalOccurrence() {
        val first = androidObservationRequest(scope, id, 1000, 1200, BusinessIdentifiers(), null)
        val enriched = androidObservationRequest(scope, id, 1000, 1200, BusinessIdentifiers("umid", "oaid"), "business-token")
        fun json(request: okhttp3.Request) = JSONObject(Buffer().also { request.body!!.writeTo(it) }.readUtf8())
        assertEquals("POST", first.method)
        assertEquals("${scope.apiBaseUrl}/api/attribution/android/observation", first.url.toString())
        assertEquals(first.url, enriched.url)
        assertNull(first.header("Authorization"))
        assertEquals("Bearer business-token", enriched.header("Authorization"))
        assertEquals(setOf("installationId", "firstOpenAt", "observedAt"), json(first).keys().asSequence().toSet())
        val payload = json(enriched)
        for (key in json(first).keys()) assertEquals(json(first).get(key), payload.get(key))
        assertEquals(setOf("installationId", "firstOpenAt", "observedAt", "oaid", "umid"), payload.keys().asSequence().toSet())
        assertEquals("oaid", payload.getString("oaid"))
        assertEquals("umid", payload.getString("umid"))
    }

    @Test fun historicalForegroundCarriesAnExplicitlyUnknownFirstOpen() {
        val request = androidObservationRequest(scope, id, null, 1200, BusinessIdentifiers(), "business-token", foreground = true)
        val payload = JSONObject(Buffer().also { request.body!!.writeTo(it) }.readUtf8())
        assertTrue(payload.has("firstOpenAt") && payload.isNull("firstOpenAt"))
        assertEquals(1200L, payload.getLong("observedAt"))
        assertEquals("foreground", payload.getString("observationType"))
    }

    @Test fun consentWhileAlreadyVisibleDoesNotCountAsAnotherForeground() {
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry.createUnsafe(this) }
        val fromLaunch = mutableListOf<Boolean>()
        val fromConsent = mutableListOf<Boolean>()
        observeAttributionStarts(owner.lifecycle, fromLaunch::add)
        owner.lifecycle.currentState = Lifecycle.State.RESUMED
        observeAttributionStarts(owner.lifecycle, fromConsent::add)
        owner.lifecycle.currentState = Lifecycle.State.STARTED
        owner.lifecycle.currentState = Lifecycle.State.RESUMED
        owner.lifecycle.currentState = Lifecycle.State.CREATED
        owner.lifecycle.currentState = Lifecycle.State.RESUMED
        assertEquals(listOf(true, true), fromLaunch)
        assertEquals(listOf(false, true), fromConsent)
    }

    @Test fun userSubmitRechecksTheAccountEnvironmentAndPrivacyOnEachAttempt() {
        var allowed = true
        var loads = 0
        val submit = TaskAttribution(scope, "A", { allowed }, { loads++; id })
        assertNull(submit.installationId(scope, "B"))
        assertNull(submit.installationId(EnvironmentScope(AppEnvironment.TEST), "A"))
        assertEquals(0, loads)
        assertEquals(id, submit.installationId(scope, "A"))
        assertEquals(id, submit.installationId(scope, "A"))
        allowed = false
        assertNull(submit.installationId(scope, "A"))
        assertEquals(2, loads)
        allowed = true
        val revoked = TaskAttribution(scope, "A", { allowed }, { allowed = false; id })
        assertNull(revoked.installationId(scope, "A"))
        val unavailable = TaskAttribution(scope, "A", { true }, { error("disk unavailable") })
        assertNull(unavailable.installationId(scope, "A"))
    }

    @Test fun cloudTurnHeadersFollowOnlyTheExplicitSubmitAcrossTokenRetries() {
        var allowed = true
        val submit = TaskAttribution(scope, "A", { allowed }, { id })
        val header = "X-Lobster-Attribution-Installation"
        fun request(path: String, post: Boolean) = Request.Builder().url("${scope.apiBaseUrl}/api/cloud/v1/$path")
            .apply { if (post) post("{}".toRequestBody()) }.build()
        for (route in listOf("tasks", "tasks/task_A-1/runs")) {
            val base = request(route, true)
            val original = base.authenticatedCloudRequest("old", scope, "A", submit)
            val retry = base.authenticatedCloudRequest("refreshed", scope, "A", submit)
            assertEquals(id, original.header(header))
            assertEquals(id, retry.header(header))
            assertEquals("Bearer refreshed", retry.header("Authorization"))
            assertNull(base.authenticatedCloudRequest("refreshed", scope, "A", null).header(header))
            allowed = false
            assertNull(base.authenticatedCloudRequest("refreshed", scope, "A", submit).header(header))
            allowed = true
            assertNull(request(route, false).authenticatedCloudRequest("same", scope, "A", submit).header(header))
        }
        for (route in listOf("assets/uploads", "connection-tickets", "runs/r/cancel", "questions/q/answer")) {
            assertNull(request(route, true).authenticatedCloudRequest("same", scope, "A", submit).header(header))
        }
    }

    @Test fun cloudJournalRestoresOnlyTheExactOriginalUserWriteAfterProcessRestart() {
        val original = TaskAttribution(scope, "A", { true }, { id })
        val restarted = EnvironmentScope(AppEnvironment.TEST)
        var allowed = true
        var currentId = id
        var journal = "turn.original-workspace"
        val current = TaskAttribution(restarted, "A", { allowed }, { currentId })
        for (route in listOf("tasks", "tasks/task42/runs")) {
            val body = cloudObject("requestId" to "write-1", "input" to cloudObject("text" to "hello"))
            val disk = cloudTurnJournal(journal, route, body, true, original).toString()
            val saved = JSONObject(disk)
            val storedBody = saved.getJSONObject("body")
            assertEquals(body.toString(), storedBody.toString())
            assertFalse(storedBody.has(TaskAttribution.JOURNAL_SOURCE))
            assertFalse(disk.contains(id))
            fun replay(actualRoute: String = route, actualBody: JSONObject = storedBody, actor: TaskAttribution = current) =
                saved.attributionForCloudTurn({ actor }, { journal }, actualRoute, actualBody)
            val base = Request.Builder().url("${restarted.apiBaseUrl}/api/cloud/v1/$route").post(storedBody.toString().toRequestBody()).build()
            val proof = replay()
            fun header() = base.authenticatedCloudRequest("fresh", restarted, "A", proof).header(AndroidAttribution.INSTALLATION_HEADER)
            assertEquals(id, header())
            allowed = false
            assertNull(header())
            allowed = true
            currentId = "different-install"
            assertNull(header())
            currentId = id
            journal = "turn.other-enterprise-or-deployment"
            assertNull(header())
            journal = "turn.original-workspace"
            assertNull(replay("tasks/someone-else/runs")?.installationId(restarted, "A"))
            assertNull(replay(actualBody = JSONObject(disk).getJSONObject("body").put("requestId", "write-2"))?.installationId(restarted, "A"))
            assertNull(replay(actualBody = JSONObject(storedBody.toString()).put("input", "changed"))?.installationId(restarted, "A"))
            val otherOwner = TaskAttribution(restarted, "B", { true }, { id })
            assertNull(replay(actor = otherOwner)?.installationId(restarted, "B"))
            val prod = EnvironmentScope(AppEnvironment.PRODUCTION)
            assertNull(replay(actor = TaskAttribution(prod, "A", { true }, { id }))?.installationId(prod, "A"))
            // An old entry or an independent write cannot gain provenance from a later click.
            saved.remove(TaskAttribution.JOURNAL_SOURCE)
            assertNull(saved.attributionForCloudTurn({ error("unexpected identity lookup") }, { journal }, route, storedBody))
            assertFalse(cloudTurnJournal(journal, route, body, false, null).has(TaskAttribution.JOURNAL_SOURCE))
            assertFalse(cloudTurnJournal(journal, route, body, true, TaskAttribution(scope, "A", { false }, { id }))
                .has(TaskAttribution.JOURNAL_SOURCE))
        }
    }

    @Test fun remoteContinuationReplayRequiresItsOriginalCommandAndSource() {
        val source = TaskAttribution(scope, "A", { true }, { id })
        val body = cloudObject("commandId" to "c", "type" to "send_message", "sessionId" to "s", "payload" to cloudObject("text" to "hello"))
        val legacy = RemotePendingSend("c", "s", "hello", body.toString())
        assertNull(legacy.attributionForRetry(body) { error("legacy command") })
        val pending = legacy.withUserSubmission(source).copy(retryCount = 1)
        val restarted = EnvironmentScope(AppEnvironment.TEST)
        val current = TaskAttribution(restarted, "A", { true }, { id })
        fun header(record: RemotePendingSend = pending, exactBody: JSONObject = JSONObject(pending.requestBody)) =
            record.attributionForRetry(exactBody) { current }?.installationId(restarted, "A")
        assertEquals(id, header())
        assertNull(header(pending.copy(id = "another")))
        assertNull(header(pending.copy(sessionId = "another")))
        assertNull(header(exactBody = JSONObject(pending.requestBody).put("commandId", "another")))
    }
}
