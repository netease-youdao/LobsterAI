package com.youdao.lobsterai
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
class RemoteAgentSettingsTest {
    private fun caps() = JSONObject("""{"schemaVersion":1,"deviceId":"d","agentId":"a","supported":true,"online":true,"binding":{"id":"b","version":"1","accountEpoch":"1"},"sections":{"identity":{"readable":true}}}""")
    @Test fun bindingAndReadPermissionAreRequired() {
        RemoteAgentSettingsValidation.capabilities(caps(),"d","a","identity")
        assertTrue(runCatching { RemoteAgentSettingsValidation.capabilities(caps(),"other","a","identity") }.isFailure)
        assertTrue(runCatching { RemoteAgentSettingsValidation.capabilities(caps().put("online",false),"d","a","identity") }.isFailure)
        assertTrue(runCatching { RemoteAgentSettingsValidation.capabilities(caps().apply { remove("binding") },"d","a","identity") }.isFailure)
        assertTrue(runCatching { RemoteAgentSettingsValidation.capabilities(caps(),"d","a","memory") }.isFailure)
    }
    @Test fun documentStatesMustMatchContent() {
        val doc = JSONObject("""{"revision":"1","readAt":"2026-11-05T06:44:00Z","documentState":"empty","value":{"text":""}}""")
        RemoteAgentSettingsValidation.content(doc,"identity")
        assertTrue(runCatching { RemoteAgentSettingsValidation.content(doc.put("documentState","present"),"identity") }.isFailure)
        assertTrue(runCatching { RemoteAgentSettingsValidation.content(doc.put("documentState","unknown"),"identity") }.isFailure)
    }
    @Test fun malformedCollaborationRowsAreRejectedBeforeRendering() {
        val result = JSONObject("""{"revision":"1","value":{"selected":[{"agentId":"a","agentVersion":"1"}],"candidates":[]}}""")
        RemoteAgentSettingsValidation.content(result,"collaboration")
        for (bad in listOf("null", "1", "{}", "{\"agentId\":1,\"agentVersion\":\"1\"}")) {
            result.getJSONObject("value").put("selected", org.json.JSONArray("[$bad]"))
            assertTrue(runCatching { RemoteAgentSettingsValidation.content(result,"collaboration") }.isFailure)
        }
        val duplicate = org.json.JSONArray("""[{"agentId":"a","agentVersion":"1"},{"agentId":"a","agentVersion":"2"}]""")
        result.getJSONObject("value").put("selected", org.json.JSONArray()).put("candidates", duplicate)
        assertTrue(runCatching { RemoteAgentSettingsValidation.content(result,"collaboration") }.isFailure)
    }
}
