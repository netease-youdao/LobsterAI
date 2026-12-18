package com.youdao.lobsterai

import android.os.Bundle
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Explicit opt-in. Uses the signed-in TEST account. Writes are limited to tasks created by this test. */
class PhysicalCloudConversationSmokeTest {
    @Test fun liveImageQuoteAndDelivery() = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveImageQuote") == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(AppEnvironment.TEST, AppConfiguration.environment)
        val owner = requireNotNull(AccountStore(context).read()) { "A signed-in test account is required" }
        val activity = foregroundUiTestActivity()
        val inst = InstrumentationRegistry.getInstrumentation()
        val limit = InstrumentationRegistry.getArguments().getString("approveImageMaxCredits")?.toBigDecimal()
        fun report(value: String) = inst.sendStatus(0, Bundle().apply { putString("stream", value + "\n") })
        val generation = LoginGateway.sessionGeneration()
        val api = CloudApi(AppConfiguration.capture(), { generation == LoginGateway.sessionGeneration() }, { force, rejected ->
            LoginGateway.businessAccessToken(context, owner, LoginGateway.currentSession(context), force, rejected)
        })
        val prefs = context.getSharedPreferences("physical-image-" + cloudUuid(), android.content.Context.MODE_PRIVATE)
        val ws = CloudWorkspace(api, prefs, owner.ownerId)
        try {
            ws.discover(false)
            assertTrue("Image generation must be enabled", ws.creationOptions?.optJSONObject("imageGeneration")?.optBoolean("available") == true)
            val id = ws.send("请调用生图工具，生成一幅蓝色纸船的水彩画。", 0, null) { error("No upload") }
            report("Created " + id)
            inst.runOnMainSync {
                val screen = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val home = screen.enumConstants!!.single { (it as Enum<*>).name == "HOME" }
                MainActivity::class.java.getDeclaredMethod("openCloudTask", String::class.java, screen, String::class.java)
                    .apply { isAccessible = true }.invoke(activity, id, home, null)
            }
            ws.open(id)
            ws.refresh(id)
            val run = checkNotNull(ws.run?.field("id"))
            val panel = CloudImageRun(api, run, { ws.refresh(id) }, { it.toString() })
            withTimeout(150_000) {
                while (panel.items.none { it.permits("decline") }) {
                    delay(2000)
                    panel.refresh()
                    check(!panel.readFailed) { panel.error.orEmpty() }
                }
            }
            val item = panel.items.first { it.permits("decline") }
            assertTrue(item.quote?.field("maxCredits")?.toBigDecimalOrNull() != null)
            assertNotNull(item.quote?.field("prompt"))
            ws.refresh(id)
            assertTrue(ws.snapshot?.optJSONObject("tools")?.cloudRows("items").orEmpty().any {
                it.field("runId") == run && (it.field("mediaOperationId") != null || it.field("name") == "cloud_generate_image")
            })
            val amount = item.quote!!.getString("maxCredits").toBigDecimal()
            val action = if (limit == null) "decline" else {
                require(amount.signum() >= 0 && amount <= limit) { "Quote exceeds the authorized limit" }
                "approve"
            }
            report("Retrieved " + amount + " credits, model " + ws.run.cloudReplyModel(null))
            delay(3000) // Allow the independently observing conversation screen to render the quote.
            panel.submit(item, action)
            assertNull(panel.error)
            report("Submitted " + action + " for version " + item.version)
            withTimeout(480_000) {
                while (true) {
                    val current = panel.items.single { it.id == item.id }
                    if (action == "decline" && current.state == "declined") break
                    if (action == "approve" && current.state == "succeeded" && current.delivery == "ready") {
                        assertFalse(current.visible)
                        ws.refresh(id)
                        val published = current.data.cloudRows("artifacts").first()
                        val artifact = ws.snapshot!!.getJSONObject("artifacts").cloudRows("items").single {
                            it.field("artifactId") == published.field("artifactId") && it.field("version") == published.field("version")
                        }
                        assertEquals(run, artifact.field("runId"))
                        val path = "tasks/" + cloudId(id) + "/artifacts/" + cloudId(artifact.getString("artifactId")) +
                            "/versions/" + cloudId(artifact.getString("version")) + "/content"
                        val image = java.io.File.createTempFile("image-smoke-", ".png", context.cacheDir)
                        try {
                            api.download(path, artifact.getLong("sizeBytes"), artifact.getString("sha256"), image)
                            val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                            android.graphics.BitmapFactory.decodeFile(image.path, bounds)
                            assertEquals("image/png", bounds.outMimeType)
                            assertTrue(bounds.outWidth > 0 && bounds.outHeight > 0)
                            report("Delivered to original run, fixed-version content verified: " + bounds.outWidth + " x " + bounds.outHeight)
                        } finally { image.delete() }
                        break
                    }
                    check(current.state !in setOf("expired", "failed", "cancelled", "timeout")) { current.state }
                    delay(3000)
                    panel.refresh()
                }
            }
        } finally { ws.close(); prefs.edit().clear().commit() }
    }

    @Test fun finishedCloudTasksRemainStoppedAfterListRefresh() = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveCloud") == "true")
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals(AppEnvironment.TEST, AppConfiguration.environment)
        val owner = requireNotNull(AccountStore(context).read())
        val generation = LoginGateway.sessionGeneration()
        val api = CloudApi(AppConfiguration.capture(), { generation == LoginGateway.sessionGeneration() }, { force, rejected ->
            LoginGateway.businessAccessToken(context, owner, LoginGateway.currentSession(context), force, rejected)
        })
        val ws = CloudWorkspace(api, context.getSharedPreferences("physical-cloud-smoke", android.content.Context.MODE_PRIVATE), owner.ownerId)
        try {
            ws.discover(false)
            ws.list()
            val completed = mutableMapOf<String, Pair<String, String>>()
            for (row in ws.tasks.take(10)) {
                val id = row.getString("id")
                ws.open(id)
                ws.refresh(id)
                val run = ws.run ?: continue
                if (!run.cloudActive()) completed[id] = run.getString("id") to run.getString("status")
                if (completed.size == 2) break
            }
            assertEquals("Requires two completed test tasks", 2, completed.size)
            ws.close()
            ws.list()
            val listed = ws.tasks.associateBy { it.getString("id") }
            for ((id, expected) in completed) {
                val run = listed.getValue(id).getJSONObject("run")
                assertEquals(expected, run.getString("runId") to run.getString("status"))
            }
        } finally { ws.close() }
    }

    @Test fun standardMainAgentRepliesThenReadsFollowupFileAndHistory() = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveCloud") == "true")
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        fun report(value: String) { inst.sendStatus(0,Bundle().apply { putString("stream",value + "\n") }) }
        assertEquals("Requires the test environment", AppEnvironment.TEST,AppConfiguration.environment)
        val owner = requireNotNull(AccountStore(context).read()) { "Test environment has no signed-in account" }
        val activity = foregroundUiTestActivity()
        val generation = LoginGateway.sessionGeneration()
        val api = CloudApi(AppConfiguration.capture(), { generation == LoginGateway.sessionGeneration() }, { force, rejected ->
            LoginGateway.businessAccessToken(context,owner,LoginGateway.currentSession(context),force,rejected)
        })
        // A test-only journal prevents interaction with a pending write from the app.
        val prefs = context.getSharedPreferences("physical-cloud-smoke",android.content.Context.MODE_PRIVATE)
        val ws = CloudWorkspace(api,prefs,owner.ownerId)
        try {
            ws.discover(false)
            assertTrue("Test account must have a default executable model",ws.canCreate)
            report("Main Agent standard mode available, models=" + ws.creationOptions?.cloudRows("models")?.size)
            val marker = "Main Agent Android " + cloudUuid().take(8) + ": please reply only with ANDROID_CLOUD_OK"
            val taskId = ws.send(marker,0,null) { error("No upload") }
            report("Created task " + taskId)
            var last = ""
            suspend fun awaitReply(previousRun: String?) {
                withTimeout(240_000) {
                    while (true) {
                        withContext(Dispatchers.Main) { ws.open(taskId); ws.refresh(taskId) }
                        val status = listOf("status","phase","reason").joinToString(" / ") { ws.run?.field(it) ?: "-" }
                        if (last != status) {
                            last = status
                            report("Run " + ws.run?.field("id") + ", attempt=" + ws.run?.field("attemptId") + ", snapshot " + status + ", canContinue=" + ws.canContinue + ", assistants=" +
                                ws.snapshot?.getJSONObject("messages")?.cloudRows("items")?.count { it.field("role") == "assistant" })
                        }
                        if (ws.run?.field("id") != previousRun && ws.run?.field("status") in setOf("failed","cancelled")) {
                            error("Cloud run ended: " + ws.run?.field("status") + " / " + ws.run?.field("reason"))
                        }
                        if (ws.run?.field("id") != previousRun && ws.run?.field("status") == "succeeded" &&
                            ws.snapshot?.getJSONObject("messages")?.cloudRows("items")?.any { it.field("role") == "assistant" &&
                                it.field("runId") == ws.run?.field("id") && (it.cloudMessage().body.isNotBlank() || it.has("contentRef")) } == true) break
                        delay(2000)
                    }
                }
            }
            awaitReply(null); report("First assistant reply received")
            val first = ws.run!!.getString("id")
            assertTrue(ws.canContinue && ws.uploadAllowed)
            withContext(Dispatchers.Main) {
                ws.send("请读出附件中的数字",1,taskId) { CloudUploadFile(RemoteUploadInput("android-smoke.txt","text/plain","2468".toByteArray(),false)) }
            }
            awaitReply(first)
            withContext(Dispatchers.Main) {
                ws.close(); ws.list()
                val listedRun = ws.tasks.single { it.field("id") == taskId }.getJSONObject("run")
                assertEquals("succeeded", listedRun.field("status"))
                ws.open(taskId); ws.refresh(taskId)
                assertEquals(ws.run?.field("id"), listedRun.field("runId"))
                val attachment = ws.snapshot!!.getJSONObject("messages").cloudRows("items").first { it.cloudRows("assets").isNotEmpty() }
                ws.originals(taskId,attachment.getString("messageId"))
                assertEquals("android-smoke.txt",ws.originalFiles[attachment.getString("messageId")]?.single()?.field("fileName"))
            }
            report("Follow-up reply, attachment metadata, task list and reopened history verified")
        } finally { ws.close(); inst.runOnMainSync { activity.finish() } }
    }
}
