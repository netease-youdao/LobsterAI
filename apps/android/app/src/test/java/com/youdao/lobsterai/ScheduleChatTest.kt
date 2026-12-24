package com.youdao.lobsterai

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class ScheduleChatTest {
    private class Fixture : ScheduleSource, ScheduleJournal {
        private val now = "2026-12-15T00:00:00Z"
        private val policy = cloudObject("version" to 1, "canActivate" to true, "dispatchEnabled" to true,
            "supportsDialogInterpretation" to true)
        private val model = cloudObject("modelRef" to "fast", "displayName" to "Fast", "version" to "1")
        private val plan = cloudObject("id" to "sch", "version" to "1", "status" to "active", "title" to "News",
            "prompt" to "Original full instructions", "model" to model, "rule" to ScheduleRule(ScheduleFrequency.DAILY, "08:30", "UTC").toJson())
        override var identity = "workspace"
        override val enterprise = false
        override val ready = true
        override val caps = cloudObject("features" to cloudObject("scheduledTasks" to true, "mainAgent" to true), "schedulePolicy" to policy)
        override val catalog = cloudObject("catalogVersion" to "cat", "executionModes" to JSONArray().put(
            cloudObject("executionMode" to "standard", "defaultModelRef" to "fast", "models" to JSONArray().put(model))))
        override fun load(identity: String) = emptyList<ScheduleIntent>()
        override suspend fun record(identity: String, intent: ScheduleIntent, remove: Boolean) = Unit
        override fun destroy() = Unit

        val writes = mutableListOf<JSONObject>()
        var first = "2026-12-15T08:30:00Z"
        var reading: CompletableDeferred<Unit>? = null
        var wrongReceipt = false
        var interpretation = cloudObject("action" to "unsupported")
        val store = CloudScheduleStore(this, this)

        override suspend fun json(path: String, body: JSONObject?, query: Map<String, String>): JSONObject {
            return when {
                path == "schedules" && body == null -> cloudObject("items" to JSONArray(), "serverNow" to now)
                path == "schedules/preview" -> {
                    reading?.await()
                    cloudObject("serverNow" to now, "fireTimes" to JSONArray().put(first), "warnings" to JSONArray())
                }
                path == "schedules/interpret" -> {
                    assertTrue(body!!.getString("language") in setOf("zh", "en"))
                    assertEquals(setOf("text", "timeZone", "language"), body.keys().asSequence().toSet())
                    interpretation
                }
                path == "schedules/sch" -> plan
                path in setOf("schedules", "schedules/sch/update", "schedules/sch/pause") -> {
                    writes.add(body!!)
                    cloudObject("requestId" to if (wrongReceipt) "wrong" else body.field("requestId"),
                        "commandId" to body.field("commandId"), "scheduleId" to "sch", "nextFireAt" to first,
                        "status" to if (path.endsWith("/pause")) "paused" else "active",
                        "version" to if (path == "schedules") "1" else "2")
                }
                else -> throw AssertionError("Unexpected request $path")
            }
        }

        suspend fun open(): ScheduleChatState {
            store.enter()
            return ScheduleChatState(store, ScheduleDraft.new(Instant.parse(now), store.mode, ZoneId.of("UTC")))
        }
    }

    @Test fun clarifyOnceThenWriteAndRefetchFullPromptBeforeChanges() = runBlocking {
        val api = Fixture()
        val chat = api.open()
        chat.dispatch { submit("每天帮我读新闻") }
        assertTrue(api.writes.isEmpty())
        assertEquals(ScheduleQuestion.TIME, chat.question)
        chat.dispatch { submit("早上八点半") }
        assertEquals(1, api.writes.size)
        assertEquals("帮我读新闻", api.writes.single().field("prompt"))
        assertEquals("sch", chat.cards.single().id)
        chat.dispatch { submit("改成工作日早上9点吧") }
        assertEquals(2, api.writes.size)
        assertEquals("Original full instructions", api.writes.last().field("prompt"))
        assertEquals("1", api.writes.last().field("expectedVersion"))
        assertEquals("[1,2,3,4,5]", api.writes.last().getJSONObject("rule").getJSONArray("weekdays").toString())
        // The fixture still returns v1. An action on v2 must stop at the differing revision.
        chat.dispatch { submit("暂停") }
        assertEquals(2, api.writes.size)
    }

    @Test fun sensitiveAndInterpretedRequestsNeedConfirmationAndAChangedPreviewNeedsAnother() = runBlocking {
        val api = Fixture()
        val chat = api.open()
        chat.dispatch { submit("每天 08:30 发送邮件给客户") }
        assertNotNull(chat.review)
        assertTrue(api.writes.isEmpty())
        chat.cancelReview()
        assertNull(chat.review)
        api.interpretation = cloudObject("action" to "create", "title" to "News", "prompt" to "Summarize the news",
            "rule" to ScheduleRule(ScheduleFrequency.DAILY, "08:30", "UTC").toJson())
        chat.dispatch { submit("Read me the news daily at 08:30") }
        val review = chat.review!!
        assertEquals("News", review.draft.title)
        api.first = "2026-12-16T08:30:00Z"
        chat.dispatch { prepare(review.draft, approved = review) }
        assertTrue(api.writes.isEmpty())
        val confirmed = chat.review!!
        chat.dispatch { prepare(confirmed.draft, approved = confirmed) }
        assertEquals(api.first, api.writes.single().field("confirmedNextFireAt"))
    }

    @Test fun mismatchedReceiptLocksCreationAndDoesNotGenerateSuccess() = runBlocking {
        val api = Fixture()
        api.wrongReceipt = true
        val chat = api.open()
        chat.dispatch { submit("每天08:30整理新闻") }
        assertNotNull(chat.pending)
        assertTrue(chat.cards.isEmpty())
        chat.dispatch { submit("每天08:30整理新闻") }
        assertEquals(1, api.writes.size)
    }

    @Test fun leavingDuringPreviewCannotTriggerCreation() = runBlocking {
        val api = Fixture()
        val chat = api.open()
        val gate = CompletableDeferred<Unit>()
        api.reading = gate
        val first = async(start = CoroutineStart.UNDISPATCHED) { chat.dispatch { submit("每天08:30整理新闻") } }
        chat.dispatch { submit("每天08:30整理新闻") }
        assertEquals(1, chat.lines.size)
        api.store.leave(privacy = true)
        gate.complete(Unit)
        assertTrue(runCatching { first.await() }.exceptionOrNull() is CancellationException)
        assertTrue(api.writes.isEmpty())
    }
}
