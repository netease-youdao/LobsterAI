package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.URL
import java.time.Instant

class CloudProjectionTest {
    @Test fun cloudArchiveUsesOriginalNameAndDownloadOnlyAlwaysOverridesReaders() {
        val file = cloudObject("artifactId" to "site", "version" to "1", "fileName" to "static-website.zip.download.txt",
            "originalFileName" to "static-website.zip", "previewMode" to "downloadOnly", "mimeType" to "text/plain")
        val artifact = file.cloudArtifact("task")
        val version = requireNotNull(artifact.latest)
        assertEquals("static-website.zip", artifact.name)
        assertEquals(artifact.name, version.fileName)
        assertEquals("application/zip", version.mimeType)
        val names = file.cloudLinkNames()
        assertEquals(ConversationLink.File(0), conversationLink("sandbox:/static-website.zip", names))
        assertEquals(ConversationLink.File(1), conversationLink("sandbox:/static-website.zip.download.txt", names))
        assertEquals("压缩包", deliverableKind(artifact.name, version.mimeType))
        assertEquals(RemoteFilePreviewKind.EXTERNAL, RemoteFilePreviewKind.resolve(artifact.name, version.mimeType, version.previewKind))

        file.put("originalFileName", "report.html")
        assertEquals("report.html", file.cloudFileName())
        assertEquals(RemoteFilePreviewKind.EXTERNAL, RemoteFilePreviewKind.resolve("report.html", "text/html", file.cloudPreviewKind()))
        file.put("originalFileName", "photo.png")
        assertFalse(file.isCloudInlineImage())
        file.remove("originalFileName")
        file.remove("previewMode")
        assertEquals("static-website.zip", file.cloudFileName())
        file.put("previewMode", "text")
        assertEquals("static-website.zip.download.txt", file.cloudFileName())
        assertEquals(1, file.cloudLinkNames().size)
        file.put("fileName", "notes.txt").put("originalFileName", "../unsafe.zip")
        assertEquals("notes.txt", file.cloudFileName())
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve("notes.txt", "text/plain", file.cloudPreviewKind()))
    }

    @Test fun failureNoticeUsesOnlyTheFailedRunsOwnId() {
        val run = cloudObject("id" to "run-1", "attemptId" to "attempt", "status" to "failed")
        assertEquals("run-1", run.runFailureNotice()?.runId)
        run.put("error", cloudObject("message" to "failed"))
        assertEquals("run-1", run.runFailureNotice()?.runId)
        assertNull(run.put("id", "invalid id").runFailureNotice()?.runId)
        assertNull(cloudObject("status" to "running", "id" to "run-2").runFailureNotice())
        assertNull(cloudObject("diagnosticId" to "rejection", "error" to run.get("error")).runFailure()?.runId)
    }

    @Test fun inputThumbnailsRequireAnInlineImageWithinTheSizeLimit() {
        fun file(name: String, bytes: Long = 1024L) = cloudObject(
            "fileName" to name, "sizeBytes" to bytes.toString(), "assetId" to "asset",
        )
        assertTrue(file("cat.JPG").isCloudInputThumbnail())
        assertTrue(file("photo").put("mimeType", "image/png").isCloudInputThumbnail())
        assertTrue(cloudObject("mimeType" to "image/png", "sizeBytes" to "1024").isCloudInputThumbnail())
        assertFalse(file("sheet.xlsx").isCloudInputThumbnail())
        assertFalse(file("data.csv").isCloudInputThumbnail())
        assertFalse(file("empty.jpg", 0).isCloudInputThumbnail())
        assertFalse(file("large.jpg", 10_485_761L).isCloudInputThumbnail())
        assertFalse(file("cat.JPG").put("previewMode", "downloadOnly").isCloudInputThumbnail())
    }

    @Test fun replyModelLabelsUseTheirOwnRun() {
        val ref = cloudObject("modelRef" to "model", "displayName" to "快速", "presetId" to "balanced")
        val direct = cloudObject("modelRef" to "direct", "displayName" to "Direct")
        fun run(model: JSONObject) = cloudObject("selection" to cloudObject("model" to model))
        val first = run(JSONObject(ref.toString()).put("resolvedModelLabel", "one"))
        val second = run(JSONObject(ref.toString()).put("resolvedModelLabel", "two"))
        assertEquals("快速（one）", first.cloudReplyModel("old"))
        assertEquals("快速（two）", second.cloudReplyModel(null))
        assertEquals("快速", run(ref).cloudReplyModel("old"))
        assertEquals("old", run(direct).cloudReplyModel("old"))
        assertEquals("resolved", run(direct.put("resolvedModelLabel", "resolved")).cloudReplyModel("old"))
    }

    @Test fun cloudPickerIncludesDisabledPresets() {
        val ref = cloudObject("modelRef" to "model", "displayName" to "快速", "presetId" to "balanced")
        val missing = cloudObject("displayName" to "旗舰", "presetId" to "ultimate", "reason" to "不可用")
        val direct = cloudObject("modelRef" to "direct", "displayName" to "Direct")
        val options = cloudObject("models" to org.json.JSONArray(listOf(direct, ref)),
            "unavailablePresets" to org.json.JSONArray(listOf(missing, cloudObject("presetId" to "balanced", "displayName" to "Old"))))
        assertEquals(listOf(ref, missing, direct), options.cloudPickerRows())
    }

    @Test fun quotesExpireAndCompletedOperationsStayVisibleOnlyWhenActionableOrRefunded() {
        val expires = Instant.parse("2026-12-08T05:00:00Z")
        val json = cloudObject("operationId" to "o", "version" to "1", "state" to "awaiting_confirmation",
            "deliveryStatus" to "none", "quote" to cloudObject("expiresAt" to expires.toString()))
        val op = CloudImageOperation(json)
        assertTrue(op.permits("approve", expires.minusMillis(1)))
        assertFalse(op.permits("approve", expires))
        assertFalse(op.permits("decline", expires.plusSeconds(1)))
        assertFalse(op.permits("cancel"))
        json.put("state", "succeeded").put("deliveryStatus", "pending")
        assertTrue(CloudImageOperation(json).pending)
        json.put("deliveryStatus", "ready")
        assertFalse(CloudImageOperation(json).visible)
        for (flag in listOf("canClaim", "canCancel")) {
            assertTrue(CloudImageOperation(json.put(flag, true)).visible)
            json.remove(flag)
        }
        assertTrue(CloudImageOperation(json.put("billingStatus", "refunded")).visible)
    }

    @Test fun executionBudgetFailureUsesLocalizedCopyForReasonOrCode() {
        val reason = cloudObject("status" to "failed", "reason" to "RUN_BUDGET_EXCEEDED", "budgetSeconds" to 1800)
        val code = cloudObject("status" to "failed", "error" to cloudObject("code" to "RUN_BUDGET_EXCEEDED",
            "message" to "server detail", "businessCode" to 123))
        for (run in listOf(reason, code)) {
            val failure = requireNotNull(run.runFailure())
            assertEquals("本轮执行时间已用完。", failure.displayMessage { L10n.source(it, AppLanguage.SIMPLIFIED_CHINESE) })
            assertEquals("This run has used all of its execution time.", failure.displayMessage { L10n.source(it, AppLanguage.ENGLISH) })
            assertFalse(failure.billing)
        }
        assertEquals(123, code.runFailure()?.businessCode)
        assertNull(reason.put("status", "running").runFailure())
        assertNull(reason.put("status", "failed").put("reason", "QUEUE_TIMEOUT").runFailure())
    }

    @Test fun storageAdmissionAndHistoryStatusUseSeparateSignals() {
        assertTrue(cloudObject("available" to false,"reason" to "STORAGE_NOT_READY").permitsCloud())
        assertFalse(cloudObject("available" to false,"reason" to "CAPACITY_EXHAUSTED").permitsCloud())
        listOf("queued","starting_sandbox","running","waiting_user","persisting","cancelling").forEach {
            assertTrue(cloudObject("status" to it).cloudActive())
        }
        listOf("failed","cancelled","succeeded").forEach { assertFalse(cloudObject("status" to it).cloudActive()) }
    }
    @Test fun snapshotTextUsesSameMarkdownAndCopyAsComputerReplies() {
        val message = JSONObject("""{"messageId":"m","role":"assistant","revision":"1","blocks":[{"text":"**你好**"},{"text":"下一行"}]}""").cloudMessage("GLM")
        assertEquals("markdown", message.blocks.single().type)
        assertEquals("**你好**\n下一行", message.blocks.single().text)
        val plain = JSONObject("""{"messageId":"m","role":"assistant","text":"Plain response"}""").cloudMessage()
        assertEquals("Plain response", plain.blocks.single().text)
        assertEquals("GLM",message.modelDisplayName)
        assertTrue(RemoteConversationTimeline.copyText(message).contains("你好"))
    }
    @Test fun linkedArtifactsAppearOnceUnderTheirAssistantMessage() {
        val snapshot = JSONObject("""{"messages":{"items":[{"messageId":"m","role":"assistant","firstSeq":"2"}]},
            "artifacts":{"items":[{"artifactId":"a","messageId":"m","version":"1","firstSeq":"4"},
            {"artifactId":"a","messageId":"m","version":"2","firstSeq":"5"},
            {"artifactId":"pending","runId":"r","firstSeq":"1","version":"1"},
            {"artifactId":"loose","version":"1","firstSeq":"1"}]}}""")
        val rows = snapshot.cloudTimeline()
        assertEquals(listOf("artifacts/pending/1", "messages/m", "artifacts/loose/1"), rows.map { it.key })
        assertEquals(listOf("1", "2"), rows[1].files.map { it.field("version") })
    }

    @Test fun questionsCheckRunExpiryAndInputPolicy() {
        val run = cloudObject("id" to "r", "status" to "waiting_user")
        val question = JSONObject("""{"runId":"r","questionId":"q","version":"1","status":"pending","expiresAt":"2030-01-01T00:00:00Z",
            "options":[{"id":"b"},{"id":"a"}]}""")
        assertTrue(question.cloudQuestionPending(run, Instant.EPOCH))
        assertFalse(question.cloudQuestionPending(run, Instant.parse("2030-01-01T00:00:00Z")))
        assertFalse(question.cloudQuestionPending(run.put("id", "previous"), Instant.EPOCH))
        val answer = question.cloudAnswer("  yes  ", setOf("b", "a"))!!
        assertEquals("yes", answer.getString("text"))
        assertEquals("a", answer.getJSONArray("optionIds").getString(0))
        assertNull(question.cloudAnswer("", setOf("unknown")))
        question.put("inputPolicy", cloudObject("multiple" to false, "allowText" to false))
        assertNull(question.cloudAnswer("", setOf("a", "b")))
        assertNull(question.cloudAnswer("no", emptySet()))
        assertNull(question.cloudAnswer("  ", emptySet()))
        assertNotNull(question.cloudAnswer("", setOf("b")))
    }

    @Test fun toolGroupsPreserveMessagesRunBoundariesAndActiveCalls() {
        fun tool(seq: Int, run: String = "r", status: String = "failed") =
            cloudObject("firstSeq" to seq.toString(), "toolCallId" to seq.toString(), "runId" to run,
                "name" to "cloud_web_fetch", "status" to status)
        val uncertain = tool(6, status = "running").put("outcome", "unknown").put("summary", "Outcome awaiting reconciliation")
        val snapshot = cloudObject(
            "run" to cloudObject("id" to "r", "status" to "running"),
            "tools" to cloudObject("items" to org.json.JSONArray(listOf(tool(1, "old"), tool(2), tool(3), tool(5),
                uncertain, tool(7, status = "running")))),
            "messages" to cloudObject("items" to org.json.JSONArray().put(cloudObject("firstSeq" to "4",
                "messageId" to "answer", "runId" to "r", "role" to "assistant", "text" to "answer")))
        )
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("activity/tools/1", "activity/tools/2", "messages/answer", "activity/tools/5"), rows.map { it.key })
        assertEquals(listOf("2", "3"), rows[1].steps.map { it.item.field("toolCallId") })
        assertEquals(listOf("5", "6", "7"), rows.last().steps.map { it.item.field("toolCallId") })
        assertEquals("读取网页 · 结果待核对", uncertain.cloudToolTitle(snapshot.getJSONObject("run")) { it })
        assertTrue(uncertain.cloudToolDetails().isEmpty())
        assertEquals("结果待核对", uncertain.cloudToolStatus(snapshot.getJSONObject("run")))
        assertEquals("已完成", tool(8, status = "succeeded").put("summary", "Tool completed").cloudToolStatus(null))
        assertFalse(uncertain.isExecutingCloudTool())
        assertTrue(rows.last().steps.last().item.isExecutingCloudTool())
    }

    @Test fun liveActivityBelongsToResponseEvenWhenLooseFilesFollowIt() {
        val run = cloudObject("id" to "r", "status" to "running")
        val snapshot = JSONObject("""{"tools":{"items":[
            {"runId":"r","toolCallId":"done","status":"succeeded","firstSeq":"2"},
            {"runId":"r","toolCallId":"busy","status":"running","firstSeq":"3"}]},
            "artifacts":{"items":[{"artifactId":"loose","version":"1"}]}}""").put("run", run)
        val entries = snapshot.cloudTimelineEntries()
        assertEquals(listOf("activity"), entries.map { it.section })
        assertTrue(entries.first().liveActivity)
        run.put("status", "succeeded")
        assertFalse(snapshot.cloudTimelineEntries().first().liveActivity)
    }

    @Test fun completedThoughtsFoldBeforeAnswerAndNeverLeakIntoCopy() {
        val snapshot = JSONObject("""{"run":{"id":"r","status":"succeeded"},
            "messages":{"items":[{"runId":"r","messageId":"m","role":"assistant","blocks":[
            {"type":"thinking","text":"thought"},{"type":"text","text":"answer"}]}]}}""")
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("process", "messages"), rows.map { it.section })
        assertEquals("thought", rows.first().folded.single().steps.single().item.field("text"))
        assertEquals("answer", rows.last().item.cloudMessage().body)
    }

    @Test fun progressAfterLastToolFoldsWithoutActionsAndKeepsFinalBlocksAndFiles() {
        val snapshot = JSONObject("""{"run":{"id":"r","status":"running"},
            "tools":{"items":[{"runId":"r","toolCallId":"read","firstSeq":"2","status":"succeeded"}]},
            "messages":{"items":[
                {"runId":"r","role":"user","messageId":"q","firstSeq":"1","text":"What is this?"},
                {"runId":"r","role":"assistant","messageId":"progress","firstSeq":"3","text":"Trying Python."},
                {"runId":"r","role":"assistant","messageId":"answer","firstSeq":"5","blocks":[
                    {"type":"markdown","text":"A CSV file."},{"type":"markdown","text":"Three rows."}]}]},
            "artifacts":{"items":[{"artifactId":"report","version":"1","runId":"r","firstSeq":"4"}]}}""")
        assertEquals(listOf("messages/q", "activity/tools/read", "messages/progress", "messages/answer"),
            snapshot.cloudTimelineEntries().map { it.key })
        snapshot.getJSONObject("run").put("status", "succeeded")
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("messages/q", "process/activity/tools/read", "messages/answer"), rows.map { it.key })
        assertEquals(listOf("activity/tools/read", "messages/progress"), rows[1].folded.map { it.key })
        assertTrue(rows[1].folded.last().isProcessMessage)
        assertFalse(rows.last().isProcessMessage)
        assertEquals("A CSV file.\nThree rows.", rows.last().item.cloudMessage().body)
        assertEquals("report", rows.last().files.single().field("artifactId"))
        assertEquals(mapOf("r" to "messages/answer"), snapshot.cloudLastVisibleAssistantKeyByRun(rows))
    }

    @Test fun cloudShareOmitsNarrationBetweenToolsAndWhileRunning() {
        val snapshot = JSONObject("""{"run":{"id":"r","status":"running"},
            "messages":{"items":[
                {"runId":"r","role":"user","messageId":"q","firstSeq":"1","text":"整理三条 AI 新闻"},
                {"runId":"r","role":"assistant","messageId":"plan","firstSeq":"2","text":"先检索新闻。"},
                {"runId":"r","role":"assistant","messageId":"check","firstSeq":"4","text":"正在核对原文。"},
                {"runId":"r","role":"assistant","messageId":"progress","firstSeq":"6","text":"准备整理。"},
                {"runId":"r","role":"assistant","messageId":"answer","firstSeq":"7","text":"以下是三条新闻。"}]},
            "tools":{"items":[
                {"runId":"r","toolCallId":"search","firstSeq":"3","status":"succeeded"},
                {"runId":"r","toolCallId":"read","firstSeq":"5","status":"succeeded"}]}}""")
        fun rows() = snapshot.cloudShareRows(emptyMap(), emptyMap())
        assertEquals(listOf("q"), rows().map { it.id })

        snapshot.getJSONObject("run").put("status", "succeeded")
        val choices = rows()
        assertEquals(listOf("q", "answer"), choices.map { it.id })
        assertEquals(setOf("q", "answer"), ConversationShareSelection.defaults(choices, "answer"))
        assertEquals(listOf("整理三条 AI 新闻", "以下是三条新闻。"),
            choices.filter { it.eligible }.flatMap { ConversationShareSelection.preview(it).blocks }.map { it.text })

        val messages = snapshot.getJSONObject("messages").getJSONArray("items")
        messages.remove(4)
        messages.remove(3)
        assertEquals(listOf("q"), rows().map { it.id })
    }

    @Test fun cloudShareKeepsFileOnlyResultAfterProgressAndTool() {
        val snapshot = JSONObject("""{"run":{"id":"r","status":"succeeded"},
            "messages":{"items":[
                {"runId":"r","role":"user","messageId":"q","firstSeq":"1","text":"Export"},
                {"runId":"r","role":"assistant","messageId":"plan","firstSeq":"2","text":"Preparing"},
                {"runId":"r","role":"assistant","messageId":"progress","firstSeq":"4","text":"Checking"},
                {"runId":"r","role":"assistant","messageId":"result","firstSeq":"5"}]},
            "tools":{"items":[{"runId":"r","toolCallId":"write","firstSeq":"3","status":"succeeded"}]},
            "artifacts":{"items":[{"messageId":"result","artifactId":"report","version":"1","fileName":"report.pdf"}]}}""")
        val rows = snapshot.cloudShareRows(emptyMap(), emptyMap())
        assertEquals(listOf("q", "result"), rows.map { it.id })
        assertEquals("report.pdf", ConversationShareSelection.preview(rows.last()).blocks.single().fileName)
        assertEquals(setOf("q", "result"), ConversationShareSelection.defaults(rows, "result"))
    }

    @Test fun thinkingAloneKeepsBothRepliesVisibleAndShareable() {
        val snapshot = JSONObject("""{"run":{"id":"r","status":"succeeded"},
            "messages":{"items":[
                {"runId":"r","role":"assistant","messageId":"thought","blocks":[{"type":"thinking","text":"Planning"}]},
                {"runId":"r","role":"assistant","messageId":"first","text":"First result"},
                {"runId":"r","role":"assistant","messageId":"second","text":"Second result"}]}}""")
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("process", "messages", "messages"), rows.map { it.section })
        assertEquals(listOf("first", "second"), snapshot.cloudShareRows(emptyMap(), emptyMap()).filter { it.eligible }.map { it.id })
    }

    @Test fun nonTextAnswersSurviveTheCloudAnswerContentFilter() {
        val snapshot = JSONObject("""{"messages":{"items":[
            {"role":"assistant","messageId":"blank","text":"  "},
            {"role":"assistant","messageId":"file"},
            {"role":"assistant","messageId":"input","assets":[{"assetId":"a","version":"1"}]},
            {"role":"assistant","messageId":"ref","contentRef":{"url":"/body"}}
        ]},"artifacts":{"items":[{"artifactId":"report","messageId":"file","version":"1","fileName":"report.pdf"}]}}""")
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("messages/file", "messages/input", "messages/ref"), rows.map { it.key })
        assertEquals("report.pdf", rows.first().files.single().field("fileName"))
    }

    @Test fun filesMoveFromProcessAndRunToTheFinalAnswer() {
        val snapshot = JSONObject("""{"messages":{"items":[
            {"role":"assistant","messageId":"early","runId":"r","firstSeq":"1","text":"working"},
            {"role":"assistant","messageId":"answer","runId":"r","firstSeq":"4","text":"done"}]},
            "artifacts":{"items":[{"artifactId":"doc","messageId":"early","version":"1"},
            {"artifactId":"img","runId":"r","firstSeq":"2","version":"1"}]},
            "tools":{"nextCursor":"more"}}""")
        val rows = snapshot.cloudTimelineEntries()
        assertEquals(listOf("messages/early", "messages/answer"), rows.map { it.key })
        assertTrue(rows.first().files.isEmpty())
        assertEquals(listOf("doc", "img"), rows.last().files.map { it.field("artifactId") })
        assertEquals("tools", snapshot.nextCloudHistorySection())
    }

    @Test fun cloudReplyShowsLatestSameNameFileEvenWhenLinkedToAnEarlierMessage() {
        val snapshot = JSONObject("""{"messages":{"items":[
            {"role":"assistant","messageId":"answer","runId":"r","firstSeq":"180","text":"done"}]},
            "artifacts":{"items":[
            {"artifactId":"final","assetId":"new","messageId":"answer","firstSeq":"205","version":"1","fileName":"年度总结.docx","sizeBytes":"81920"},
            {"artifactId":"draft","assetId":"old","runId":"r","firstSeq":"190","version":"1","fileName":"年度总结.docx","sizeBytes":"81920"},
            {"artifactId":"pdf","runId":"r","firstSeq":"200","version":"1","fileName":"年度总结.pdf","sizeBytes":"81920"}]}}""")
        val files = snapshot.cloudTimelineEntries().single().files
        assertEquals(listOf("final", "pdf"), files.map { it.field("artifactId") })
        assertEquals("new", files.first().field("assetId"))
        assertEquals(3, snapshot.getJSONObject("artifacts").cloudRows("items").size)
        val history = snapshot.getJSONObject("artifacts").getJSONArray("items")
        history.put(JSONObject("""{"artifactId":"legacy","runId":"r","version":"1","fileName":"年度总结.docx"}"""))
        assertEquals(files, snapshot.cloudTimelineEntries().single().files)
    }

    @Test fun cloudFileOnlyRepliesKeepRunsSeparateAndCompareVersionsNumerically() {
        val snapshot = JSONObject("""{"artifacts":{"items":[
            {"artifactId":"a","runId":"r","version":"10","fileName":"report.docx"},
            {"artifactId":"a","runId":"r","version":"9","fileName":"report.docx"},
            {"artifactId":"b","runId":"other","version":"1","fileName":"report.docx"},
            {"artifactId":"c","runId":"other","version":"1"},
            {"artifactId":"d","runId":"other","version":"1"}]}}""")
        assertEquals(listOf("artifacts/a/10", "artifacts/b/1", "artifacts/c/1", "artifacts/d/1"),
            snapshot.cloudTimelineEntries().map { it.key })
    }

    @Test fun upgradeUsesExactTicketOriginAndDoesNotAlterQuery() {
        val origin = URL("https://cloud.example")
        val raw = "wss://cloud.example/api/cloud/v1/ws?protocolVersion=1&ticket=short-test"
        val ticket = cloudObject("protocolVersion" to 1,"wsUrl" to raw, "expiresAt" to Instant.now().plusSeconds(60).toString())
        assertEquals(raw, validCloudSocket(ticket, origin))
        assertTrue(runCatching { validCloudSocket(ticket, URL("http://cloud.example")) }.isFailure)
        assertTrue(runCatching { validCloudSocket(ticket, URL("https://cloud.example:8443")) }.isFailure)
        for (url in listOf(raw.replace("cloud.example", "other.example"), raw + "&foo=1",raw.replace("/ws?", "/else?"))) {
            assertTrue(runCatching { validCloudSocket(ticket.put("wsUrl",url),origin) }.isFailure)
        }
        assertTrue(runCatching { validCloudSocket(ticket.put("wsUrl",raw).put("expiresAt",Instant.EPOCH.toString()), origin) }.isFailure)
        assertTrue(runCatching { cloudId("../other-account") }.isFailure)
    }

    @Test fun cloudRecoveryHintAndFallbackFailures() {
        val depError = JSONObject("""{"id":"r1","status":"reconciling","recovery":{"state":"checking","effectCheckUntil":"2026-12-02T12:05:00+08:00","checkError":{"code":"RECOVERY_DEPENDENCY_UNAVAILABLE","message":"核对服务暂不可用"}}}""")
        assertEquals("核对服务暂不可用", depError.cloudRecoveryHint({ it }))

        val bounded = JSONObject("""{"id":"r2","status":"reconciling","recovery":{"state":"checking","effectCheckUntil":"2026-12-02T12:05:00+08:00"}}""")
        val now = java.time.OffsetDateTime.parse("2026-12-02T12:01:30+08:00").toInstant()
        assertEquals("预计最多约 4 分钟内完成核对", bounded.cloudRecoveryHint({ it }, now = now))

        val externalUnconfirmed = JSONObject("""{"id":"r3","status":"failed","reason":"EXTERNAL_RESULT_UNCONFIRMED"}""")
        assertEquals("本次回复未能完整保存。", externalUnconfirmed.runFailure()?.displayMessage { it })

        val toolUnknown = JSONObject("""{"id":"r4","status":"failed","reason":"TOOL_OUTCOME_UNKNOWN"}""")
        assertEquals("写入结果未能确认。", toolUnknown.runFailure()?.displayMessage { it })
    }

    @Test fun cloudLastVisibleAssistantKeyByRunMapsOnlyLastVisibleAnswer() {
        val snapshot = JSONObject("""{
            "run":{"id":"run_2","status":"failed","reason":"TOOL_OUTCOME_UNKNOWN"},
            "messages":{"items":[
                {"messageId":"m1","runId":"run_1","firstSeq":"1","role":"user","text":"hi"},
                {"messageId":"m2","runId":"run_1","firstSeq":"2","role":"assistant","text":"first"},
                {"messageId":"m3","runId":"run_1","firstSeq":"3","role":"assistant","text":"final"},
                {"messageId":"m4","runId":"run_2","firstSeq":"4","role":"user","text":"next"}
            ]},
            "tools":{"items":[]},
            "questions":{"items":[]},
            "artifacts":{"items":[]}
        }""")
        val entries = snapshot.cloudTimelineEntries()
        val map = snapshot.cloudLastVisibleAssistantKeyByRun(entries)
        assertEquals("messages/m3", map["run_1"])
        assertNull(map["run_2"])
    }

    @Test fun onlyAdjacentMatchingThinkingNoticesCollapseWithinARun() {
        val notice = """{"type":"thinking","displayKind":"activity","text":"模型思考"}"""
        val snapshot = JSONObject("""{
            "run":{"id":"r","status":"running"},
            "messages":{"items":[
                {"messageId":"a","runId":"r","firstSeq":"1","role":"assistant","blocks":[$notice,$notice]},
                {"messageId":"b","runId":"r","firstSeq":"2","role":"assistant","blocks":[
                    {"type":"thinking","displayKind":"activity","text":" 模型思考 "},$notice]},
                {"messageId":"c","runId":"r","firstSeq":"4","role":"assistant","blocks":[
                    $notice,{"type":"thinking","text":"分析"},{"type":"thinking","text":"分析"},$notice,
                    {"type":"thinking","displayKind":"activity","text":"检索素材"},$notice,
                    {"type":"text","text":"生成中"}]},
                {"messageId":"d","runId":"r","firstSeq":"5","role":"assistant","blocks":[$notice]},
                {"messageId":"e","runId":"next","firstSeq":"6","role":"assistant","blocks":[$notice]}
            ]},
            "tools":{"items":[{"toolCallId":"read","runId":"r","firstSeq":"3","name":"read"}]},
            "questions":{"items":[]},"artifacts":{"items":[]}
        }""")
        val entries = snapshot.cloudTimelineEntries()
        assertEquals(listOf("activity", "messages", "activity", "activity"), entries.map { it.section })
        assertEquals(listOf(
            "messages/a/thinking/0", "tools/read", "messages/c/thinking/0", "messages/c/thinking/1",
            "messages/c/thinking/2", "messages/c/thinking/3", "messages/c/thinking/4", "messages/c/thinking/5"
        ), entries.first().steps.map { it.key })
        assertEquals("messages/d/thinking/0", entries[2].steps.single().key)
        assertEquals("messages/e/thinking/0", entries[3].steps.single().key)
    }

    @Test fun thinkingSummarySuppressesActivityBlocksAndStructuredToolsWork() {
        val withSummary = JSONObject("""{
            "run":{"id":"r1","status":"running"},
            "messages":{"items":[
                {"messageId":"m1","runId":"r1","firstSeq":"1","role":"assistant","blocks":[
                    {"blockId":"t1","type":"thinking","displayKind":"activity","text":"正在分析"},
                    {"blockId":"t2","type":"thinking","displayKind":"summary","text":"先核对接口字段"},
                    {"blockId":"answer","type":"markdown","text":"结果如下"}
                ]}
            ]},
            "tools":{"items":[
                {"toolCallId":"c1","runId":"r1","firstSeq":"2","name":"read","status":"succeeded","revision":"1",
                 "inputSummary":"old input","outputSummary":"old output",
                 "blocks":[
                    {"type":"tool_input","toolCallId":"c1","text":"new input"},
                    {"type":"tool_output","toolCallId":"c1","text":"new output","contentRef":{"url":"/api/cloud/v1/tasks/t/runs/r1/tools/c1/output/content?revision=1","version":"1","format":"text","sizeBytes":"100","sha256":"aaaa"}}
                 ]}
            ]},
            "questions":{"items":[]},
            "artifacts":{"items":[]}
        }""")
        val entries = withSummary.cloudTimelineEntries()
        val thinkingSteps = entries.first { it.section == "activity" }.steps
        assertEquals(1, thinkingSteps.size)
        assertEquals("summary", thinkingSteps.first().item.field("displayKind"))
        assertEquals("先核对接口字段", thinkingSteps.first().item.field("text"))

        val tool = withSummary.getJSONObject("tools").getJSONArray("items").getJSONObject(0)
        assertEquals("new input", tool.cloudToolInputText())
        assertEquals("new output", tool.cloudToolOutputText())
        assertNotNull(tool.cloudToolContentRef("output"))
        assertNull(tool.cloudToolContentRef("input"))

        val activityOnly = JSONObject("""{
            "run":{"id":"r2","status":"running"},
            "messages":{"items":[
                {"messageId":"m2","runId":"r2","firstSeq":"1","role":"assistant","blocks":[
                    {"blockId":"t1","type":"thinking","displayKind":"activity","text":"正在分析"}
                ]}
            ]},
            "tools":{"items":[]},"questions":{"items":[]},"artifacts":{"items":[]}
        }""")
        val activitySteps = activityOnly.cloudTimelineEntries().first { it.section == "activity" }.steps
        assertEquals(1, activitySteps.size)
        assertEquals("activity", activitySteps.first().item.field("displayKind"))
    }
}
