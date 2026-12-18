package com.youdao.lobsterai

import androidx.activity.compose.setContent
import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.net.URLDecoder
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RLogRuntimeTest {
    private class Capture : RLogTransport {
        val urls = java.util.Collections.synchronizedList(mutableListOf<String>())
        @Volatile var responseCode = 204
        @Volatile var gate: java.util.concurrent.CountDownLatch? = null
        override fun send(url: String, permitted: () -> Boolean): RLogResponse {
            if (permitted()) urls.add(url)
            gate?.await(5, java.util.concurrent.TimeUnit.SECONDS)
            return RLogResponse(responseCode)
        }
        override fun cancel() { gate?.countDown() }
        fun events(): List<Map<String, String>> = synchronized(urls) { urls.map { url ->
            url.substringAfter('?').split('&').associate { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8") }
        } }
    }
    private fun activity(): Activity {
        lateinit var result: Activity
        InstrumentationRegistry.getInstrumentation().runOnMainSync { result = Activity() }
        return result
    }
    private fun await(predicate: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 3000
        while (!predicate() && SystemClock.uptimeMillis() < end) SystemClock.sleep(10)
        assertTrue(predicate())
    }
    private fun fixture(initialUsageEnabled: Boolean = true, block: (AnalyticsRuntime, Capture, (Boolean) -> Unit) -> Unit) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val app = instrumentation.targetContext.applicationContext as Application
        val prefs = app.getSharedPreferences("lobster_installation_consent", Context.MODE_PRIVATE)
        val key = "installation.privacyConsent.accepted"
        val old = prefs.all[key]
        val usagePrefs = app.getSharedPreferences(RLogPreferences.FILE, Context.MODE_PRIVATE)
        val oldUsage = usagePrefs.all[RLogPreferences.KEY]
        usagePrefs.edit().putBoolean(RLogPreferences.KEY, initialUsageEnabled).commit()
        val capture = Capture()
        lateinit var runtime: AnalyticsRuntime
        fun consent(value: Boolean) = instrumentation.runOnMainSync { prefs.edit().putBoolean(key, value).commit(); Unit }
        consent(true)
        instrumentation.runOnMainSync {
            runtime = AnalyticsRuntime(app, capture) { RLogInstallation(UUID.randomUUID().toString(), "official") }
            runtime.install()
        }
        // Bind only the isolated runtime to exercise production callsites without real HTTP.
        val runtimeField = AppAnalytics::class.java.getDeclaredField("runtime").apply { isAccessible = true }
        val previousRuntime = runtimeField.get(null)
        runtimeField.set(null, runtime)
        try { block(runtime, capture, ::consent) }
        finally {
            runtimeField.set(null, previousRuntime)
            instrumentation.runOnMainSync {
                runtime.close()
                if (oldUsage is Boolean) usagePrefs.edit().putBoolean(RLogPreferences.KEY, oldUsage).commit()
                else usagePrefs.edit().remove(RLogPreferences.KEY).commit()
                if (old is Boolean) prefs.edit().putBoolean(key, old).commit() else prefs.edit().remove(key).commit()
            }
        }
    }
    private fun usage(enabled: Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.runOnMainSync {
            AppAnalytics.setUsageAnalyticsEnabled(instrumentation.targetContext.applicationContext as Application, enabled)
        }
    }
    @Test fun disabledStartupKeepsAccountAndLifecycleReadyForImmediateEnable() = fixture(false) { runtime, capture, _ ->
        val activity = activity()
        runtime.onActivityStarted(activity)
        runtime.selectUser("owner-A")
        assertNull(runtime.context())
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "disabled"))
        runtime.onActivityStopped(activity)
        runtime.selectUser("owner-B")
        runtime.onActivityStarted(activity)
        assertTrue(capture.events().isEmpty())
        usage(true)
        await { capture.events().any { it["action"] == RLogAction.APP_STARTED.wireName } }
        assertEquals("true", runtime.context()!!.fields["is_logged_in"])
        assertEquals("missing", runtime.context()!!.fields["user_identity_state"])
        val old = AnalyticsOperation(RLogAction.FEEDBACK, emptyMap(), runtime.context(), runtime)
        usage(false)
        assertNull(runtime.context())
        assertTrue(InstallationConsent.create(InstrumentationRegistry.getInstrumentation().targetContext).accepted)
        runtime.selectUser(null)
        runtime.onActivityStopped(activity); runtime.onActivityStarted(activity)
        usage(true)
        old.success()
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "after_enable"))
        await { capture.events().any { it["page"] == "after_enable" } }
        assertEquals("false", runtime.context()!!.fields["is_logged_in"])
        assertEquals(1, capture.events().count { it["action"] == RLogAction.APP_STARTED.wireName })
        assertFalse(capture.events().any { it["page"] == "disabled" || it["action"] == RLogAction.FEEDBACK.wireName })
    }
    @Test fun optOutClearsBackgroundQueueAndDoesNotChangeBusinessResults() = fixture { runtime, capture, _ ->
        val activity = activity()
        runtime.onActivityStarted(activity); runtime.selectUser(null)
        await { capture.events().isNotEmpty() }
        runtime.onActivityStopped(activity)
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "queued_before_off"))
        usage(false)
        assertEquals("business-result", AppAnalytics.measure(RLogAction.FILE, "operation" to "upload") { "business-result" })
        val error = java.io.IOException("fixture")
        try {
            AppAnalytics.measure(RLogAction.FILE, "operation" to "upload") { throw error }
            fail("Business failure must still escape")
        } catch (actual: java.io.IOException) { assertSame(error, actual) }
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "while_off"))
        usage(true)
        runtime.onActivityStarted(activity)
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "fresh_after_off"))
        await { capture.events().any { it["page"] == "fresh_after_off" } }
        assertFalse(capture.events().any { it["page"] in setOf("queued_before_off", "while_off") || it["action"] == RLogAction.FILE.wireName })
    }
    @Test fun optInCannotBypassPrivacyConsent() = fixture(false) { runtime, capture, consent ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        consent(false); usage(true)
        assertNull(runtime.context())
        assertTrue(capture.events().isEmpty())
        consent(true)
        await { capture.events().any { it["action"] == RLogAction.APP_STARTED.wireName } }
    }
    @Test fun startupWaitsForAccountRestoreAndDoesNotDuplicateOnRecreation() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity())
        SystemClock.sleep(40); assertTrue(capture.events().isEmpty())
        runtime.selectUser("local-owner")
        await { capture.events().any { it["action"] == "lobsterai_android_app_started" } }
        runtime.selectUser("local-owner")
        val start = capture.events().single { it["action"] == "lobsterai_android_app_started" }
        assertEquals("true", start["is_logged_in"]); assertEquals("missing", start["user_identity_state"])
        assertEquals("", start["log_Usid"]); assertNull(start["user_id"])
        assertFalse(start.values.contains("local-owner"))
    }
    @Test fun consentRegrantDoesNotResurrectOldOperations() = fixture { runtime, capture, consent ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        await { capture.events().isNotEmpty() }
        val old = AnalyticsOperation(RLogAction.FEEDBACK, mapOf("operation" to "submit"), runtime.context(), runtime)
        consent(false); assertNull(runtime.context())
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "forbidden"))
        consent(true)
        old.success()
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "allowed"))
        await { capture.events().any { it["page"] == "allowed" } }
        assertFalse(capture.events().any { it["action"] == RLogAction.FEEDBACK.wireName || it["page"] == "forbidden" })
    }
    @Test fun backgroundQueuesUntilForegroundAndEnvironmentDropsOldOperations() = fixture { runtime, capture, _ ->
        val activity = activity(); runtime.onActivityStarted(activity); runtime.selectUser(null)
        await { capture.events().isNotEmpty() }
        runtime.onActivityStopped(activity)
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "waiting"))
        SystemClock.sleep(80); assertFalse(capture.events().any { it["page"] == "waiting" })
        val old = AnalyticsOperation(RLogAction.FEEDBACK, mapOf("operation" to "submit"), runtime.context(), runtime)
        runtime.environmentChanged(); old.success()
        runtime.onActivityStarted(activity)
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "fresh"))
        await { capture.events().any { it["page"] == "fresh" } }
        assertFalse(capture.events().any { it["page"] == "waiting" || it["action"] == RLogAction.FEEDBACK.wireName })
    }
    @Test fun operationCompletionIsDeduplicatedAndLoginUsesNewIdentity() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        val operation = AnalyticsOperation(RLogAction.AUTH, mapOf("operation" to "login"), runtime.context(), runtime)
        operation.record("start", "started")
        runtime.selectUser("logged-in-owner"); operation.loginSucceeded(); operation.success()
        await { capture.events().any { it["stage"] == "end" } }
        val end = capture.events().filter { it["stage"] == "end" }
        assertEquals(1, end.size); assertEquals("true", end.single()["is_logged_in"])
        val start = capture.events().single { it["stage"] == "start" }
        assertEquals("false", start["is_logged_in"]); assertEquals(start["operation_id"], end.single()["operation_id"])
    }
    @Test fun submissionReceiptSurvivesLaterRefreshFailureOrCancellation() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        listOf("accepted", "rejected").forEach { status ->
            val operation = AnalyticsOperation(RLogAction.INPUT, mapOf("operation" to "submit"), runtime.context(), runtime)
            operation.record("start", "started")
            val command = RemoteCommandResult(UUID.randomUUID().toString(), status, "1", null, null)
            operation.commandResult(Result.success(command))
            await { capture.events().any { it["command_id"] == command.id } }
            val receipt = capture.events().single { it["command_id"] == command.id }
            // Session lookup/renderer callbacks happen after the submission receipt.
            operation.failure(java.io.IOException("session refresh failed"))
            operation.failure(java.util.concurrent.CancellationException())
            runtime.record(RLogAction.NAVIGATION, mapOf("page" to "barrier_$status"))
            await { capture.events().any { it["page"] == "barrier_$status" } }
            val ends = capture.events().filter { it["operation_id"] == receipt["operation_id"] && it["stage"] == "end" }
            assertEquals(1, ends.size)
            assertEquals(status, ends.single()["outcome"])
            assertEquals(status, ends.single()["command_status"])
            assertEquals(receipt["duration_ms"], ends.single()["duration_ms"])
            assertNull(ends.single()["reason_code"])
        }
    }

    @Test fun logoutCompletionRetainsOriginalIdentityAndOperationId() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser("owner-before-logout")
        AppAnalytics.measure(RLogAction.AUTH, "operation" to "logout") {
            AppAnalytics.selectUser(null)
        }
        await { capture.events().any { it["operation"] == "logout" && it["stage"] == "end" } }
        val events = capture.events().filter { it["operation"] == "logout" }
        assertEquals(2, events.size)
        assertEquals(events.first()["operation_id"], events.last()["operation_id"])
        assertTrue(events.all { it["is_logged_in"] == "true" })
        assertEquals("success", events.last()["outcome"])
    }

    @Test fun recordingStageSharesOperationAndLateStagesCannotFollowCompletion() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        val operation = AnalyticsOperation(RLogAction.VOICE, mapOf("operation" to "record"), runtime.context(), runtime)
        operation.record("start", "started")
        operation.record("recording_end", "success", "recording_duration_ms" to 1234)
        operation.success("has_transcript" to true)
        operation.record("recording_end", "success", "recording_duration_ms" to 9999)
        operation.failure(java.io.IOException())
        runtime.record(RLogAction.NAVIGATION, mapOf("page" to "voice_barrier"))
        await { capture.events().any { it["page"] == "voice_barrier" } }
        val events = capture.events().filter { it["operation"] == "record" }
        assertEquals(listOf("start", "recording_end", "end"), events.map { it["stage"] })
        assertEquals(1, events.map { it["operation_id"] }.distinct().size)
        assertEquals("1234", events[1]["recording_duration_ms"])
        assertEquals("true", events.last()["has_transcript"])
    }

    @Test fun fontCallsiteEmitsOnlyEffectiveChangesAndUsesSharedField() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = context.getSharedPreferences("rlog-font-test", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        try {
            val appearance = AppAppearanceStore(prefs)
            appearance.saveFont(true, 3) // Hidden numeric setting; still follows system.
            appearance.saveFont(false, 3)
            appearance.saveFont(false, 3) // Repeated selection.
            appearance.saveFont(true, 3)
            runtime.record(RLogAction.NAVIGATION, mapOf("page" to "font_barrier"))
            await { capture.events().any { it["page"] == "font_barrier" } }
            val events = capture.events().filter { it["action"] == RLogAction.SETTINGS.wireName }
            assertEquals(2, events.size)
            assertTrue(events.all { it["setting_key"] == "font" })
            assertEquals(listOf("system", "3"), events.map { it["old_value"] })
            assertEquals(listOf("3", "system"), events.map { it["new_value"] })
        } finally { prefs.edit().clear().commit() }
    }

    @Test fun failedUploadAttemptHasOneEndAndPreservesBusinessFailure() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        val failure = java.io.IOException("private file name must not be reported")
        try {
            AppAnalytics.measure(RLogAction.FILE, "operation" to "resume_upload",
                "resource_source" to "input_attachment", "attachment_count" to 2) { throw failure }
            fail("Upload error must escape unchanged")
        } catch (actual: java.io.IOException) { assertSame(failure, actual) }
        await { capture.events().any { it["operation"] == "resume_upload" && it["stage"] == "end" } }
        val events = capture.events().filter { it["operation"] == "resume_upload" }
        assertEquals(listOf("start", "end"), events.map { it["stage"] })
        assertEquals(1, events.map { it["operation_id"] }.distinct().size)
        assertEquals("failed", events.last()["outcome"])
        assertEquals("network", events.last()["reason_code"])
        assertTrue(events.all { it["attachment_count"] == "2" })
        assertFalse(capture.urls.any { it.contains("private") })
    }

    @Test fun checkInCallsitePreservesBusinessOutcomesWithDisabledAndFailingTelemetry() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        capture.responseCode = 403
        for (enabled in listOf(false, true)) {
            usage(enabled)
            for ((code, expected) in listOf(null to "success", 51104 to "already_claimed", 51100 to "unavailable", 51101 to "unavailable", 51102 to "login_required", 51106 to "failed")) {
                val before = capture.events().count { it["action"] == RLogAction.CHECK_IN.wireName }
                var calls = 0
                var claimed = false
                val api = object : DailyCheckInApi {
                    fun context() = org.json.JSONObject("""{"activityCode":"daily-gift","configRevision":2,"lifecycleState":"active","authenticated":true,"serverTime":"2026-11-03T00:00:00Z","state":{"rewardCredits":100,"claimedToday":$claimed,"completed":false,"timezone":"Asia/Shanghai"},"actions":["check_in"]}""")
                    override suspend fun request(path: String, query: Map<String,String>, body: org.json.JSONObject?): org.json.JSONObject {
                        if (body != null) {
                            calls++
                            assertEquals(0, body.getJSONObject("payload").length())
                            if (code != null) throw ProfileHttpException(400, "private backend error", code)
                            claimed = true
                            return org.json.JSONObject().put("context", context()).put("result", org.json.JSONObject("""{"creditsGranted":100,"claimedAt":"2026-11-03T00:00:00Z","expiresAt":"2026-12-03T00:00:00Z"}"""))
                        }
                        if (path.endsWith("slot")) return org.json.JSONObject("""{"slotState":"available","activity":{"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1","activityCode":"daily-gift","configRevision":2}}""")
                        return context()
                    }
                }
                kotlinx.coroutines.runBlocking {
                    val state = DailyCheckInState(api)
                    state.refresh()
                    val outcome = state.claim("home")
                    assertEquals(when (code) { null, 51104 -> CheckInOutcome.BALANCE_CHANGED; 51102 -> CheckInOutcome.LOGIN; else -> CheckInOutcome.NONE }, outcome)
                    assertFalse(state.claiming)
                }
                assertEquals(1, calls)
                if (enabled) {
                    await { capture.events().count { it["action"] == RLogAction.CHECK_IN.wireName } == before + 2 }
                    val events = capture.events().filter { it["action"] == RLogAction.CHECK_IN.wireName }.takeLast(2)
                    assertEquals(listOf("start", "end"), events.map { it["stage"] })
                    assertEquals(expected, events.last()["outcome"])
                    assertEquals(events.first()["operation_id"], events.last()["operation_id"])
                    assertEquals("home", events.last()["entry"])
                    assertFalse(events.toString().contains("private backend error"))
                    assertFalse(events.toString().contains("rewardCredits"))
                } else assertEquals(before, capture.events().count { it["action"] == RLogAction.CHECK_IN.wireName })
            }
        }
    }

    @Test fun cloudAttachmentDecisionsUseAndroidWireFieldsAndPreserveUploadBehavior() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        CloudWorkspaceDeviceTest().standardModeSelectionAndCapabilityChangesAreIsolatedFromHistory()
        AppAnalytics.record(RLogAction.NAVIGATION, "page" to "validation_barrier")
        await { capture.events().any { it["page"] == "validation_barrier" } }
        val checks = capture.events().filter { it["operation"] == "validate" }
        assertTrue(checks.any { it["outcome"] == "accepted" && it["page"] == "cloud_followup" })
        assertEquals(setOf("file_type", "file_size", "total_size"),
            checks.filter { it["outcome"] == "blocked" }.map { it["reason_code"] }.toSet())
        assertTrue(checks.all { it["os_platform"] == "android" && it["action"] == "lobsterai_android_file_action" })
        assertFalse(checks.toString().contains("note.txt"))
    }

    @Test fun realStorageAndDrawerControlsEmitOneUserAttemptWithoutChangingActions() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        StorageAppearanceTest().cleanupConfirmationAndLargeTextKeepWorking()
        await { capture.events().any { it["action"] == RLogAction.STORAGE.wireName && it["stage"] == "end" } }
        val cleanups = capture.events().filter { it["action"] == RLogAction.STORAGE.wireName }
        cleanups.groupBy { it["operation_id"] }.values.forEach {
            assertEquals(listOf("start", "end"), it.map { event -> event["stage"] })
            assertEquals("success", it.last()["outcome"])
            assertFalse(it.toString().contains("storage-ui"))
        }
        DrawerAgentGroupsTest().twoAgentsHaveIndependentCollapsePagingAndCorrectCreateTarget()
        await { capture.events().any { it["action"] == RLogAction.DRAWER.wireName } }
        val drawer = capture.events().filter { it["action"] == RLogAction.DRAWER.wireName }
        assertTrue(drawer.any { it["operation"] == "toggle_group" && it["outcome"] == "collapsed" })
        assertTrue(drawer.none { it.containsKey("agent_id") || it.containsKey("operation_id") })
    }

    @Test fun stalledTelemetryDoesNotBlockMainThreadActionsAndOldPageAttemptsStayInvalid() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        await { capture.events().isNotEmpty() }
        val pending = AppAnalytics.begin(RLogAction.AGENT_SETTINGS, "operation" to "save", "section" to "model")
        pending.record("end", "unconfirmed", "reason_code" to "timeout")
        pending.record("end", "applied")
        await { capture.events().any { it["action"] == RLogAction.AGENT_SETTINGS.wireName && it["stage"] == "end" } }
        assertEquals(1, capture.events().count { it["action"] == RLogAction.AGENT_SETTINGS.wireName && it["stage"] == "end" })
        val obsolete = AppAnalytics.begin(RLogAction.CONVERSATION, "operation" to "generate_share_image")
        usage(false); usage(true)
        obsolete.success()
        capture.gate = java.util.concurrent.CountDownLatch(1)
        var actions = 0
        var elapsed = 0L
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val start = System.nanoTime()
            repeat(1000) {
                val operation = AppAnalytics.begin(RLogAction.SEARCH, "operation" to "query")
                actions++
                operation.success("result_count" to 1)
            }
            elapsed = System.nanoTime() - start
        }
        capture.gate?.countDown()
        assertEquals(1000, actions)
        assertTrue("Telemetry blocked main thread: ${elapsed / 1_000_000} ms", elapsed < 2_000_000_000L)
        android.util.Log.i("RLogParityTest", "1000 begin/end with stalled transport: ${elapsed / 1_000_000.0} ms; business callbacks=$actions")
        assertFalse(capture.events().any { it["action"] == RLogAction.CONVERSATION.wireName && it["stage"] == "end" })
    }

    @Test fun searchOnlyReportsDebouncedUserInputAndNeverItsText() = fixture { runtime, capture, _ ->
        runtime.onActivityStarted(activity()); runtime.selectUser(null)
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val owner = UUID.randomUUID().toString()
        val cacheScope = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
        val key = "${AppConfiguration.apiBaseUrl.host}|$owner"
        prefs.edit().putString(key, cacheScope).commit()
        val cache = RemoteSessionCache(context)
        val state = TaskSearchState().apply { query = androidx.compose.ui.text.input.TextFieldValue("restored-secret") }
        val client = RemoteDevicesClient(context)
        val activity = foregroundUiTestActivity()
        fun editable(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isEditable) return node
            repeat(node.childCount) { editable(node.getChild(it))?.let { found -> return found } }
            return null
        }
        fun type(value: String) {
            inst.waitForIdleSync()
            val field = checkNotNull(editable(inst.uiAutomation.rootInActiveWindow))
            val args = android.os.Bundle().apply { putCharSequence(android.view.accessibility.AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
            assertTrue(field.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_SET_TEXT, args))
        }
        fun queries() = capture.events().filter { it["action"] == RLogAction.SEARCH.wireName }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme { TaskSearchScreen(owner, AppLanguage.SIMPLIFIED_CHINESE, client, state, {}, {}) } } }
            await { !state.loading }
            assertTrue("Restored/automatic search is not user input", queries().isEmpty())
            type("private-search-text")
            await { queries().count { it["stage"] == "end" } == 1 }
            assertEquals(listOf("start", "end"), queries().map { it["stage"] })
            assertEquals("0", queries().last()["result_count"])
            assertFalse(queries().toString().contains("private-search-text"))
            type("")
            SystemClock.sleep(350)
            assertEquals("Clearing the query is not a search attempt", 2, queries().size)
            usage(false)
            type("disabled-private-search")
            SystemClock.sleep(350)
            assertFalse(state.loading)
            assertEquals(2, queries().size)
        } finally {
            inst.runOnMainSync { activity.finish() }
            prefs.edit().remove(key).commit(); cache.deleteScope(cacheScope); cache.close()
        }
    }

    @Test fun searchBackRestoresConversationWithoutCountingAnotherUserOpen() = fixture { runtime, capture, _ ->
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        runtime.onActivityStarted(activity); runtime.selectUser(null)
        fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST") fun state(name: String) = field("${name}\$delegate").get(activity) as androidx.compose.runtime.MutableState<Any?>
        val screenType = state("screen").value!!.javaClass
        fun route(name: String) = screenType.enumConstants!!.first { (it as Enum<*>).name == name }
        val session = RemoteSessionSummary("pending:analytics-back-fixture", "fixture-device", "Private device", "Private title", "", "2026-11-17T00:00:00Z", null)
        try {
            inst.runOnMainSync {
                // Keep this test local: no UI subscriptions or real desktop reads are needed.
                activity.setContent { }
                state("remoteClient").value = null
                state("selectedSession").value = session
                state("screen").value = route("TASK_SEARCH")
                field("searchReturnScreen").set(activity, route("SESSION_DETAIL"))
                field("searchReturnSession").set(activity, session)
                field("searchReturnDetailOrigin").set(activity, route("HOME"))
                MainActivity::class.java.getDeclaredMethod("back").apply { isAccessible = true }.invoke(activity)
                assertEquals("SESSION_DETAIL", (state("screen").value as Enum<*>).name)
            }
            AppAnalytics.record(RLogAction.PRICING, "operation" to "retry")
            await { capture.events().any { it["action"] == RLogAction.PRICING.wireName } }
            assertFalse(capture.events().any { it["action"] == RLogAction.NAVIGATION.wireName && it["page"] == "conversation" })
            inst.runOnMainSync {
                state("screen").value = route("TASK_SEARCH")
                MainActivity::class.java.getDeclaredMethod("openRemoteSession", RemoteSessionSummary::class.java, screenType, Boolean::class.javaPrimitiveType)
                    .apply { isAccessible = true }.invoke(activity, session, route("TASK_SEARCH"), true)
                assertEquals("SESSION_DETAIL", (state("screen").value as Enum<*>).name)
            }
            await { capture.events().any { it["action"] == RLogAction.NAVIGATION.wireName && it["page"] == "conversation" } }
            val events = capture.events().filter { it["action"] == RLogAction.NAVIGATION.wireName && it["page"] == "conversation" }
            assertEquals(1, events.size); assertEquals("search", events.single()["entry"])
            assertFalse(events.toString().contains("Private title"))
        } finally { inst.runOnMainSync { activity.finish() } }
    }

}
