package com.youdao.lobsterai
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteTaskCreditsTest {
    @Test fun optionalTokensStayAttachedToTheBilledTurn() {
        val details = JSONObject().put("uncachedInputTokens", 177).put("cacheReadTokens", 13800)
            .put("cacheWriteTokens", 0).put("outputTokens", 108)
        val item = turn().put("details", details)
        assertEquals(14085L, RemoteTaskCredits.turn(item)?.display?.details?.total)
        item.put("source", "cloud_ledger")
        assertEquals(14085L, RemoteTaskCredits.cloudTurn(item)?.display(true)?.details?.total)
        details.put("outputTokens", -1)
        assertNull(RemoteTaskCredits.cloudTurn(item)?.details)
        assertEquals("11.53", RemoteTaskCredits.cloudTurn(item)?.displayCreditsUsed)
    }

    private fun turn() = JSONObject("""{"schemaVersion":1,"source":"desktop_ledger_snapshot","status":"settled","billingScope":"personal","displayCreditsUsed":"11.53","requestCount":2,"failedRequestCount":0,"mediaPending":false,"updatedAt":"2026-11-05T06:44:00Z"}""")
    private fun task(version: String) = JSONObject("""{"schemaVersion":1,"source":"desktop_ledger_snapshot","sourceVersion":"$version","scope":"local_session_turns","coverage":"complete","totals":[{"billingScope":"personal","displayCreditsUsed":"11.53"}],"totalTurnCount":1,"knownTurnCount":1,"pendingTurnCount":0,"unavailableTurnCount":0,"updatedAt":"2026-11-05T06:44:00Z","reasons":[]}""")
    @Test fun malformedFeesAreIgnoredWithoutThrowing() {
        assertEquals("11.53", RemoteTaskCredits.turn(turn())?.amount)
        for (amount in listOf("-1.00", "1", "1e3", "01.00", "NaN")) assertNull(RemoteTaskCredits.turn(turn().put("displayCreditsUsed", amount)))
        assertNull(RemoteTaskCredits.turn(turn().put("failedRequestCount", 3)))
        assertNull(RemoteTaskCredits.task(task("0")))
        assertNull(RemoteTaskCredits.task(task("2").put("pendingTurnCount", 2)))
    }
    @Test fun versionsAreNumericAndNeverRegress() {
        val old = RemoteTaskCredits.task(task("9")); val new = RemoteTaskCredits.task(task("10"))
        assertEquals(new, RemoteTaskCredits.newer(old,new)); assertEquals(new,RemoteTaskCredits.newer(new,old))
        assertEquals(new,RemoteTaskCredits.newer(new,null))
    }
    private fun message(id: String, ordinal: String, role: String, reference: Boolean = false) =
        RemoteMessageItem(id, ordinal, "1", role, "body", reference,
            turnUsage = if (role == "user") RemoteTaskCredits.turn(turn()) else null)
    @Test fun feeAppearsOnlyOnLastAssistantAndNeverAcrossReference() {
        val user = message("u", "1", "user"); val a = message("a", "2", "assistant"); val b = message("b", "3", "assistant")
        assertEquals(setOf("b"), RemoteTaskCredits.byAssistantID(listOf(b,user,a)).keys)
        assertTrue(RemoteTaskCredits.byAssistantID(listOf(user,a,message("ref","3","assistant",true),message("c","4","assistant"))).isEmpty())
        assertTrue(RemoteTaskCredits.byAssistantID(listOf(a,b)).isEmpty())
    }
    @Test fun stoppedAnswerKeepsItsCreditsWhenAnArtifactFollows() {
        val user = message("user", "1", "user")
        val answer = message("answer", "2", "assistant").copy(preview = "Answer")
        val artifact = message("artifact", "3", "assistant").copy(blocks = listOf(
            RemoteContentBlock("artifact", null, null, "file", null, null)))
        val response = listOf(answer, artifact)
        val credits = RemoteTaskCredits.byAssistantID(listOf(user) + response)
        assertEquals(answer, RemoteActivityLayout.footerMessage(RemoteActivityLayout.sections(response), false))
        assertNull(credits[answer.id])
        assertEquals(user.turnUsage, RemoteTaskCredits.responseUsage(response, credits))
        assertNull(RemoteTaskCredits.responseUsage(listOf(message("other", "4", "assistant")), credits))
    }

    @Test fun v6RequiresAllCapabilitiesAndFallsBackSafely() {
        val caps = setOf("reply_content_v1","question_response_v1","task_credits_v1")
        assertEquals(6,RemoteProjectionPolicy.negotiate(listOf(4,5,6),caps))
        assertEquals(5,RemoteProjectionPolicy.negotiate(listOf(4,5,6),caps - "task_credits_v1"))
        assertNull(RemoteProjectionPolicy.negotiate(listOf(6),caps - "reply_content_v1"))
    }

    @Test fun cloudTurnUsageValidationAndFormatting() {
        val settled = RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"settled","displayCreditsUsed":"19.14"}"""))
        assertNotNull(settled)
        assertFalse(settled!!.needsRefresh)
        assertEquals("19.14", settled.display(runIsTerminal = true)?.formattedValue)

        val zero = RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"enterprise","status":"settled","displayCreditsUsed":"0.00"}"""))
        assertEquals("0.00", zero?.display(runIsTerminal = true)?.formattedValue)

        val partial = RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"partial","displayCreditsUsed":"12.38"}"""))
        assertNotNull(partial)
        assertTrue(partial!!.needsRefresh)
        assertEquals("≥12.38", partial.display(runIsTerminal = true)?.formattedValue)

        val pending = RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"pending","displayCreditsUsed":null}"""))
        assertNotNull(pending)
        assertTrue(pending!!.needsRefresh)
        assertNull(pending.display(runIsTerminal = false))
        assertEquals("统计中", pending.display(runIsTerminal = true)?.formattedValue)

        val unavailable = RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"unavailable","displayCreditsUsed":null}"""))
        assertNotNull(unavailable)
        assertFalse(unavailable!!.needsRefresh)
        assertNull(unavailable.display(runIsTerminal = true))

        // Invalid payloads must be rejected safely
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":2,"source":"cloud_ledger","billingScope":"personal","status":"settled","displayCreditsUsed":"1.00"}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"desktop_ledger_snapshot","billingScope":"personal","status":"settled","displayCreditsUsed":"1.00"}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"unknown","status":"settled","displayCreditsUsed":"1.00"}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"settled","displayCreditsUsed":null}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"settled","displayCreditsUsed":"19.1"}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"pending","displayCreditsUsed":"1.00"}""")))
        assertNull(RemoteTaskCredits.cloudTurn(JSONObject("""{"schemaVersion":1,"source":"cloud_ledger","billingScope":"personal","status":"unavailable","displayCreditsUsed":"0.00"}""")))
    }
}
