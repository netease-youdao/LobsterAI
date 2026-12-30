package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AutomationHistoryTest {
    private val data = JSONObject("""{"items":[{"id":"a","sourceId":"s","revision":"1","kind":"scheduled",
        "status":"success","occurredAt":"2026-12-16T02:30:00.000Z","title":"Report","question":"",
        "answer":"Result","partial":false,"deliveryFailed":true}],"nextCursor":"next"}""")

    @Test fun displayKeepsAnswerAndDeliveryFailureSeparate() {
        val page = AutomationHistoryPage.decode(data, AutomationKind.SCHEDULED)
        assertEquals("Result", page.items.single().answer)
        assertTrue(page.items.single().missed)
        assertEquals("next", page.next)
        assertEquals(1, page.append(page, page.next).items.size)
        assertThrows(IllegalArgumentException::class.java) { AutomationHistoryPage.decode(data, AutomationKind.IM) }
    }

    @Test fun equalTimePagesRetainTheTailAndRejectOldCursorsAcrossRestart() {
        val first = AutomationHistoryPage.decode(data, AutomationKind.SCHEDULED)
        val start = AutomationHistoryPage(emptyList(), null)
        val middle = first.copy(items = listOf(first.items.single().copy(id = "b")), next = "last")
        val last = first.copy(items = listOf(first.items.single().copy(id = "c")), next = null)
        val part = start.append(first, null).append(middle, "next")
        assertSame(part, part.append(first, null))
        assertSame(part, part.append(middle, "next"))
        val done = part.append(last, "last")
        assertEquals(listOf("a", "b", "c"), done.items.map { it.id })
        assertNull(done.next)
        assertSame(done, done.append(first, null))
        assertSame(done, done.append(last, "last"))
        assertSame(start, start.append(middle, "next"))
        assertEquals(first, start.append(first, null))
    }

    @Test fun questionsOptInScopeAndRetryIdentity() {
        fun row() = AutomationHistoryPage.decode(data, AutomationKind.SCHEDULED).items.single()
        assertFalse(row().acceptsQuestion)
        val wire = data.getJSONArray("items").getJSONObject(0).put("canFollowUp", true)
        val draft = RunQuestionDraft("why")
        assertTrue(row().acceptsQuestion)
        val sent = row().request("desk", draft)
        assertEquals(draft.requestId, row().request("desk", draft).getString("requestId"))
        assertEquals(setOf("deviceId", "revision", "id", "requestId", "text"), sent.keys().asSequence().toSet())
        assertFalse(RunQuestionDraft(" ").valid)
        assertFalse(RunQuestionDraft("🙂".repeat(2001)).valid)
        val session = java.util.UUID.randomUUID().toString()
        wire.put("sessionId", session)
        assertEquals(session, row().linkedSession)
        assertFalse(row().acceptsQuestion)
        assertThrows(IllegalArgumentException::class.java) { row().request("desk", draft) }
        wire.put("kind", "im")
        val im = AutomationHistoryPage.decode(data, AutomationKind.IM).items.single()
        assertNull(im.linkedSession)
        assertFalse(im.acceptsQuestion)
        assertFalse(im.allowsIndependentTask)
        wire.remove("sessionId")
        wire.put("canCreateTask", true)
        val selected = AutomationHistoryPage.decode(data, AutomationKind.IM).items.single()
        assertFalse(selected.acceptsQuestion)
        assertTrue(selected.allowsIndependentTask)
        assertTrue(selected.request("desk", draft).getBoolean("createFromIm"))
        assertFalse(sent.has("createFromIm"))
    }

    @Test fun imPageEndsWithNullAndDoesNotDecodeAsCommands() {
        data.getJSONArray("items").getJSONObject(0).put("kind", "im").put("question", "Hello")
        data.put("nextCursor", JSONObject.NULL)
        val page = AutomationHistoryPage.decode(data, AutomationKind.IM)
        assertEquals("Hello", page.items.single().question)
        assertNull(page.next)
    }
}
