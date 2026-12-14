package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.MutableState
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Real Activity entry effects and renderer, with an in-memory HTTP transport only.
 * Requests never leave the process and no account or desktop commands are used. */
@RunWith(AndroidJUnit4::class)
class RemoteDetailEntryTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun main(block: () -> Unit) = inst.runOnMainSync(block)
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(a: MainActivity, name: String): Any? =
        (field(name + "\$delegate").get(a) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(a: MainActivity, name: String, value: Any?) {
        (field(name + "\$delegate").get(a) as MutableState<Any?>).value = value
    }
    private fun route(a: MainActivity, name: String): Any = state(a, "screen")!!.javaClass.enumConstants!!
        .first { (it as Enum<*>).name == name }
    private fun session(id: String) = RemoteSessionSummary(id, "fixture-device", "Computer",
        "会话加载测试", "", "2026-10-29T00:00:00Z", null)
    private fun open(a: MainActivity, id: String) {
        val screen = route(a, "SESSIONS")
        MainActivity::class.java.getDeclaredMethod("openRemoteSession", RemoteSessionSummary::class.java,
            screen.javaClass).apply { isAccessible = true }.invoke(a, session(id), screen)
    }

    private class Reply(
        val id: String, val failure: Boolean = false, val nextCursorField: String? = null, val historyCursor: String? = null,
        val limited: Boolean = false, val retryable: Boolean = true, val text: String? = null,
    ) {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val calls = AtomicInteger()
        fun body(): ByteArray {
            calls.incrementAndGet()
            started.countDown()
            try {
                check(release.await(20, TimeUnit.SECONDS)) { "Fixture response was not released" }
                if (failure) throw IOException("fixture read failure")
                if (limited) return JSONObject().put("code", 47011).put("message", "请求过于频繁，请稍后重试。")
                    .put("data", JSONObject().put("retryable", retryable)).toString().toByteArray()
                val data = JSONObject().put("snapshotSeq", "1")
                    .put("session", JSONObject().put("sessionId", id).put("deviceId", "fixture-device")
                        .put("title", "会话加载测试").put("controlVersion", "1"))
                    .put("messages", JSONObject().put("items", JSONArray().put(JSONObject()
                        .put("messageId", "message-$id").put("ordinal", "1").put("revision", "1")
                        .put("role", "assistant").put("preview", "Reply $id").put("status", "complete"))))
                text?.let {
                    data.getJSONObject("messages").getJSONArray("items").getJSONObject(0)
                        .put("blocks", JSONArray().put(JSONObject().put("type", "text").put("text", it)))
                }
                historyCursor?.let { data.getJSONObject("messages").put("beforeCursor", it) }
                nextCursorField?.let {
                    data.put(it, "next")
                    data.getJSONObject("messages").getJSONArray("items").getJSONObject(0)
                        .put("blocks", JSONArray().put(JSONObject().put("type", "text").put("text", "First page reply")))
                }
                return JSONObject().put("code", 0).put("data", data).toString().toByteArray()
            } finally { finished.countDown() }
        }
    }

    private class Transport : URLStreamHandler() {
        val replies = ConcurrentHashMap<String, Reply>()
        val decisionPages = ConcurrentHashMap<String, Reply>()
        val unexpected = java.util.concurrent.CopyOnWriteArrayList<String>()
        override fun openConnection(url: URL): URLConnection = object : HttpURLConnection(url) {
            override fun connect() = Unit
            override fun disconnect() = Unit
            override fun usingProxy() = false
            private val snapshotReply by lazy {
                Regex("/api/remote/v1/sessions/([^/]+)/snapshot").matchEntire(url.path)?.groupValues?.get(1)?.let { replies[it] }
            }
            override fun getResponseCode() = if (snapshotReply?.limited == true) 429 else 200
            override fun getErrorStream() = snapshotReply?.body()?.inputStream()
            override fun getInputStream(): ByteArrayInputStream {
                snapshotReply?.let { return ByteArrayInputStream(it.body()) }
                decisionPages[url.path]?.let { return ByteArrayInputStream(it.body()) }
                if (url.path == "/api/remote/v1/devices") return ByteArrayInputStream(
                    """{"code":0,"data":{"items":[]}}""".toByteArray())
                unexpected.add(url.path)
                throw IOException("Unexpected fixture request: ${url.path}")
            }
        }
    }

    private fun fixtureClient(transport: Transport): RemoteDevicesClient {
        val client = RemoteDevicesClient(inst.targetContext)
        fun clientField(name: String, value: Any) = RemoteDevicesClient::class.java.getDeclaredField(name)
            .apply { isAccessible = true }.set(client, value)
        clientField("baseUrl", URL(null, "https://fixture.invalid/", transport))
        clientField("accessToken", "fixture-token")
        clientField("deviceCredential", "fixture-credential")
        clientField("syncTarget", RemoteSyncTarget(1, "fixture-space", "1"))
        return client
    }

    private fun fixture(block: (MainActivity, Transport) -> Unit) {
        val a = foregroundUiTestActivity()
        val transport = Transport()
        val client = fixtureClient(transport)
        try {
            SystemClock.sleep(400)
            main {
                if (field("connectivityListening").getBoolean(a)) {
                    val manager = a.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(a)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(a, false)
                }
                field("profileOwnerId").set(a, "detail-entry-fixture")
                set(a, "profileLoading", true)
                set(a, "remoteHomeLoading", true)
                set(a, "remoteSessionsLoading", true)
                set(a, "remoteSessionsLoaded", true)
                set(a, "remoteSessions", listOf(session("a"), session("b")))
                set(a, "selectedRemoteDeviceId", "fixture-device")
                set(a, "user", LoginUser("detail-entry-fixture", null, null, null))
                set(a, "showLaunchScreen", false)
                set(a, "networkAvailable", true)
                set(a, "remoteClient", client)
                set(a, "screen", route(a, "SESSIONS"))
            }
            SystemClock.sleep(350)
            block(a, transport)
            assertTrue("No unexpected requests: ${transport.unexpected}", transport.unexpected.isEmpty())
        } finally {
            transport.replies.values.forEach { it.release.countDown() }
            main { a.finish() }
        }
    }

    @Test fun switchingInsideDetailStartsImmediatelyAndIgnoresTheOldResponse() = fixture { a, http ->
        val first = Reply("a").also { http.replies["a"] = it }
        val second = Reply("b").also { http.replies["b"] = it }
        main { open(a, "a") }
        assertTrue(first.started.await(2, TimeUnit.SECONDS))
        main { open(a, "b") }
        assertTrue("Same-screen selection must not wait for the six-second poll",
            second.started.await(2, TimeUnit.SECONDS))
        awaitMain {
            assertEquals("SESSION_DETAIL", (state(a, "screen") as Enum<*>).name)
            assertTrue(texts(a).contains(L10n.source("正在加载对话…")))
            assertFalse(texts(a).contains(L10n.source("暂无消息")))
        }
        first.release.countDown()
        assertTrue(first.finished.await(2, TimeUnit.SECONDS))
        SystemClock.sleep(200)
        main {
            assertTrue("The old response must not end the new loading state", state(a, "remoteMessagesLoading") as Boolean)
            assertTrue((state(a, "remoteMessages") as List<*>).isEmpty())
        }
        second.release.countDown()
        awaitMain {
            assertEquals(listOf("message-b"), messages(a).map { it.id })
            assertFalse(state(a, "remoteMessagesLoading") as Boolean)
            assertFalse(texts(a).contains(L10n.source("正在加载对话…")))
        }
        assertEquals(1, first.calls.get())
        assertEquals(1, second.calls.get())
    }

    @Test fun replacingClientDuringInitialReadReloadsTheSameSession() = fixture { a, http ->
        val old = Reply("a").also { http.replies["a"] = it }
        main { open(a, "a") }
        assertTrue(old.started.await(2, TimeUnit.SECONDS))
        val next = Reply("a").also { http.replies["a"] = it }
        try {
            val replacement = fixtureClient(http)
            main {
                val install = MainActivity::class.java.getDeclaredMethod("installRemoteClient", RemoteDevicesClient::class.java)
                    .apply { isAccessible = true }
                assertEquals(true, install.invoke(a, replacement))
                assertEquals(false, install.invoke(a, replacement))
            }
            assertTrue("Replacement must start a read while the old request is blocked",
                next.started.await(2, TimeUnit.SECONDS))
            old.release.countDown()
            assertTrue(old.finished.await(2, TimeUnit.SECONDS))
            SystemClock.sleep(200)
            main {
                assertTrue(state(a, "remoteMessagesLoading") as Boolean)
                assertTrue(messages(a).isEmpty())
            }
            next.release.countDown()
            awaitMain {
                assertEquals(listOf("message-a"), messages(a).map { it.id })
                assertFalse(state(a, "remoteMessagesLoading") as Boolean)
            }
            assertEquals(1, next.calls.get())
        } finally {
            old.release.countDown()
            next.release.countDown()
        }
    }

    @Test fun approvalPageFailureKeepsFirstPageMessages() = verifyDecisionPageFailure("approvals")

    @Test fun decisionPaginationKeepsAlreadyLoadedHistory() = fixture { a, http ->
        http.replies["a"] = Reply("a").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertEquals(listOf("message-a"), messages(a).map { it.id }) }
        http.replies["a"] = Reply("a", nextCursorField = "approvalsNextCursor", historyCursor = "older")
            .also { it.release.countDown() }
        val extra = Reply("a")
        http.decisionPages["/api/remote/v1/sessions/a/approvals"] = extra
        try {
            main {
                field("remoteHistoryLoaded").setBoolean(a, true)
                MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                    .apply { isAccessible = true }.invoke(a)
            }
            assertTrue(extra.started.await(2, TimeUnit.SECONDS))
            main { assertTrue(field("remoteHistoryLoaded").getBoolean(a)) }
            extra.release.countDown()
            awaitMain {
                assertFalse(state(a, "remoteMessagesLoading") as Boolean)
                assertEquals("a", state(a, "decisionReadySessionId"))
                assertNull(state(a, "remoteMessagesCursor"))
                assertTrue(field("remoteHistoryLoaded").getBoolean(a))
            }
        } finally {
            extra.release.countDown()
        }
    }

    @Test fun questionPageFailureKeepsFirstPageMessages() = verifyDecisionPageFailure("questions")

    private fun verifyDecisionPageFailure(section: String) = fixture { a, http ->
        http.replies["a"] = Reply("a", nextCursorField = "${section}NextCursor").also { it.release.countDown() }
        val extra = Reply("a", failure = true)
        http.decisionPages["/api/remote/v1/sessions/a/$section"] = extra
        try {
            main { open(a, "a") }
            assertTrue(extra.started.await(2, TimeUnit.SECONDS))
            awaitMain {
                assertEquals(listOf("message-a"), messages(a).map { it.id })
                assertNull(state(a, "decisionReadySessionId"))
                assertTrue(texts(a).contains("First page reply"))
            }
            extra.release.countDown()
            awaitMain {
                assertFalse(state(a, "remoteMessagesLoading") as Boolean)
                assertEquals(listOf("message-a"), messages(a).map { it.id })
                assertNull(state(a, "decisionReadySessionId"))
                assertTrue(texts(a).contains("First page reply"))
            }
            http.replies["a"] = Reply("a").also { it.release.countDown() }
            main {
                MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                    .apply { isAccessible = true }.invoke(a)
            }
            awaitMain {
                assertEquals("a", state(a, "decisionReadySessionId"))
                assertEquals(listOf("message-a"), messages(a).map { it.id })
            }
        } finally {
            extra.release.countDown()
        }
    }

    @Test fun returningToSameSessionKeepsContentAndPendingCreationDoesNotRead() = fixture { a, http ->
        val first = Reply("a").also { http.replies["a"] = it; it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertEquals(listOf("message-a"), messages(a).map { it.id }) }
        val refresh = Reply("a").also { http.replies["a"] = it }
        main { set(a, "screen", route(a, "SESSIONS")) }
        SystemClock.sleep(350)
        main { open(a, "a") }
        assertTrue(refresh.started.await(2, TimeUnit.SECONDS))
        SystemClock.sleep(350)
        main {
            assertEquals(listOf("message-a"), messages(a).map { it.id })
            assertFalse("Refreshing must not replace existing content", texts(a).contains(L10n.source("正在加载对话…")))
        }
        refresh.release.countDown()
        awaitMain { assertFalse(state(a, "remoteMessagesLoading") as Boolean) }
        val pending = Reply("pending:fixture").also { http.replies[it.id] = it }
        main { open(a, pending.id) }
        SystemClock.sleep(350)
        assertEquals("Local optimistic sessions must never issue snapshot requests", 0, pending.calls.get())
        assertEquals(1, first.calls.get())
        assertEquals(1, refresh.calls.get())
    }

    @Test fun userMessageAndPartialReadStayQuietUntilEmptyIsConfirmed() = fixture { a, http ->
        http.replies["a"] = Reply("a").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertEquals(listOf("message-a"), messages(a).map { it.id }) }
        main {
            set(a, "remoteMessages", listOf(RemoteMessageItem("user", "1", "1", "user", "测试任务", false)))
            set(a, "remotePartialReadSessionId", "a")
        }
        awaitMain {
            val visible = texts(a)
            assertTrue(visible.contains("测试任务"))
            assertFalse(visible.any { it.contains("正在补读") || it.contains("部分内容正在同步") })
            assertFalse(visible.contains(L10n.source("正在加载对话…")))
        }
        main { set(a, "remoteMessages", emptyList<RemoteMessageItem>()) }
        awaitMain {
            val visible = texts(a)
            assertTrue(visible.contains(L10n.source("正在加载对话…")))
            assertFalse(visible.contains(L10n.source("暂无消息")))
            assertFalse(visible.contains(L10n.source("暂时无法加载消息")))
            assertFalse(visible.contains(L10n.source("重新加载")))
        }
        main { set(a, "remotePartialReadSessionId", null) }
        awaitMain { assertTrue(texts(a).contains(L10n.source("暂无消息"))) }
    }

    private fun refreshInBackground(a: MainActivity) {
        MainActivity::class.java.getDeclaredMethod("fetchRemoteMessages", Boolean::class.javaPrimitiveType)
            .apply { isAccessible = true }.invoke(a, true)
    }

    @Test fun offlineDesktopKeepsRetryForCompletedHistory() = fixture { a, http ->
        http.replies["a"] = Reply("a", text = "Completed reply").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertTrue(texts(a).contains("Completed reply")) }
        main {
            val desktop = RemoteDesktop("fixture-device", "Computer", null, null, "offline", null,
                true, true, true, capabilities = emptySet())
            set(a, "remoteSnapshot", RemoteDesktopSnapshot(listOf(desktop), 0))
            set(a, "remoteMessagesError", "History read failed")
        }
        awaitMain {
            assertTrue(texts(a).contains("History read failed"))
            assertTrue(allNodes(a).any { it.config.getOrNull(SemanticsProperties.ContentDescription)
                .orEmpty().contains(L10n.source("重新加载")) })
        }
    }

    @Test fun nonRetryableInitialThrottleRequiresExplicitRetry() = fixture { a, http ->
        http.replies["a"] = Reply("a", limited = true, retryable = false).also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertTrue(texts(a).contains(L10n.source("暂时无法加载消息"))) }
        val success = Reply("a").also { http.replies["a"] = it }
        main {
            val generation = field("remoteMessageGeneration").getInt(a)
            refreshInBackground(a)
            assertEquals("An automatic hint must respect retryable=false", generation,
                field("remoteMessageGeneration").getInt(a))
            MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                .apply { isAccessible = true }.invoke(a)
        }
        assertTrue(success.started.await(2, TimeUnit.SECONDS))
        success.release.countDown()
        awaitMain { assertEquals(listOf("message-a"), messages(a).map { it.id }) }
        assertEquals(1, success.calls.get())
    }

    @Test fun throttledReadRevalidatesDecisionsBeforeRecovery() = fixture { a, http ->
        http.replies["a"] = Reply("a").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertEquals("a", state(a, "decisionReadySessionId")) }
        val limited = Reply("a", limited = true).also { it.release.countDown(); http.replies["a"] = it }
        main { refreshInBackground(a) }
        assertTrue(limited.finished.await(2, TimeUnit.SECONDS))
        val recovery = Reply("a").also { http.replies["a"] = it }
        assertTrue(recovery.started.await(4, TimeUnit.SECONDS))
        main {
            assertNull("Never act on stale approvals or questions", state(a, "decisionReadySessionId"))
            assertNull(state(a, "remoteMessagesError"))
            assertEquals(listOf("message-a"), messages(a).map { it.id })
        }
        recovery.release.countDown()
        awaitMain { assertEquals("a", state(a, "decisionReadySessionId")) }
        assertEquals(1, recovery.calls.get())
    }

    @Test fun switchingSessionCancelsThrottledRefresh() = fixture { a, http ->
        http.replies["a"] = Reply("a").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertEquals("a", state(a, "decisionReadySessionId")) }
        val limited = Reply("a", limited = true).also { it.release.countDown(); http.replies["a"] = it }
        main { refreshInBackground(a) }
        assertTrue(limited.finished.await(2, TimeUnit.SECONDS))
        awaitMain { assertNull(field("backgroundMessageGeneration").get(a)) }
        val next = Reply("b").also { it.release.countDown(); http.replies["b"] = it }
        main { open(a, "b") }
        awaitMain { assertEquals(listOf("message-b"), messages(a).map { it.id }) }
        SystemClock.sleep(2_200)
        main {
            assertEquals(listOf("message-b"), messages(a).map { it.id })
            assertNull(state(a, "remoteMessagesError"))
        }
        assertEquals(1, limited.calls.get())
        assertEquals(1, next.calls.get())
    }

    @Test fun throttledLiveReplyStaysVisibleAndPermanentFailureRetriesInline() = fixture { a, http ->
        fun reply(limited: Boolean = false, retryable: Boolean = true) =
            Reply("a", limited = limited, retryable = retryable, text = "最终报告已整理完成。").also {
                it.release.countDown()
                http.replies["a"] = it
            }
        reply()
        main { open(a, "a") }
        awaitMain { assertEquals("a", state(a, "decisionReadySessionId")) }
        val limited = reply(limited = true)
        main { refreshInBackground(a) }
        assertTrue(limited.finished.await(2, TimeUnit.SECONDS))
        awaitMain {
            assertNull(state(a, "remoteDetailStaleSessionId"))
            assertNull(state(a, "remoteMessagesError"))
            assertNull(state(a, "decisionReadySessionId"))
            assertEquals(listOf("message-a"), messages(a).map { it.id })
        }
        val rejected = reply(limited = true, retryable = false)
        main { repeat(10) { refreshInBackground(a) } }
        assertFalse(rejected.started.await(700, TimeUnit.MILLISECONDS))
        assertTrue(rejected.finished.await(3, TimeUnit.SECONDS))
        val recovered = reply()
        val warning = L10n.source("请求过于频繁，请稍后重试。")
        awaitMain {
            assertTrue(texts(a).contains(warning))
            assertTrue(texts(a).contains("最终报告已整理完成。"))
        }
        main {
            val generation = field("remoteMessageGeneration").getInt(a)
            repeat(5) { refreshInBackground(a) }
            assertEquals(generation, field("remoteMessageGeneration").getInt(a))
            val nodes = allNodes(a)
            val label = nodes.single { node -> node.config.getOrNull(SemanticsProperties.Text)
                .orEmpty().any { it.text == warning } }
            val icon = nodes.single { it.config.getOrNull(SemanticsProperties.ContentDescription)
                .orEmpty().contains(L10n.source("重新加载")) }
            val answer = nodes.first { node -> node.config.getOrNull(SemanticsProperties.Text)
                .orEmpty().any { it.text == "最终报告已整理完成。" } }
            assertTrue(label.boundsInRoot.top > answer.boundsInRoot.bottom)
            assertTrue(icon.boundsInRoot.left > label.boundsInRoot.right)
            assertEquals(label.boundsInRoot.center.y, icon.boundsInRoot.center.y, 2f)
            val button = nodes.first { it.config.getOrNull(SemanticsActions.OnClick) != null &&
                it.boundsInRoot.contains(icon.boundsInRoot.center) && it.boundsInRoot.width < a.window.decorView.width / 2 }
            val minimumTarget = 48 * a.resources.displayMetrics.density - 1
            assertTrue(button.boundsInRoot.width >= minimumTarget && button.boundsInRoot.height >= minimumTarget)
            assertTrue(button.config[SemanticsActions.OnClick].action!!.invoke())
        }
        assertTrue(recovered.finished.await(2, TimeUnit.SECONDS))
        awaitMain {
            assertEquals("a", state(a, "decisionReadySessionId"))
            assertNull(state(a, "remoteMessagesError"))
        }
        assertEquals(1, rejected.calls.get())
        assertEquals(1, recovered.calls.get())
    }

    @Test fun failedInitialReadShowsRetryAndSuccessfulRetryReplacesLoading() = fixture { a, http ->
        val failure = Reply("a", failure = true).also { http.replies["a"] = it }
        main { open(a, "a") }
        assertTrue(failure.started.await(2, TimeUnit.SECONDS))
        captureLoadingVariants(a)
        failure.release.countDown()
        awaitMain {
            assertTrue(texts(a).contains(L10n.source("暂时无法加载消息")))
            assertFalse(texts(a).contains(L10n.source("正在加载对话…")))
            assertTrue(texts(a).contains(L10n.source("重新加载")))
        }
        val success = Reply("a").also { http.replies["a"] = it }
        main {
            MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                .apply { isAccessible = true }.invoke(a)
        }
        assertTrue(success.started.await(2, TimeUnit.SECONDS))
        awaitMain { assertTrue(texts(a).contains(L10n.source("正在加载对话…"))) }
        success.release.countDown()
        awaitMain { assertEquals(listOf("message-a"), messages(a).map { it.id }) }
    }

    private fun captureLoadingVariants(a: MainActivity) {
        val appearance = field("appearanceStore").get(a) as AppAppearanceStore
        val theme = appearance.theme
        val followsSystem = appearance.followsSystemFont
        val step = appearance.fontStep
        try {
            for ((name, selected, font) in listOf(Triple("light", AppThemePreference.LIGHT, 1),
                Triple("dark", AppThemePreference.DARK, 1), Triple("large", AppThemePreference.DARK, 4))) {
                main { appearance.selectTheme(selected); appearance.saveFont(false, font) }
                SystemClock.sleep(350)
                main { assertTrue(texts(a).contains(L10n.source("正在加载对话…"))) }
                val bitmap = checkNotNull(inst.uiAutomation.takeScreenshot())
                val dir = java.io.File(inst.targetContext.getExternalFilesDir(null), "detail-loading-review").apply { mkdirs() }
                java.io.File(dir, "$name.png").outputStream().use {
                    bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap.recycle()
            }
        } finally { main { appearance.selectTheme(theme); appearance.saveFont(followsSystem, step) } }
    }

    @Suppress("UNCHECKED_CAST")
    private fun messages(a: MainActivity) = state(a, "remoteMessages") as List<RemoteMessageItem>
    private fun awaitMain(assertions: () -> Unit) {
        val deadline = SystemClock.uptimeMillis() + 3_000
        var failure: AssertionError? = null
        do {
            main { try { assertions(); failure = null } catch (e: AssertionError) { failure = e } }
            if (failure == null) return
            SystemClock.sleep(30)
        } while (SystemClock.uptimeMillis() < deadline)
        throw checkNotNull(failure)
    }
    private fun allNodes(a: MainActivity): List<SemanticsNode> {
        fun roots(view: View): List<ViewRootForTest> = when (view) {
            is ViewRootForTest -> listOf(view)
            is ViewGroup -> (0 until view.childCount).flatMap { roots(view.getChildAt(it)) }
            else -> emptyList()
        }
        fun nodes(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap { nodes(it) }
        return roots(a.window.decorView).flatMap { nodes(it.semanticsOwner.unmergedRootSemanticsNode) }
    }
    private fun texts(a: MainActivity): Set<String> = allNodes(a)
        .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }.toSet()
}
