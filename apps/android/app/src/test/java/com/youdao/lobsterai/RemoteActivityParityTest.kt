package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Expected labels copied from the iOS parity fixtures, including both language resources. */
class RemoteActivityParityTest {
    @Test fun titlesMatchIosInBothLanguagesAndLifecycleStates() {
        val resource = requireNotNull(javaClass.getResourceAsStream("/activity-step-parity.json"))
        val cases = resource.bufferedReader().use { JSONObject(it.readText()).getJSONArray("cases") }
        for (index in 0 until cases.length()) {
            val fixture = cases.getJSONObject(index)
            for (active in listOf(true, false)) {
                val key = if (active) "running" else "done"
                val title = RemoteActivityPresentation.toolLabel(fixture.getString("tool"), fixture.getString("input"), active)
                assertEquals(fixture.getString("tool"), fixture.getString(key), title)
                assertEquals(fixture.getString("tool"), fixture.getString(key + "English"), L10n.source(title, AppLanguage.ENGLISH))
                assertEquals(title, L10n.source(title, AppLanguage.SIMPLIFIED_CHINESE))
            }
        }
    }

    @Test fun invalidArgumentsAndEmptyInputsUseIosFallbacks() {
        for (input in listOf("", "{", "[]", "null", "{}", """{"plan":false,"todos":12,"paths":null,"query":123,"url":123}""")) {
            assertEquals("更新了任务进度", RemoteActivityPresentation.toolLabel("progress_card", input, false))
            assertEquals("查看了图片", RemoteActivityPresentation.toolLabel("view_image", input, false))
            assertEquals("使用了 web_search", RemoteActivityPresentation.toolLabel("web_search", input, false))
            assertEquals("读取了网页", RemoteActivityPresentation.toolLabel("web_fetch", input, false))
            assertEquals("正在读取网页", RemoteActivityPresentation.toolLabel("web_fetch", input, true))
        }
        assertEquals("更新了任务进度 1/1", RemoteActivityPresentation.toolLabel("progress_card",
            """{"plan":[null,12,{}, {"step":" "}, {"title":"Valid","status":"completed"}]}""", false))
        assertEquals("查看了图片", RemoteActivityPresentation.toolLabel("view_image", """{"paths":[],"path":"ignored.png"}""", false))
    }

    @Test fun truncationPreservesGraphemesAndUsesIosLimits() {
        val emoji = "👩🏽‍💻"
        assertEquals(emoji.repeat(77) + "...", RemoteActivityPresentation.toolLabel("Bash", JSONObject().put("description", emoji.repeat(100)).toString(), false))
        assertEquals("搜索了「" + "q".repeat(37) + "...」", RemoteActivityPresentation.toolLabel("web_search", JSONObject().put("query", "q".repeat(60)).toString(), false))
        assertEquals("读取了 " + "a".repeat(93) + "...", RemoteActivityPresentation.toolLabel("Read", JSONObject().put("path", "/tmp/" + "a".repeat(100) + ".swift").toString(), false))
        assertEquals("写入了 hello", RemoteActivityPresentation.toolLabel("Write", """{"content":"hello\nworld"}""", false))
    }

    @Test fun unknownNamesAndPollingClassificationMatchIos() {
        for (name in listOf("exec_command", "update_todo", "web-fetch", "read-file")) {
            assertEquals(RemoteActivityLayout.Kind.Tool, RemoteActivityLayout.kind(name))
            assertEquals("使用了 $name", RemoteActivityPresentation.toolLabel(name, "{}", false))
            assertFalse(RemoteActivityLayout.transient(RemoteContentBlock("tool_input", "{}", null, "input", "call", name)))
        }
        for (action in listOf("poll", "log", "list", " POLL ")) {
            val block = RemoteContentBlock("tool_input", JSONObject().put("action", action).toString(), null, "input", "call", "process")
            assertTrue(RemoteActivityLayout.transient(block))
        }
    }
}
