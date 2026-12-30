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
        val posts = AtomicInteger()
        val catalogReads = AtomicInteger()
        @Volatile var revoked = false
        val unexpected = java.util.concurrent.CopyOnWriteArrayList<String>()
        override fun openConnection(url: URL): URLConnection = object : HttpURLConnection(url) {
            private val output = java.io.ByteArrayOutputStream()
            override fun getOutputStream() = output
            override fun connect() = Unit
            override fun disconnect() = Unit
            override fun usingProxy() = false
            private val snapshotReply by lazy {
                Regex("/api/remote/v1/sessions/([^/]+)/snapshot").matchEntire(url.path)?.groupValues?.get(1)?.let { replies[it] }
            }
            override fun getResponseCode() = if (snapshotReply?.limited == true) 429 else 200
            override fun getErrorStream() = snapshotReply?.body()?.inputStream()
            override fun getInputStream(): ByteArrayInputStream {
                if (url.path == "/api/remote/v1/commands" && requestMethod == "POST") {
                    check(posts.incrementAndGet() == 1)
                    val body = JSONObject(output.toString("UTF-8"))
                    check(body.getString("deviceId") == "fixture-device" && body.getString("type") == "create_session")
                    return JSONObject().put("code", 0).put("data", JSONObject()
                        .put("commandId", body.getString("commandId")).put("sessionId", "created")
                        .put("status", "accepted").put("statusVersion", "1")).toString().byteInputStream()
                }
                snapshotReply?.let { return ByteArrayInputStream(it.body()) }
                decisionPages[url.path]?.let { return ByteArrayInputStream(it.body()) }
                if (url.path == "/api/remote/v1/sessions" && url.query.contains("deviceId=fixture-device")) {
                    catalogReads.incrementAndGet()
                    val rows = JSONArray()
                    // A deleting session is absent from the server's readable directory.
                    for ((name, status) in listOf("Normal" to "synced", "Delayed" to "stale",
                        "Review" to "error", "Uploading" to "syncing")) {
                        rows.put(JSONObject().put("sessionId", name).put("deviceId", "fixture-device")
                            .put("title", name).put("syncStatus", status).put("updatedAt", "2026-12-30T00:00:00Z"))
                    }
                    return JSONObject().put("code", 0).put("data", JSONObject().put("items", rows))
                        .toString().byteInputStream()
                }
                if (url.path == "/api/remote/v1/devices") {
                    // An empty authoritative list revokes access. Keep the fixture device until the revocation test.
                    val devices = if (revoked) "" else """{"deviceId":"fixture-device","name":"Computer",
                        "connectionStatus":"online","protocolVersion":1,"remoteEnabled":true,"syncStatus":"ready",
                        "grant":{"status":"active","permissions":["sessions:read"]},"capabilities":["session.read"]}"""
                    return ByteArrayInputStream("""{"code":0,"data":{"items":[$devices]}}""".toByteArray())
                }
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

    @Test fun confirmedRevocationClearsTheVisibleSessionAndGallery() = fixture { a, http ->
        http.replies["a"] = Reply("a", text = "Authorized reply").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertTrue(texts(a).contains("Authorized reply")) }
        http.revoked = true
        main {
            MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                .apply { isAccessible = true }.invoke(a)
        }
        awaitMain {
            assertNull(state(a, "selectedSession"))
            assertNull(state(a, "gallerySelection"))
            assertTrue(messages(a).isEmpty())
            assertFalse(texts(a).contains("Authorized reply"))
        }
    }

    @Test fun lateAppliedWhileReadingQueuesOneReadWithoutResubmission() = fixture { a, http ->
        val earlier = Reply("a", text = "Previous").also { http.replies["a"] = it }
        main { open(a, "a") }
        assertTrue(earlier.started.await(2, TimeUnit.SECONDS))
        val latest = Reply("a", text = "Recovered").also { http.replies["a"] = it; it.release.countDown() }
        val owner = "detail-entry-fixture"
        val store = field("remoteCommandStore").get(a) as RemoteCommandStore
        val queued = RemotePendingSend("synthetic-receipt", "a", "new", "{}", "accepted", "1")
        val receipt = queued.receipt().copy(status = "applied", statusVersion = "2", runId = "run")
        try {
            store.savePending(owner, queued)
            store.recordReceipt(owner, queued, receipt)
            main {
                set(a, "remotePendingSend", queued)
                val apply = MainActivity::class.java.declaredMethods.single { it.name == "applyRemoteCommandResult" }
                    .apply { isAccessible = true }
                repeat(20) { apply.invoke(a, owner, queued, receipt) }
            }
            SystemClock.sleep(450)
            assertEquals(0,latest.calls.get())
            earlier.release.countDown()
            assertTrue(latest.started.await(2,TimeUnit.SECONDS))
            awaitMain { assertTrue(texts(a).contains("Recovered")) }
            SystemClock.sleep(400)
            assertEquals(1,latest.calls.get())
            assertEquals(1,earlier.calls.get())
        } finally {
            earlier.release.countDown()
            store.clearOwner(owner)
        }
    }

    private fun clickLabel(a: MainActivity, label: String) {
        val node = allNodes(a).first { n ->
            n.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label }
        }
        val click = generateSequence(node) { it.parent }.mapNotNull {
            it.config.getOrNull(SemanticsActions.OnClick)?.action
        }.first()
        assertTrue(click())
    }

    @Test fun desktopHistoryExplainsPartialSyncWithoutBlockingNewTasks() = fixture { a, http ->
        val desktop = RemoteDesktop("fixture-device", "Computer", null, null, "online", null, true, true, true,
            true, "grant", 1, setOf("session.read", "session.create"), "error")
        main {
            val client = state(a, "remoteClient") as RemoteDevicesClient
            client.javaClass.getDeclaredField("controlCapabilities").apply { isAccessible = true }
                .set(client, RemoteControlCapabilities(true, 16384))
            set(a, "remoteLoading", true)
            set(a, "remoteDevicesSnapshotLoaded", true)
            set(a, "remoteControlStateStale", false)
            set(a, "remoteSnapshot", RemoteDesktopSnapshot(listOf(desktop.copy(historySummary =
                RemoteHistorySummary(1, 2, 3))), 1))
            set(a, "screen", route(a, "DEVICES"))
        }
        val action = L10n.source("查看记录")
        awaitMain {
            val progress = L10n.source("历史记录中 %d 个同步中，%d 个不完整，%d 个受限").format(1, 2, 3)
            assertTrue(texts(a).toString(), texts(a).contains(L10n.source("可发送新任务。") + progress))
            assertTrue(texts(a).contains(action))
        }
        main { set(a, "remoteSnapshot", RemoteDesktopSnapshot(listOf(desktop), 1)) }
        awaitMain {
            val fallback = L10n.source("部分历史记录尚未同步，可查看各任务的同步状态。")
            assertTrue(texts(a).toString(), texts(a).contains(L10n.source("可发送新任务。") + fallback))
            assertTrue(texts(a).contains(action))
        }
        // The directory still validates the signed-in identity, even with an in-memory HTTP connection.
        val account = AccountStore(a)
        org.junit.Assume.assumeTrue(a.getSharedPreferences("lobster_account", 0).all.isEmpty())
        try {
            account.save(LoginUser("detail-entry-fixture", null, null, null,
                browserOrigin = AppConfiguration.apiBaseUrl.toExternalForm()).authIdentity())
            main { clickLabel(a, action) }
            awaitMain {
                assertEquals("fixture-device", state(a, "remoteSessionDeviceFilterId"))
                assertEquals("fixture-device", state(a, "selectedRemoteDeviceId"))
                val visible = texts(a)
                assertTrue(visible.toString(), visible.containsAll(listOf("Normal", "Delayed", "Review", "Uploading")))
                assertFalse("Deleting" in visible)
                assertTrue(visible.contains(L10n.source("此任务的历史同步异常，请在电脑检查原会话。")))
                assertTrue(visible.contains(L10n.source("此任务的历史同步延迟，最新记录可能稍后更新。")))
                assertTrue(visible.contains(L10n.source("历史仍在同步，可先查看已加载的内容。")))
                assertTrue((state(a, "remoteSnapshot") as RemoteDesktopSnapshot).items.single().availableForHomeTask)
            }
            assertEquals(1, http.catalogReads.get())
            val client = state(a, "remoteClient") as RemoteDevicesClient
            main {
                val current = (state(a, "remoteSnapshot") as RemoteDesktopSnapshot).items.single()
                assertTrue(RemoteHomeSubmissionPolicy.currentTarget(desktop, current,
                    state(a, "networkAvailable") == true, state(a, "remoteControlStateStale") == true,
                    client.controlCapabilities?.canSendText == true))
            }
            client.javaClass.getDeclaredField("deletionScope").apply { isAccessible = true }.set(client, "isolated")
            client.updateServerClock(java.time.Instant.now().toString())
            val request = JSONObject().put("commandId", java.util.UUID.randomUUID().toString())
                .put("deviceId", desktop.id).put("expiresAt", client.sendExpiration())
                .put("type", "create_session").put("payload", JSONObject().put("text", "Synthetic"))
            assertEquals("accepted", client.sendMessageReconciled(request).status)
            assertEquals(1, http.posts.get())
            http.replies["Review"] = Reply("Review", text = "Previous account").also { it.release.countDown() }
            main { open(a, "Review") }
            awaitMain { assertTrue("Previous account" in texts(a)) }
            main { set(a, "user", null) }
            awaitMain {
                assertNull(state(a, "selectedSession"))
                assertTrue(messages(a).isEmpty())
                assertTrue((state(a, "remoteSessions") as List<*>).isEmpty())
                assertFalse("Previous account" in texts(a))
            }
            main {
                field("profileOwnerId").set(a, "next-fixture")
                set(a, "profileLoading", true)
                set(a, "remoteHomeLoading", true)
                set(a, "remoteSessionsLoading", true)
                set(a, "user", LoginUser("next-fixture", null, null, null))
                set(a, "screen", route(a, "SESSIONS"))
            }
            SystemClock.sleep(300)
            main {
                assertNull(state(a, "selectedSession"))
                assertNull(state(a, "remoteSnapshot"))
                assertTrue(messages(a).isEmpty())
                assertFalse(texts(a).any { it == "Previous account" || it == "Review" })
            }
            assertEquals(1, http.posts.get())
        } finally {
            account.clear()
        }
    }

    @Test fun olderLongResponseCanExpandAndCollapseWithoutHidingRecentReplies() = fixture { a, http ->
        http.replies["a"] = Reply("a", text = "Seed").also { it.release.countDown() }
        main { open(a, "a") }
        awaitMain { assertTrue(texts(a).contains("Seed")) }
        val longBody = "Long text ".repeat(350)
        val rows = (1..3).flatMap { n ->
            val body = if (n == 1) longBody else "Answer $n"
            listOf(RemoteMessageItem("user-$n", "${2*n-1}", "1", "user", "Question $n", false, runId = "r$n"),
                RemoteMessageItem("reply-$n", "${2*n}", "1", "assistant", body, false,
                    listOf(RemoteContentBlock("text", body, null)), status = "complete", runId = "r$n"))
        }
        main { set(a, "remoteMessages", rows) }
        val label = L10n.source("长回复")
        awaitMain {
            val visible = texts(a)
            assertTrue(visible.map { it.take(25) }.toString(), visible.containsAll(listOf(label, "Answer 2", "Answer 3")))
            assertFalse(visible.any { it.contains("Long text") })
        }
        main { clickLabel(a, label) }
        awaitMain { assertTrue(texts(a).any { it.contains("Long text") }) }
        main { clickLabel(a, label) }
        awaitMain {
            assertTrue(texts(a).contains("Answer 3"))
            assertFalse(texts(a).any { it.contains("Long text") })
        }
    }

    @Test fun backgroundWindowDisappearingBeforeServiceDispatchDoesNotCrashOrPost() = fixture { a, http ->
        val client = state(a, "remoteClient") as RemoteDevicesClient
        val pending = RemoteBackgroundSyncService::class.java.getDeclaredField("pending").apply { isAccessible = true }
        val allowed = android.os.Build.VERSION.SDK_INT < 28 ||
            a.checkSelfPermission(android.Manifest.permission.FOREGROUND_SERVICE) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED
        main {
            client.backgroundActivity.preparing(true)
            RemoteBackgroundSyncService.begin(a, client)
            assertEquals(allowed, pending.get(null) != null)
            // The foreground service intent has been queued, but the turn ended before dispatch.
            client.backgroundActivity.preparing(false)
        }
        awaitMain { assertNull(pending.get(null)) }
        SystemClock.sleep(5_500)
        assertEquals(0, http.posts.get())
    }

    @Test fun rapidForegroundReturnBeforeDispatchCancelsOnlyTheReservation() = fixture { a, http ->
        org.junit.Assume.assumeTrue(android.os.Build.VERSION.SDK_INT < 28 ||
            a.checkSelfPermission(android.Manifest.permission.FOREGROUND_SERVICE) ==
            android.content.pm.PackageManager.PERMISSION_GRANTED)
        val client = state(a, "remoteClient") as RemoteDevicesClient
        val service = RemoteBackgroundSyncService::class.java
        val queued = service.getDeclaredField("startQueued").apply { isAccessible = true }
        val pending = service.getDeclaredField("pending").apply { isAccessible = true }
        val active = service.getDeclaredField("activeService").apply { isAccessible = true }
        val request = service.getDeclaredField("request").apply { isAccessible = true }
        main {
            client.backgroundActivity.preparing(true)
            RemoteBackgroundSyncService.begin(a, client)
            RemoteBackgroundSyncService.cancel(a)
            assertTrue(queued.getBoolean(null))
            assertNull(pending.get(null))
        }
        awaitMain { assertFalse(queued.getBoolean(null)); assertNull(active.get(null)) }
        main {
            assertTrue(client.backgroundActivity.hasWork.value)
            RemoteBackgroundSyncService.begin(a, client)
            RemoteBackgroundSyncService.cancel(a)
            RemoteBackgroundSyncService.begin(a, client)
        }
        awaitMain {
            assertNotNull(active.get(null))
            assertNotNull(pending.get(null))
            assertSame(pending.get(null), request.get(active.get(null)))
        }
        main {
            RemoteBackgroundSyncService.cancel(a)
            assertNull(pending.get(null))
            assertTrue(client.backgroundActivity.hasWork.value)
            RemoteBackgroundSyncService.begin(a, client)
        }
        awaitMain {
            assertNotNull(active.get(null))
            assertNotNull(pending.get(null))
            assertSame(pending.get(null), request.get(active.get(null)))
        }
        main {
            client.backgroundActivity.preparing(false)
            RemoteBackgroundSyncService.enterBackground()
        }
        awaitMain { assertNull(active.get(null)); assertNull(pending.get(null)) }
        SystemClock.sleep(5_500)
        assertEquals(0, http.posts.get())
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
                // A manual pull intentionally requests a new history scan, unlike a decision refresh.
                refreshInBackground(a)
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
        val warning = L10n.source("同步服务繁忙，请稍后重试。")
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

    @Test fun damagedLocalCommandPausesSendingUntilRetryWithoutErasingAnotherDraftOrPosting() = fixture { a, http ->
        val owner = "detail-entry-fixture"
        val other = java.util.UUID.randomUUID().toString()
        val id = java.util.UUID.randomUUID().toString()
        val prefs = inst.targetContext.getSharedPreferences("remote_command_store_v2_${AppConfiguration.environment.name}", 0)
        val store = RemoteCommandStore(inst.targetContext)
        val pending = RemotePendingSend(java.util.UUID.randomUUID().toString(), id, "sent", "{}",
            status = "applied", statusVersion = "4", runId = "r")
        val reply = Reply(id).also { http.replies[id] = it; it.release.countDown() }
        try {
            store.saveDraft(owner, id, "new editor")
            store.saveDraft(other, id, "different account")
            val existing = prefs.all.keys
            store.savePending(owner, pending)
            val key = (prefs.all.keys - existing).single()
            val ciphertext = prefs.getString(key, null)!!
            check(prefs.edit().putString(key, "!").commit())
            main {
                set(a, "remoteSessions", listOf(session(id)))
                open(a, id)
            }
            assertTrue(reply.finished.await(2, TimeUnit.SECONDS))
            awaitMain {
                assertEquals(true, state(a, "remoteCommandStoreBlocked"))
                assertEquals("new editor", state(a, "remoteDetailDraft"))
                assertTrue(texts(a).contains(L10n.source("本地命令记录无法读取，为避免重复发送，已暂停续聊")))
            }
            assertEquals("!", prefs.getString(key, null))
            check(prefs.edit().putString(key, ciphertext).commit())
            main {
                val nodes = allNodes(a)
                val retry = nodes.first { it.config.getOrNull(SemanticsProperties.ContentDescription)
                    .orEmpty().contains(L10n.source("重新加载")) }
                val button = nodes.first { it.config.getOrNull(SemanticsActions.OnClick) != null &&
                    it.boundsInRoot.contains(retry.boundsInRoot.center) && it.boundsInRoot.width < a.window.decorView.width / 2 }
                assertTrue(button.config[SemanticsActions.OnClick].action!!.invoke())
            }
            awaitMain {
                assertEquals(false, state(a, "remoteCommandStoreBlocked"))
                assertEquals(pending, state(a, "remotePendingSend"))
                assertEquals("new editor", state(a, "remoteDetailDraft"))
            }
            assertEquals("different account", store.loadDraft(other, id))
            assertNull(store.loadPending(other, id))
            assertTrue(http.unexpected.isEmpty())
        } finally {
            store.removePending(owner, id)
            store.clearOwner(other)
        }
    }
}
