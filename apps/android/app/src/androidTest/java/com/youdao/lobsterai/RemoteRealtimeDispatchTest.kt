package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises the production WS parser with server wire frames; opens no socket. */
@RunWith(AndroidJUnit4::class)
class RemoteRealtimeDispatchTest {
    @Test fun catalogResourceSurvivesTopLevelAndWrappedFrames() {
        val events = mutableListOf<List<String?>>()
        val realtime = RemoteRealtime(InstrumentationRegistry.getInstrumentation().targetContext) { type, session, device, resource ->
            events.add(listOf(type, session, device, resource))
        }
        val ready = RemoteRealtime::class.java.getDeclaredField("ready").apply { isAccessible = true }
        val handle = RemoteRealtime::class.java.getDeclaredMethod("handle", String::class.java).apply { isAccessible = true }
        try {
            ready.setBoolean(realtime, true)
            handle.invoke(realtime, """{"type":"catalog.changed","deviceId":"d1","resource":"agents"}""")
            handle.invoke(realtime, """{"type":"catalog.changed","data":{"deviceId":"d2","resource":"models"}}""")
            handle.invoke(realtime, """{"type":"catalog.changed","deviceId":"d1","sessionId":"s"}""")
            assertEquals(listOf(
                listOf("catalog.changed", null, "d1", "agents"),
                listOf("catalog.changed", null, "d2", "models"),
                listOf("catalog.changed", "s", "d1", null)), events)
        } finally { realtime.stop() }
    }

    @Test fun artifactEventWithoutLatestVersionRefreshesTheExactRevision() {
        val events = mutableListOf<List<String>>()
        val realtime = RemoteRealtime(InstrumentationRegistry.getInstrumentation().targetContext,
            { session, artifact, revision -> events.add(listOf(session, artifact, revision)); true }
        ) { _, _, _, _ -> fail("A handled artifact update should not reload the whole session") }
        try {
            RemoteRealtime::class.java.getDeclaredField("ready").apply { isAccessible = true }.setBoolean(realtime, true)
            RemoteRealtime::class.java.getDeclaredMethod("handle", String::class.java).apply { isAccessible = true }
                .invoke(realtime, """{"type":"session.event","eventType":"artifact.changed","sessionId":"s","payload":{"artifactId":"a","revision":"7","syncState":"uploading"}}""")
            assertEquals(listOf(listOf("s", "a", "7")), events)
        } finally { realtime.stop() }
    }

    @Test fun sessionAndRecoveryEventsRemainIndependentOfCatalogHints() {
        val events = mutableListOf<List<String?>>()
        val realtime = RemoteRealtime(InstrumentationRegistry.getInstrumentation().targetContext) { type, session, device, resource ->
            events.add(listOf(type, session, device, resource))
        }
        val ready = RemoteRealtime::class.java.getDeclaredField("ready").apply { isAccessible = true }
        val handle = RemoteRealtime::class.java.getDeclaredMethod("handle", String::class.java).apply { isAccessible = true }
        try {
            ready.setBoolean(realtime, true)
            handle.invoke(realtime, """{"type":"session.event","data":{"sessionId":"s","deviceId":"d","event":{"type":"session.reset"}}}""")
            handle.invoke(realtime, """{"type":"session.event","eventType":"artifact.changed","sessionId":"s","deviceId":"d","payload":{"syncState":"uploading"}}""")
            handle.invoke(realtime, """{"type":"command.changed","sessionId":"s","deviceId":"d"}""")
            handle.invoke(realtime, """{"type":"resync.required","code":"SEQ_GAP","sessionId":"s","deviceId":"d"}""")
            handle.invoke(realtime, """{"type":"resync.required","code":"ACCESS_REVOKED","sessionId":"s","deviceId":"d"}""")
            assertEquals(listOf("session.event", "artifact.changed", "command.changed", "resync.required", "access.revoked"), events.map { it[0] })
            assertTrue(events.all { it[1] == "s" && it[2] == "d" && it[3] == null })
            realtime.stop()
            handle.invoke(realtime, """{"type":"session.event","sessionId":"s","deviceId":"d"}""")
            assertEquals(5, events.size)
        } finally { realtime.stop() }
    }
}
