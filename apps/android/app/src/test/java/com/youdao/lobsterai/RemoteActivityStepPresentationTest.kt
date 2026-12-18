package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteActivityStepPresentationTest {
    private fun input(name: String = "Bash") = RemoteContentBlock("tool_input", "{}", null, "input", "call", name)
    private val output = RemoteContentBlock("tool_output", "ok", null, "output", "call", "Bash")
    private fun tool(status: String) = RemoteToolState("call", "run", "1", "Bash", status, "", null)

    @Test fun commandLabelsUseDescriptionForBothLiveAndSettledSteps() {
        val text = JSONObject().put("command", "python -c import_pptx")
            .put("description", "  检查 python-pptx\n 是否可用  ").toString()
        for (name in listOf("Bash", "exec", "shell")) {
            for (active in listOf(true, false)) assertEquals("检查 python-pptx 是否可用",
                RemoteActivityPresentation.toolLabel(name, text, active))
        }
    }
    @Test fun missingOrInvalidDescriptionsNeverLeakCommandsIntoLabels() {
        for (text in listOf("", "{", "[]", "null", "123", "{\"description\":123,\"command\":\"pwd\"}",
            "{\"description\":\"  \",\"command\":\"pwd\"}")) {
            assertEquals("正在运行命令", RemoteActivityPresentation.toolLabel("Bash", text, true))
            assertEquals("运行了命令", RemoteActivityPresentation.toolLabel("Bash", text, false))
        }
    }
    @Test fun fileNamesSupportAllAliasesAndBothDesktopPlatforms() {
        for (key in listOf("file_path", "path", "filePath", "target_file", "targetFile")) {
            for (path in listOf("/tmp/skills/SKILL.md", "C:\\Users\\tester\\skills\\SKILL.md")) {
                val text = JSONObject().put(key, path).toString()
                for (name in listOf("Read", "read_file")) {
                    assertEquals("读取了 SKILL.md", RemoteActivityPresentation.toolLabel(name, text, false))
                    assertEquals("正在读取 SKILL.md", RemoteActivityPresentation.toolLabel(name, text, true))
                }
                assertEquals("写入了 SKILL.md", RemoteActivityPresentation.toolLabel("Write", text, false))
                assertEquals("修改了 SKILL.md", RemoteActivityPresentation.toolLabel("MultiEdit", text, false))
                assertEquals(path, RemoteActivityPresentation.toolInputDisplay("Read", text))
            }
        }
    }
    @Test fun expandedDetailsKeepLongMultilineCommandsAndUnknownToolArguments() {
        val command = "python " + "long_parameter ".repeat(30) + "\nsecond command"
        for (key in listOf("command", "cmd", "script")) {
            val text = JSONObject().put(key, command).put("description", "检查环境").toString()
            assertEquals(command, RemoteActivityPresentation.toolInputDisplay("Bash", text))
        }
        val unknown = "{\"first\":123,\"second\":\"complete value\"}"
        assertEquals(123, JSONObject(RemoteActivityPresentation.toolInputDisplay("unknown", unknown)).getInt("first"))
        assertEquals("partial", RemoteActivityPresentation.toolInputDisplay("Bash", "partial"))
    }
    @Test fun terminalAndHistoricalResponsesNeverRestartToolActivity() {
        for (status in listOf("pending", "queued", "starting", "running", "waiting_user", "waiting_approval",
            "succeeded", "failed", "cancelled", "interrupted", "unknown")) {
            assertFalse(status, RemoteActivityPresentation.isToolActive(input(), null, tool(status), false))
            assertEquals(status, status in setOf("pending", "queued", "starting", "running", "waiting_user", "waiting_approval"),
                RemoteActivityPresentation.isToolActive(input(), null, tool(status), true))
        }
        assertFalse(RemoteActivityPresentation.isToolActive(input(), null, null, false))
        assertTrue(RemoteActivityPresentation.isToolActive(input(), null, null, true))
        assertFalse(RemoteActivityPresentation.isToolActive(input(), output, null, true))
        assertFalse(RemoteActivityPresentation.isToolActive(output, null, null, true))
    }
    @Test fun headerUsesSameDescriptionAndCountsStillDeduplicateInputAndOutput() {
        val block = input().copy(text = "{\"description\":\"检查工作目录\",\"command\":\"pwd\"}")
        assertEquals("检查工作目录", RemoteActivityPresentation.header(listOf(block), emptyList(),
            listOf(tool("running")), true, "summary"))
        assertEquals("summary", RemoteActivityPresentation.header(listOf(block), emptyList(),
            listOf(tool("interrupted")), true, "summary"))
        assertEquals("运行了 1 个命令", RemoteActivityPresentation.summary(listOf(block, output), emptyList()))
        assertEquals(1, RemoteActivityPresentation.rows(listOf(RemoteResponseBlock("m1", block),
            RemoteResponseBlock("m2", output))).size)
        assertEquals("深度思考", RemoteActivityPresentation.summary(emptyList(), emptyList()))
    }
    @Test fun unicodeDescriptionsAreShortenedWithoutSplittingSurrogates() {
        val text = JSONObject().put("description", "😀".repeat(100)).toString()
        val label = RemoteActivityPresentation.toolLabel("Bash", text, false)
        assertEquals("😀".repeat(77) + "...", label)
    }
    @Test fun labelsTranslateToEnglish() {
        for ((chinese, english) in mapOf("深度思考" to "Thought process", "运行了命令" to "Ran a command",
            "正在读取 SKILL.md" to "Reading SKILL.md", "读取了 SKILL.md" to "Read SKILL.md",
            "修改了 App.kt" to "Edited App.kt", "使用了 custom" to "Used custom")) {
            assertEquals(english, L10n.source(chinese, AppLanguage.ENGLISH))
            assertEquals(chinese, L10n.source(chinese, AppLanguage.SIMPLIFIED_CHINESE))
        }
    }
}
