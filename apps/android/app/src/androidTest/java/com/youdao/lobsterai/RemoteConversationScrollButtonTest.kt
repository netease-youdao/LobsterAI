package com.youdao.lobsterai

import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteConversationScrollButtonTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun expandingShortProcessKeepsPositionAndNextMessageResumesFollow() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        instrumentation.waitForIdleSync()
        val language = field("languageStore").get(activity) as AppLanguageStore
        val originalLanguage = language.preference
        val inputMode = field("composerInputMode").get(activity) as ComposerInputModeStore
        val originalVoiceMode = inputMode.voiceMode
        val messages = listOf(
            RemoteMessageItem("expand-user", "1", "1", "user", "", false,
                listOf(RemoteContentBlock("text", "展开位置测试", null, "user-text")), "completed"),
            RemoteMessageItem("expand-answer", "2", "1", "assistant", "", false, listOf(
                RemoteContentBlock("text", (1..60).joinToString("\n") { "执行步骤 $it" }, null, "process-text"),
                RemoteContentBlock("text", null, null, "async-process-text", contentRef =
                    RemoteReplyContentReference("process-detail", "1", "1000", "", "text")),
                RemoteContentBlock("thinking", "思考完成", null, "thinking"),
                RemoteContentBlock("text", "任务已完成", null, "answer")), "completed"),
        )
        fun header() = find(automation.rootInActiveWindow) { it.text?.toString() == "执行过程" }
        try {
            instrumentation.runOnMainSync {
                language.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                inputMode.selectVoiceMode(false)
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "expansion-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("expansion-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", false)
                set(activity, "selectedSession", RemoteSessionSummary("pending:expansion-fixture", "device",
                    "Computer", "Expansion fixture", "", "", "succeeded", "expand-run"))
                set(activity, "remoteMessages", messages)
                val screen = (field("screen\$delegate").get(activity) as MutableState<*>).value as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            await { header() != null }
            SystemClock.sleep(400)
            refreshAccessibility(automation)
            val initial = Rect().also(header()!!::getBoundsInScreen)
            var target = header()!!
            while (!target.isClickable) target = target.parent ?: error("Process header not clickable")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            await { find(automation.rootInActiveWindow) { it.text?.contains("执行步骤 1") == true } != null }
            // Include deferred measurements and any accidentally queued animation.
            SystemClock.sleep(600)
            instrumentation.waitForIdleSync()
            refreshAccessibility(automation)
            val expandedHeader = header() ?: error("Expansion scrolled the header off screen")
            assertEquals("Expansion must preserve the header's reading position", initial.top,
                Rect().also(expandedHeader::getBoundsInScreen).top)
            assertNull("Expansion must not be treated as a manual history drag", button())
            val list = find(automation.rootInActiveWindow) { it.isScrollable && !it.isEditable }
                ?: error("Expanded process must exceed one screen")
            assertTrue(list.actionList.any { it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD })
            // Loading the expanded process is layout-only, not a new message.
            instrumentation.runOnMainSync {
                set(activity, "remoteReplyContent", mapOf(
                    "pending:expansion-fixture:process-detail:1" to
                        (1..30).joinToString("\n") { "异步加载步骤 $it" }))
            }
            SystemClock.sleep(500)
            instrumentation.waitForIdleSync()
            refreshAccessibility(automation)
            assertEquals("Async process content must preserve reading position", initial.top,
                Rect().also((header() ?: error("Async load scrolled the header away"))::getBoundsInScreen).top)
            // Collapse and expand again without a new message.
            repeat(2) {
                var toggle = header() ?: error("Process header missing")
                while (!toggle.isClickable) toggle = toggle.parent ?: error("Process header not clickable")
                assertTrue(toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                SystemClock.sleep(350)
                instrumentation.waitForIdleSync()
                refreshAccessibility(automation)
            }
            assertEquals("Repeated expansion must preserve reading position", initial.top,
                Rect().also((header() ?: error("Repeated expansion scrolled away"))::getBoundsInScreen).top)
            // A message revision must resume follow even without a geometry change.
            instrumentation.runOnMainSync {
                set(activity, "remoteMessages", messages.map { it.copy(revision = "2") })
            }
            await {
                find(automation.rootInActiveWindow) { it.isScrollable && !it.isEditable }
                    ?.actionList?.none { it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } == true
            }
            instrumentation.runOnMainSync {
                set(activity, "remoteMessages", messages + RemoteMessageItem("expand-new", "3", "1", "user", "", false,
                    listOf(RemoteContentBlock("text", "展开后新消息", null, "new-text")), "completed"))
            }
            await {
                find(automation.rootInActiveWindow) { it.text?.toString() == "展开后新消息" }
                    ?.let { Rect().also(it::getBoundsInScreen).height() > 0 } == true
            }
            assertNull("New messages must resume existing bottom follow", button())
        } finally {
            instrumentation.runOnMainSync {
                language.select(originalLanguage)
                inputMode.selectVoiceMode(originalVoiceMode)
                activity.finish()
            }
        }
    }

    @Test fun userScrollShowsButtonComposerGrowthMovesItAndClickReturnsToLatest() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        instrumentation.waitForIdleSync()
        val store = field("languageStore").get(activity) as AppLanguageStore
        val originalLanguage = store.preference
        val inputMode = field("composerInputMode").get(activity) as ComposerInputModeStore
        val originalVoiceMode = inputMode.voiceMode
        try {
            instrumentation.runOnMainSync {
                store.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                inputMode.selectVoiceMode(false)
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "scroll-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("scroll-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", false)
                set(activity, "selectedSession", RemoteSessionSummary("pending:scroll-fixture", "device", "Computer",
                    "Scroll fixture", "", "", "succeeded", "scroll-run"))
                set(activity, "remoteMessages", (1..30).map { index ->
                    RemoteMessageItem("message-$index", "$index", "1", "user", "", false,
                        listOf(RemoteContentBlock("text", "消息 $index\n滚动回归测试\n第三行内容", null, "block-$index")),
                        "completed")
                })
                val screen = (field("screen\$delegate").get(activity) as MutableState<*>).value as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            await { find(automation.rootInActiveWindow) { it.text?.contains("消息 30") == true } != null }
            assertNull("Initial automatic bottom follow must not show the button", button())
            val list = find(automation.rootInActiveWindow) { it.isScrollable && !it.isEditable }
                ?: error("Conversation list missing")
            val bounds = Rect().also(list::getBoundsInScreen)
            // A small drag stays inside the 80dp button threshold, but must still
            // suspend follow through both layout and message revision updates.
            SystemClock.sleep(300)
            refreshAccessibility(automation)
            val initialMessageTop = lastMessageBounds().top
            val density = activity.resources.displayMetrics.density
            slowDrag(bounds, 48f * density)
            SystemClock.sleep(300)
            refreshAccessibility(automation)
            val readingMessageTop = lastMessageBounds().top
            val moved = readingMessageTop - initialMessageTop
            assertTrue("Small upward history scroll must stay away from bottom: moved=$moved",
                moved > 0 && moved < 80f * density)
            assertNull("Small scroll must preserve the existing button threshold", button())
            instrumentation.runOnMainSync {
                @Suppress("UNCHECKED_CAST")
                val messages = (field("remoteMessages\$delegate").get(activity)
                    as MutableState<List<RemoteMessageItem>>).value
                set(activity, "remoteMessages", messages.map {
                    if (it.id == "message-30") it.copy(revision = "2") else it
                })
            }
            SystemClock.sleep(300)
            instrumentation.waitForIdleSync()
            refreshAccessibility(automation)
            assertEquals("Message updates must not pull a small manual scroll back down",
                readingMessageTop, lastMessageBounds().top)

            // Scrolling back to the real bottom must resume follow for new messages.
            slowDrag(bounds, -48f * density)
            await { lastMessageBounds().top == initialMessageTop }
            instrumentation.runOnMainSync {
                @Suppress("UNCHECKED_CAST")
                val messages = (field("remoteMessages\$delegate").get(activity)
                    as MutableState<List<RemoteMessageItem>>).value
                set(activity, "remoteMessages", messages + messages.last().copy(
                    id = "message-31", ordinal = "31",
                    blocks = listOf(RemoteContentBlock("text", "消息 31\n恢复自动跟随\n第三行内容", null, "block-31"))))
            }
            await { find(automation.rootInActiveWindow) { it.text?.contains("消息 31") == true }
                ?.let { node -> Rect().also(node::getBoundsInScreen).let {
                    !it.isEmpty && it.bottom <= bounds.bottom && it.top >= bounds.top
                } } == true }
            assertNull("Reaching the actual bottom must resume follow for new messages", button())

            val down = SystemClock.uptimeMillis()
            val x = bounds.centerX().toFloat()
            val startY = bounds.top + bounds.height() * 0.25f
            val endY = bounds.top + bounds.height() * 0.8f
            for (step in 0..12) {
                val action = when (step) { 0 -> MotionEvent.ACTION_DOWN; 12 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
                val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    x, startY + (endY - startY) * step / 12f, 0)
                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                assertTrue("Touch event must reach the device", automation.injectInputEvent(event, true))
                event.recycle()
                SystemClock.sleep(30)
            }
            await { button() != null }
            // The current composer intentionally stays compact while unfocused. Focus it
            // first, then compare heights after the keyboard has settled.
            instrumentation.runOnMainSync {
                // An offline empty composer is locked. Exercise focus and IME resizing
                // with a writable draft, as when returning to an unfinished message.
                set(activity, "remoteDetailDraft", "草稿")
                set(activity, "remoteDetailVoiceEditFocusRequest", 1)
            }
            await { find(automation.rootInActiveWindow) { it.isEditable && it.isFocused } != null }
            SystemClock.sleep(500)
            val before = Rect().also { button()!!.getBoundsInScreen(it) }
            instrumentation.runOnMainSync { set(activity, "remoteDetailDraft", "第一行\n第二行\n第三行\n第四行\n第五行") }
            // IME and composer measurement can settle on different frames. Compare both
            // nodes from one accessibility snapshot, and require stable final geometry.
            var previousBounds: Pair<Rect, Rect>? = null
            var settledBounds: Pair<Rect, Rect>? = null
            await {
                val root = automation.rootInActiveWindow
                val arrow = find(root) { it.contentDescription?.toString() == "滚动到底部" }
                val editor = find(root) { it.isEditable }
                if (arrow == null || editor == null) false else {
                    val pair = Rect().also(arrow::getBoundsInScreen) to Rect().also(editor::getBoundsInScreen)
                    val stable = pair == previousBounds
                    previousBounds = pair
                    (stable && pair.first.top < before.top && pair.first.bottom <= pair.second.top)
                        .also { if (it) settledBounds = pair }
                }
            }
            val (after, editorBounds) = checkNotNull(settledBounds)
            assertTrue("Button must remain above the growing composer: button=$after editor=$editorBounds",
                after.bottom <= editorBounds.top)
            var target = button()!!
            while (!target.isClickable) target = target.parent ?: error("Button is not clickable")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            // A tall IME can leave only the final timestamp visible. Verify the
            // actual scroll boundary instead of requiring the first line of the row.
            try {
                await {
                    val conversation = find(automation.rootInActiveWindow) { it.isScrollable && !it.isEditable }
                    button() == null && conversation != null && conversation.actionList.none {
                        it.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                    }
                }
            } finally {
                val bitmap = automation.takeScreenshot()
                java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "return-bottom-physical.png").outputStream().use {
                    bitmap?.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap?.recycle()
            }
        } finally {
            instrumentation.runOnMainSync {
                store.select(originalLanguage)
                inputMode.selectVoiceMode(originalVoiceMode)
                activity.finish()
            }
        }
    }

    private fun lastMessageBounds(): Rect {
        val root = InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow
        val message = find(root) { it.text?.contains("消息 30") == true }
            ?: error("Latest message missing")
        return Rect().also(message::getBoundsInScreen)
    }

    private fun slowDrag(bounds: Rect, distance: Float) {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val down = SystemClock.uptimeMillis()
        val x = bounds.centerX().toFloat()
        val startY = bounds.centerY().toFloat()
        for (step in 0..12) {
            val action = if (step == 0) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_MOVE
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                x, startY + distance * step / 12f, 0)
            event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
            assertTrue("Drag event must reach the device", automation.injectInputEvent(event, true))
            event.recycle()
            SystemClock.sleep(35)
        }
        // Pause at the end so fling inertia cannot carry the test past 80dp.
        SystemClock.sleep(150)
        val up = MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP,
            x, startY + distance, 0)
        up.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
        assertTrue("Drag release must reach the device", automation.injectInputEvent(up, true))
        up.recycle()
    }

    private fun button(): AccessibilityNodeInfo? = find(
        InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow
    ) { it.contentDescription?.toString() == "滚动到底部" }

    private fun refreshAccessibility(automation: android.app.UiAutomation) {
        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
        else automation.serviceInfo = automation.serviceInfo
    }

    private fun await(condition: () -> Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val deadline = SystemClock.uptimeMillis() + 5_000
        do {
            instrumentation.waitForIdleSync()
            refreshAccessibility(instrumentation.uiAutomation)
            if (condition()) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Timed out waiting for conversation UI")
    }

    private fun find(node: AccessibilityNodeInfo?, match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (node == null || !node.refresh()) return null
        if (match(node)) return node
        for (index in 0 until node.childCount) find(node.getChild(index), match)?.let { return it }
        return null
    }
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
