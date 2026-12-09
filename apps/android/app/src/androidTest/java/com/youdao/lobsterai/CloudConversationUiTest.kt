package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CloudConversationUiTest {
    @get:org.junit.Rule val accepted = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> {
        if (node == null) return emptyList()
        // Android 12 has no UiAutomation.clearCache(). Query the live Compose node.
        if (android.os.Build.VERSION.SDK_INT < 33 && !node.refresh()) return emptyList()
        return listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    }
    private fun visible() = nodes(inst.uiAutomation.rootInActiveWindow)
    private fun item(label: String): AccessibilityNodeInfo {
        val deadline = SystemClock.elapsedRealtime() + 12000
        do {
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            visible().firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }?.let { return it }
            SystemClock.sleep(100)
        } while (SystemClock.elapsedRealtime() < deadline)
        val controls = visible().mapNotNull { it.contentDescription?.toString() ?: it.text?.toString() }
            .filter { it in setOf("已选 1 条","已选 2 条","1 selected","2 selected","0 selected","已选 0 条","全选","Select all","取消","Cancel","分享","Share","复制消息","Copy Message","重新编辑消息","Hello cloud","Hello Android","Cloud UI test","Desktop footer") }
        error("Missing $label (window=" + inst.uiAutomation.rootInActiveWindow?.packageName + ", fixture controls=" + controls + ")")
    }
    private fun tap(label: String) {
        val deadline = SystemClock.elapsedRealtime() + 12000
        do {
            var node = item(label)
            while (!node.isClickable && node.parent != null) node = node.parent
            if (node.isClickable && node.isEnabled && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
            SystemClock.sleep(100)
        } while (SystemClock.elapsedRealtime() < deadline)
        error("Control did not accept a click: " + label)
    }
    @Suppress("UNCHECKED_CAST")
    private fun installWorkspace(activity: MainActivity, workspace: CloudWorkspace) {
        val delegate = MainActivity::class.java.getDeclaredField("workspace\$delegate").apply { isAccessible = true }
        (delegate.get(activity) as MutableState<CloudWorkspace?>).value = workspace
    }

    private fun openFixtureHome(activity: MainActivity, owner: String) {
        inst.runOnMainSync {
            fun set(name: String, value: Any?) {
                val field = MainActivity::class.java.getDeclaredField(name + "\$delegate").apply { isAccessible = true }
                @Suppress("UNCHECKED_CAST")
                (field.get(activity) as MutableState<Any?>).value = value
            }
            MainActivity::class.java.getDeclaredField("profileOwnerId").apply { isAccessible = true }.set(activity, owner)
            set("profileLoading", true)
            set("remoteHomeLoading", true)
            set("showLaunchScreen", false)
            set("user", LoginUser(owner, null, null, null))
            set("networkAvailable", false)
            val screens = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
            set("screen", screens.enumConstants!!.single { (it as Enum<*>).name == "HOME" })
        }
        item(L10n.source("添加附件"))
    }

    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("cloudScreenshots") != "true") return
        inst.waitForIdleSync()
        val bitmap = requireNotNull(inst.uiAutomation.takeScreenshot())
        try {
            java.io.File(inst.targetContext.getExternalFilesDir(null), "cloud-$name.png").outputStream().use {
                check(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it))
            }
        } finally { bitmap.recycle() }
    }

    @Test fun imageQuoteActionsAndSecondQuoteAfterDelivery() {
        val activity = foregroundUiTestActivity()
        val decisions = java.util.concurrent.CopyOnWriteArrayList<String>()
        val deliveries = java.util.concurrent.atomic.AtomicInteger()
        var readsAfterApproval = 0
        fun operation(id: String, state: String) = cloudObject("operationId" to id, "version" to "1", "state" to state,
            "deliveryStatus" to if (state == "succeeded") "ready" else "pending",
            "quote" to if (state == "awaiting_confirmation") cloudObject("prompt" to id, "maxCredits" to "23",
                "expiresAt" to java.time.Instant.now().plusSeconds(120).toString(), "params" to cloudObject("size" to "2K", "output_format" to "png")) else null)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val data = when (request.url.pathSegments.last()) {
                "capabilities" -> cloudObject()
                "media-operations" -> {
                    val rows = JSONArray()
                    rows.put(operation("first", if (decisions.isEmpty()) "awaiting_confirmation" else "succeeded"))
                    if (decisions.isNotEmpty() && ++readsAfterApproval >= 2)
                        rows.put(operation("second", if (decisions.size == 2) "declined" else "awaiting_confirmation"))
                    cloudObject("items" to rows)
                }
                "decisions" -> {
                    val bytes = okio.Buffer()
                    request.body!!.writeTo(bytes)
                    val body = JSONObject(bytes.readUtf8())
                    decisions.add(body.getString("decision"))
                    cloudObject("commandId" to body.getString("commandId"), "operationId" to request.url.pathSegments.dropLast(1).last())
                }
                else -> error("unexpected resource")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, client)
        runBlocking { api.json("capabilities"); api.environment = "fixture" }
        val panel = CloudImageRun(api, "r", { deliveries.incrementAndGet() }, { it.toString() })
        try {
            inst.runOnMainSync {
                activity.setContent {
                    val scope = rememberCoroutineScope()
                    androidx.compose.runtime.LaunchedEffect(panel) { panel.observe(true) }
                    val density = androidx.compose.ui.platform.LocalDensity.current.density
                    val scale = if (panel.items.any { it.id == "second" }) 1.6f else 1f
                    androidx.compose.runtime.CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides
                        androidx.compose.ui.unit.Density(density, scale)) {
                        LobsterTheme { Column(Modifier.statusBarsPadding()) {
                            CloudImagePanel(panel, true, true, { op, action -> scope.launch { panel.submit(op, action) } },
                                { scope.launch { panel.refresh() } })
                        } }
                    }
                }
            }
            item("first")
            val decline = android.graphics.Rect().also { item(L10n.source("拒绝")).getBoundsInScreen(it) }
            val approve = android.graphics.Rect().also { item(L10n.source("确认生成")).getBoundsInScreen(it) }
            assertTrue(decline.right <= approve.left)
            capture("image-quote-actions")
            tap(L10n.source("确认生成"))
            item("second")
            val largeApprove = android.graphics.Rect().also { item(L10n.source("确认生成")).getBoundsInScreen(it) }
            val largeDecline = android.graphics.Rect().also { item(L10n.source("拒绝")).getBoundsInScreen(it) }
            capture("image-large-quote")
            assertTrue(largeApprove.bottom <= largeDecline.top)
            assertFalse(panel.items.first().visible)
            tap(L10n.source("拒绝"))
            item(L10n.source("已拒绝"))
            assertEquals(listOf("approve", "decline"), decisions)
            assertTrue(deliveries.get() > 0)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun refreshedQuoteExpiresWithoutAnotherNetworkResponse() {
        val activity = foregroundUiTestActivity()
        val quote = cloudObject("prompt" to "expiry", "maxCredits" to "1")
        val operation = cloudObject("operationId" to "expiring", "version" to "1", "state" to "awaiting_confirmation",
            "deliveryStatus" to "pending", "quote" to quote)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val data = if (request.url.pathSegments.last() == "capabilities") cloudObject()
                else cloudObject("items" to JSONArray().put(operation))
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, http)
        val panel = runBlocking {
            api.json("capabilities")
            api.environment = "fixture"
            CloudImageRun(api, "run", {}, { it.toString() })
        }
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme { CloudImagePanel(panel, true, true, { _, _ -> }, {}) } }
            }
            quote.put("expiresAt", java.time.Instant.now().plusSeconds(5).toString())
            runBlocking { panel.refresh() }
            item(L10n.source("确认生成"))
            quote.put("prompt", "refreshed")
            runBlocking { panel.refresh() }
            item("refreshed")
            val timeout = SystemClock.elapsedRealtime() + 10000
            while (visible().any { it.text?.toString() == "refreshed" } && SystemClock.elapsedRealtime() < timeout) SystemClock.sleep(100)
            assertFalse(visible().any { it.text?.toString() in listOf("refreshed", L10n.source("生成图片"), L10n.source("报价已过期")) })
            assertFalse(visible().any { it.text?.toString() == L10n.source("确认生成") })
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun unavailableCloudPresetShowsReasonAlongsideSelectableModels() {
        val activity = foregroundUiTestActivity()
        val quick = cloudObject("modelRef" to "quick", "version" to "1", "presetId" to "balanced", "displayName" to "Fixture Quick")
        val unavailable = cloudObject("presetId" to "ultimate", "displayName" to "Fixture Flagship", "reason" to "Fixture unavailable reason")
        val mode = cloudObject("executionMode" to "standard", "models" to JSONArray().put(quick),
            "unavailablePresets" to JSONArray().put(unavailable))
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val data = when (request.url.pathSegments.last()) {
                "capabilities" -> cloudObject("environmentId" to "fixture", "protocolVersions" to JSONArray().put(1),
                    "features" to cloudObject("mainAgent" to true), "admission" to cloudObject("available" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray().put(mode))
                else -> cloudObject()
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = inst.targetContext.getSharedPreferences("image-picker-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, http), prefs, "fixture")
        try {
            runBlocking { ws.discover(false) }
            openFixtureHome(activity, "fixture")
            inst.runOnMainSync { installWorkspace(activity, ws) }
            tap("Fixture Quick")
            item("Fixture unavailable reason")
            capture("unavailable-model")
            assertFalse(item("Fixture Flagship").isClickable)
            assertEquals("quick", ws.model?.field("modelRef"))
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun skillChipsWrapAtTheirNaturalWidthAndKeepTheRemoveActionOnScreen() {
        val activity = foregroundUiTestActivity()
        val choices = listOf("a", "b", "very-long-skill-name-".repeat(5), "c").map { CloudSkill(it, "1") }
        val density = activity.resources.displayMetrics.density
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Column(Modifier.width(296.dp)) {
                            SelectedSkillChips(choices, true, 320.dp) {}
                        }
                    }
                }
            }
            fun bounds(skill: CloudSkill) = android.graphics.Rect().also {
                item(L10n.source("移除技能") + " " + skill.id).getBoundsInScreen(it)
            }
            val (first, second, longName, last) = choices.map(::bounds)
            assertEquals(first.top, second.top)
            assertEquals(6.0 * density, (second.left - first.right).toDouble(), 2.0)
            assertEquals(first.left, longName.left)
            assertEquals(first.left, last.left)
            assertEquals(first.bottom, longName.top)
            assertEquals(longName.bottom, last.top)
            assertTrue(longName.width() <= 272 * density + 1)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun cloudComposerHidesSkillEntryAndSelection() {
        val activity = foregroundUiTestActivity()
        val skills = (1..4).map { CloudSkill("skill-name-" + it.toString().padStart(2, '0'), "v1") }
        val messages = JSONArray((1..8).map { i -> cloudObject("messageId" to "m$i", "role" to "user",
            "text" to "Fixture message $i", "firstSeq" to i.toString(), "revision" to "1") })
        val options = JSONArray(skills.map { cloudObject("id" to it.id, "version" to it.version) })
        val page = cloudObject("items" to JSONArray())
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "test-skills", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true), "features" to cloudObject("mainAgent" to true, "turnSelection" to true, "fileUpload" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray().put(cloudObject("executionMode" to "standard",
                    "models" to JSONArray().put(cloudObject("modelRef" to "m", "version" to "1", "displayName" to "M")),
                    "inputPolicy" to cloudObject("maxInputFiles" to 2), "selectableSkills" to options)).put(cloudObject("executionMode" to "file_processing",
                    "models" to JSONArray().put(cloudObject("modelRef" to "f", "version" to "2", "displayName" to "File model")))))
                "snapshot" -> cloudObject("task" to cloudObject("id" to "fixture", "version" to "3", "title" to "Skill fixture",
                    "canContinue" to true), "run" to cloudObject("id" to "r", "status" to "succeeded"), "snapshotSeq" to "4",
                    "messages" to cloudObject("items" to messages), "tools" to page, "artifacts" to page, "questions" to page)
                "fixture" -> cloudObject("version" to "3", "nextRunOptions" to cloudObject("selectableSkills" to options))
                "events" -> cloudObject("latestSeq" to "4", "items" to JSONArray())
                else -> cloudObject()
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = inst.targetContext.getSharedPreferences("skill-test-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true },
            { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, http), prefs, "fixture")
        try {
            runBlocking { ws.discover(false) }
            SystemClock.sleep(1800)
            openFixtureHome(activity, "skill-fixture")
            inst.runOnMainSync { installWorkspace(activity, ws) }
            item("M")
            assertFalse("Home cloud composer must not show skill entry",
                visible().any { it.text?.toString() == L10n.source("技能") })
            tap(L10n.source("添加附件"))
            item(L10n.source("文件"))
            assertFalse("Home cloud attachment menu must not show skill entry",
                visible().any { it.text?.toString() == L10n.source("技能") })
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            inst.runOnMainSync {
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val home = screen.enumConstants!!.single { (it as Enum<*>).name == "HOME" }
                MainActivity::class.java.getDeclaredMethod("openCloudTask", String::class.java, screen)
                    .apply { isAccessible = true }.invoke(activity, "fixture", home)
            }
            item("Skill fixture")
            assertFalse("Cloud follow-up composer must not show skill entry",
                visible().any { it.text?.toString() == L10n.source("技能") })
            assertFalse("Cloud follow-up without file quota must not show attachment button",
                visible().any { it.contentDescription?.toString() == L10n.source("添加附件") })
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun scrollingHistoryFetchesNextCursorAndDisplaysItsTasks() {
        val context = inst.targetContext
        val fetchedSecondPage = java.util.concurrent.atomic.AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val response = when (request.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "test-history", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true), "features" to cloudObject("mainAgent" to true, "activityTaskList" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray())
                "task-activity" -> {
                    val next = request.url.queryParameter("cursor") == "second"
                    if (next) fetchedSecondPage.incrementAndGet()
                    val rows = JSONArray()
                    for (n in (if (next) 25..26 else 1..24)) {
                        rows.put(cloudObject("id" to "fixture-$n", "title" to "Cloud task $n", "version" to "1"))
                    }
                    cloudObject("items" to rows, "nextCursor" to if (next) null else "second")
                }
                else -> error("Unexpected history request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to response).toString().toResponseBody()).build()
        }.build()
        val prefs = context.getSharedPreferences("cloud-history-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true },
            { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http), prefs, "fixture")
        val activity = foregroundUiTestActivity()
        try {
            // The home fixture is offline. Seed the cached first page before exercising scroll pagination.
            runBlocking { ws.discover(false); ws.list() }
            SystemClock.sleep(1800)
            openFixtureHome(activity, "history-fixture")
            inst.runOnMainSync {
                installWorkspace(activity, ws)
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val history = screen.enumConstants!!.single { (it as Enum<*>).name == "SESSIONS" }
                MainActivity::class.java.getDeclaredMethod("setScreen", screen).apply { isAccessible = true }.invoke(activity, history)
            }
            item("Cloud task 1")
            assertEquals(0, fetchedSecondPage.get())
            val deadline = SystemClock.elapsedRealtime() + 16000
            while (SystemClock.elapsedRealtime() < deadline) {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                if (visible().any { it.text?.toString() == "Cloud task 26" }) break
                val list = visible().firstOrNull { it.isScrollable }
                list?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                SystemClock.sleep(250)
            }
            item("Cloud task 26")
            assertEquals(1, fetchedSecondPage.get())
            val title = L10n.source("会话历史")
            val switchToComputer = L10n.source("当前云端，切换到电脑")
            val switchToCloud = L10n.source("当前电脑，切换到云端")
            fun assertSwitchSurface(label: String) {
                val bounds = android.graphics.Rect().also { item(label).getBoundsInScreen(it) }
                val density = activity.resources.displayMetrics.density
                val image = checkNotNull(inst.uiAutomation.takeScreenshot())
                try {
                    val x = bounds.centerX()
                    val y = bounds.centerY()
                    val inside = image.getPixel(x - (14 * density).toInt(), y)
                    // Sample the left rim of the 36dp circle, outside the 20dp glyph.
                    val rim = ((16 * density).toInt()..(19 * density).toInt()).map { image.getPixel(x - it, y) }
                    assertTrue("Source button has a visible circular edge", rim.any {
                        kotlin.math.abs(android.graphics.Color.red(it) - android.graphics.Color.red(inside)) >= 8
                    })
                } finally { image.recycle() }
            }
            item(title)
            assertSwitchSurface(switchToComputer)
            tap(switchToComputer)
            assertSwitchSurface(switchToCloud)
            item(title)
            tap(switchToCloud)
            item(switchToComputer)
            item(title)
        } finally {
            inst.runOnMainSync { activity.finish() }
            prefs.edit().clear().commit()
        }
    }
    @Test fun drawerKeepsEmptyStateVisibleDuringRefresh() {
        val responseGate = java.util.concurrent.Semaphore(0)
        val listRequests = java.util.concurrent.atomic.AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            var status = 200
            val data = when (request.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true))
                "tasks" -> {
                    check(responseGate.tryAcquire(20, java.util.concurrent.TimeUnit.SECONDS))
                    val items = JSONArray()
                    when (listRequests.incrementAndGet()) {
                        2 -> status = 503
                        3 -> items.put(cloudObject("id" to "new", "title" to "New cloud task"))
                    }
                    cloudObject("items" to items)
                }
                else -> error("Unexpected drawer request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("Fixture")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http)
        val prefs = inst.targetContext.getSharedPreferences("cloud-drawer-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(api, prefs, "fixture")
        val activity = foregroundUiTestActivity()
        try {
            runBlocking { ws.discover(false) }
            lateinit var refresh: () -> Unit
            inst.runOnMainSync {
                activity.setContent {
                    val scope = rememberCoroutineScope()
                    refresh = { scope.launch { ws.list() } }
                    val night = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or Configuration.UI_MODE_NIGHT_YES
                    }
                    CompositionLocalProvider(LocalConfiguration provides night) {
                        LobsterTheme {
                            Column(Modifier.background(LobsterColors.DarkDrawerCanvas).statusBarsPadding()) {
                                DrawerBrandBar(L10n.source("搜索任务")) {}
                                CloudDrawerTasks(ws, true, null, {}, { scope.launch { ws.retryList() } }, {})
                            }
                        }
                    }
                }
            }
            item(L10n.source("云端任务"))
            inst.runOnMainSync { refresh() }
            item(L10n.source("正在同步任务…"))
            responseGate.release()
            val labels = listOf("LobsterAI", L10n.source("暂无云端任务"))
            val bounds = labels.associateWith { label -> Rect().also { item(label).getBoundsInScreen(it) } }
            inst.waitForIdleSync()
            val screenshot = checkNotNull(inst.uiAutomation.takeScreenshot())
            try {
                for ((label, rect) in bounds) {
                    assertTrue("Expected light text for $label on the dark drawer", (rect.top until rect.bottom).any { y ->
                        (rect.left until rect.right).any { x ->
                            Color.luminance(screenshot.getPixel(x, y)) > 0.6f
                        }
                    })
                }
            } finally { screenshot.recycle() }
            inst.runOnMainSync { refresh() }
            inst.waitForIdleSync()
            inst.runOnMainSync { assertTrue(ws.listBusy) }
            item(L10n.source("暂无云端任务"))
            assertFalse(visible().any { it.text?.toString() == L10n.source("正在同步任务…") })
            responseGate.release()
            item(L10n.source("暂时无法加载云端任务，请重试"))
            responseGate.release()
            tap(L10n.source("重试"))
            item("New cloud task")
            assertEquals(3, listRequests.get())
        } finally {
            responseGate.release(2)
            inst.runOnMainSync { activity.finish() }
            prefs.edit().clear().commit()
        }
    }

    @Test fun drawerKeepsLoadedTasksAndRetriesOnlyTheFailedPage() {
        val context = inst.targetContext
        val cursorReads = java.util.concurrent.atomic.AtomicInteger()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val next = request.url.queryParameter("cursor") == "next"
            val fail = next && cursorReads.incrementAndGet() == 1
            val data = when (request.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray())
                "tasks" -> cloudObject("nextCursor" to if (next) null else "next",
                    "items" to JSONArray().put(cloudObject("id" to if (next) "second" else "first",
                        "title" to if (next) "Second task" else "First task")))
                else -> error("Unexpected request")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (fail) 503 else 200).message("Fixture")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = context.getSharedPreferences("cloud-drawer-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true },
            { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http), prefs, "fixture")
        val activity = foregroundUiTestActivity()
        try {
            runBlocking { ws.discover(false); ws.list() }
            inst.runOnMainSync {
                activity.setContent {
                    val scope = rememberCoroutineScope()
                    LobsterTheme {
                        CloudDrawerTasks(ws, true, "first", {}, { scope.launch { ws.retryList() } },
                            { scope.launch { ws.list(more = true) } })
                    }
                }
            }
            item(L10n.source("云端任务")); item("First task")
            assertFalse(visible().any { it.text?.toString() == L10n.source("查看全部") })
            tap(L10n.source("显示更多")); item(L10n.source("重试")); item("First task")
            tap(L10n.source("重试")); item("Second task"); item("First task")
            assertEquals(2, cursorReads.get())
            assertFalse(visible().any { it.text?.toString() == L10n.source("显示更多") })
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun drawerDeletionRequiresConfirmationAndTargetsOnlyThePressedCloudTask() {
        val deleted = java.util.concurrent.atomic.AtomicBoolean(false)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true), "features" to cloudObject("mainAgent" to true, "activityTaskList" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray())
                "task-activity" -> {
                    fun row(id: String, status: String) = cloudObject("id" to id, "title" to id, "version" to "7",
                        "run" to cloudObject("status" to status))
                    val rows = JSONArray().put(row("ongoing", "running"))
                    if (!deleted.get()) rows.put(row("finished", "succeeded"))
                    cloudObject("items" to rows)
                }
                "delete" -> {
                    check(req.url.encodedPath.endsWith("/tasks/finished/delete"))
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = org.json.JSONObject(buffer.readUtf8())
                    check(body.getString("expectedVersion") == "7" && deleted.compareAndSet(false, true))
                    cloudObject("commandId" to body.getString("commandId"), "taskId" to "finished",
                        "kind" to "delete", "status" to "accepted")
                }
                else -> error("Unexpected fixture request")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = inst.targetContext.getSharedPreferences("cloud-drawer-delete-" + cloudUuid(), Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true },
            { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http), prefs, "fixture")
        val activity = foregroundUiTestActivity()
        fun longPress(title: String) {
            var node = item(title)
            while (!node.isLongClickable) node = node.parent ?: error("No long press on " + title)
            assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK))
        }
        try {
            runBlocking { ws.discover(false); ws.list(); ws.open("ongoing") }
            inst.runOnMainSync {
                activity.setContent {
                    // The original screen clears its workspace as its composition is disposed.
                    // Bind the drawer's workspace after that teardown, just as the app shell does.
                    androidx.compose.runtime.DisposableEffect(activity, ws) {
                        installWorkspace(activity, ws)
                        onDispose { }
                    }
                    LobsterTheme {
                        CloudDrawerTasks(ws, true, ws.taskId, { error("Long press opened a task") }, {}, {},
                            onDelete = { row ->
                                MainActivity::class.java.getDeclaredMethod("deleteCloudListTask", CloudWorkspace::class.java,
                                    org.json.JSONObject::class.java).apply { isAccessible = true }.invoke(activity, ws, row)
                            })
                    }
                }
            }
            longPress("ongoing")
            item(L10n.source("任务仍在运行，请稍后再试。"))
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            longPress("finished")
            tap("删除"); item(L10n.source("删除后将无法再查看这个云端任务的聊天记录")); tap("取消")
            assertFalse(deleted.get())
            longPress("finished")
            tap("删除"); item(L10n.source("删除后将无法再查看这个云端任务的聊天记录")); tap("删除")
            val deadline = SystemClock.elapsedRealtime() + 6000
            while (SystemClock.elapsedRealtime() < deadline && ws.tasks.size != 1) SystemClock.sleep(80)
            assertTrue(deleted.get())
            assertEquals(listOf("ongoing"), ws.tasks.map { it.getString("id") })
            assertEquals("ongoing", ws.taskId)
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun queueRecoveryAndTimeoutMatchCloudDetail() {
        val context = inst.targetContext
        val environment = AppConfiguration.capture()
        val task = cloudObject("id" to "cloud-ui","title" to "Cloud UI test","canContinue" to false,"version" to "3","recoveryState" to "ready")
        val run = cloudObject("id" to "run-ui","taskId" to "cloud-ui","status" to "queued", "queueInfo" to cloudObject("reason" to "SANDBOX_RECOVERING"), "selection" to cloudObject("model" to cloudObject("displayName" to "Queue test model")),"version" to "2")
        fun page(vararg items: Any) = cloudObject("items" to JSONArray(items.toList()),"snapshotSeq" to "4","snapshotId" to "s")
        val snapshot = cloudObject("task" to task,"run" to run,"snapshotSeq" to "4","snapshotId" to "s",
            "messages" to page(cloudObject("messageId" to "m1","role" to "user","text" to "Hello cloud","assets" to JSONArray().put(cloudObject("assetId" to "in")), "createdAt" to "2026-11-27T07:30:00Z","revision" to "1","firstSeq" to "1"),
                cloudObject("messageId" to "m2","runId" to "run-ui","role" to "assistant","text" to "Hello Android","revision" to "1","firstSeq" to "2")),
            "artifacts" to page(cloudObject("artifactId" to "a","version" to "1","sizeBytes" to "10","sha256" to "a".repeat(64),"fileName" to "result.txt")),
            "questions" to page(),"tools" to page())
        var firstAttachmentRead = true
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "test-ui","protocolVersions" to JSONArray().put(1),"admission" to cloudObject("available" to true),
                    "features" to cloudObject("mainAgent" to true, "fileUpload" to true, "inputAttachmentHistory" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray())
                "answer" -> {
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = JSONObject(buffer.readUtf8())
                    assertEquals("2", body.getString("expectedVersion"))
                    assertEquals("a", body.getJSONObject("answer").getJSONArray("optionIds").getString(0))
                    snapshot.getJSONObject("questions").getJSONArray("items").getJSONObject(0).put("status", "answered")
                    run.put("status", "running")
                    cloudObject("kind" to "answer", "taskId" to "cloud-ui", "status" to "applied", "commandId" to body.getString("commandId"))
                }
                "attachments" -> if (firstAttachmentRead) {
                    firstAttachmentRead = false
                    throw java.net.SocketTimeoutException()
                } else {
                    val name = if (req.url.pathSegments.contains("m3")) "other.txt" else "notes.txt"
                    cloudObject("items" to JSONArray().put(cloudObject("assetId" to "in", "version" to "1", "fileName" to name, "sizeBytes" to "12")))
                }
                "runs" -> page(cloudObject("id" to "older-budget", "taskId" to "cloud-ui", "status" to "failed",
                    "error" to cloudObject("code" to "RUN_BUDGET_EXCEEDED", "message" to "server diagnostic")))
                "snapshot" -> snapshot
                "events" -> cloudObject("latestSeq" to "4","items" to JSONArray())
                else -> cloudObject()
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = context.getSharedPreferences("cloud-ui-" + cloudUuid(),Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(environment, { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http),prefs,"fixture")
        val activity = foregroundUiTestActivity()
        try {
            runBlocking { ws.discover(false) }
            SystemClock.sleep(1800)
            inst.waitForIdleSync()
            openFixtureHome(activity, "history-fixture")
            inst.runOnMainSync {
                installWorkspace(activity, ws)
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val history = screen.enumConstants!!.single { (it as Enum<*>).name == "SESSIONS" }
                MainActivity::class.java.getDeclaredMethod("openCloudTask",String::class.java,screen).apply { isAccessible = true }.invoke(activity,"cloud-ui",history)
            }
            item("Cloud UI test"); item("Hello cloud"); item("Hello Android")
            item(L10n.source("正在等待云端服务恢复")); item("Queue test model")
            assertFalse(visible().any { it.text?.toString() == L10n.source("正在生成回复") })
            run.put("queueInfo", cloudObject("aheadInScope" to 2))
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("你还有 %d 个任务排在前面").format(2))
            item(L10n.source("查看原始附件"))
            capture("queue-and-original")
            tap(L10n.source("查看原始附件"))
            item(L10n.source("请求超时，请稍后重试"))
            val retryBounds = android.graphics.Rect().also { item(L10n.source("请求超时，请稍后重试")).getBoundsInScreen(it) }
            val replyBounds = android.graphics.Rect().also { item("Hello Android").getBoundsInScreen(it) }
            assertTrue(retryBounds.bottom <= replyBounds.top)
            capture("attachment-retry")
            val fixtureMessages = snapshot.getJSONObject("messages").getJSONArray("items")
            fixtureMessages.put(cloudObject("messageId" to "m3", "role" to "user", "text" to "Second attachment",
                "assets" to JSONArray().put(cloudObject("assetId" to "other")), "firstSeq" to "3", "revision" to "1"))
            runBlocking { ws.refresh("cloud-ui") }
            tap(L10n.source("查看原始附件"))
            item("other.txt")
            item(L10n.source("请求超时，请稍后重试"))
            fixtureMessages.remove(fixtureMessages.length() - 1)
            runBlocking { ws.refresh("cloud-ui") }
            tap(L10n.source("请求超时，请稍后重试"))
            item("notes.txt")
            capture("attachment-recovered")
            run.remove("queueInfo")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("排队中"))
            run.put("status", "running")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("正在处理"))
            val messages = snapshot.getJSONObject("messages").getJSONArray("items")
            messages.getJSONObject(1).remove("messageId")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("正在思考"))
            fun tool(seq: Int, name: String, status: String) = cloudObject("toolCallId" to "t$seq", "firstSeq" to seq.toString(),
                "runId" to "run-ui", "name" to name, "status" to status)
            snapshot.put("tools", page(tool(3, "cloud_search", "succeeded"), tool(4, "read", "failed"),
                tool(5, "cloud_web_fetch", "running").put("inputSummary", "Web input")))
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("正在读取网页"))
            val completed = L10n.source("联网搜索")
            item(completed)
            tap(L10n.source("正在读取网页"))
            item("Web input")
            capture("tool-output-short")
            val longOutput = (1..80).joinToString("\n") { n -> "结果 $n · 已处理记录" }
            snapshot.getJSONObject("tools").getJSONArray("items").getJSONObject(2).put("outputSummary", longOutput)
            runBlocking { ws.refresh("cloud-ui") }
            var viewport = item("Web input\n" + longOutput)
            while (viewport.refresh() && !viewport.isScrollable && viewport.parent != null) viewport = viewport.parent
            val viewportBounds = android.graphics.Rect().also { viewport.getBoundsInScreen(it) }
            assertTrue(viewport.isScrollable)
            assertTrue(viewportBounds.height() <= 241 * activity.resources.displayMetrics.density)
            capture("tool-output-long")
            assertTrue(viewport.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD))
            val liveTools = (1..6).map { n -> tool(n + 2, if (n == 1) "read" else "cloud_search", "succeeded") }
            snapshot.put("tools", page(*liveTools.toTypedArray()))
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("显示更早的 1 步"))
            capture("cloud-activity-five-steps")
            tap(L10n.source("显示更早的 1 步"))
            item(L10n.source("读取文件"))
            snapshot.put("tools", page(*(liveTools + tool(9, "cloud_search", "succeeded")).toTypedArray()))
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("读取文件"))
            capture("cloud-activity-earlier-expanded")
            val longTools = liveTools + (9..30).map { n -> tool(n, "cloud_search", "succeeded") }
            snapshot.put("tools", page(*longTools.toTypedArray()))
            runBlocking { ws.refresh("cloud-ui") }
            // New tool rows can move the expanded history outside the conversation viewport.
            fun revealInConversation(label: String): AccessibilityNodeInfo {
                for (direction in listOf(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD, AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) {
                    for (attempt in 0 until 15) {
                        inst.waitForIdleSync()
                        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                        val nodes = visible()
                        nodes.firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }?.let { return it }
                        // Resolve the outer list again after each scroll since Compose recycles its nodes.
                        val list = nodes.filter { it.isScrollable }.maxByOrNull { node ->
                            android.graphics.Rect().also { node.getBoundsInScreen(it) }.height()
                        } ?: break
                        if (!list.performAction(direction)) break
                        SystemClock.sleep(250)
                    }
                }
                return item(label)
            }
            var history = revealInConversation(L10n.source("读取文件"))
            while (!history.isScrollable && history.parent != null) history = history.parent
            assertTrue(history.isScrollable)
            val bounds = android.graphics.Rect()
            history.getBoundsInScreen(bounds)
            assertTrue(bounds.height() <= 401 * activity.resources.displayMetrics.density)
            assertTrue(history.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD))
            // The header sits above the inner history and may be outside the conversation viewport.
            val collapse = L10n.source("收起更早步骤")
            revealInConversation(collapse)
            tap(collapse)
            val thought = cloudObject("type" to "thinking", "id" to "thinking", "text" to "短思考")
            messages.put(cloudObject("messageId" to "live-thought", "runId" to "run-ui", "role" to "assistant",
                "revision" to "1", "firstSeq" to "31", "blocks" to JSONArray().put(thought)))
            runBlocking { ws.refresh("cloud-ui") }
            fun previewHeight(text: String): Int {
                val rect = android.graphics.Rect()
                item(text).getBoundsInScreen(rect)
                return rect.height()
            }
            val shortHeight = previewHeight("短思考")
            val longer = "这是需要自动换行的较长思考预览。".repeat(6)
            thought.put("text", longer)
            messages.getJSONObject(messages.length() - 1).put("revision", "2")
            runBlocking { ws.refresh("cloud-ui") }
            assertTrue(previewHeight(RemoteActivityPresentation.thinkingTail(longer)) > shortHeight)
            messages.remove(messages.length() - 1)
            run.put("status", "succeeded")
            val weatherTools = (1..8).map { step ->
                if (step <= 2) tool(step + 2, "read", "succeeded")
                else tool(step + 2, "cloud_web_fetch", "failed").put("summary", "Tool failed")
            }
            snapshot.put("tools", page(*weatherTools.toTypedArray()))
            runBlocking { ws.refresh("cloud-ui") }
            val weatherGroup = L10n.source("读取了 2 个文件、调用了 6 次工具")
            val failed = L10n.source("读取网页") + " · " + L10n.source("执行失败")
            item(weatherGroup)
            tap(weatherGroup)
            item(failed)
            assertFalse(visible().any { it.text?.toString() == "Tool failed" })
            tap(weatherGroup)
            val collapseDeadline = SystemClock.elapsedRealtime() + 5000
            do {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                if (visible().none { it.text?.toString() == failed }) break
                SystemClock.sleep(100)
            } while (SystemClock.elapsedRealtime() < collapseDeadline)
            assertFalse(visible().any { it.text?.toString() == failed })
            snapshot.put("tools", page())
            val question = cloudObject("questionId" to "q", "runId" to "run-ui", "version" to "2",
                "status" to "pending", "expiresAt" to java.time.Instant.now().plusSeconds(120).toString(), "firstSeq" to "6",
                "prompt" to "Pick a city", "options" to JSONArray().put(cloudObject("id" to "a", "label" to "City A",
                    "description" to "City description")), "inputPolicy" to cloudObject("allowText" to false))
            run.put("status", "waiting_user")
            snapshot.put("questions", page(question))
            runBlocking { ws.refresh("cloud-ui") }
            item("City description"); tap("City A"); tap(L10n.source("稍后"))
            tap(L10n.source("待回答")); item("City description"); tap(L10n.source("提交"))
            item(L10n.source("已回答"))
            val budgetLabel = L10n.source("本轮执行时间已用完。")
            val budgetEvent = cloudObject("taskId" to "cloud-ui", "runId" to "run-ui", "seq" to "5",
                "eventType" to "run.updated", "payload" to cloudObject("id" to "run-ui", "status" to "failed",
                    "reason" to "RUN_BUDGET_EXCEEDED"))
            inst.runOnMainSync { assertFalse(ws.applyEvent(budgetEvent)) }
            item(budgetLabel)
            run.put("status", "failed").put("reason", "RUN_BUDGET_EXCEEDED").put("budgetSeconds", 1800)
            runBlocking { ws.refresh("cloud-ui") }
            item(budgetLabel)
            capture("execution-budget-current")
            run.put("status", "failed").put("reason", "QUEUE_TIMEOUT")
            task.put("recoveryState", "unavailable")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("任务等待超时，请新建任务重试"))
            item(L10n.source("执行失败"))
            run.put("error", cloudObject("businessCode" to 40201, "code" to "FREE_QUOTA_EXCEEDED", "message" to "个人额度不足"))
            run.remove("reason")
            task.remove("recoveryState")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("积分不足"))
            assertFalse(visible().any { it.text?.toString() in setOf("购买积分", "去购买", "Buy credits") })
            capture("personal-credits")
            run.put("error", cloudObject("businessCode" to 41606, "message" to "团队成员额度不足"))
            runBlocking { ws.refresh("cloud-ui") }
            item("团队成员额度不足")
            assertFalse(visible().any { it.text?.toString() == L10n.source("积分不足") })
            run.remove("error")
            run.put("status", "succeeded").put("reason", "CHECKPOINT_LIMIT_EXCEEDED")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("任务保存的数据已达上限，如需继续请新建任务"))
            capture("checkpoint")
            messages.put(cloudObject("messageId" to "older-message", "runId" to "older-budget", "role" to "assistant",
                "text" to "Prior turn", "firstSeq" to "0", "revision" to "1"))
            runBlocking { ws.refresh("cloud-ui") }
            item(budgetLabel)
            assertFalse(visible().any { it.text?.toString() == "server diagnostic" })
            capture("execution-budget-history")
            messages.remove(messages.length() - 1)
            task.put("recoveryState", "unavailable")
            snapshot.remove("run")
            runBlocking { ws.refresh("cloud-ui") }
            item(L10n.source("可查看聊天记录，如需继续请新建任务"))
            item("Hello cloud")

        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun switchingCloudTasksShowsEachTranscriptWithoutReturningHome() {
        val owner = "switch-fixture"
        val prefs = inst.targetContext.getSharedPreferences("cloud-switch-" + cloudUuid(), Context.MODE_PRIVATE)
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.pathSegments.last()) {
                "capabilities" -> cloudObject("environmentId" to "fixture", "protocolVersions" to JSONArray().put(1),
                    "admission" to cloudObject("available" to true))
                "snapshot" -> {
                    val id = req.url.pathSegments.dropLast(1).last()
                    val messages = JSONArray().put(cloudObject("messageId" to "q-$id", "role" to "user", "text" to "Question $id"))
                    if (id != "stopped") messages.put(cloudObject("messageId" to "a-$id", "role" to "assistant", "runId" to id, "text" to "Answer $id"))
                    cloudObject("snapshotSeq" to "2", "task" to cloudObject("id" to id, "title" to "Task $id", "version" to "1"),
                        "run" to cloudObject("id" to id, "status" to if (id == "stopped") "cancelled" else "succeeded"),
                        "messages" to cloudObject("items" to messages))
                }
                else -> cloudObject()
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val ws = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http), prefs, owner)
        val activity = foregroundUiTestActivity()
        try {
            runBlocking { ws.discover(false) }
            openFixtureHome(activity, owner)
            inst.runOnMainSync { installWorkspace(activity, ws) }
            val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
            val home = screen.enumConstants!!.single { (it as Enum<*>).name == "HOME" }
            val open = MainActivity::class.java.getDeclaredMethod("openCloudTask", String::class.java, screen).apply { isAccessible = true }
            for (id in listOf("first", "second", "stopped", "first")) {
                inst.runOnMainSync { open.invoke(activity, id, home) }
                item("Question $id")
                if (id != "stopped") item("Answer $id")
            }
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }

    @Test fun terminalRecoverableTaskUsesComposerMessagesAndSharedArtifactsMenu() {
        val context = inst.targetContext
        val environment = AppConfiguration.capture()
        val task = cloudObject("id" to "cloud-ui","title" to "Cloud UI test","canContinue" to true,"version" to "3","recoveryState" to "ready")
        val run = cloudObject("id" to "run-ui","taskId" to "cloud-ui","status" to "failed","version" to "2",
            "selection" to cloudObject("model" to cloudObject("modelRef" to "model-a", "version" to "1", "displayName" to "Model A")))
        fun page(vararg items: Any) = cloudObject("items" to JSONArray(items.toList()),"snapshotSeq" to "4","snapshotId" to "s")
        val snapshot = cloudObject("task" to task,"run" to run,"snapshotSeq" to "4","snapshotId" to "s",
            "messages" to page(cloudObject("messageId" to "m1","role" to "user","text" to "Hello cloud","createdAt" to "2026-11-27T07:30:00Z","revision" to "1","firstSeq" to "1"),
                cloudObject("messageId" to "process", "role" to "assistant", "runId" to "run-ui", "firstSeq" to "2",
                    "blocks" to JSONArray().put(cloudObject("type" to "thinking", "displayKind" to "activity", "text" to "Searching"))
                        .put(cloudObject("type" to "thinking", "displayKind" to "summary", "text" to "Checking the forecast"))
                        .put(cloudObject("type" to "markdown", "text" to ""))),
                cloudObject("messageId" to "m2","runId" to "run-ui","role" to "assistant","text" to "Hello Android","revision" to "1","firstSeq" to "3")),
            "artifacts" to page(cloudObject("artifactId" to "a","version" to "1","sizeBytes" to "10","sha256" to "a".repeat(64),"fileName" to "result.txt")),
            "questions" to page(),"tools" to page())
        var emptyModels = false
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath.substringAfterLast('/')) {
                "capabilities" -> cloudObject("environmentId" to "test-ui","protocolVersions" to JSONArray().put(1),"admission" to cloudObject("available" to true),
                    "features" to cloudObject("mainAgent" to true, "fileUpload" to true, "turnSelection" to true))
                "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray())
                "cloud-ui" -> cloudObject("version" to "3", "nextRunOptions" to cloudObject(
                    "models" to if (emptyModels) JSONArray() else JSONArray().put(cloudObject("modelRef" to "model-a", "version" to "1", "displayName" to "Model A"))
                        .put(cloudObject("modelRef" to "model-b", "version" to "1", "displayName" to "Model B"))))
                "snapshot" -> snapshot
                "events" -> cloudObject("latestSeq" to "4","items" to JSONArray())
                else -> cloudObject()
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val prefs = context.getSharedPreferences("cloud-ui-" + cloudUuid(),Context.MODE_PRIVATE)
        val ws = CloudWorkspace(CloudApi(environment, { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http),prefs,"fixture")
        val activity = foregroundUiTestActivity()
        try {
            runBlocking { ws.discover(false) }
            SystemClock.sleep(1800)
            inst.waitForIdleSync()
            openFixtureHome(activity, "footer-fixture")
            inst.runOnMainSync {
                installWorkspace(activity, ws)
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val history = screen.enumConstants!!.single { (it as Enum<*>).name == "SESSIONS" }
                MainActivity::class.java.getDeclaredMethod("openCloudTask",String::class.java,screen).apply { isAccessible = true }.invoke(activity,"cloud-ui",history)
            }
            item("Cloud UI test"); item("Hello cloud"); item("Hello Android")
            tap("Model A")
            tap("Model B")
            item("Model B")
            emptyModels = true
            runBlocking { ws.refresh("cloud-ui", refreshOptions = true) }
            item(L10n.source("模型列表已更新，草稿已保留，请重新选择模型后发送。"))
            capture("model-review")
            tap(L10n.source("选择模型"))
            item(L10n.source("暂无可用模型"))
            emptyModels = false
            tap(L10n.source("刷新"))
            tap("Model B")
            item("Model B")
            fun openUserMenu() {
                // Share selection also displays the text while its dismissal animates.
                // Wait for the conversation's actionable bubble to be back in the tree.
                val deadline = SystemClock.elapsedRealtime() + 5000
                var opened = false
                do {
                    var node = item("Hello cloud")
                    while (!node.isLongClickable && node.parent != null) node = node.parent
                    opened = node.isLongClickable && node.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)
                    if (!opened) SystemClock.sleep(100)
                } while (!opened && SystemClock.elapsedRealtime() < deadline)
                assertTrue("Conversation bubble must accept long press", opened)
                item(L10n.source("复制"))
                val edit = L10n.source("重新编辑消息")
                assertFalse(visible().any { it.text?.toString() == edit || it.contentDescription?.toString() == edit })
            }
            fun assertUserHasNoFooter() {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                assertFalse(visible().any { it.text?.toString() == RemoteConversationTimeline.messageTime("2026-11-27T07:30:00Z") })
                assertFalse(visible().any { it.contentDescription?.toString() == L10n.source("重新编辑消息") })
            }
            assertUserHasNoFooter()
            openUserMenu()
            tap(L10n.source("复制"))
            inst.waitForIdleSync()
            inst.runOnMainSync {
                val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                assertEquals("Hello cloud", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            }
            val eligibleRows = ws.shareRows()
            assertEquals(listOf("m1", "m2"), eligibleRows.map { it.id })
            assertEquals(setOf("m1", "m2"), ConversationShareSelection.defaults(eligibleRows, "m2"))
            tap(L10n.source("分享"))
            item(shareText("已选 2 条", "2 selected"))
            tap("Hello cloud")
            item(shareText("已选 1 条", "1 selected"))
            tap("Hello cloud")
            item(shareText("已选 2 条", "2 selected"))
            tap(shareText("全选", "Select all"))
            item(shareText("已选 0 条", "0 selected"))
            tap(shareText("全选", "Select all"))
            item(shareText("已选 2 条", "2 selected"))
            tap(shareText("生成分享图", "Generate image"))
            item(shareText("分享预览", "Share preview"))
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            tap(shareText("取消", "Cancel"))
            tap(L10n.source("会话操作"))
            item(L10n.source("全部产物"))
            assertFalse(visible().any { it.text?.toString() == L10n.source("选择模型") })
            tap(L10n.source("全部产物")); item("result.txt")
            tap(L10n.source("关闭")); tap(L10n.source("会话操作")); item(L10n.source("全部产物"))
            inst.runOnMainSync {
                fun set(name: String, value: Any?) {
                    val field = MainActivity::class.java.getDeclaredField(name + "\$delegate").apply { isAccessible = true }
                    @Suppress("UNCHECKED_CAST")
                    (field.get(activity) as MutableState<Any?>).value = value
                }
                MainActivity::class.java.getDeclaredField("profileOwnerId").apply { isAccessible = true }.set(activity, "footer-fixture")
                set("user", LoginUser("footer-fixture", null, null, null))
                set("profileLoading", true)
                set("remoteHomeLoading", true)
                set("showLaunchScreen", false)
                set("networkAvailable", false)
                set("selectedSession", RemoteSessionSummary("pending:footer-fixture", "device", "Computer", "Desktop footer", "", "", "succeeded", "run-ui"))
                val user = snapshot.getJSONObject("messages").getJSONArray("items").getJSONObject(0).cloudMessage()
                val answer = snapshot.getJSONObject("messages").cloudRows("items").single { it.field("messageId") == "m2" }.cloudMessage()
                set("remoteMessages", listOf(user.copy(id = "desktop-footer-user", contentState = "complete", status = "complete"),
                    answer.copy(id = "desktop-footer-answer", contentState = "complete", status = "complete")))
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                set("screen", screen.enumConstants!!.single { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            item("Desktop footer")
            assertUserHasNoFooter()
            openUserMenu()
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            tap(L10n.source("分享"))
            item(shareText("已选 2 条", "2 selected"))
            tap(shareText("取消", "Cancel"))

        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }
}
