package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteInputModelContractTest {
    @Test fun sessionWireSourceSurvivesParsingAndPreventsCrossSourceAliasMatch() {
        val client=RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
        val parser=RemoteDevicesClient::class.java.getDeclaredMethod("parseSession",JSONObject::class.java).apply { isAccessible=true }
        val session=parser.invoke(client,JSONObject("""{"sessionId":"s","deviceId":"d","inputVersion":"2",
            "inputModel":{"modelRef":"ref","version":"9","source":"custom","displayName":"快速模型","providerLabel":"test","thinkingLevel":"high"}}""")) as RemoteSessionSummary
        val input=checkNotNull(session.inputModel)
        assertEquals("custom",input.source); assertEquals("ref",input.ref); assertEquals("9",input.version)
        val catalog=RemoteModelCatalogItem("ref","12",RemoteModelSource.CUSTOM,"新名称",null,true,true,true,listOf("high"),"high")
        assertEquals(catalog,RemoteInputModelSelection.effectiveSessionModel(input,listOf(catalog)))
        assertNull(RemoteInputModelSelection.effectiveSessionModel(input,listOf(catalog.copy(source=RemoteModelSource.SUBSCRIPTION))))
    }
    @Test fun replyLabelsUseTheExecutionSnapshotWithoutDroppingThePreset() {
        val client = RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
        val parser = RemoteDevicesClient::class.java.getDeclaredMethod("parseMessage", JSONObject::class.java)
            .apply { isAccessible = true }
        for (label in listOf("快速（deepseek-flash）", "旗舰（glm-5.3）", "Fast（deepseek-flash）", "custom-model", "", "  ", null)) {
            val wire = JSONObject().put("messageId", "reply").put("ordinal", "1").put("revision", "2")
                .put("role", "assistant").put("preview", "Reply").put("contentState", "complete")
            if (label != null) wire.put("inputModel", JSONObject().put("displayName", label))
            val message = parser.invoke(client, wire) as RemoteMessageItem
            assertEquals(label?.trim()?.takeIf { it.isNotEmpty() }, message.modelDisplayName)
        }
    }

    @Test fun modelWirePreservesPermissionReasonForBothCatalogSources() {
        val client = RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
        val parser = RemoteDevicesClient::class.java.getDeclaredMethod("parseModelArray", org.json.JSONArray::class.java)
            .apply { isAccessible = true }
        val wire = org.json.JSONArray("""[
            {"modelRef":"sub","version":"1","source":"subscription","available":false,"unavailableReason":"PERMISSION_DENIED"},
            {"modelRef":"custom","version":"1","source":"custom","available":false,"unavailableReason":"PERMISSION_DENIED"},
            {"modelRef":"unknown","version":"1","source":"subscription","available":false},
            {"modelRef":"ready","version":"1","source":"subscription","available":true}
        ]""")
        @Suppress("UNCHECKED_CAST")
        val models = parser.invoke(client, wire) as List<RemoteModelCatalogItem>
        assertEquals("PERMISSION_DENIED", models[0].unavailableReason)
        assertEquals(listOf("sub", "ready"), models.filter { it.isVisibleInPicker }.map { it.ref })
        assertEquals(listOf("ready"), models.filter { it.available }.map { it.ref })
    }

}
