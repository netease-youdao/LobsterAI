package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RemoteSessionPresentationIntegrationTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private val client by lazy { RemoteDevicesClient(context) }
    private fun parse(json: JSONObject): RemoteSessionSummary = RemoteDevicesClient::class.java
        .getDeclaredMethod("parseSession", JSONObject::class.java).apply { isAccessible = true }
        .invoke(client, json) as RemoteSessionSummary
    private fun summary() = JSONObject().put("sessionId", "s").put("deviceId", "d")
        .put("localStatus", "completed").put("controlVersion", "7").put("latestSeq", "9007199254740993")
        .put("updatedAt", "2026-10-30T00:00:00Z")
        .put("inputVersion", "4").put("inputModel", JSONObject().put("modelRef", "m").put("version", "2"))
        .put("deletionGuard", JSONObject().put("version", "8").put("runId", JSONObject.NULL))
        .put("agent", JSONObject().put("agentId", "a").put("name", "Agent"))

    @Test fun rawCacheRoundTripPreservesNullEvidenceAndAllControlMetadata() {
        val scope = "presentation-${UUID.randomUUID()}"
        try {
            for (explicit in listOf(false, true)) {
                val data = summary().apply { if (explicit) put("run", JSONObject.NULL) }
                RemoteSessionCache(context).use { cache ->
                    assertTrue(cache.saveSnapshot(scope, "s", "d", "9007199254740993", JSONObject().put("session", data)))
                }
                RemoteSessionCache(context).use { cache ->
                    val restored = parse(cache.snapshot(scope, "s")!!.getJSONObject("session"))
                    assertEquals(parse(data), restored)
                    assertEquals(if (explicit) "已完成" else null, restored.statusPresentation?.title)
                    assertEquals("7", restored.controlVersion)
                    assertEquals("9007199254740993", restored.latestSeq)
                    assertEquals("m", restored.inputModel?.ref)
                    assertEquals("8", restored.deletionGuard?.version)
                    assertEquals("a", restored.agentId)
                    assertEquals("2026-10-30T00:00:00Z", restored.updatedAt)
                    assertNull(RemoteRunControlResolver.currentRun(restored, null))
                    assertNull(cache.snapshot("other-$scope", "s"))
                }
            }
        } finally { RemoteSessionCache(context).use { it.deleteScope(scope) } }
    }

    @Test fun productionCacheReadPreservesEvidenceAndRecoversAfterInvalidSnapshot() {
        val owner = "presentation-owner-${UUID.randomUUID()}"
        val scope = "presentation-scope-${UUID.randomUUID()}"
        val preferenceKey = "${AppConfiguration.apiBaseUrl.host}|$owner"
        val preferences = context.getSharedPreferences("remote_cache_scopes", android.content.Context.MODE_PRIVATE)
        val store = RemoteSessionCache(context)
        val commands = RemoteCommandStore(context)
        val pending = RemotePendingSend("pending", "s", "keep draft", "{}", retryCount = 2)
        fun save(session: JSONObject, seq: String) = store.saveSnapshot(scope, "s", "d", seq,
            JSONObject().put("snapshotSeq", seq).put("session", session)
                .put("messages", JSONObject().put("items", org.json.JSONArray())))
        try {
            preferences.edit().putString(preferenceKey, scope).commit()
            client.openCachedScope(owner)
            commands.saveDraft(owner, "s", "keep draft")
            commands.savePending(owner, pending)
            assertTrue(save(summary(), "1"))
            assertEquals(RemoteRunPresence.MISSING, client.cachedSnapshot("s")?.session?.runPresence)
            assertTrue(save(summary().put("run", JSONObject.NULL), "2"))
            assertEquals("已完成", client.cachedSnapshot("s")?.session?.statusPresentation?.title)
            assertTrue(save(summary().put("run", JSONObject().put("runId", "r").put("status", "running")
                .put("statusVersion", "9")), "3"))
            assertEquals("r", client.cachedSnapshot("s")?.session?.runId)
            assertTrue(save(summary().put("run", "invalid"), "4"))
            assertNull("Invalid cached control data must not escape the parser", client.cachedSnapshot("s"))
            assertEquals("4", client.cachedSeq("s"))
            assertNotNull("A read error must not erase the stored record", store.snapshot(scope, "s"))
            assertTrue(save(summary().put("run", JSONObject.NULL), "5"))
            assertEquals("已完成", client.cachedSnapshot("s")?.session?.statusPresentation?.title)
            assertEquals("5", client.cachedSnapshot("s")?.snapshotSeq)
            assertEquals("keep draft", commands.loadDraft(owner, "s"))
            assertEquals(pending, commands.loadPending(owner, "s"))
            client.openCachedScope("other-$owner")
            assertNull(client.cachedSnapshot("s"))
        } finally {
            preferences.edit().remove(preferenceKey).commit()
            commands.clearOwner(owner)
            store.deleteScope(scope)
            store.close()
        }
    }

    @Test fun productionParserRejectsMalformedRunAndNeverCreatesHistoricalFailure() {
        for (value in listOf<Any>("broken", 1, JSONObject(), JSONObject().put("runId", "r").put("status", "running"))) {
            assertTrue(runCatching { parse(summary().put("localStatus", "error").put("run", value)) }.isFailure)
        }
        val actual = parse(summary().put("run", JSONObject().put("runId", "r").put("status", "running").put("statusVersion", "9")))
        assertEquals("执行中", actual.statusPresentation?.title)
        assertEquals("r", RemoteRunControlResolver.currentRun(actual, null)?.id)
        assertFalse(RemoteActivityPresentation.hasStartupFailure(parse(summary().put("localStatus", "error"))))
    }

    @Test fun productionErrorDecoderPreservesReasonDetailAndRetryDelay() {
        val decode = RemoteDevicesClient::class.java.getDeclaredMethod("apiException",
            Int::class.javaPrimitiveType, JSONObject::class.java, String::class.java).apply { isAccessible = true }
        for ((reason, detail, expected) in listOf(
            Triple("SYNC_IN_PROGRESS", "INITIAL_IMPORT", RemoteDetailReadWait.INITIAL_IMPORT),
            Triple("SYNC_IN_PROGRESS", "DISPLAY_REPAIR_DEFERRED", RemoteDetailReadWait.DISPLAY_REPAIR),
            Triple("future", "INITIAL_IMPORT", RemoteDetailReadWait.VERIFYING_STATE))) {
            val error = decode.invoke(client, 409, JSONObject().put("code", 47014).put("data",
                JSONObject().put("reason", reason).put("reasonDetail", detail).put("retryAfterMs", 8000)), "fallback") as RemoteApiException
            assertEquals(reason, error.reason)
            assertEquals(detail, error.reasonDetail)
            assertEquals(8000, error.retryAfterMs)
            assertEquals(expected, RemoteDetailReadWait.from(error))
        }
        val legacy = decode.invoke(client, 409, JSONObject().put("code", 47014), "fallback") as RemoteApiException
        assertEquals(RemoteDetailReadWait.VERIFYING_STATE, RemoteDetailReadWait.from(legacy))
    }
}
