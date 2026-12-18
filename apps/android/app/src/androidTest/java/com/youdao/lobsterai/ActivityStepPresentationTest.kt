package com.youdao.lobsterai

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real conversation screen with local fixture state; no authenticated service or commands. */
@RunWith(AndroidJUnit4::class)
class ActivityStepPresentationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun stepDetailsSurviveUpdatesAndCompletionWithoutRawCommandTitles() = verifyDetails(false)

    @Test fun darkLargeTextKeepsToolContentReadableAndScrollable() = verifyDetails(true)

    @Test fun fileEditBatchesShowChangesAndPreserveResults() = verifyDetails(false, true)
    @Test fun fileEditBatchesSupportDarkLargeText() = verifyDetails(true, true)

    @Test fun executionTitlesIconsAndFailureSemanticsMatchIos() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val deadline = SystemClock.uptimeMillis() + 15000
        while (field("languageStore").get(activity) == null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100)
        val language = field("languageStore").get(activity) as AppLanguageStore
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val originalLanguage = language.preference
        val originalTheme = appearance.theme
        val originalFont = appearance.fontStep
        val originalSystemFont = appearance.followsSystemFont
        data class Step(val name: String, val input: String, val running: String, val done: String)
        val steps = listOf(
            Step("Bash", "{}", "正在运行命令", "运行了命令"),
            Step("Read", """{"path":"/tmp/SKILL.md"}""", "正在读取 SKILL.md", "读取了 SKILL.md"),
            Step("Edit", """{"path":"/tmp/app.kt"}""", "正在修改 app.kt", "修改了 app.kt"),
            Step("memory_search", "{}", "正在使用 memory_search", "使用了 memory_search"),
            Step("web_fetch", """{"url":"https://wttr.in/Beijing"}""", "正在读取网页 wttr.in", "读取了网页 wttr.in"),
            Step("view_image", """{"path":"/tmp/cover.png"}""", "正在查看图片 cover.png", "查看了图片 cover.png"),
            Step("sessions_spawn", "{}", "正在启动子 Agent", "启动了子 Agent"),
            Step("progress_card", """{"plan":[{"step":"Read","status":"completed"},{"step":"Build","status":"pending"}]}""", "正在更新任务清单", "更新了任务进度 1/2"),
            Step("cron", "{}", "正在使用 Cron", "使用了 Cron"),
            Step("server__excel_read", "{}", "正在使用 excel read", "使用了 excel read"),
        )
        val session = RemoteSessionSummary("pending:ios-parity", "device", "Computer", "iOS parity", "", "", "running", "run")
        fun block(index: Int) = RemoteContentBlock("tool_input", steps[index].input, null, "parity-$index", "call-$index", steps[index].name)
        fun message(blocks: List<RemoteContentBlock>) = RemoteMessageItem("parity", "1", "1", "assistant", "", false, blocks, "streaming", runId = "run")
        fun tool(index: Int, status: String) = RemoteToolState("call-$index", "run", "1", steps[index].name, status, "", null,
            error = if (status == "failed") "Request failed" else null)
        try {
            inst.runOnMainSync {
                if (field("connectivityListening").getBoolean(activity)) {
                    (activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager)
                        .unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "activity-fixture")
                set(activity, "remoteClient", null)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("activity-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", true)
                set(activity, "remoteControlStateStale", false)
                set(activity, "selectedSession", session)
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            for (english in listOf(false, true)) {
                inst.runOnMainSync {
                    (field("expandedReplyBlocks").get(activity) as MutableList<*>).clear()
                    language.select(if (english) AppLanguagePreference.ENGLISH else AppLanguagePreference.SIMPLIFIED_CHINESE)
                    appearance.selectTheme(if (english) AppThemePreference.DARK else AppThemePreference.LIGHT)
                    appearance.saveFont(false, if (english) 4 else 1)
                }
                fun translated(text: String) = L10n.source(text, if (english) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE)
                for (index in steps.indices) {
                    inst.runOnMainSync {
                        set(activity, "remoteMessages", listOf(message(listOf(block(index)))))
                        set(activity, "remoteTools", listOf(tool(index, "running")))
                    }
                    awaitText(translated(steps[index].running))
                    inst.runOnMainSync { set(activity, "remoteTools", listOf(tool(index, if (index == 4) "failed" else "succeeded"))) }
                    awaitText(translated(steps[index].done))
                    if (index == 4) {
                        awaitText(translated("执行失败"), present = false)
                        assertTrue(nodes(inst.uiAutomation.rootInActiveWindow).any { it.stateDescription?.contains(translated("执行失败")) == true })
                        screenshot(if (english) "activity-parity-failure-dark-en.png" else "activity-parity-failure-light.png")
                        tap(translated(steps[index].done))
                        awaitText("Request failed")
                        tap(translated(steps[index].done))
                        awaitText("Request failed", present = false)
                    }
                }
                inst.runOnMainSync {
                    set(activity, "remoteMessages", listOf(message(steps.indices.map(::block))))
                    set(activity, "remoteTools", steps.indices.map { tool(it, if (it == 4) "failed" else "succeeded") })
                }
                awaitText(translated("显示更早的 4 步"))
                tap(translated("显示更早的 4 步"))
                revealRows(translated(steps.first().done))
                screenshot(if (english) "activity-parity-icons-dark-en.png" else "activity-parity-icons-light.png")
            }
        } finally {
            inst.runOnMainSync {
                language.select(originalLanguage)
                appearance.selectTheme(originalTheme)
                appearance.saveFont(originalSystemFont, originalFont)
                activity.finish()
            }
        }
    }

    private fun verifyDetails(darkLarge: Boolean, fileEdit: Boolean = false) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val initializationDeadline = SystemClock.uptimeMillis() + 15000
        while (field("languageStore").get(activity) == null && SystemClock.uptimeMillis() < initializationDeadline) {
            inst.runOnMainSync {}
            SystemClock.sleep(100)
        }
        val store = requireNotNull(field("languageStore").get(activity) as? AppLanguageStore)
        val originalLanguage = store.preference
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val originalTheme = appearance.theme
        val originalSystemFont = appearance.followsSystemFont
        val originalFontStep = appearance.fontStep
        val command = "python -c \"" + "long_parameter ".repeat(40) + "END_OF_COMMAND\"\nsecond command"
        val table = """
            Name                                      Length LastWriteTime
            ----                                      ------ -------------
            .cowork-temp                                      2026/10/22 14:40:49
            Hardware_TestTools_V3.3.2.exe_extracted_${"long-file-name-".repeat(35)}       1234 2026/6/10 18:37:23
        """.trimIndent()
        val read = RemoteContentBlock("tool_input", "{\"file_path\":\"C:\\\\skills\\\\SKILL.md\"}", null, "read", "read-call", "Read")
        val input = RemoteContentBlock("tool_input", org.json.JSONObject().put("command", command)
            .put("description", "检查 python-pptx 是否可用").toString(), null, "input", "command-call", "Bash")
        val blocks = if (fileEdit) listOf(RemoteContentBlock("tool_input",
            """{"path":"/tmp/build.js","edits":[{"oldText":"old code","newText":"new code"},{"oldText":"removed","newText":""},{"oldText":"","newText":"inserted"}]}""",
            null, "edit-input", "edit-call", "edit")) else listOf(RemoteContentBlock("thinking", "分析测试内容", null, "thinking"), read,
            RemoteContentBlock("tool_output", "file read", null, "read-out", "read-call", "Read"), input)
        val answer = RemoteContentBlock("text", "已完成分析", null, "final-answer")
        val message = RemoteMessageItem("activity-fixture", "1", "1", "assistant", "", false, blocks,
            "streaming", runId = "run")
        val session = RemoteSessionSummary("pending:activity-step-fixture", "device", "Computer", "Activity display", "", "", "running", "run")
        try {
            inst.runOnMainSync {
                store.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                appearance.selectTheme(if (darkLarge) AppThemePreference.DARK else AppThemePreference.LIGHT)
                appearance.saveFont(false, if (darkLarge) 4 else 1)
                if (field("connectivityListening").getBoolean(activity)) {
                    (activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager)
                        .unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "activity-fixture")
                set(activity, "remoteClient", null)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("activity-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", true)
                set(activity, "remoteControlStateStale", false)
                set(activity, "selectedSession", session)
                set(activity, "remoteMessages", listOf(message))
                set(activity, "remoteTools", emptyList<RemoteToolState>())
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            if (fileEdit) {
                awaitText("正在修改 build.js")
                awaitText("+3 -3")
                tap("正在修改 build.js")
                awaitText("修改内容")
                for (text in listOf("old code", "new code", "removed", "inserted")) awaitText(text)
                screenshot(if (darkLarge) "file-edits-dark-large.png" else "file-edits-light.png")
                tap("正在修改 build.js")
                awaitText("修改内容", present = false)
                awaitText("+3 -3")
                inst.runOnMainSync {
                    set(activity, "selectedSession", session.copy(runStatus = "succeeded"))
                    set(activity, "remoteMessages", listOf(message.copy(revision = "2", status = "complete",
                        blocks = blocks + RemoteContentBlock("tool_output", "Edit succeeded", null, "edit-output", "edit-call", "edit") + answer)))
                }
                tapTrailingArea("执行过程")
                awaitText("修改了 build.js")
                tap("修改了 build.js")
                awaitText("new code")
                // Large text can place results below the bounded diff viewport.
                // Scroll the conversation, not one of the code panes, to reveal them.
                revealResult("Edit succeeded")
                return
            }
            awaitText("检查 python-pptx 是否可用")
            assertTrue(texts().contains("读取了 SKILL.md"))
            awaitText("显示更早的思考", present = false)
            awaitText("深度思考")
            awaitText("END_OF_COMMAND", present = false)
            tap("检查 python-pptx 是否可用")
            awaitText("END_OF_COMMAND")
            assertPreformatted(activity, command, 2)
            inst.runOnMainSync { set(activity, "remoteMessages", listOf(message.copy(revision = "2"))) }
            awaitText("END_OF_COMMAND")
            inst.runOnMainSync {
                set(activity, "selectedSession", session.copy(runStatus = "succeeded"))
                set(activity, "remoteMessages", listOf(message.copy(revision = "3", status = "complete", blocks = blocks +
                    RemoteContentBlock("tool_output", table, null, "output", "command-call", "Bash") + answer)))
            }
            tapTrailingArea("执行过程")
            awaitText("运行了 1 个命令、读取了 1 个文件")
            assertAdjacentRows("执行过程", "运行了 1 个命令、读取了 1 个文件")
            tapTrailingArea("运行了 1 个命令、读取了 1 个文件")
            assertAdjacentRows("运行了 1 个命令、读取了 1 个文件", "深度思考")
            revealResult("LastWriteTime")
            assertPreformatted(activity, table, 4)
            screenshot(if (darkLarge) "activity-terminal-table-dark-large.png" else "activity-terminal-table-scrolled.png")
            // Replacing a wide result must clamp its old horizontal offset, not hide short text.
            val shortResult = "执行完成。\n已读取 2 个文件。"
            fun showResult(value: String, revision: String) {
                inst.runOnMainSync {
                    set(activity, "remoteMessages", listOf(message.copy(revision = revision, status = "complete",
                        blocks = blocks + RemoteContentBlock("tool_output", value, null, "output", "command-call", "Bash") + answer)))
                }
                awaitText(value)
            }
            showResult(shortResult, "4")
            SystemClock.sleep(200)
            inst.uiAutomation.clearCache()
            val shortNode = nodes(inst.uiAutomation.rootInActiveWindow).first { it.text?.toString() == shortResult }
            val shortBounds = android.graphics.Rect().also(shortNode::getBoundsInScreen)
            assertTrue("Short results must remain onscreen after replacing a scrolled table", shortNode.isVisibleToUser && shortBounds.left >= 0)
            val longResult = table + (0..49).joinToString("") { "\nROW_%03d                         1234 2026/10/28 15:00:00".format(it) }
            showResult(longResult, "5")
            assertVerticalDragInsideOutput(longResult)
            showResult(table, "6")
            tap("检查 python-pptx 是否可用")
            awaitText("读取了 SKILL.md")
            awaitText("END_OF_COMMAND", present = false)
            tap("深度思考")
            awaitText("分析测试内容")
            tap("深度思考")
            inst.runOnMainSync {
                set(activity, "remoteTools", listOf(RemoteToolState("command-call", "run", "1", "Bash", "failed", "", null)))
            }
            awaitText("执行失败", present = false)
            val deadline = SystemClock.uptimeMillis() + 5000
            fun failedStateVisible(): Boolean {
                inst.uiAutomation.clearCache()
                return nodes(inst.uiAutomation.rootInActiveWindow).any { it.stateDescription?.contains("执行失败") == true }
            }
            while (!failedStateVisible() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100)
            assertTrue("Failed tool row must expose its status", failedStateVisible())
            screenshot("activity-step-parity.png")
            val error = "Permission denied: " + "long-path/".repeat(12)
            inst.runOnMainSync {
                set(activity, "remoteMessages", listOf(message.copy(revision = "7", status = "complete", blocks = blocks + answer)))
                set(activity, "remoteTools", listOf(RemoteToolState("command-call", "run", "2", "Bash", "failed", "", null, error = error)))
            }
            tap("检查 python-pptx 是否可用")
            awaitText(error)
            assertPreformatted(activity, error, 1)
            // A fresh running response shows only recent work; old failures remain in history.
            val work = (1..8).map { index -> RemoteContentBlock("tool_input",
                org.json.JSONObject().put("description", "布局步骤 $index").put("command", "command-$index").toString(),
                null, "step-$index", "call-$index", "exec") }
            val thought = RemoteContentBlock("thinking", "检查布局", null, "live-thought")
            val liveMessage = message.copy(id = "window-fixture", revision = "1", status = "streaming", blocks = work + thought)
            inst.runOnMainSync {
                set(activity, "selectedSession", session)
                set(activity, "remoteTools", listOf(RemoteToolState("call-1", "run", "1", "exec", "failed", "", null)))
                set(activity, "remoteMessages", listOf(liveMessage))
            }
            val earlierLabel = "显示更早的 3 步"
            awaitText(earlierLabel)
            assertFalse(texts().contains("布局步骤 1"))
            assertTrue(texts().contains("布局步骤 8"))
            tapTrailingArea(earlierLabel)
            revealRows("布局步骤 1")
            awaitText("布局步骤 1")
            tap("收起更早步骤")
            awaitText("布局步骤 1", present = false)
            awaitText("正在思考")
            fun previewGap(): Int {
                inst.uiAutomation.clearCache()
                val items = nodes(inst.uiAutomation.rootInActiveWindow)
                fun bounds(label: String) = android.graphics.Rect().also { rect ->
                    items.first { it.text?.toString() == label || it.contentDescription?.toString() == label }.getBoundsInScreen(rect)
                }
                return bounds("正在思考").top - bounds("深度思考").bottom
            }
            val short = previewGap()
            val values = listOf("", "持续分析页面与文字布局。".repeat(35), "继续细化交互与排版细节。".repeat(40),
                "<signature>sig-only</signature>\n   ", "结束这一段\n\n下一段")
            val gaps = values.mapIndexed { index, text ->
                inst.runOnMainSync { set(activity, "remoteMessages", listOf(liveMessage.copy(
                    revision = "thinking-$index", blocks = work + thought.copy(text = text)))) }
                SystemClock.sleep(900)
                screenshot("thinking-state-$index.png")
                previewGap()
            }
            assertTrue("Empty, short, two-line gaps: ${gaps[0]}, $short, ${gaps[1]}", gaps[0] < short && short < gaps[1])
            assertTrue(kotlin.math.abs(gaps[1] - gaps[2]) <= 2)
            assertTrue(kotlin.math.abs(gaps[0] - gaps[3]) <= 2)
            assertTrue(gaps[4] in short - 2..gaps[1] + 2)
            screenshot(if (darkLarge) "activity-window-dark-large.png" else "activity-window-light.png")
        } finally {
            inst.runOnMainSync {
                store.select(originalLanguage)
                appearance.selectTheme(originalTheme)
                appearance.saveFont(originalSystemFont, originalFontStep)
                activity.finish()
            }
        }
    }

    private fun assertPreformatted(activity: MainActivity, text: String, lines: Int) {
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.runOnMainSync {}
        inst.uiAutomation.clearCache()
        val textNode = nodes(inst.uiAutomation.rootInActiveWindow).first { it.text?.toString() == text }
        val bounds = android.graphics.Rect().also(textNode::getBoundsInScreen)
        val metrics = activity.resources.displayMetrics
        assertTrue("Preformatted content must remain visible", bounds.height() > 0)
        assertTrue("Terminal rows must not wrap: $bounds",
            bounds.height() <= lines * 26 * metrics.density *
                AppFontSize.scale(false, (field("appearanceStore").get(activity) as AppAppearanceStore).fontStep, 1f))
        var viewport: AccessibilityNodeInfo? = textNode
        while (viewport != null && viewport.actionList.none {
            it.id == AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
        }) viewport = viewport.parent
        assertNotNull("Wide tool text needs its own horizontal scrolling viewport", viewport)
        val viewportBounds = android.graphics.Rect().also(viewport!!::getBoundsInScreen)
        assertTrue("Wide output must not widen the conversation", viewportBounds.width() <= metrics.widthPixels)
        assertTrue(viewport.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id))
        SystemClock.sleep(400)
        inst.runOnMainSync {}
    }

    private fun assertVerticalDragInsideOutput(text: String) {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        SystemClock.sleep(300)
        automation.clearCache()
        val node = nodes(automation.rootInActiveWindow).first { it.text?.toString() == text }
        val bounds = android.graphics.Rect().also(node::getBoundsInScreen)
        val window = android.graphics.Rect().also(automation.rootInActiveWindow::getBoundsInScreen)
        val editor = nodes(automation.rootInActiveWindow).firstOrNull { it.isEditable }
        val bottom = editor?.let { android.graphics.Rect().also(it::getBoundsInScreen).top } ?: window.bottom
        assertTrue("Output must intersect the viewport above the composer",
            bounds.intersect(window.left, window.top, window.right, bottom))
        screenshot("activity-long-output-before-drag.png")
        run {
            val down = SystemClock.uptimeMillis()
            // New results follow the bottom; drag down to read earlier rows.
            val startY = bounds.top + bounds.height() * 0.25f
            val distance = bounds.height() * 0.5f
            for (step in 0..12) {
                val action = when (step) {
                    0 -> android.view.MotionEvent.ACTION_DOWN
                    12 -> android.view.MotionEvent.ACTION_UP
                    else -> android.view.MotionEvent.ACTION_MOVE
                }
                val motion = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    bounds.centerX().toFloat(), startY + distance * step / 12f, 0)
                automation.injectInputEvent(motion, true)
                motion.recycle()
                SystemClock.sleep(25)
            }
        }
        // Compose does not reliably emit TYPE_VIEW_SCROLLED through UiAutomation.
        // The conversation's return-to-bottom control proves that the drag left the bottom.
        fun scrollButton() = nodes(automation.rootInActiveWindow).firstOrNull {
            it.contentDescription?.toString() == "滚动到底部"
        }
        val deadline = SystemClock.uptimeMillis() + 5000
        while (scrollButton() == null && SystemClock.uptimeMillis() < deadline) {
            automation.clearCache()
            SystemClock.sleep(50)
        }
        assertNotNull("Vertical drags over terminal output must move the conversation away from bottom", scrollButton())
        screenshot("activity-long-output-after-drag.png")
        var button = scrollButton()!!
        while (!button.isClickable && button.parent != null) button = button.parent
        assertTrue(button.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        val returnDeadline = SystemClock.uptimeMillis() + 5000
        while (scrollButton() != null && SystemClock.uptimeMillis() < returnDeadline) {
            automation.clearCache()
            SystemClock.sleep(50)
        }
        assertNull("Return-to-bottom must still work after dragging inside tool output", scrollButton())
    }

    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun texts() = nodes(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow)
        .mapNotNull { it.text?.toString() }.joinToString(" ")
    private fun awaitText(text: String, present: Boolean = true) {
        val end = SystemClock.uptimeMillis() + 15000
        while (SystemClock.uptimeMillis() < end) {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {}
            if (texts().contains(text) == present) return
            SystemClock.sleep(100)
        }
        val finalText = texts()
        assertEquals("Expected presence=$present for $text: $finalText", present, finalText.contains(text))
    }
    private fun revealResult(label: String) {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        repeat(4) {
            automation.clearCache()
            if (texts().contains(label)) return
            nodes(automation.rootInActiveWindow).firstOrNull { node ->
                node.isScrollable && !node.isEditable && node.actionList.none {
                    it.id == AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                }
            }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            SystemClock.sleep(300)
        }
        awaitText(label)
    }

    private fun revealRows(vararg labels: String): Boolean {
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.uiAutomation.clearCache()
        var snapshot = nodes(inst.uiAutomation.rootInActiveWindow)
        var scrolledToHeaders = false
        // Small screens can legitimately follow the bottom past these headers.
        // Reveal them with the same gesture a reader uses before measuring spacing.
        repeat(4) {
            if (labels.all { label -> snapshot.any { it.text?.contains(label) == true } }) return scrolledToHeaders
            val list = snapshot.first { it.isScrollable && !it.isEditable && it.actionList.none {
                action -> action.id == AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
            } }
            val area = android.graphics.Rect().also(list::getBoundsInScreen)
            val down = SystemClock.uptimeMillis()
            for (step in 0..12) {
                val action = when (step) { 0 -> android.view.MotionEvent.ACTION_DOWN; 12 -> android.view.MotionEvent.ACTION_UP; else -> android.view.MotionEvent.ACTION_MOVE }
                val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    area.exactCenterX(), area.top + area.height() * (0.3f + step * 0.025f), 0)
                inst.uiAutomation.injectInputEvent(event, true); event.recycle(); SystemClock.sleep(30)
            }
            SystemClock.sleep(200)
            inst.uiAutomation.clearCache()
            snapshot = nodes(inst.uiAutomation.rootInActiveWindow)
            scrolledToHeaders = true
        }
        return scrolledToHeaders
    }

    private fun assertAdjacentRows(first: String, second: String) {
        val scrolledToHeaders = revealRows(first, second)
        val inst = InstrumentationRegistry.getInstrumentation()
        inst.uiAutomation.clearCache()
        val snapshot = nodes(inst.uiAutomation.rootInActiveWindow)
        fun bounds(text: String): android.graphics.Rect {
            var node = snapshot.first { it.text?.contains(text) == true }
            while (!node.isClickable && node.parent != null) node = node.parent
            return android.graphics.Rect().also(node::getBoundsInScreen)
        }
        val before = bounds(first)
        val after = bounds(second)
        // Native accessibility expands some touch bounds to 48dp, so they can overlap.
        // Check order and absence of extra gaps; visual geometry is checked in screenshots.
        assertTrue("Adjacent disclosure rows: $before -> $after", after.top > before.top && after.top <= before.bottom + 2)
        if (scrolledToHeaders) {
            var button = snapshot.firstOrNull { it.contentDescription?.toString() == "滚动到底部" }
            while (button != null && !button.isClickable && button.parent != null) button = button.parent
            button?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            SystemClock.sleep(300)
        }
    }

    private fun tapTrailingArea(text: String) {
        awaitText(text)
        val inst = InstrumentationRegistry.getInstrumentation()
        SystemClock.sleep(200)
        inst.uiAutomation.clearCache()
        var node = nodes(inst.uiAutomation.rootInActiveWindow).first { it.text?.contains(text) == true }
        while (!node.isClickable && node.parent != null) node = node.parent
        val bounds = android.graphics.Rect().also(node::getBoundsInScreen)
        val density = inst.targetContext.resources.displayMetrics.density
        assertTrue("Disclosure keeps its Android touch target", bounds.height() >= (44 * density).toInt() - 1)
        val before = inst.uiAutomation.takeScreenshot()
        val down = SystemClock.uptimeMillis()
        fun inject(action: Int) {
            val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                bounds.right - 8 * density, bounds.exactCenterY(), 0)
            inst.uiAutomation.injectInputEvent(event, true)
            event.recycle()
        }
        inject(android.view.MotionEvent.ACTION_DOWN)
        SystemClock.sleep(120)
        val pressed = inst.uiAutomation.takeScreenshot()
        inject(android.view.MotionEvent.ACTION_UP)
        try {
            var changed = 0
            var pixels = 0
            for (y in bounds.top.coerceAtLeast(0) until bounds.bottom.coerceAtMost(before.height)) {
                for (x in (bounds.right - 32 * density).toInt().coerceAtLeast(0) until bounds.right.coerceAtMost(before.width)) {
                    pixels++
                    if (before.getPixel(x, y) != pressed.getPixel(x, y)) changed++
                }
            }
            assertTrue("Process rows must not paint a pressed background", changed <= pixels * 0.02)
        } finally { before.recycle(); pressed.recycle() }
        SystemClock.sleep(300)
    }

    private fun tap(text: String) {
        revealRows(text)
        awaitText(text)
        var node = nodes(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow)
            .first { it.text?.contains(text) == true }
        while (!node.isClickable && node.parent != null) node = node.parent
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        SystemClock.sleep(250)
    }
    private fun screenshot(name: String) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val bitmap = inst.uiAutomation.takeScreenshot()
        try { java.io.File(inst.targetContext.cacheDir, name).outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) } }
        finally { bitmap.recycle() }
    }
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
