package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteToolContentFormattingTest {
    // Aa and BB also collide in Java maps: differing insertion order must not leak into display.
    private val payloads = listOf(
        """{"BB":2,"Aa":1,"nested":{"z":9,"a":null},"steps":[{"z":3,"a":4},"second","first"],"ok":false}""",
        """{"ok":false,"steps":[{"a":4,"z":3},"second","first"],"nested":{"a":null,"z":9},"Aa":1,"BB":2}""",
    )
    private val expected = """
        {
          "Aa": 1,
          "BB": 2,
          "nested": {
            "a": null,
            "z": 9
          },
          "ok": false,
          "steps": [
            {
              "a": 4,
              "z": 3
            },
            "second",
            "first"
          ]
        }
    """.trimIndent()

    @Test fun repeatedRendersAndReorderedSnapshotsHaveIdenticalInputAndOutput() {
        repeat(500) { index ->
            val payload = payloads[index % payloads.size]
            assertEquals(expected, RemoteActivityPresentation.toolInputDisplay("custom", payload))
            val output = RemoteActivityPresentation.toolOutputDisplay(payload)
            assertEquals(expected, output)
            assertTrue(JSONObject(payload).similar(JSONObject(output)))
        }
    }

    @Test fun extractedObjectsAndArraysAlsoHaveStableNestedKeys() {
        for (key in listOf("result", "output", "message", "text")) {
            for (payload in payloads) {
                assertEquals(expected, RemoteActivityPresentation.toolOutputDisplay("""{"$key":$payload}"""))
                val array = RemoteActivityPresentation.toolOutputDisplay("""{"$key":[$payload,"second","first"]}""")
                assertEquals("[\n" + expected.prependIndent("  ") + ",\n  \"second\",\n  \"first\"\n]", array)
            }
        }
    }

    @Test fun plainMultilineTextCommandsAndExtractedStringsKeepTheirOrder() {
        val plain = "z last\na first\n  indented\n"
        assertEquals(plain, RemoteActivityPresentation.toolInputDisplay("custom", plain))
        assertEquals(plain, RemoteActivityPresentation.toolOutputDisplay(plain))
        for (key in listOf("command", "cmd", "script")) {
            val input = JSONObject().put(key, plain).put("timeout", 100).toString()
            assertEquals(plain, RemoteActivityPresentation.toolInputDisplay("bash", input))
        }
        for (key in listOf("result", "output", "message", "text")) {
            val output = JSONObject().put(key, plain).put("status", "stopped").toString()
            assertEquals(plain, RemoteActivityPresentation.toolOutputDisplay(output))
        }
    }

    @Test fun escapingEmptyContainersAndPrimitiveTypesSurviveFormatting() {
        val source = """{"quote\"key":"line\nnext\t\\中文😀","number":-2.5,"empty":{},"array":[],"nothing":null,"bool":true}"""
        val display = RemoteActivityPresentation.toolInputDisplay("custom", source)
        assertTrue(JSONObject(source).similar(JSONObject(display)))
        for (text in listOf("", "{", "[]", "null", "123")) {
            assertEquals(text, RemoteActivityPresentation.toolInputDisplay("custom", text))
            assertEquals(text, RemoteActivityPresentation.toolOutputDisplay(text))
        }
    }
}
