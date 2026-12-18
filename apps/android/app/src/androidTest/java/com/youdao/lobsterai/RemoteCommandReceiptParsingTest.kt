package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteCommandReceiptParsingTest {
    @Test fun partialExecutionTargetIsAcceptedThroughJsonParser() {
        val command = RemoteCommandParser.parse(JSONObject("""
            {"commandId":"c1","status":"received","statusVersion":"2",
             "sessionId":"s1","runId":"r1","acceptedAt":"2026-09-14T00:00:00Z",
             "updatedAt":"2026-09-14T00:00:01Z",
             "executionTarget":{"agentId":null,"agentVersion":null,"workspaceId":null}}
        """.trimIndent()))

        assertNotNull(command.executionTarget)
        assertNull(command.executionTarget?.agentId)
        assertNull(command.executionTarget?.agentVersion)
        assertNull(command.executionTarget?.workspaceId)
    }

    @Test fun malformedExecutionTargetReportsNestedFieldPath() {
        try {
            RemoteCommandParser.parse(JSONObject("""
                {"commandId":"c1","status":"accepted","statusVersion":"1",
                 "executionTarget":{"agentId":7}}
            """.trimIndent()))
            fail("Expected receipt decoding to fail")
        } catch (error: RemotePayloadDecodingException) {
            assertEquals("type_mismatch@executionTarget.agentId", error.diagnostic)
        }
    }

    @Test fun missingRequiredReceiptFieldReportsFieldPath() {
        try {
            RemoteCommandParser.parse(JSONObject("""{"status":"accepted","statusVersion":"1"}"""))
            fail("Expected receipt decoding to fail")
        } catch (error: RemotePayloadDecodingException) {
            assertEquals("key_not_found@commandId", error.diagnostic)
        }
    }
}
