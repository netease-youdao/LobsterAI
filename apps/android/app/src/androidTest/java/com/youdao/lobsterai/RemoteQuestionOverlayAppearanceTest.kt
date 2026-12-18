package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.Color
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLStreamHandler
import java.io.ByteArrayOutputStream
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real Activity, inline decision cards and command encoder, with in-process command receipts. */
@RunWith(AndroidJUnit4::class)
class RemoteQuestionOverlayAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    @Test fun promptsDockAboveComposerAndSendBoundDecisions() = exerciseQuestionOverlay(false)

    @Test fun partialDisplayAllowsAnswerAfterDecisionStateIsReady() = exerciseQuestionOverlay(true)

    private fun exerciseQuestionOverlay(checkPartialRead: Boolean) {
        val activity = foregroundUiTestActivity()
        inst.waitForIdleSync()
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val language = field("languageStore").get(activity) as AppLanguageStore
        val oldTheme = appearance.theme
        val oldSystemFont = appearance.followsSystemFont
        val oldFontStep = appearance.fontStep
        val oldLanguage = language.preference
        val session = RemoteSessionSummary("pending:question-layout", "fixture", "Computer", "弹窗布局回归", "", "", "running",
            runId = "run")
        val question = RemoteQuestion("layout", "run", "1", "a".repeat(64), "等待你的回答", "pending",
            "2099-01-01T00:00:00Z", true, false, true,
            listOf(RemoteQuestionItem("q", "保存的登录信息", "是否允许 Agent 使用测试账号登录本机测试页面？",
                listOf(RemoteQuestionOption("允许并继续", "自动填写已保存的账号密码并继续当前任务"),
                    RemoteQuestionOption("拒绝", "不使用保存的登录信息")), false, false, true)),
            RemoteQuestionResolution("idle", null, null, null))
        fun captureState(name: String) {
            // The syncing indicator continuously schedules frames on physical devices.
            inst.runOnMainSync { }
            SystemClock.sleep(250)
            val image = checkNotNull(inst.uiAutomation.takeScreenshot())
            try {
                val directory = File(inst.targetContext.getExternalFilesDir(null), "question-layout").apply { mkdirs() }
                File(directory, "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
            } finally { image.recycle() }
        }
        val commands = LinkedBlockingQueue<JSONObject>()
        val client = RemoteDevicesClient(inst.targetContext)
        val transport = object : URLStreamHandler() {
            override fun openConnection(url: URL) = object : HttpURLConnection(url) {
                val body = ByteArrayOutputStream()
                override fun connect() = Unit
                override fun disconnect() = Unit
                override fun usingProxy() = false
                override fun getResponseCode() = 200
                override fun getOutputStream() = body
                override fun getInputStream(): java.io.InputStream {
                    check(url.path == "/api/remote/v1/commands")
                    val command = JSONObject(body.toString("UTF-8"))
                    commands.put(command)
                    val receipt = JSONObject().put("commandId", command.getString("commandId"))
                        .put("sessionId", session.id).put("status", "applied").put("statusVersion", "1")
                    return JSONObject().put("code", 0).put("data", receipt).toString().byteInputStream()
                }
            }
        }
        fun clientField(name: String, value: Any) = RemoteDevicesClient::class.java.getDeclaredField(name)
            .apply { isAccessible = true }.set(client, value)
        clientField("baseUrl", URL(null, "https://fixture.invalid/", transport))
        clientField("accessToken", "fixture-token")
        clientField("deviceCredential", "fixture-credential")
        clientField("syncTarget", RemoteSyncTarget(1, "fixture-space", "1"))
        val caps = setOf("approval_dual_control_v1", "approval.respond", "question_response_v1")
        clientField("controlCapabilities", RemoteControlCapabilities(true, 32768, 5, caps, sessionControl = true, remoteApproval = true))
        client.updateServerClock(java.time.Instant.now().toString())
        val desktop = RemoteDesktop(session.deviceId, "Computer", null, null, "online", null, true, true, true,
            hasControlAccess = true, capabilities = caps)
        try {
            inst.runOnMainSync {
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                language.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                field("profileOwnerId").set(activity, "question-layout")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("question-layout", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "remoteClient", client)
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(desktop), 1))
                field("remoteReadBaselineGeneration").set(activity, client.readRouteGeneration)
                set(activity, "remoteControlStateStale", false)
                set(activity, "networkAvailable", true)
                set(activity, "selectedSession", session)
                set(activity, "decisionReadySessionId", session.id)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "remoteMessages", emptyList<RemoteMessageItem>())
                set(activity, "remoteQuestions", emptyList<RemoteQuestion>())
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            if (checkPartialRead) {
                val item = question.items.single().copy(header = "确认源文件", question = "要把哪份中文材料译成英文？",
                    options = listOf(RemoteQuestionOption("product-launch.pptx", "森屿随行杯上市提案，8 页"),
                        RemoteQuestionOption("简单文档.docx", "测试文档")), allowSkip = false, isOther = true)
                inst.runOnMainSync {
                    appearance.selectTheme(AppThemePreference.DARK)
                    appearance.saveFont(false, 1)
                    set(activity, "remoteDetailStaleSessionId", session.id)
                    set(activity, "remotePartialReadSessionId", session.id)
                    set(activity, "decisionReadySessionId", null)
                    set(activity, "remoteQuestions", listOf(question.copy(items = listOf(item))))
                }
                await { node("问题状态正在同步，可在电脑上回答") != null }
                assertNull(node("提交"))
                captureState("decisions-syncing")
                inst.runOnMainSync { set(activity, "decisionReadySessionId", session.id) }
                await { node("问题状态正在同步，可在电脑上回答") == null && node("提交") != null }
                tap("product-launch.pptx")
                captureState("display-partial-selected")
                tap("提交")
                val answer = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
                assertEquals("product-launch.pptx", answer.getJSONObject("answers").getJSONArray("q").getString(0))
                return
            }
            for ((name, theme, size) in listOf(Triple("light", AppThemePreference.LIGHT, 1),
                Triple("dark", AppThemePreference.DARK, 1), Triple("large", AppThemePreference.LIGHT, 4))) {
                inst.runOnMainSync {
                    set(activity, "remoteQuestions", emptyList<RemoteQuestion>())
                    appearance.selectTheme(theme)
                    appearance.saveFont(false, size)
                }
                // Appearance publishes before the next rendered frame. Sample the page only
                // after the host has drawn the requested theme, especially on a cold emulator.
                await {
                    val frame = inst.uiAutomation.takeScreenshot() ?: return@await false
                    try {
                        val y = (activity.resources.displayMetrics.density * 54).toInt()
                        (Color.red(frame.getPixel(frame.width / 6, y)) < 128) == (theme == AppThemePreference.DARK)
                    } finally { frame.recycle() }
                }
                val before = checkNotNull(inst.uiAutomation.takeScreenshot())
                inst.runOnMainSync { set(activity, "remoteQuestions", listOf(question)) }
                await { node("等待你的回答") != null }
                SystemClock.sleep(300)
                val after = checkNotNull(inst.uiAutomation.takeScreenshot())
                try {
                    val title = bounds(checkNotNull(node("等待你的回答")))
                    assertNotNull(node("保存的登录信息"))
                    val scale = activity.resources.displayMetrics.density
                    val submit = bounds(checkNotNull(node("提交")))
                    assertTrue("Card content must end above the composer", submit.bottom < after.height - 64 * scale)
                    assertTrue("Card header must sit above actions", title.bottom < submit.top)
                    val x = after.width / 6
                    val y = (activity.resources.displayMetrics.density * 54).toInt()
                    assertTrue("Background changed at ($x, $y) in $name: ${before.getPixel(x,y)} to ${after.getPixel(x,y)}",
                        kotlin.math.abs(Color.red(before.getPixel(x,y)) - Color.red(after.getPixel(x,y))) <= 16)
                    val directory = File(inst.targetContext.getExternalFilesDir(null), "question-layout").apply { mkdirs() }
                    File(directory, "$name.png").outputStream().use { after.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    assertNotNull(node("允许并继续"))
                    assertNotNull(node("拒绝"))
                } finally { before.recycle(); after.recycle() }
            }
            inst.runOnMainSync { appearance.saveFont(false, 1) }
            tap("允许并继续")
            tap("会话操作")
            await { node("全部产物") != null }
            inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            await { node("收起问题") != null }
            assertNull(commands.poll())
            tap("收起问题")
            await { node("提交") == null }
            tap("等待你的回答")
            tap("提交")
            val answer = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals("允许并继续", answer.getJSONObject("answers").getJSONArray("q").getString(0))
            inst.runOnMainSync {
                set(activity, "remoteQuestions", listOf(question.copy(status = "answered")))
                set(activity, "remoteQuestionBusyId", null)
            }
            await { node("等待你的回答") == null }

            val freeText = question.copy(id = "free-text", items = listOf(question.items.single().copy(isOther = true)))
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(freeText)) }
            tap("回复...")
            await { node("分配一个任务或提问任何问题") == null && node("提交") != null }
            val editor = inst.uiAutomation.rootInActiveWindow.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            assertTrue(editor?.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, android.os.Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "custom answer")
            }) == true)
            tap("收起问题")
            await { node("分配一个任务或提问任何问题") != null }
            tap("展开回答")
            await { node("custom answer") != null }
            tap("提交")
            val freeTextAnswer = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals("custom answer", freeTextAnswer.getJSONObject("answers").getJSONArray("q").getString(0))
            inst.runOnMainSync { set(activity, "remoteQuestionBusyId", null) }

            val prompt = "海浪从远处涌来，镜头缓缓靠近岸边。".repeat(3) + "\n切换到灯塔。\n画面淡出。"
            val media = question.copy(id = "video-confirm", title = "确认生成视频？", items = listOf(
                question.items.single().copy(id = "media_confirm_video", header = "价格已更新", allowSkip = false,
                    question = "预计 120 积分\n\n模型：测试模型\n时长：5 秒\n\n生成描述：$prompt",
                    options = listOf(RemoteQuestionOption("确认生成", null), RemoteQuestionOption("本轮全部继续", null)))))
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(media)) }
            await { node("价格已更新") != null && node(prompt) != null }
            tap("展开")
            tap("收起")
            await { node("展开") != null }
            tap("收起确认")
            tap("展开确认")
            tap("本轮全部继续")
            val mediaAnswer = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals("本轮全部继续", mediaAnswer.getJSONObject("answers").getJSONArray("media_confirm_video").getString(0))
            inst.runOnMainSync { set(activity, "remoteQuestionBusyId", null) }

            val shortVideo = media.copy(id = "short-video", items = listOf(
                media.items.single().copy(question = "生成描述：海浪")))
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(shortVideo)) }
            await { node("海浪") != null }
            assertNull(node("展开"))
            tap("取消")
            val cancelled = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals(shortVideo.id, cancelled.getString("questionId"))
            assertEquals("cancel", cancelled.getString("action"))

            val image = media.copy(id = "image-confirm", title = "继续生成图片？", items = listOf(
                media.items.single().copy(id = "media_confirm_image", question = "绘制海边灯塔")))
            inst.runOnMainSync {
                set(activity, "remoteQuestionBusyId", null)
                set(activity, "remoteQuestions", listOf(image))
            }
            await { node("绘制海边灯塔") != null }
            assertNull(node("生成描述"))
            assertNull(node("展开"))
            tap("确认生成")
            val imageAnswer = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals("确认生成", imageAnswer.getJSONObject("answers").getJSONArray("media_confirm_image").getString(0))
            inst.runOnMainSync { set(activity, "remoteQuestionBusyId", null) }

            val labels = (1..8).map { "选项 $it" }
            val manyOptions = question.copy(id = "eight-options", items = listOf(
                question.items.single().copy(options = labels.map { RemoteQuestionOption(it, null) },
                    multiSelect = true, allowSkip = false)))
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(manyOptions)) }
            for ((index, label) in labels.withIndex()) {
                if (index > 0 && node(label) == null) {
                    var scroll = node(labels[index - 1])
                    while (scroll != null && !scroll.isScrollable) scroll = scroll.parent
                    assertTrue(scroll?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) == true)
                }
                tap(label)
            }
            tap("提交")
            val values = checkNotNull(commands.poll(5, TimeUnit.SECONDS))
                .getJSONObject("payload").getJSONObject("answers").getJSONArray("q")
            assertEquals(labels, (0 until values.length()).map { values.getString(it) })
            inst.runOnMainSync { set(activity, "remoteQuestionBusyId", null) }

            val second = question.items.single().copy(id = "q2", question = "选择第二步", allowSkip = true)
            val deck = question.copy(id = "multi", items = listOf(question.items.single().copy(allowSkip = false), second))
            val oldRun = question.copy(id = "old", runId = "previous", title = "旧问题")
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(oldRun, deck)) }
            tap("下一题")
            tap("允许并继续")
            tap("去答第 1 题")
            tap("允许并继续")
            captureState("multi")
            tap("下一步")
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(deck.copy(version = "2"))) }
            await { node("选择第二步") != null }
            tap("跳过")
            val skipped = checkNotNull(commands.poll(5, TimeUnit.SECONDS)).getJSONObject("payload")
            assertEquals("2", skipped.getString("questionVersion"))
            assertEquals("允许并继续", skipped.getJSONObject("answers").getJSONArray("q").getString(0))
            assertEquals(0, skipped.getJSONObject("answers").getJSONArray("q2").length())
            inst.runOnMainSync { set(activity, "remoteQuestions", listOf(oldRun)) }
            await { node("选择第二步") == null }
            assertNull(node("旧问题"))

            val approval = RemoteApproval("a", "run", "1", "确认运行脚本", "测试命令说明", "b".repeat(64), true,
                false, question.expiresAt, "pending", RemoteApprovalResolution("idle", null, null, null))
            val dangerous = approval.copy(id = "danger", summary =
                "仅本次允许在以下目录运行所列完整命令。\n/tmp/project\n\ngit reset --hard HEAD")
            val truncated = approval.copy(id = "truncated", summaryTruncated = true)
            inst.runOnMainSync {
                set(activity, "remoteDetailStaleSessionId", session.id)
                set(activity, "remotePartialReadSessionId", session.id)
                set(activity, "decisionReadySessionId", null)
                set(activity, "remoteApprovals", listOf(dangerous, truncated))
            }
            await { node("高危操作确认") != null && node("高危操作 · Git 硬重置") != null }
            assertNull(node("拒绝"))
            assertNull(node("仅本次允许"))
            inst.runOnMainSync { set(activity, "decisionReadySessionId", session.id) }
            await { node("拒绝") != null && node("仅本次允许") != null }
            captureState("danger")
            tap("下一项确认")
            await { node("部分内容已截断，完整操作请在电脑端查看。") != null }
            assertNull(node("仅本次允许"))
            captureState("truncated")
            tap("上一项确认")
            await { node("高危操作确认") != null }
            inst.runOnMainSync { set(activity, "selectedSession", session.copy(runStatus = "succeeded")) }
            await { node("高危操作确认") == null }
            assertNull(commands.poll())
            inst.runOnMainSync { set(activity, "selectedSession", session) }
            for ((id, button, decision) in listOf(Triple("accept", "仅本次允许", "approve"), Triple("reject", "拒绝", "deny"))) {
                val request = approval.copy(id = id)
                inst.runOnMainSync { set(activity, "remoteApprovals", listOf(request)) }
                tap("收起确认")
                await { node("仅本次允许") == null }
                tap("确认运行脚本")
                tap(button)
                val command = checkNotNull(commands.poll(5, TimeUnit.SECONDS))
                val payload = command.getJSONObject("payload")
                assertFalse(command.has("expectedControlVersion"))
                assertEquals("run", payload.getString("runId"))
                assertEquals(id, payload.getString("approvalId"))
                assertEquals(request.version, payload.getString("approvalVersion"))
                assertEquals(request.operationDigest, payload.getString("operationDigest"))
                assertEquals(decision, payload.getString("decision"))
                await { node("仅本次允许") == null }
            }
            inst.runOnMainSync {
                set(activity, "selectedSession", session.copy(runStatus = "waiting_local", runStatusVersion = "2"))
                set(activity, "remoteApprovals", listOf(approval))
            }
            await { node("仅本次允许") != null }
            inst.runOnMainSync { set(activity, "remoteApprovals", listOf(approval.copy(status = "denied", version = "2"))) }
            await { node("仅本次允许") == null && node("确认运行脚本") == null }
            assertNull(node("稍后"))
            inst.runOnMainSync { set(activity, "selectedSession", session.copy(runStatus = "waiting_local", runStatusVersion = "3")) }
            await { node("任务正在等待确认") != null && node("稍后") != null }
            inst.runOnMainSync { set(activity, "remoteApprovals", listOf(approval.copy(remoteAllowed = false, requiresLocalAction = true))) }
            await { node("测试命令说明") != null && node("收起确认") != null }
            assertNull(node("仅本次允许"))
            assertNull(node("拒绝"))
        } finally {
            inst.runOnMainSync {
                set(activity, "remoteQuestions", emptyList<RemoteQuestion>())
                appearance.selectTheme(oldTheme)
                appearance.saveFont(oldSystemFont, oldFontStep)
                language.select(oldLanguage)
                activity.finish()
            }
        }
    }

    private fun tap(label: String) {
        await { node(label) != null }
        var target = node(label)
        while (target != null && !target.isClickable) target = target.parent
        assertTrue("No clickable $label", target?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true)
    }

    private fun node(text: String): AccessibilityNodeInfo? {
        inst.uiAutomation.clearCache()
        fun find(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (n == null || n.text?.toString() == text || n.contentDescription?.toString() == text) return n
            for (i in 0 until n.childCount) find(n.getChild(i))?.let { return it }
            return null
        }
        return find(inst.uiAutomation.rootInActiveWindow)
    }
    private fun bounds(node: AccessibilityNodeInfo) = Rect().also { node.getBoundsInScreen(it) }
    private fun await(condition: () -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (!condition() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
        assertTrue("Question visibility did not settle", condition())
    }
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String) = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
