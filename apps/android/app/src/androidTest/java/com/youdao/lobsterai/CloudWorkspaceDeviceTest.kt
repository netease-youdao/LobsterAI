package com.youdao.lobsterai

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** Exercises the actual Android transport, adapter and write journal against fixed wire responses. */
class CloudWorkspaceDeviceTest {
    @Test fun imageCommandRetriesRespectVersionAndVerifyReceipts() = runBlocking {
        val operation = cloudObject("operationId" to "image", "version" to "1", "state" to "awaiting_confirmation",
            "deliveryStatus" to "none", "quote" to cloudObject("expiresAt" to java.time.Instant.now().plusSeconds(120).toString()))
        val writes = mutableListOf<JSONObject>()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            var status = 200
            var code = 0
            val data = when (req.url.pathSegments.last()) {
                "capabilities" -> cloudObject()
                "media-operations" -> cloudObject("items" to JSONArray().put(operation))
                "decisions", "deliveries" -> {
                    val buffer = okio.Buffer()
                    req.body!!.writeTo(buffer)
                    val body = JSONObject(buffer.readUtf8())
                    writes.add(body)
                    when (writes.size) {
                        1 -> throw java.io.IOException("response lost")
                        2 -> {
                            operation.put("version", "2")
                            status = 409
                            code = 48014
                            cloudObject()
                        }
                        3 -> cloudObject("commandId" to "mismatch", "operationId" to "image")
                        4 -> {
                            operation.put("state", "succeeded").put("deliveryStatus", "failed").put("canClaim", true).put("version", "3")
                            cloudObject("commandId" to body.getString("commandId"), "operationId" to "image")
                        }
                        else -> {
                            assertEquals("deliveries", req.url.pathSegments.last())
                            assertFalse(body.has("decision"))
                            operation.put("canClaim", false).put("deliveryStatus", "ready")
                            cloudObject("commandId" to body.getString("commandId"), "operationId" to "image")
                        }
                    }
                }
                else -> error("unexpected resource")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
                .body(cloudObject("code" to code, "data" to data).toString().toResponseBody()).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, http)
        api.json("capabilities"); api.environment = "fixture"
        val panel = CloudImageRun(api, "r", {}, { it.toString() })
        panel.refresh()
        val original = panel.items.single()
        panel.submit(original, "approve")
        assertNotNull(panel.error)
        panel.submit(original, "approve")
        assertEquals(writes[0].toString(), writes[1].toString())
        panel.submit(original, "approve")
        assertEquals(2, writes.size)
        panel.submit(panel.items.single(), "approve")
        assertNotNull(panel.error)
        assertNotEquals(writes[2].getString("commandId"), writes[1].getString("commandId"))
        panel.submit(panel.items.single(), "approve")
        assertNull(panel.error)
        assertTrue(panel.items.single().permits("claim"))
        panel.submit(panel.items.single(), "claim")
        assertEquals(5, writes.size)
        assertFalse(panel.items.single().visible)
    }

    @Test fun completedTasksSurviveStaleListAndNextRunCanStart() = runBlocking {
        val prefs = InstrumentationRegistry.getInstrumentation().targetContext
            .getSharedPreferences("drawer-regression-" + cloudUuid(), Context.MODE_PRIVATE)
        var newRun = false
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath.substringAfter("/api/cloud/v1/")
            val data = when (path) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray(listOf(1)),
                    "features" to cloudObject("activityTaskList" to true), "admission" to cloudObject("available" to true))
                "task-activity" -> cloudObject("items" to JSONArray(listOf("a", "b").map { id ->
                    val next = newRun && id == "a"
                    cloudObject("id" to id, "version" to (if (next) "2" else "1"), "preview" to id,
                        "run" to cloudObject("runId" to (if (next) "new" else id), "status" to "running"))
                }))
                "tasks/a/snapshot", "tasks/b/snapshot" -> {
                    val id = path.split('/')[1]
                    cloudObject("snapshotSeq" to "9", "task" to cloudObject("id" to id, "version" to "1"),
                        "run" to cloudObject("id" to id, "status" to "succeeded"))
                }
                else -> error("Unexpected path: " + path)
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, client)
        val ws = CloudWorkspace(api, prefs, "owner")
        fun statuses() = ws.tasks.map { it.getJSONObject("run").getString("status") }
        try {
            ws.discover(false)
            ws.list()
            assertEquals(listOf("running", "running"), statuses())
            for (id in listOf("a", "b")) {
                ws.open(id)
                ws.refresh(id)
            }
            ws.close()
            ws.list()
            assertEquals(listOf("succeeded", "succeeded"), statuses())
            assertEquals(listOf("a", "b"), ws.tasks.map { it.field("preview") })
            newRun = true
            ws.list()
            ws.open("a")
            ws.refresh("a") // Delayed detail from the previous run.
            assertEquals(listOf("running", "succeeded"), statuses())
            assertEquals("new", ws.tasks.first().getJSONObject("run").getString("runId"))
        } finally { ws.close(); prefs.edit().clear().commit() }
    }

    @Test fun visibleActivityListRefreshesOnScopedHintsAndStopsOnExit() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = context.getSharedPreferences("cloud-list-" + cloudUuid(), Context.MODE_PRIVATE)
        val reads = java.util.concurrent.atomic.AtomicInteger()
        val headline = java.util.concurrent.atomic.AtomicReference("first")
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val data = when (req.url.encodedPath.substringAfter("/api/cloud/v1/")) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray(listOf(1)),
                    "features" to cloudObject("activityTaskList" to true, "activityNotifications" to true),
                    "admission" to cloudObject("available" to true))
                "connection-tickets" -> cloudObject("protocolVersion" to 1, "expiresAt" to "2099-01-01T00:00:00Z",
                    "wsUrl" to req.url.newBuilder().encodedPath("/api/cloud/v1/ws").query("ticket=fixture&protocolVersion=1")
                        .build().toString().replaceFirst("https:", "wss:"))
                "task-activity" -> {
                    reads.incrementAndGet()
                    cloudObject("items" to JSONArray().put(cloudObject("id" to "t", "title" to "Title",
                        "preview" to "fallback", "latestMessagePreview" to headline.get())))
                }
                else -> error("Unexpected route")
            }
            Response.Builder().request(req).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
        }.build()
        lateinit var invalidate: () -> Unit
        var closed = false
        val sockets = object : WebSocket.Factory {
            override fun newWebSocket(request: Request, listener: WebSocketListener): WebSocket {
                val socket = object : WebSocket {
                    override fun request() = request
                    override fun queueSize() = 0L
                    override fun send(text: String): Boolean {
                        val frame = JSONObject(text)
                        assertEquals("task-activity.subscribe", frame.getString("type"))
                        listener.onMessage(this, cloudObject("type" to "task-activity.subscribed", "requestId" to frame.getString("requestId")).toString())
                        return true
                    }
                    override fun send(bytes: okio.ByteString) = false
                    override fun cancel() { closed = true }
                    override fun close(code: Int, reason: String?) = true
                }
                invalidate = { listener.onMessage(socket, cloudObject("type" to "task-activity.invalidated").toString()) }
                listener.onMessage(socket, cloudObject("type" to "hello", "protocolVersion" to 1).toString())
                return socket
            }
        }
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, http, sockets)
        val ws = CloudWorkspace(api, prefs, "owner")
        try {
            ws.discover(false)
            val watcher = launch { ws.watchActivity() }
            try {
                withTimeout(5000) { while (reads.get() < 2 || ws.listBusy) delay(10) }
                headline.set("   ")
                repeat(12) { invalidate() }
                withTimeout(5000) { while (ws.tasks.single().cloudSummary().preview != "fallback") delay(10) }
                assertEquals(3, reads.get())
            } finally { watcher.cancelAndJoin() }
            assertTrue(closed)
        } finally { ws.close(); prefs.edit().clear().commit() }
    }

    @Test fun standardModeSelectionAndCapabilityChangesAreIsolatedFromHistory() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = context.getSharedPreferences("cloud-discovery-" + cloudUuid(), Context.MODE_PRIVATE)
        val features = JSONObject()
        val models = JSONArray().put(cloudObject("modelRef" to "first", "version" to "1", "displayName" to "First"))
            .put(cloudObject("modelRef" to "second", "version" to "1", "displayName" to "Second"))
        val standard = cloudObject("executionMode" to "standard", "models" to models)
        val fileMode = cloudObject("executionMode" to "file_processing", "models" to JSONArray().put(cloudObject("modelRef" to "file", "version" to "1", "displayName" to "File model")))
        val policy = cloudObject("maxInputFiles" to 2, "maxFileBytes" to "8", "maxInputBytes" to "6",
            "fileTypes" to JSONArray().put(cloudObject("inputAllowed" to true, "extensions" to JSONArray(listOf("txt")), "maxFileBytes" to "4")))
        fileMode.put("inputPolicy", policy)
        var target: JSONObject? = null
        var uploads = 0
        var wire: JSONObject? = null
        var defaultMode = "standard"
        var directoryReads = 0
        var directoryStatus = 200
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            var status = 200
            assertNull(request.header("X-Cloud-Error-Contract"))
            val result = when (val route = request.url.encodedPath.substringAfter("/api/cloud/v1/")) {
                "capabilities" -> cloudObject("environmentId" to "env", "protocolVersions" to JSONArray().put(1),
                    "limits" to cloudObject("maxFileBytes" to "209715200"), "features" to features, "admission" to cloudObject("available" to true))
                "main-agent" -> {
                    directoryReads++
                    status = directoryStatus
                    cloudObject("catalogVersion" to "1", "defaultExecutionMode" to defaultMode, "executionModes" to JSONArray().put(fileMode).put(standard))
                }
                "assets/uploads" -> {
                    uploads++
                    val buffer = okio.Buffer()
                    request.body!!.writeTo(buffer)
                    val input = JSONObject(buffer.readUtf8())
                    target = input.optJSONObject("target")
                    cloudObject("uploadId" to "u1", "uploadStatus" to "ready", "asset" to
                        cloudObject("assetId" to "a1", "version" to "1", "sha256" to input.getString("sha256")))
                }
                "tasks/file-task/snapshot" -> cloudObject("snapshotSeq" to "1", "task" to
                    cloudObject("id" to "file-task", "version" to "1", "canContinue" to true), "run" to cloudObject("status" to "succeeded"))
                "tasks/file-task" -> cloudObject("version" to "1", "inputPolicy" to policy)
                "tasks", "tasks/file-task/runs" -> {
                    val buffer = okio.Buffer()
                    request.body!!.writeTo(buffer)
                    wire = JSONObject(buffer.readUtf8())
                    cloudObject("requestId" to wire!!.getString("requestId"), "task" to cloudObject("id" to "file-task"),
                        "run" to cloudObject("id" to "r-file"), "inputMessageId" to "m")
                }
                else -> error("Unexpected route: " + route)
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status).message("test")
                .body(cloudObject("code" to 0, "data" to result).toString().toResponseBody("application/json".toMediaType())).build()
        }.build()
        val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" }, client)
        val ws = CloudWorkspace(api, prefs, "owner")
        try {
            ws.discover(false)
            assertEquals(0, directoryReads)
            assertFalse(ws.canCreate)
            features.put("mainAgent", true)
            ws.discover(false)
            assertTrue(ws.canChooseCreationModel)
            assertFalse(ws.canCreate)
            assertEquals(listOf("first", "second"), ws.creationOptions!!.cloudRows("models").map { it.field("modelRef") })
            ws.model = ws.creationOptions!!.cloudRows("models").last()
            ws.discover(false)
            assertTrue(ws.canCreate)
            assertEquals("second", ws.model?.field("modelRef"))
            for (status in listOf(408, 429, 503)) {
                directoryStatus = status
                ws.discover(false)
                assertFalse(ws.canCreate)
                assertEquals("second", ws.model?.field("modelRef"))
                directoryStatus = 200
                ws.discover(false)
                assertTrue(ws.canCreate)
                assertEquals("second", ws.model?.field("modelRef"))
            }
            models.getJSONObject(1).put("version", "2")
            ws.discover(false)
            assertNull(ws.model)
            assertTrue(ws.canChooseCreationModel)
            ws.selectCreationMode(ws.modes.first { it.field("executionMode") == "file_processing" })
            assertEquals("file", ws.model?.field("modelRef"))
            val original = "  Read https://example.com  "
            ws.send(original, 0, null) { error("unexpected upload") }
            assertEquals("file_processing", wire?.field("executionMode"))
            assertEquals(original, wire?.getJSONObject("input")?.getString("text"))
            assertFalse(wire!!.getJSONObject("input").has("sourceGrants"))
            val textBoundary = "中".repeat(174762) + "ab"
            assertEquals(512 * 1024, textBoundary.toByteArray().size)
            ws.send(textBoundary, 0, null) { error("unexpected attachment") }
            assertEquals(textBoundary, wire?.getJSONObject("input")?.getString("text"))
            val acceptedId = wire?.field("requestId")
            assertTrue(runCatching { ws.send(textBoundary + "a", 0, null) { error("unexpected attachment") } }.isFailure)
            assertEquals(acceptedId, wire?.field("requestId"))
            val readsBeforeRevocation = directoryReads
            features.put("mainAgent", false)
            ws.discover(false)
            assertNull(ws.creationOptions)
            assertEquals(readsBeforeRevocation, directoryReads)
            assertTrue(ws.cloud)
            defaultMode = "file_processing"
            features.put("mainAgent", true)
            ws.discover(false)
            assertEquals(defaultMode, ws.creationMode)
            features.put("fileUpload", true)
            ws.discover(false)
            fun file(name: String, size: Int) = CloudUploadFile(RemoteUploadInput(name, "text/plain", ByteArray(size), false))
            ws.send("legacy", 1, null) { file("note.txt", 4) }
            assertNull(target)
            features.put("uploadTargetPolicy", true)
            ws.discover(false)
            assertTrue(runCatching { ws.send("bad type", 2, null) { file(if (it == 0) "ok.txt" else "bad.html", 1) } }.isFailure)
            assertTrue(runCatching { ws.send("large", 1, null) { file("big.txt", 5) } }.isFailure)
            assertTrue(runCatching { ws.send("large batch", 2, null) { file("note.txt", 4) } }.isFailure)
            assertEquals(1, uploads)
            ws.send("new", 1, null) { file("note.TXT", 4) }
            assertEquals("file_processing", target!!.getString("executionMode"))
            assertEquals("1", target!!.getString("catalogVersion"))
            ws.open("file-task")
            ws.refresh("file-task")
            assertEquals(2, ws.fileLimit(true))
            ws.send("follow", 1, "file-task") { file("note.txt", 4) }
            assertEquals(setOf("taskId"), target!!.keys().asSequence().toSet())
            assertEquals("file-task", target!!.getString("taskId"))
        } finally { ws.close(); prefs.edit().clear().commit() }
    }

    @Test fun defaultDiscoveryCreateReplayHistoryAndFollowupStayInCloudScope() = runBlocking {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = context.getSharedPreferences("cloud-regression-" + cloudUuid(), Context.MODE_PRIVATE)
        val calls = mutableListOf<String>()
        val writes = mutableListOf<JSONObject>()
        val installationHeaders = mutableListOf<String?>()
        val installation = cloudUuid()
        fun actor() = TaskAttribution(AppConfiguration.capture(), "test-owner", { true }, { installation })
        val task = cloudObject("id" to "t1", "version" to "3", "title" to "Cloud test","canContinue" to true,"recoveryState" to "ready")
        val run = cloudObject("id" to "r1","taskId" to "t1","status" to "succeeded","version" to "1")
        val model = cloudObject("modelRef" to "yd-fast","version" to "v1","displayName" to "快速","presetId" to "balanced")
        val alternative = cloudObject("modelRef" to "yd-ultra", "version" to "v2", "displayName" to "旗舰", "presetId" to "ultimate")
        run.put("selection", cloudObject("model" to model))
        val empty = cloudObject("items" to JSONArray(), "snapshotId" to "s","snapshotSeq" to "5")
        val alpha = CloudSkill("alpha", "2")
        val beta = CloudSkill("beta", "1")
        val choices = JSONArray().put(JSONObject.NULL).put("invalid-option").put(cloudObject("id" to beta.id, "version" to beta.version))
            .put(cloudObject("id" to alpha.id, "version" to alpha.version))
        var nextChoices = choices
        var imagesOffered = true
        var detailVersion = "3"
        var deniedOwner = false
        var temporary = false
        var rejected = false
        var lost = true
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val route = request.url.encodedPath.removePrefix("/api/cloud/v1/")
            calls.add(route)
            if (request.method == "POST" && route in setOf("tasks", "tasks/t1/runs")) {
                installationHeaders += request.header(AndroidAttribution.INSTALLATION_HEADER)
            } else assertNull(request.header(AndroidAttribution.INSTALLATION_HEADER))
            val expectedCapabilities = if (request.method == "POST" && (route == "tasks/t1/runs" || route == "tasks" && writes.size >= 2)) "cloud-model-presets-v1"
                else "cloud-model-presets-v1,cloud-image-generation-v1"
            assertEquals(expectedCapabilities, request.header("X-LobsterAI-Client-Capabilities"))
            assertEquals("Bearer mock.eyJzdWIiOiJmaXh0dXJlIn0.mock",request.header("Authorization"))
            assertEquals(if (route == "capabilities") null else "env", request.header("X-Cloud-Environment-Id"))
            val data = when (route) {
                "capabilities" -> cloudObject("protocolVersions" to JSONArray().put(1),"environmentId" to "env",
                    "errorContractVersions" to JSONArray(listOf(1, 2)),
                    "features" to cloudObject("imageGeneration" to true, "mainAgent" to true, "activityTaskList" to true, "turnSelection" to true), "admission" to cloudObject("available" to false,"reason" to "STORAGE_NOT_READY"))
                "main-agent" -> cloudObject("catalogVersion" to "1","executionModes" to JSONArray().put(cloudObject("executionMode" to "standard",
                    "imageGeneration" to cloudObject("available" to imagesOffered), "selectableSkills" to choices,"defaultModelRef" to "yd-fast", "models" to JSONArray().put(model))))
                "task-activity" -> cloudObject("items" to JSONArray().put(JSONObject(task.toString()).put("preview","Preview from list")),"nextCursor" to if (request.url.queryParameter("cursor") == null) "next" else null)
                "tasks/t1" -> cloudObject("version" to detailVersion, "nextRunOptions" to cloudObject("selectableSkills" to nextChoices, "models" to JSONArray().put(alternative).put(model)))
                "tasks/t1/snapshot" -> cloudObject("task" to task, "run" to run,"snapshotId" to "s", "snapshotSeq" to empty.getString("snapshotSeq"),
                    "messages" to empty, "artifacts" to empty,"questions" to empty,"tools" to empty)
                "tasks", "tasks/t1/runs" -> {
                    val buffer = okio.Buffer()
                    request.body!!.writeTo(buffer)
                    val body = JSONObject(buffer.readUtf8())
                    writes.add(body)
                    assertEquals("2", request.header("X-Cloud-Error-Contract"))
                    if (deniedOwner || temporary) return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                        .code(503).message("Unavailable").body(cloudObject("code" to 48010, "data" to cloudObject(
                            "retryable" to temporary, "error" to cloudObject("code" to if (temporary) "APPLE_TEMPORARILY_UNAVAILABLE" else "OWNER_UNAVAILABLE",
                                "message" to "Server reason"))).toString().toResponseBody()).build()
                    if (rejected) return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                        .code(503).message("Rejected").body(cloudObject("code" to 48010, "data" to cloudObject(
                            "reason" to "CLOUD_UNAVAILABLE", "retryable" to true, "error" to cloudObject("businessCode" to 40201,
                                "code" to "FREE_QUOTA_EXCEEDED", "message" to "积分不足"))).toString().toResponseBody()).build()
                    if (lost) { lost = false; throw java.net.SocketTimeoutException() }
                    cloudObject("requestId" to body.getString("requestId"), "task" to task,"run" to run,"inputMessageId" to "m1")
                }
                else -> error(route)
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody("application/json".toMediaType())).build()
        }.build()
        fun workspace() = CloudWorkspace(CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXh0dXJlIn0.mock" },
            client, owner = "test-owner"), prefs, "test-owner", ::actor)
        try {
            val ws = workspace()
            ws.discover(false); assertTrue(ws.cloud); assertTrue(ws.canCreate); assertEquals("yd-fast",ws.model?.field("modelRef"))
            assertEquals(listOf(beta, alpha), ws.homeSkillOptions)
            ws.skills = setOf(beta, alpha)
            assertTrue(runCatching { ws.send("hi",0,null) { error("unexpected attachment") } }.isFailure)
            imagesOffered = false // Replay uses the original negotiation even after the catalog changes.
            val restored = workspace(); restored.discover(false)
            restored.skills = setOf(beta, alpha)
            assertEquals("t1",restored.send("hi",0,null) { error("unexpected attachment") })
            assertEquals(writes[0].toString(),writes[1].toString())
            assertEquals("yd-fast", writes[0].getJSONObject("model").getString("modelRef"))
            assertEquals("v1", writes[0].getJSONObject("model").getString("version"))
            assertFalse(writes[0].has("expert"))
            assertFalse(writes[0].has("executionMode"))
            assertEquals(listOf("alpha", "beta"), writes[0].getJSONObject("input").cloudRows("preferredSkills").map { it.getString("id") })
            assertTrue(restored.skills.isEmpty())
            restored.skills = setOf(beta)
            restored.list()
            restored.open("t1"); restored.refresh("t1"); assertTrue(restored.canContinue)
            assertEquals("Preview from list",restored.tasks.single().field("preview"))
            assertEquals("succeeded",restored.tasks.single().optJSONObject("run")?.field("status"))
            val evt = cloudObject("taskId" to "t1","seq" to "6","eventType" to "message.upsert","payload" to cloudObject(
                "role" to "assistant","messageId" to "m2","revision" to "1","text" to "a"))
            assertTrue(restored.applyEvent(evt))
            val delta = cloudObject("taskId" to "t1","seq" to "7","eventType" to "message.delta","payload" to cloudObject(
                "messageId" to "m2","baseRevision" to "1","revision" to "2","text" to "\n"))
            assertTrue(restored.applyEvent(delta)); assertTrue(restored.applyEvent(delta))
            assertEquals("a\n",restored.snapshot!!.getJSONObject("messages").cloudRows("items").single().getString("text"))
            assertFalse(restored.applyEvent(delta.put("seq","10")))
            restored.followSkills = setOf(alpha, beta)
            // An old detail response cannot authorize overrides for a new task version.
            task.put("version", "4")
            empty.put("snapshotSeq", "7")
            restored.refresh("t1")
            assertEquals(setOf(alpha, beta), restored.followSkills)
            var staged = false
            assertTrue(runCatching { restored.send("stale", 1, "t1") { staged = true; error("upload") } }.isFailure)
            assertFalse(staged)
            assertEquals(2, writes.size)
            detailVersion = "4"
            nextChoices = JSONArray().put(cloudObject("id" to alpha.id, "version" to alpha.version))
            restored.refresh("t1")
            assertEquals(setOf(alpha), restored.followSkills)
            restored.followModel = JSONObject(alternative.toString()).put("version", "old")
            restored.refresh("t1", refreshOptions = true)
            assertTrue(restored.followModelNeedsReview)
            assertTrue(runCatching { restored.send("draft", 0, "t1") { error("upload") } }.isFailure)
            assertEquals(2, writes.size)
            restored.followModel = alternative
            restored.send("with skill", 0, "t1") { error("unexpected attachment") }
            assertEquals("v2", writes.last().getJSONObject("model").getString("version"))
            assertEquals(alternative.getString("modelRef"), writes.last().getJSONObject("model").getString("modelRef"))
            assertEquals("alpha", writes.last().getJSONObject("input").cloudRows("preferredSkills").single().getString("id"))
            assertEquals(setOf(beta), restored.skills)
            assertTrue(restored.followSkills.isEmpty())
            restored.send("continue",0,"t1") { error("unexpected attachment") }
            assertFalse(writes.last().has("model"))
            assertFalse(writes.last().getJSONObject("input").has("preferredSkills"))
            assertEquals("4",writes.last().getString("expectedVersion")); assertFalse(writes.last().has("expert"))
            // A receipt for an earlier text must not consume skills selected for the edited draft.
            restored.followSkills = setOf(alpha)
            lost = true
            assertTrue(runCatching { restored.send("original", 0, "t1") { error("unexpected attachment") } }.isFailure)
            assertNull("A pending turn must disable the delete action", restored.deletionVersion)
            val original = writes.last().toString()
            val replay = runCatching { restored.send("edited", 0, "t1") { error("unexpected attachment") } }
            assertEquals("上次发送已确认，请再次发送当前消息", replay.exceptionOrNull()?.message)
            assertEquals(original, writes.last().toString())
            assertEquals("4", restored.deletionVersion)
            assertEquals(setOf(alpha), restored.followSkills)
            restored.send("edited", 0, "t1") { error("unexpected attachment") }
            assertEquals("alpha", writes.last().getJSONObject("input").cloudRows("preferredSkills").single().getString("id"))
            assertTrue(restored.followSkills.isEmpty())
            restored.list(); restored.list(true); assertEquals(1,restored.tasks.size); assertNull(restored.cursor)
            rejected = true
            val failure = runCatching { restored.send("rejected", 0, "t1") { error("upload") } }.exceptionOrNull() as CloudFailure
            assertEquals(true, failure.failure?.personalCredits)
            rejected = false
            restored.send("edited after rejection", 0, "t1") { error("upload") }
            assertNotEquals(writes[writes.lastIndex-1].getString("requestId"), writes.last().getString("requestId"))
            assertFalse(writes.last().getJSONObject("input").has("sourceGrants"))
            deniedOwner = true
            assertEquals("Server reason", runCatching { restored.send("owner", 0, null) { error("upload") } }.exceptionOrNull()?.message)
            assertFalse(prefs.all.keys.any { it.startsWith("turn.") })
            deniedOwner = false
            temporary = true
            assertTrue(runCatching { restored.send("temporary", 0, null) { error("upload") } }.isFailure)
            assertTrue(prefs.all.keys.any { it.startsWith("turn.") })
            val pendingRequest = writes.last().getString("requestId")
            temporary = false
            restored.send("temporary", 0, null, attribution = actor()) { error("upload") }
            assertEquals(pendingRequest, writes.last().getString("requestId"))
            assertNull(installationHeaders.last()) // An unmarked pending write stays unmarked even on a new click.
            lost = true
            assertTrue(runCatching { restored.send("cold retry", 0, null, attribution = actor()) { error("upload") } }.isFailure)
            val originalBody = writes.last().toString()
            assertFalse(writes.last().has(TaskAttribution.JOURNAL_SOURCE))
            val restarted = workspace()
            restarted.discover(false)
            restarted.recover()
            assertEquals(originalBody, writes.last().toString())
            assertEquals(listOf(installation, installation), installationHeaders.takeLast(2))
            assertFalse(prefs.all.keys.any { it.startsWith("turn.") })
            restored.select(false); val desktop = workspace(); desktop.discover(false); assertFalse(desktop.cloud)
            assertFalse(prefs.all.values.any { it.toString().contains("continue") })
        } finally { prefs.edit().clear().commit() }
    }
}
