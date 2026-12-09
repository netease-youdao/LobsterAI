package com.youdao.lobsterai

import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteActivityTimingStoreTest {
    private val base = Instant.parse("2026-10-19T00:00:00Z").toEpochMilli()
    private var disk: String? = null
    private var writes = 0
    private val logs = mutableListOf<String>()
    private fun store(capacity: Int = 256) = RemoteActivityTimingStore(
        load = { disk }, save = { disk = it; writes++ }, capacity = capacity, log = { logs.add(it) })
    private val session = RemoteSessionSummary("s1", "d1", "desktop", "test", "", "", "running", "r1")
    private fun message(ordinal: Int, seconds: Long, role: String = "assistant", run: String? = "r1") =
        RemoteMessageItem("m$ordinal", "$ordinal", "1", role, "test", false,
            listOf(RemoteContentBlock("text", "test", null)), "complete", runId = run,
            createdAt = Instant.ofEpochMilli(base + seconds * 1000).toString())
    private fun RemoteActivityTimingStore.observe(messages: List<RemoteMessageItem>,
        namespace: String = "account1", session: RemoteSessionSummary = this@RemoteActivityTimingStoreTest.session,
        tools: List<RemoteToolState> = emptyList()) = observe(namespace, session, messages, tools, base + 400_000)
    private fun RemoteActivityTimingStore.start(response: List<RemoteMessageItem>, messages: List<RemoteMessageItem> = response,
        namespace: String = "account1", session: RemoteSessionSummary = this@RemoteActivityTimingStoreTest.session) =
        interval(namespace, session, response, messages, emptyList())?.start

    @Test fun reconnect63To50MessagesDoesNotMoveStart() {
        val store = store()
        val all = listOf(message(1, 0, "user")) + (2..63).map { message(it, it * 3L) }
        store.observe(all)
        val window = all.takeLast(50)
        store.observe(window)
        assertEquals(base, store.start(window))
    }

    @Test fun recreationAndScreenshotWindowRetain383SecondsInsteadOf238() {
        store().observe(listOf(message(1, 0, "user"), message(2, 10), message(51, 145)))
        val restored = store()
        val window = listOf(message(51, 145))
        restored.observe(window)
        assertEquals(383L, (base + 383_000 - restored.start(window)!!) / 1000)
    }

    @Test fun contextContinuationWithNewFirstMessageKeepsRunAnchor() {
        val store = store()
        store.observe(listOf(message(1, 0, "user"), message(2, 10)))
        val next = listOf(message(80, 180, "notice"), message(81, 181))
        store.observe(next)
        assertEquals(base, store.start(next))
    }

    @Test fun nextExecutionRejectsPrecedingUserFromOldRun() {
        val store = store()
        val user = message(1, 0, "user")
        store.observe(listOf(user, message(2, 5)))
        val next = message(3, 300, run = "r2")
        store.observe(listOf(user, next))
        assertEquals(base + 300_000, store.start(listOf(next), listOf(user, next)))
    }

    @Test fun missingRunFragmentCannotJoinTwoKnownExecutions() {
        val messages = listOf(message(1, 0), message(2, 5, run = null), message(3, 300, run = "r2"))
        val groups = RemoteConversationTimeline.entries(messages, emptyList()).filterIsInstance<RemoteConversationEntry.Response>()
        assertEquals(listOf(2, 1), groups.map { it.values.size })
        val store = store(); store.observe(messages)
        assertEquals(base + 300_000, store.start(listOf(messages.last()), messages))
    }

    @Test fun legacyUserAnchorPromotesOnlyOnce() {
        val store = store()
        val user = message(1, 0, "user", null)
        store.observe(listOf(user, message(2, 5, run = null)))
        val known = message(3, 60)
        store.observe(listOf(user, known))
        assertEquals(base, store.start(listOf(known)))
        val next = message(4, 300, run = "r2")
        store.observe(listOf(user, next))
        assertEquals(base + 300_000, store.start(listOf(next), listOf(user, next)))
    }

    @Test fun missingRunKeepsKnownUserWhileNewUserStartsFresh() {
        val store = store()
        val user = message(1, 0, "user", null)
        store.observe(listOf(user, message(2, 5)))
        val missing = message(3, 90, run = null)
        store.observe(listOf(user, missing))
        assertEquals(base, store.start(listOf(missing), listOf(user, missing)))
        val next = listOf(message(4, 300, "user", null), message(5, 310, run = null))
        store.observe(next)
        assertEquals(base + 300_000, store.start(listOf(next.last()), next))
    }

    @Test fun accountDeviceSessionAndSyncGenerationAreIsolated() {
        val store = store()
        store.observe(listOf(message(1, 0, "user"), message(2, 5)))
        val reply = listOf(message(2, 145))
        for ((namespace, scopedSession) in listOf("account2" to session, "account1:g2" to session,
            "account1" to session.copy(id = "s2"), "account1" to session.copy(deviceId = "d2"))) {
            store.observe(reply, namespace, scopedSession)
            assertEquals(base + 145_000, store.start(reply, namespace = namespace, session = scopedSession))
        }
    }

    @Test fun earlierHistoryMayCorrectEstimateButLaterWindowCannotRegress() {
        val store = store()
        val reply = listOf(message(2, 145))
        store.observe(reply)
        assertEquals(base + 145_000, store.start(reply))
        store.observe(listOf(message(1, 0, "user")) + reply)
        store.observe(reply)
        assertEquals(base, store.start(reply))
    }

    @Test fun completedDurationUsesMessageEndNotCurrentClock() {
        val store = store()
        store.observe(listOf(message(1, 0, "user"), message(2, 5)))
        val last = listOf(message(90, 383))
        store.observe(last)
        assertEquals("耗时 6分23秒", store.interval("account1", session, last, last, emptyList())?.duration())
    }

    @Test fun relatedToolStartSurvivesToolWindowReplacement() {
        val store = store()
        val reply = listOf(message(2, 145).copy(blocks = listOf(RemoteContentBlock("tool_input", "{}", null, toolCallId = "tool1"))))
        val tool = RemoteToolState("tool1", "r1", "1", "exec", "running", "", Instant.ofEpochMilli(base).toString(), null, null)
        store.observe(reply, tools = listOf(tool))
        store.observe(reply)
        assertEquals(base, store.start(reply))
    }

    @Test fun repeatedSnapshotsAndReadsDoNotWriteOrLogPerTick() {
        val store = store()
        val messages = listOf(message(1, 0, "user"), message(2, 5))
        store.observe(messages)
        val before = writes to logs.size
        repeat(100) { store.observe(messages); store.start(messages) }
        assertEquals(before, writes to logs.size)
    }

    @Test fun storageRecoversBoundsAndExpiresWithoutRawIdentifiers() {
        disk = "broken"
        val store = store(4)
        repeat(10) { store.observe(listOf(message(it, it.toLong(), run = "r$it"))) }
        assertEquals(4, JSONObject(disk!!).length())
        assertFalse(disk!!.contains("account1"))
        store.observe("account1", session, emptyList(), emptyList(), base + 31L * 86_400_000)
        assertEquals(0, JSONObject(disk!!).length())
    }
}
