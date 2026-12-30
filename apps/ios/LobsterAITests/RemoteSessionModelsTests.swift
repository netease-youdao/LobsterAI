import AVFoundation
import QuickLook
import XCTest

final class RemoteSessionModelsTests: XCTestCase {
    func testTurnTokenDetailsSurviveCacheAndMalformedDetailKeepsCredits() throws {
        let details = #"{"uncachedInputTokens":177,"cacheReadTokens":13800,"cacheWriteTokens":0,"outputTokens":108,"sessionTpsTenths":1030,"estimates":{"uncachedInput":"0.02","cacheRead":"0.03","cacheWrite":"0.00","output":"0.04","cacheSavings":"1.35","pricingPeriod":"off_peak"}}"#
        let remote = #"{"schemaVersion":1,"source":"desktop_ledger_snapshot","status":"settled","billingScope":"personal","displayCreditsUsed":"0.09","requestCount":1,"failedRequestCount":0,"mediaPending":false,"updatedAt":"2026-11-06T00:00:00Z","details":\#(details)}"#
        let decoded = try JSONDecoder().decode(RemoteTurnUsage.self, from: Data(remote.utf8))
        let cached = try JSONDecoder().decode(RemoteTurnUsage.self, from: JSONEncoder().encode(decoded))
        XCTAssertEqual(cached.validated?.display.details?.total, 14085)
        XCTAssertEqual(cached.display.details?.rows.last?.value, "103 tok/s")
        let cloud = #"{"schemaVersion":1,"source":"cloud_ledger","status":"settled","billingScope":"personal","displayCreditsUsed":"0.09","details":\#(details)}"#
        let valid = try JSONDecoder().decode(CloudTurnUsage.self, from: Data(cloud.utf8))
        XCTAssertEqual(valid.display(runIsTerminal: true)?.details?.estimates?.cacheSavings, "1.35")
        let bad = cloud.replacingOccurrences(of: "13800", with: "-1")
        let fallback = try JSONDecoder().decode(CloudTurnUsage.self, from: Data(bad.utf8))
        XCTAssertNil(fallback.details)
        XCTAssertEqual(fallback.validated?.displayCreditsUsed, "0.09")
    }

    func testDesktopPermissionIsOptionalAndUnambiguous() {
        for preset in RemotePermissionPreset.allCases {
            XCTAssertEqual(RemotePermissionPreset.desktopDefault(["session.create", "permission.default.\(preset.rawValue)"]), preset)
        }
        XCTAssertNil(RemotePermissionPreset.desktopDefault(["session.create"]))
        XCTAssertNil(RemotePermissionPreset.desktopDefault(["permission.default.unknown"]))
        XCTAssertNil(RemotePermissionPreset.desktopDefault(["permission.default.read-only", "permission.default.danger-full-access"]))
    }

    func testPermissionReceiptWaitsForMatchingNewerSession() throws {
        var session = try Self.snapshot().session
        let command = RemoteCommandRequest.setPermissionPreset(
            deviceId: session.deviceId, sessionId: session.sessionId, controlVersion: "0",
            preset: .readOnly, expiresAt: RemoteCommandDate.string(Date()))
        XCTAssertFalse(command.isPermissionReflected(in: session))
        session.permissionPreset = .workspaceWrite
        XCTAssertFalse(command.isPermissionReflected(in: session))
        session.permissionPreset = .readOnly
        XCTAssertTrue(command.isPermissionReflected(in: session))
        let sameVersion = RemoteCommandRequest.setPermissionPreset(
            deviceId: session.deviceId, sessionId: session.sessionId, controlVersion: session.controlVersion,
            preset: .readOnly, expiresAt: RemoteCommandDate.string(Date()))
        XCTAssertFalse(sameVersion.isPermissionReflected(in: session))
        let other = RemoteCommandRequest.setPermissionPreset(
            deviceId: session.deviceId, sessionId: "another", controlVersion: "0",
            preset: .readOnly, expiresAt: RemoteCommandDate.string(Date()))
        XCTAssertFalse(other.isPermissionReflected(in: session))
    }

    func testPermissionPresetRoundTripAndCommand() throws {
        var session = try Self.snapshot().session
        XCTAssertNil(session.permissionPreset)
        for preset in RemotePermissionPreset.allCases {
            session.permissionPreset = preset
            let data = try JSONEncoder().encode(session)
            let decoded = try JSONDecoder().decode(RemoteSessionSummary.self, from: data)
            XCTAssertEqual(session.merged(with: decoded).permissionPreset, preset)
            let request = RemoteCommandRequest.setPermissionPreset(
                deviceId: session.deviceId, sessionId: session.sessionId, controlVersion: session.controlVersion,
                preset: preset, expiresAt: RemoteCommandDate.string(Date()))
            let wire = try JSONEncoder().encode(request)
            XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: wire), request)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: wire) as? [String: Any])
            XCTAssertEqual(json["payload"] as? [String: String], ["permissionPreset": preset.rawValue])
            XCTAssertEqual(json["type"] as? String, "set_permission_preset")
        }
    }

    func testReadOnlyHistoryStaysOutsideSessionCatalogAndDeduplicatesPages() throws {
        let data = Data("""
        {"items":[{"id":"a","sourceId":"s","revision":"1","kind":"scheduled","status":"success",
        "occurredAt":"2026-12-16T02:30:00.000Z","title":"Report","question":"","answer":"Result",
        "partial":false,"deliveryFailed":true}],"nextCursor":"next"}
        """.utf8)
        let page = try JSONDecoder().decode(DesktopHistoryPage.self, from: data)
        XCTAssertEqual(page.nextCursor, "next")
        XCTAssertEqual(page.merged(with: page.items, kind: .scheduled).count, 1)
        XCTAssertTrue(page.merged(with: [], kind: .im).isEmpty)
        XCTAssertEqual(page.items.first?.answer, "Result")
        XCTAssertEqual(page.items.first?.deliveryFailed, true)
        XCTAssertThrowsError(try JSONDecoder().decode(RemoteSessionSummary.self, from: data))
    }

    func testManualHistoryPagingRefusesCyclesBeforePersistingAndCanRetryOriginalCursor() {
        var pages = RemoteHistoryPagination()
        XCTAssertTrue(pages.didLoad(cursor: "a", next: "b"))
        pages.resumeManually()
        XCTAssertFalse(pages.rejectsPage(cursor: "b", next: "c"))
        XCTAssertTrue(pages.didLoad(cursor: "b", next: "c"))
        pages.resumeManually()
        XCTAssertTrue(pages.rejectsPage(cursor: "c", next: "a"))
        XCTAssertTrue(pages.isBlocked)
        pages.resumeManually()
        XCTAssertTrue(pages.rejectsPage(cursor: "c", next: "c"))
        pages.resumeManually()
        XCTAssertFalse(pages.rejectsPage(cursor: "c", next: nil))
        XCTAssertFalse(pages.didLoad(cursor: "c", next: nil))
        XCTAssertFalse(pages.isBlocked)
    }

    func testHistoryMergeRetainsOrderAndNewestRevisionForOverlappingPagesAndRepeatedLocalRows() {
        func row(_ id: String, _ order: String, revision: String = "1") -> RemoteMessageItem {
            .reference(RemoteMessageReference(type: "reference", messageId: id, ordinal: order,
                                               displayOrdinal: nil, revision: revision, preview: id))
        }
        let rows = RemoteSessionMerge.messages(
            [row("last", "9007199254740993"), row("middle", "2"), row("middle", "4", revision: "3")],
            incoming: [row("first", "1"), row("middle", "3", revision: "2"), row("new", "9007199254740992")]
        )
        XCTAssertEqual(rows.map(\.id), ["first", "middle", "new", "last"])
        XCTAssertEqual(rows[1].revision, "3")
        XCTAssertEqual(rows[1].ordinal, "4")
    }

    func testScheduledPageRejectsOldCursorsWithoutLosingRetryOrTail() throws {
        func page(_ id: String, _ next: String?) throws -> DesktopHistoryPage {
            let nextJSON = next.map { "\"\($0)\"" } ?? "null"
            return try JSONDecoder().decode(DesktopHistoryPage.self, from: Data("""
            {"items":[{"id":"\(id)","sourceId":"s","revision":"1","kind":"scheduled","status":"success",
            "occurredAt":"2026-12-16T02:30:00.000Z","title":"","question":"","answer":"ok",
            "partial":false,"deliveryFailed":false}],"nextCursor":\(nextJSON)}
            """.utf8))
        }
        var history = DesktopHistoryPage.Pagination()
        let first = try page("1", "a")
        XCTAssertTrue(history.append(first, after: nil, kind: .scheduled))
        XCTAssertFalse(history.append(first, after: "a", kind: .scheduled))
        XCTAssertTrue(history.append(try page("2", "b"), after: "a", kind: .scheduled))
        XCTAssertFalse(history.append(first, after: "b", kind: .scheduled))
        XCTAssertFalse(history.append(try page("wrong", nil), after: "a", kind: .scheduled))
        XCTAssertEqual(history.cursor, "b")
        XCTAssertTrue(history.append(try page("3", nil), after: "b", kind: .scheduled))
        XCTAssertFalse(history.append(first, after: nil, kind: .scheduled))
        XCTAssertNil(history.cursor)
        XCTAssertEqual(history.items.map(\.id), ["1", "2", "3"])
    }

    func testScheduledQuestionsNeedOptInAndCannotPromoteIM() throws {
        func decode(_ extra: String, kind: String = "scheduled") throws -> DesktopHistoryPage.Item {
            let data = Data("""
            {"id":"a","sourceId":"s","revision":"1","kind":"\(kind)","status":"success",
            "occurredAt":"2026-12-16T02:30:00.000Z","title":"Report","question":"","answer":"Result",
            "partial":false,"deliveryFailed":false\(extra)}
            """.utf8)
            return try JSONDecoder().decode(DesktopHistoryPage.Item.self, from: data)
        }
        let allowed = #","canFollowUp":true"#
        XCTAssertFalse(try decode("").acceptsQuestion)
        XCTAssertTrue(try decode(allowed).acceptsQuestion)
        XCTAssertFalse(try decode(allowed, kind: "im").acceptsQuestion)
        XCTAssertFalse(try decode(allowed, kind: "im").allowsIndependentTask)
        let selected = #","canCreateTask":true"#
        XCTAssertTrue(try decode(selected, kind: "im").allowsIndependentTask)
        XCTAssertFalse(try decode(selected).allowsIndependentTask)
        XCTAssertFalse(try decode(selected, kind: "im").acceptsQuestion)
        let id = UUID().uuidString
        let extra = allowed + ",\"sessionId\":\"\(id)\""
        XCTAssertEqual(try decode(extra).linkedSession, id)
        XCTAssertFalse(try decode(extra).acceptsQuestion)
        XCTAssertNil(try decode(extra, kind: "im").linkedSession)
        let saved = RunQuestionDraft("Explain this")
        XCTAssertTrue(saved.valid)
        XCTAssertNotEqual(saved.requestId, RunQuestionDraft(saved.text).requestId)
        XCTAssertFalse(RunQuestionDraft("  ").valid)
        XCTAssertFalse(RunQuestionDraft(String(repeating: "🙂", count: 2001)).valid)
    }

    func testDesktopQuoteRequiresAnExplicitTextBlock() throws {
        for heading in ["引用原文", "Quoted text"] {
            for (id, type, expected) in [("text0", "text", false), ("quote_example", "text", true),
                                         ("quote_example", "attachment", false)] {
                let text = heading + "\nLine one\nLine two"
                let json = try JSONSerialization.data(withJSONObject: ["blockId": id, "type": type, "text": text])
                let block = try JSONDecoder().decode(RemoteContentBlock.self, from: json)
                XCTAssertEqual(block.isDesktopQuote, expected)
                XCTAssertEqual(block.text, text)
            }
        }
    }

    func testMessageCardShowsEmbeddedVideoNameBeforeOpening() {
        let key = UUID().uuidString
        defer { UserDefaults.standard.removeObject(forKey: key) }
        let name = "IMG_0016.MOV.download.txt"
        XCTAssertEqual(WrappedVideoFile.messageCardName(name, key: key), "IMG_0016.MOV")
        XCTAssertEqual(WrappedVideoFile.messageCardName(name, key: nil), "IMG_0016.MOV")
        XCTAssertEqual(WrappedVideoFile.messageCardName("notes.txt", key: key), "notes.txt")
        XCTAssertEqual(WrappedVideoFile.messageCardName("clip.mov.txt", key: key), "clip.mov.txt")
        XCTAssertEqual(WrappedVideoFile.displayName(name, key: key), name)
        UserDefaults.standard.set(false, forKey: key)
        XCTAssertEqual(WrappedVideoFile.messageCardName(name, key: key), name)
    }

    func testWrappedVideoRequiresAnActualVideoTrack() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("transcript, not media".utf8).write(to: url)
        let text = await WrappedVideoFile.resolve(url, name: "clip.mov.download.txt")
        XCTAssertNil(text)
        XCTAssertNil(WrappedVideoFile.candidate("notes.txt"))
        XCTAssertEqual(WrappedVideoFile.candidate("IMG_0016.MOV.DOWNLOAD.TXT"), "IMG_0016.MOV")
    }

    func testWrappedMOVPlaysFromVerifiedURLAndPreservesOriginal() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let movie = root.appendingPathComponent("clip.mov")
        let writer = try AVAssetWriter(outputURL: movie, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 32, AVVideoHeightKey: 64
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
        ])
        writer.add(input)
        XCTAssertTrue(writer.startWriting())
        writer.startSession(atSourceTime: .zero)
        let pool = try XCTUnwrap(adaptor.pixelBufferPool)
        var buffer: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer), kCVReturnSuccess)
        let frame = try XCTUnwrap(buffer)
        for i in 0..<3 {
            let deadline = ProcessInfo.processInfo.systemUptime + 5
            while !input.isReadyForMoreMediaData, writer.status == .writing,
                  ProcessInfo.processInfo.systemUptime < deadline {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            guard input.isReadyForMoreMediaData else {
                writer.cancelWriting()
                return XCTFail("Movie fixture writer stalled")
            }
            XCTAssertTrue(adaptor.append(frame, withPresentationTime: CMTime(value: Int64(i), timescale: 2)))
        }
        input.markAsFinished()
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed)
        let wrapped = root.appendingPathComponent("clip.mov.download.txt")
        try FileManager.default.moveItem(at: movie, to: wrapped)
        let result = await WrappedVideoFile.resolve(wrapped, name: wrapped.lastPathComponent)
        let file = try XCTUnwrap(result)
        XCTAssertEqual(file.url.lastPathComponent, "clip.mov")
        XCTAssertEqual(file.mimeType, "video/quicktime")
        XCTAssertEqual(try Data(contentsOf: wrapped), try Data(contentsOf: file.url))
        let player = AVPlayer(url: file.url)
        defer {
            player.pause()
            withExtendedLifetime(file) {}
        }
        player.play()
        let deadline = ProcessInfo.processInfo.systemUptime + 10
        while !(player.currentTime().seconds >= 0.25), player.status != .failed,
              ProcessInfo.processInfo.systemUptime < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertGreaterThanOrEqual(player.currentTime().seconds, 0.25,
                                    player.currentItem?.error?.localizedDescription ?? "System player did not advance")
    }

    func testLockedPlanModelsAreVisibleButCannotBeSelectedOrPrepared() throws {
        let allowed = integrationModel()
        func model(source: RemoteModelSource = .subscription, reason: String? = "PERMISSION_DENIED") -> RemoteModelCatalogItem {
            .init(modelRef: "locked", version: "1", source: source, displayName: "Kimi-K3",
                  providerLabel: nil, available: false, unavailableReason: reason,
                  inputCapabilities: allowed.inputCapabilities, thinking: allowed.thinking)
        }
        let locked = model()
        XCTAssertTrue(locked.isSubscriptionLocked)
        XCTAssertEqual([allowed, locked].filter(\.isVisibleInPicker), [allowed, locked])
        XCTAssertEqual([allowed, locked].filter(\.available), [allowed])
        XCTAssertNil(RemoteInputModelSelection.effectiveCreateModel(selectedKey: locked.id,
            agentDefault: nil, models: [allowed, locked]))
        XCTAssertNil(RemoteInputModelSelection.effectiveSessionModel(selectedKey: locked.id,
            sessionModel: nil, models: [allowed, locked]))
        for create in [false, true] {
            XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: locked.id,
                create: create, thinking: nil, models: [allowed, locked]))
            XCTAssertNoThrow(try RemoteInputModelSelection.preparation(selectedKey: allowed.id,
                create: create, thinking: nil, models: [allowed, locked]))
        }
        XCTAssertFalse(model(source: .custom).isVisibleInPicker)
        for reason: String? in [nil, "UNSUPPORTED", "DISABLED", "CREDENTIAL_MISSING", "MODEL_UNAVAILABLE"] {
            XCTAssertFalse(model(reason: reason).isVisibleInPicker)
            XCTAssertFalse(model(reason: reason).isSubscriptionLocked)
        }
        XCTAssertTrue(allowed.isVisibleInPicker)
        XCTAssertFalse(allowed.isSubscriptionLocked)
    }

    func testCreditsReaderPreservesQuestionSupportAndFallback() {
        let caps = ["task_credits_v1", "reply_content_v1", "question_response_v1"]
        XCTAssertEqual(RemoteProjectionPolicy.negotiate(serverVersions: [4,5,6], serverCapabilities: caps), .v6)
        XCTAssertTrue(RemoteProjectionVersion.v6.supportsQuestionResponse)
        XCTAssertEqual(RemoteProjectionPolicy.negotiate(serverVersions: [4,5,6], serverCapabilities: Array(caps.dropFirst())), .v5)
        XCTAssertEqual(RemoteProjectionPolicy.negotiate(serverVersions: [4], serverCapabilities: caps), .v4)
    }

    func testCreditsMalformedOptionalDataCannotBreakChatAndCacheRoundTrips() throws {
        let base: [String: Any] = ["messageId":"u", "ordinal":"1", "revision":"1", "role":"user", "status":"completed",
            "createdAt":"2026-11-06T00:00:00Z", "blocks":[], "contentState":"complete", "preview":"hello"]
        let usage: [String: Any] = ["schemaVersion":1, "source":"desktop_ledger_snapshot", "status":"partial", "billingScope":"personal",
            "displayCreditsUsed":"12.34", "requestCount":2, "failedRequestCount":1, "mediaPending":true, "updatedAt":"2026-11-06T00:00:00Z"]
        var object = base; object["turnUsage"] = usage
        let message = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertEqual(message.turnUsage?.displayCreditsUsed, "12.34")
        XCTAssertEqual(try JSONDecoder().decode(RemoteMessage.self, from: JSONEncoder().encode(message)), message)
        for invalid in ["-1.00", "1.1", "1e2", "1000000000000.00", "01.00"] {
            var bad = usage; bad["displayCreditsUsed"] = invalid; object["turnUsage"] = bad
            let decoded = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: object))
            XCTAssertNil(decoded.turnUsage); XCTAssertEqual(decoded.preview, "hello")
        }
        object["turnUsage"] = "broken"
        XCTAssertNil(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: object)).turnUsage)
        object["turnUsage"] = usage; object["role"] = "assistant"
        XCTAssertNil(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: object)).turnUsage)
    }

    func testTaskCreditsNewerVersionCanReduceAmountAndScopesStaySeparate() throws {
        func snapshot(_ version: String, _ amount: String) -> RemoteTaskUsage {
            RemoteTaskUsage(schemaVersion: 1, source: "desktop_ledger_snapshot", sourceVersion: version, scope: "local_session_turns",
                coverage: "partial", totals: [.init(billingScope: "personal", displayCreditsUsed: amount), .init(billingScope: "enterprise", displayCreditsUsed: "4.00")],
                totalTurnCount: 2, knownTurnCount: 2, pendingTurnCount: 1, unavailableTurnCount: 0, updatedAt: "2026-11-06T00:00:00Z", reasons: ["pending_usage"])
        }
        let old = snapshot("9", "99.00"), corrected = snapshot("10", "1.00")
        XCTAssertNotNil(corrected.validated)
        var currentSession = try Self.snapshot().session
        currentSession.taskUsage = old
        var incomingSession = currentSession
        incomingSession.taskUsage = corrected
        let merged = currentSession.merged(with: incomingSession)
        XCTAssertEqual(merged.taskUsage, corrected)
        XCTAssertEqual(try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONEncoder().encode(merged)).taskUsage, corrected)
        incomingSession.taskUsage = nil
        XCTAssertEqual(merged.merged(with: incomingSession).taskUsage, corrected)
        XCTAssertEqual(RemoteTaskUsage.newer(old, corrected), corrected)
        XCTAssertEqual(RemoteTaskUsage.newer(corrected, old), corrected)
        XCTAssertEqual(RemoteTaskUsage.newer(corrected, snapshot("10", "88.00")), corrected)
        XCTAssertEqual(RemoteTaskUsage.newer(corrected, nil), corrected)
        XCTAssertEqual(try JSONDecoder().decode(RemoteTaskUsage.self, from: JSONEncoder().encode(corrected)), corrected)
    }

    func testTurnCreditsAppearOnlyUnderFinalAssistantAndNeverCrossUnknownBoundary() throws {
        func message(_ id: String, _ ordinal: String, _ role: String) -> RemoteMessage {
            RemoteMessage(messageId: id, ordinal: ordinal, revision: "1", runId: nil, commandId: nil, role: role,
                status: "completed", createdAt: "2026-11-06T00:00:00Z", projectionVersion: 4, displayOrdinal: nil,
                blocks: [], contentState: "complete", contentUnavailableReason: nil, preview: "hello", originalContentBytes: nil, inputModel: nil)
        }
        var user = message("u", "1", "user")
        user.turnUsage = RemoteTurnUsage(schemaVersion: 1, source: "desktop_ledger_snapshot", status: "settled", billingScope: "personal", displayCreditsUsed: "1.00", requestCount: 1, failedRequestCount: 0, mediaPending: false, updatedAt: "2026-11-06T00:00:00Z")
        let items: [RemoteMessageItem] = [.message(user), .message(message("a", "2", "assistant")), .message(message("b", "3", "assistant")), .message(message("u2", "4", "user")), .message(message("c", "5", "assistant"))]
        XCTAssertEqual(Set(RemoteTurnUsagePlacement.byAssistantID(items).keys), ["b"])
        let reference = try JSONDecoder().decode(RemoteMessageItem.self, from: Data(#"{"type":"reference","messageId":"gap","ordinal":"2","revision":"1","preview":""}"#.utf8))
        XCTAssertTrue(RemoteTurnUsagePlacement.byAssistantID([.message(user), reference, .message(message("c", "3", "assistant"))]).isEmpty)
    }

    func testStoppedNoticeReadsOnlyItsOwnUserMessageUsage() throws {
        var user = try activityFixture(id: "u", ordinal: "1", role: "user", runId: "r1")
        user.turnUsage = RemoteTurnUsage(schemaVersion: 1, source: "desktop_ledger_snapshot", status: "settled",
            billingScope: "personal", displayCreditsUsed: "0.74", requestCount: 1, failedRequestCount: 0,
            mediaPending: false, updatedAt: "2026-12-10T06:41:40Z")
        let stopped = try noticeSession("cancelled")
        func notice(_ messages: [RemoteMessageItem]) -> RemoteConversationStatusNotice? {
            RemoteActivityPresentation.conversationStatusNotice(session: stopped, messages: messages, approvals: [], questions: [])
        }
        XCTAssertEqual(notice([.message(user)])?.stoppedTurnUsage?.displayCreditsUsed, "0.74")
        var other = try activityFixture(id: "next", ordinal: "2", role: "user", runId: "other")
        other.turnUsage = user.turnUsage
        XCTAssertNil(notice([.message(user), .message(other)])?.stoppedTurnUsage)
        user.turnUsage = nil
        XCTAssertNil(notice([.message(user)])?.stoppedTurnUsage)
    }

    func testModelDisplayIDIsOptionalAndSurvivesCatalogCacheWithoutChangingExecution() throws {
        let legacy = #"{"modelRef":"opaque-ref","version":"3","source":"custom","displayName":"快速","providerLabel":"custom","available":true,"inputCapabilities":{"text":true,"image":true,"toolCalling":true},"thinking":{"options":["off","high"],"default":"off"}}"#
        let decoder = JSONDecoder()
        let old = try decoder.decode(RemoteModelCatalogItem.self, from: Data(legacy.utf8))
        XCTAssertNil(old.modelId)
        for id in ["yd-fast", "yd-ultra", "GLM-5.1:Channel-A", "future-model"] {
            var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(legacy.utf8)) as? [String: Any])
            object["modelId"] = id
            let model = try decoder.decode(RemoteModelCatalogItem.self, from: JSONSerialization.data(withJSONObject: object))
            XCTAssertEqual(model.modelId, id)
            XCTAssertEqual(model.id, old.id)
            let catalog = RemoteModelCatalog(deviceId: "desktop", catalogVersion: "4", lastPublicationId: nil,
                syncStatus: "ready", syncedAt: nil, items: [model], serverTime: "2026-11-05T00:00:00Z")
            XCTAssertEqual(try decoder.decode(RemoteModelCatalog.self, from: JSONEncoder().encode(catalog)), catalog)
            let selected = try RemoteInputModelSelection.preparation(selectedKey: model.id, create: true, thinking: "high", models: [model])
            let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(selected.model)) as? [String: String])
            XCTAssertEqual(payload, ["mode": "selected", "modelRef": "opaque-ref", "expectedVersion": "3"])
            XCTAssertEqual(selected.thinking, "high")
        }
    }

    func testSameDisplayIDDoesNotMergeModelsOrOverrideAvailability() throws {
        var first = integrationModel()
        first.modelId = "yd-fast"
        let second = RemoteModelCatalogItem(modelRef: "other-ref", version: "7", source: .custom,
            displayName: "同名", providerLabel: nil, available: false, unavailableReason: "disabled",
            inputCapabilities: first.inputCapabilities, thinking: first.thinking, modelId: "yd-fast")
        XCTAssertNotEqual(first.id, second.id)
        XCTAssertEqual(RemoteInputModelSelection.effectiveCreateModel(selectedKey: first.id,
            agentDefault: nil, models: [first, second]), first)
        XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: second.id,
            create: true, thinking: nil, models: [first, second]))
        XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: "preset-fast@1",
            create: true, thinking: nil, models: [first, second]))
    }

    func testAddingChangingAndRemovingDisplayIDPreservesPreparedSelection() throws {
        let original = integrationModel(options: ["off", "high"])
        for create in [true, false] {
            let baseline = try RemoteInputModelSelection.preparation(selectedKey: original.id,
                create: create, thinking: "high", models: [original])
            let encoder = JSONEncoder()
            encoder.outputFormatting = .sortedKeys
            let expected = try encoder.encode(baseline.model)
            for id: String? in ["yd-fast", "unknown-new-id", nil] {
                var refreshed = original
                refreshed.modelId = id
                let selection = try RemoteInputModelSelection.preparation(selectedKey: original.id,
                    create: create, thinking: "high", models: [refreshed])
                XCTAssertEqual(try encoder.encode(selection.model), expected)
                XCTAssertEqual(selection.thinking, baseline.thinking)
                XCTAssertEqual(refreshed.inputCapabilities, original.inputCapabilities)
                XCTAssertEqual(refreshed.available, original.available)
            }
        }
    }

    func testDisplayIDNeverSubstitutesAnotherRefForExistingSessionOrRewritesHistory() throws {
        let history = RemoteInputModel(modelRef: "preset-fast", version: "1", source: "subscription",
            displayName: "原回复模型", providerLabel: nil, thinkingLevel: "high")
        let before = try JSONEncoder().encode(history)
        var current = integrationModel(version: "3")
        current.modelId = "yd-fast"
        let other = RemoteModelCatalogItem(modelRef: "other", version: "3", source: .subscription,
            displayName: "同名模型", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: current.inputCapabilities, thinking: current.thinking, modelId: "yd-fast")
        XCTAssertEqual(RemoteInputModelSelection.effectiveSessionModel(selectedKey: "__keep_session__",
            sessionModel: history, models: [other, current])?.modelRef, history.modelRef)
        XCTAssertNil(RemoteInputModelSelection.effectiveSessionModel(selectedKey: "__keep_session__",
            sessionModel: history, models: [other]))
        XCTAssertEqual(history.displayName, "原回复模型")
        let saved = try JSONDecoder().decode(RemoteInputModel.self, from: before)
        XCTAssertEqual(saved, history)
        XCTAssertNil((try JSONSerialization.jsonObject(with: before) as? [String: Any])?["modelId"])
    }

    func testDrawerLoadingStopsForTerminalWaitingAndUnknownStates() {
        let now = Date()
        for status in ["succeeded", "failed", "cancelled", "interrupted", "timed_out",
                       "waiting_approval", "waiting_local", "unknown"] {
            XCTAssertFalse(RemoteSessionLoadingPolicy.isLoading(
                status: status, finishedAt: nil, updatedAt: now, now: now), status)
        }
        for status in ["starting", "queued", "running", "cancelling", "reconciling"] {
            XCTAssertTrue(RemoteSessionLoadingPolicy.isLoading(
                status: status, finishedAt: nil, updatedAt: now, now: now), status)
        }
    }

    func testDrawerLoadingExpiresWithoutEventsAndRecoversOnProgress() {
        let now = Date()
        func loading(_ date: Date?, finishedAt: String? = nil) -> Bool {
            RemoteSessionLoadingPolicy.isLoading(status: "running", finishedAt: finishedAt,
                                                 updatedAt: date, now: now)
        }
        XCTAssertTrue(loading(now.addingTimeInterval(-599)))
        XCTAssertFalse(loading(now.addingTimeInterval(-600)))
        XCTAssertTrue(loading(now))
        XCTAssertFalse(loading(nil))
        XCTAssertFalse(loading(now.addingTimeInterval(3600)))
        XCTAssertFalse(loading(now, finishedAt: "2026-11-04T00:00:00Z"))
        XCTAssertFalse(RemoteSessionLoadingPolicy.isLoading(
            status: nil, finishedAt: nil, updatedAt: now, now: now))
    }

    func testActivityIconKindsCoverDesktopToolAliasesAndSafeFallbacks() throws {
        let cases: [(RemoteActivityPresentation.StepKind, [String])] = [
            (.command, ["Bash", "exec", "shell", "process"]),
            (.read, ["Read", "read_file"]),
            (.edit, ["Write", "write_file", "Edit", "edit_file", "MultiEdit", "apply_patch"]),
            (.search, ["glob", "grep", "find", "ls", "search", "search_files", "file_search", "list_dir", "memory_search", "memory_get"]),
            (.web, ["web_search", "search_web", "web_fetch", "fetch", "fetch_url", "fetch_page", "browser", "agent_browser", "tavily__tavily_search"]),
            (.media, ["lobsterai_video_generate", "lobsterai_image_generate", "image", "view_image"]),
            (.agent, ["sessions_spawn", "sessions_yield", "sessions_send", "sessions_read", "sessions_history", "sessions_list", "sessions_resume"]),
            (.todo, ["progress_card", "update_plan", "TodoWrite"]),
            (.schedule, ["cron"]),
            (.tool, ["exec_command", "update_todo", "web-fetch", "read-file", "automations", "ask_user", "send_message", "custom_search_backup", "server__fetch", "", "future_tool"])
        ]
        for (expected, names) in cases {
            for name in names { XCTAssertEqual(RemoteActivityPresentation.stepKind(toolName: name), expected, name) }
        }
        XCTAssertEqual(RemoteActivityPresentation.stepKind(toolName: nil), .tool)
        for (kind, expected) in [("media", RemoteActivityPresentation.StepKind.media), ("subagent", .agent), ("diff", .edit), ("todo", .todo), ("future", .tool)] {
            let display = try JSONDecoder().decode(RemoteContentDisplay.self, from: JSONSerialization.data(withJSONObject: ["kind": kind]))
            XCTAssertEqual(RemoteActivityPresentation.stepKind(toolName: "future_tool", display: display), expected)
            XCTAssertEqual(RemoteActivityPresentation.stepKind(toolName: "Read", display: display), .read)
        }
    }

    func testActivityGroupIconUsesDesktopPriorityAndExcludesAuxiliarySteps() throws {
        func blocks(_ names: [String]) throws -> [RemoteContentBlock] {
            try JSONDecoder().decode([RemoteContentBlock].self, from: JSONSerialization.data(withJSONObject:
                names.enumerated().map { ["blockId": "\($0.offset)", "type": "tool_input", "toolName": $0.element] }))
        }
        XCTAssertEqual(RemoteActivityPresentation.groupKind(blocks: try blocks(["cron", "Write", "Read", "exec"]), tools: []), .command)
        XCTAssertEqual(RemoteActivityPresentation.groupKind(blocks: try blocks(["progress_card", "web_search"]), tools: []), .web)
        XCTAssertEqual(RemoteActivityPresentation.groupKind(blocks: try blocks(["progress_card"]), tools: []), .todo)
        XCTAssertEqual(RemoteActivityPresentation.groupKind(blocks: [], tools: []), .thinking)
        for action in ["poll", "log", "list", " POLL "] {
            let value: [String: Any] = ["type": "tool_input", "toolName": "process", "text": "{\"action\":\"\(action)\"}"]
            let block = try JSONDecoder().decode(RemoteContentBlock.self, from: JSONSerialization.data(withJSONObject: value))
            XCTAssertTrue(RemoteResponseLayout.isTransient(block))
        }
    }

    func testEmptyContextNoticesUseProjectedStatusAndPreserveManualText() throws {
        for (status, expected) in [("running", "running"), ("retrying", "retrying"), ("failed", "failed"), ("completed", "completed"), ("future", "notice")] {
            let display = try JSONDecoder().decode(RemoteContentDisplay.self, from: JSONSerialization.data(withJSONObject: ["kind":"context_compaction", "status":status]))
            XCTAssertEqual(RemoteActivityPresentation.noticeText("", display: display), L10n.text("remote.activity.compaction." + expected))
        }
        let manual = try JSONDecoder().decode(RemoteContentDisplay.self, from: Data(#"{"kind":"context_compaction","mode":"manual","status":"completed"}"#.utf8))
        XCTAssertEqual(RemoteActivityPresentation.noticeText("用户整理备注", display: manual), "用户整理备注")
        XCTAssertEqual(RemoteActivityPresentation.noticeText("普通通知", display: nil), "普通通知")
        XCTAssertEqual(RemoteActivityPresentation.noticeText("", display: nil), "")
    }

    func testLiveWindowKeepsFiveStepsAndLeadingThoughts() throws {
        let blocks = try activityBlocks([
            ("thinking", "earlier thought"), ("tool_input", "1"), ("tool_input", "2"),
            ("thinking", "settled thought"), ("tool_input", "3"), ("tool_input", "4"),
            ("tool_input", "5"), ("thinking", "live thought")
        ])
        // Default desktop window (5 work steps) keeps all 5 tools and their thoughts visible.
        let defaultWindow = RemoteResponseLayout.window(blocks, tools: [])
        XCTAssertEqual(defaultWindow.recent, Set(0...7))
        XCTAssertTrue(defaultWindow.earlier.isEmpty)
        XCTAssertEqual(defaultWindow.earlierStepCount, 0)

        // With limit 3, the thought directly leading into step 3 stays attached to the window.
        let window3 = RemoteResponseLayout.window(blocks, tools: [], limit: 3)
        XCTAssertEqual(window3.recent, [3, 4, 5, 6, 7])
        XCTAssertEqual(window3.earlier, [0, 1, 2])
        XCTAssertEqual(window3.earlierStepCount, 2)
    }

    func testLiveWindowMovesOldFailuresIntoHistoryButKeepsWaitingStepsVisible() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [{"blockId":"a","type":"tool_input","toolCallId":"failed"},
         {"blockId":"b","type":"tool_input","toolCallId":"waiting"},
         {"blockId":"c","type":"tool_input"},
         {"blockId":"d","type":"tool_input"},
         {"blockId":"e","type":"tool_input"},
         {"blockId":"f","type":"thinking"}]
        """.utf8))
        let tools = ["failed": "failed", "waiting": "waiting_approval"].map { id, status in
            RemoteToolState(toolCallId: id, runId: nil, revision: "1", name: "Bash", status: status,
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
        }
        let window = RemoteResponseLayout.window(blocks, tools: tools, limit: 3)
        XCTAssertEqual(window.recent, Set(1...5))
        XCTAssertEqual(window.earlier, [0])
        XCTAssertEqual(window.earlierStepCount, 1)
    }

    func testSettledThinkingRemainsVisibleInWindowWithoutCountingAsToolStep() throws {
        let blocks = try activityBlocks([("thinking", "first"), ("thinking", "second"), ("tool_input", "read")])
        let window = RemoteResponseLayout.window(blocks, tools: [])
        XCTAssertEqual(window.recent, [0, 1, 2])
        XCTAssertTrue(window.earlier.isEmpty)
        XCTAssertEqual(window.earlierStepCount, 0)
        XCTAssertTrue(RemoteResponseLayout.window([], tools: []).recent.isEmpty)
    }

    func testResponseSectionsPreserveTextOrderAndPairCrossMessageToolOutput() throws {
        func message(_ id: String, ordinal: String, blocks: [[String: String]]) throws -> RemoteMessageItem {
            let base = try activityFixture(id: id, ordinal: ordinal, role: "assistant", runId: "run")
            var json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as! [String: Any]
            json["blocks"] = blocks
            return .message(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json)))
        }
        let first = try message("m1", ordinal: "1", blocks: [
            ["blockId":"intro", "type":"markdown", "text":"First I will inspect the file."],
            ["blockId":"call", "type":"tool_input", "toolCallId":"tool-1"]
        ])
        let second = try message("m2", ordinal: "2", blocks: [
            ["blockId":"output", "type":"tool_output", "toolCallId":"tool-1"],
            ["blockId":"middle", "type":"markdown", "text":"Now adjust the layout."],
            ["blockId":"edit", "type":"tool_input", "toolCallId":"tool-2"],
            ["blockId":"answer", "type":"markdown", "text":"Done."]
        ])
        let sections = RemoteResponseLayout.sections([first, second])
        XCTAssertEqual(sections.map(\.isActivity), [false, true, false, true, false])
        XCTAssertEqual(sections.flatMap(\.blocks).map { $0.block.blockId! }, ["intro", "call", "middle", "edit", "answer"])
        let completed = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [])
        XCTAssertEqual(completed.folded.count, 4)
        XCTAssertEqual(completed.visible.map(\.id), [sections[4].id])
        XCTAssertEqual(RemoteResponseLayout.processPresentation(in: sections, isInProgress: true, tools: []).visible.map(\.id), sections.map(\.id))
        // Without a trailing answer, desktop never folds the turn behind an empty process toggle.
        let withoutAnswer = RemoteResponseLayout.processPresentation(in: Array(sections.dropLast()), isInProgress: false, tools: [])
        XCTAssertTrue(withoutAnswer.folded.isEmpty)
        XCTAssertEqual(withoutAnswer.visible.count, 4)
        XCTAssertNil(withoutAnswer.trailingAnswerID)
        XCTAssertEqual(completed.trailingAnswerID, sections.last?.id)
        let tool = RemoteToolState(toolCallId: "tool-2", runId: nil, revision: "1", name: "Edit",
                                  status: "failed", summary: "", startedAt: nil, finishedAt: nil,
                                  error: nil, summaryTruncated: nil)
        let failed = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [tool])
        XCTAssertEqual(failed.folded.count, 4)
        XCTAssertEqual(failed.visible.map(\.id), [sections[4].id])
        let changed = try message("m2", ordinal: "2", blocks: [
            ["blockId":"output", "type":"tool_output", "toolCallId":"tool-1"],
            ["blockId":"middle", "type":"markdown", "text":"Now adjust the layout with more details."],
            ["blockId":"edit", "type":"tool_input", "toolCallId":"tool-2"],
            ["blockId":"answer", "type":"markdown", "text":"Done, including the tests."]
        ])
        XCTAssertEqual(RemoteResponseLayout.sections([first, changed]).map(\.id), sections.map(\.id))
    }

    func testFailedCancelledAndWaitingStepsDoNotDisableProcessDisclosure() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [{"blockId":"thinking","type":"thinking","text":"inspect"},
         {"blockId":"read","type":"tool_input","toolCallId":"read"},
         {"blockId":"failed","type":"tool_input","toolCallId":"problem"},
         {"blockId":"write","type":"tool_input","toolCallId":"write"}]
        """.utf8))
        let answerBlock = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"answer","type":"markdown","text":"Completed."}
        """.utf8))
        let answerMessage = try activityFixture(id: "m-answer", ordinal: "2", role: "assistant", runId: "run")
        let section = RemoteResponseSection(message: nil, blocks: blocks.map { RemoteResponseBlock(block: $0, messageId: "m") })
        let answer = RemoteResponseSection(message: .message(answerMessage), blocks: [RemoteResponseBlock(block: answerBlock, messageId: "m-answer")])
        for status in ["failed", "cancelled", "waiting_approval", "waiting_user"] {
            let tool = RemoteToolState(toolCallId: "problem", runId: nil, revision: "1", name: "Bash", status: status,
                                      summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
            let layout = RemoteResponseLayout.processPresentation(in: [section, answer], isInProgress: false, tools: [tool])
            let waiting = status == "waiting_approval" || status == "waiting_user"
            XCTAssertEqual(layout.folded.flatMap(\.blocks).map { $0.block.blockId! },
                           waiting ? ["thinking", "read", "write"] : ["thinking", "read", "failed", "write"])
            XCTAssertEqual(layout.visible.flatMap(\.blocks).map { $0.block.blockId! },
                           waiting ? ["failed", "answer"] : ["answer"])
            let running = RemoteResponseLayout.processPresentation(in: [section, answer], isInProgress: true, tools: [tool])
            XCTAssertTrue(running.folded.isEmpty)
            XCTAssertEqual(running.visible.flatMap(\.blocks).count, 5)
        }
    }

    func testCompletedActivityOnlyTurnWithoutAnswerStaysUnfoldedLikeDesktop() throws {
        let blocks = try activityBlocks([("thinking", "analysis"), ("tool_input", "write ppt"), ("tool_output", "done")])
        let section = RemoteResponseSection(message: nil, blocks: blocks.map { RemoteResponseBlock(block: $0, messageId: "m") })
        let layout = RemoteResponseLayout.processPresentation(in: [section], isInProgress: false, tools: [])
        XCTAssertTrue(layout.folded.isEmpty)
        XCTAssertEqual(layout.visible.count, 1)
    }

    func testToolPreviewsNeverSplitActivityOrBecomeTheAnswer() throws {
        let items = try JSONDecoder().decode([RemoteMessageItem].self, from: Data("""
        [
          {"messageId":"read","ordinal":"1","revision":"1","role":"tool","status":"complete","createdAt":"","blocks":[{"type":"tool_input","toolCallId":"read"}],"contentState":"complete","preview":""},
          {"messageId":"output","ordinal":"2","revision":"1","role":"tool","status":"complete","createdAt":"","blocks":[],"contentState":"desktop_only","preview":"<path>filler.txt</path>"},
          {"messageId":"empty","ordinal":"3","revision":"1","role":"tool","status":"complete","createdAt":"","blocks":[],"contentState":"complete","preview":"raw output"},
          {"messageId":"answer","ordinal":"4","revision":"1","role":"assistant","status":"complete","createdAt":"","blocks":[],"contentState":"desktop_only","preview":"Final answer"}
        ]
        """.utf8))
        let sections = RemoteResponseLayout.sections(items)
        XCTAssertEqual(sections.count, 2)
        XCTAssertEqual(sections.first?.blocks.first?.messageId, "read")
        let layout = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [])
        XCTAssertEqual(layout.folded.count, 1)
        XCTAssertEqual(layout.visible.compactMap { $0.message?.id }, ["answer"])
    }

    func testFailedTurnEndingAtToolFoldsPreviewAndCommentaryBeforeStatusNotice() throws {
        let items = try JSONDecoder().decode([RemoteMessageItem].self, from: Data("""
        [
          {"messageId":"preview","ordinal":"2","revision":"1","runId":"r1","role":"assistant","status":"complete","createdAt":"","blocks":[],"contentState":"desktop_only","preview":"Long preview"},
          {"messageId":"intro","ordinal":"3","revision":"1","runId":"r1","role":"assistant","status":"complete","createdAt":"","blocks":[{"type":"markdown","text":"Checking the environment."}],"contentState":"complete","preview":""},
          {"messageId":"call","ordinal":"4","revision":"1","runId":"r1","role":"tool","status":"complete","createdAt":"","blocks":[{"type":"tool_input","toolCallId":"cmd"}],"contentState":"complete","preview":""},
          {"messageId":"result","ordinal":"5","revision":"1","runId":"r1","role":"tool","status":"complete","createdAt":"","blocks":[{"type":"tool_output","toolCallId":"cmd"}],"contentState":"complete","preview":""}
        ]
        """.utf8))
        let sections = RemoteResponseLayout.sections(items)
        let notice = try XCTUnwrap(RemoteActivityPresentation.conversationStatusNotice(
            session: noticeSession("failed"), messages: items, approvals: [], questions: []))
        let layout = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [],
                                                              hasTerminalNotice: notice.concludes(items, latestUser: nil))
        XCTAssertEqual(layout.folded.map(\.id), sections.map(\.id))
        XCTAssertEqual(layout.folded.count, 3)
        XCTAssertEqual(layout.folded.first?.message?.id, "preview")
        XCTAssertTrue(layout.visible.isEmpty)
        XCTAssertNil(layout.trailingAnswerID)

        let partial = try timingMessage("6", seconds: 6)
        let withAnswer = RemoteResponseLayout.processPresentation(in: RemoteResponseLayout.sections(items + [partial]),
            isInProgress: false, tools: [], hasTerminalNotice: true)
        XCTAssertEqual(withAnswer.folded.map(\.id), sections.map(\.id))
        XCTAssertEqual(withAnswer.visible.compactMap { $0.message?.id }, [partial.id])
        XCTAssertEqual(withAnswer.trailingAnswerID, withAnswer.visible.first?.id)
    }

    func testTerminalNoticeMatchesOnlyItsResponseOrLegacyUserTurn() throws {
        let notice = try XCTUnwrap(RemoteActivityPresentation.runFailureNotice(run: noticeSession("failed").run, messages: []))
        let currentUser = try activityFixture(id: "user", ordinal: "5", role: "user", runId: "r1")
        func reply(_ ordinal: String, runID: String?) throws -> [RemoteMessageItem] {
            [.message(try activityFixture(id: "reply", ordinal: ordinal, role: "assistant", runId: runID))]
        }
        XCTAssertFalse(try notice.concludes(reply("4", runID: nil), latestUser: currentUser))
        XCTAssertFalse(try notice.concludes(reply("6", runID: "older"), latestUser: currentUser))
        XCTAssertTrue(try notice.concludes(reply("6", runID: nil), latestUser: currentUser))
    }

    func testInlineErrorStaysVisibleWhenToolArrivesAfterIt() throws {
        let message = try activityFixture(id: "m", ordinal: "1", role: "assistant", runId: "r1")
        let blocks = try activityBlocks([("markdown", "Checking."), ("error", "Execution failed."), ("tool_input", "command")])
        let sections = [
            RemoteResponseSection(message: .message(message), blocks: blocks.prefix(2).map { RemoteResponseBlock(block: $0, messageId: message.id) }),
            RemoteResponseSection(message: nil, blocks: [RemoteResponseBlock(block: blocks[2], messageId: message.id)])
        ]
        let layout = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [])
        XCTAssertEqual(layout.folded.flatMap(\.blocks).map { $0.block.type }, ["markdown", "tool_input"])
        XCTAssertEqual(layout.visible.flatMap(\.blocks).map { $0.block.type }, ["error"])
        XCTAssertNil(layout.trailingAnswerID)

        let partial = try timingMessage("2", seconds: 2)
        let reply = RemoteResponseLayout.sections([partial])
        let withPartial = RemoteResponseLayout.processPresentation(in: [sections[1]] + reply + layout.visible,
                                                                   isInProgress: false, tools: [])
        XCTAssertEqual(withPartial.trailingAnswerID, reply.first?.id)
    }

    func testEmptyStreamFragmentsDoNotBreakTheFiveStepWindow() throws {
        let base = try activityFixture(id: "m", ordinal: "1", role: "assistant", runId: "run")
        var json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as! [String: Any]
        json["blocks"] = (1...8).flatMap { i in [
            ["blockId": "step-\(i)", "type": "tool_input"],
            ["blockId": "empty-\(i)", "type": "markdown", "text": "  "]
        ] }
        let first = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json))
        json["messageId"] = "next"
        json["blocks"] = [["blockId":"tail", "type":"thinking", "text":"live"]]
        let tail = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json))
        let sections = RemoteResponseLayout.sections([.message(first), .message(base), .message(tail)])
        XCTAssertEqual(sections.count, 1)
        let window = RemoteResponseLayout.window(sections[0].blocks.map(\.block), tools: [])
        XCTAssertEqual(window.earlierStepCount, 3)
        XCTAssertEqual(window.recent, [3, 4, 5, 6, 7, 8])
    }

    func testErrorBlockRemainsVisibleWhileOrdinaryStepsFold() throws {
        let blocks = try activityBlocks([("thinking", "analysis"), ("tool_input", "run"), ("error", "failure")])
        let work = RemoteResponseSection(message: nil, blocks: blocks.prefix(2).map { RemoteResponseBlock(block: $0, messageId: "m") })
        let error = RemoteResponseSection(message: nil, blocks: [RemoteResponseBlock(block: blocks[2], messageId: "m")])
        let layout = RemoteResponseLayout.processPresentation(in: [work, error], isInProgress: false, tools: [])
        XCTAssertEqual(layout.folded.flatMap(\.blocks).count, 2)
        XCTAssertEqual(layout.visible.flatMap(\.blocks).map { $0.block.type }, ["error"])
    }

    func testShenyangProjectionRetainsDesktopGroupAndBothThoughts() throws {
        let messages = try JSONDecoder().decode([RemoteMessage].self, from: Data(RemoteWeatherProjectionFixture.json.utf8))
        let sections = RemoteResponseLayout.sections(messages.map(RemoteMessageItem.message))
        XCTAssertEqual(sections.map(\.isActivity), [true, false])
        XCTAssertEqual(sections[0].blocks.map { $0.block.type }, ["thinking", "tool_input", "tool_input", "thinking"])
        let presentation = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [])
        XCTAssertEqual(presentation.folded.count, 1)
        XCTAssertEqual(presentation.folded[0].blocks.count, 4)
        XCTAssertEqual(presentation.visible.flatMap(\.blocks).map { $0.block.type }, ["markdown"])
        XCTAssertEqual(RemoteActivityPresentation.groupHeader(blocks: sections[0].blocks.map(\.block), tools: []),
                       "运行了 1 个命令、调用了 1 次工具")
        let allBlocks = messages.flatMap(\.blocks)
        for step in sections[0].blocks where step.block.type == "tool_input" {
            XCTAssertEqual(allBlocks.filter { $0.type == "tool_output" && $0.toolCallId == step.block.toolCallId }.count, 1)
        }
    }

    func testDesktopGroupHeaderNamesSingleStepAndIgnoresAuxiliaryWaits() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data(#"""
        [{"blockId":"think","type":"thinking","text":"reason"},
         {"blockId":"command","type":"tool_input","toolCallId":"command","toolName":"exec","text":"{\"description\":\"查询沈阳过去一周天气数据\"}"},
         {"blockId":"poll","type":"tool_input","toolCallId":"poll","toolName":"process","text":"{\"action\":\"poll\"}"}]
        """#.utf8))
        XCTAssertEqual(RemoteActivityPresentation.groupHeader(blocks: blocks, tools: []), "查询沈阳过去一周天气数据")
        XCTAssertEqual(RemoteActivityPresentation.groupHeader(blocks: Array(blocks.prefix(1)), tools: []), "深度思考")
    }

    func testIntermediateNoticeFoldsWithWorkBeforeFinalAnswer() throws {
        let blocks = try activityBlocks([
            ("tool_input", "生成图片"), ("tool_output", "超时"),
            ("notice", "本次生成超时，积分已退回。"),
            ("tool_input", "重试生成"), ("tool_output", "图片已生成"),
            ("markdown", "换成了 1970 年代复古印刷风格。")
        ])
        let process = RemoteActivityPresentation.activityBlockIndices(in: blocks)
        XCTAssertEqual(process, Set(0...4))
        XCTAssertEqual(blocks.indices.filter { !process.contains($0) }, [5])
        XCTAssertEqual(blocks[2].text, "本次生成超时，积分已退回。")
    }

    func testTrailingAndStandaloneNoticesStayVisibleLikeDesktop() throws {
        let blocks = try activityBlocks([
            ("tool_input", "生成图片"), ("tool_output", "已完成"),
            ("notice", "任务提示"), ("markdown", "最终回复"), ("notice", "末尾通知")
        ])
        XCTAssertEqual(RemoteActivityPresentation.activityBlockIndices(in: blocks), [0, 1])
        XCTAssertTrue(RemoteActivityPresentation.activityBlockIndices(in:
            try activityBlocks([("notice", "独立通知")])).isEmpty)
    }

    func testIntermediateErrorsRemainVisibleDuringFurtherWork() throws {
        let blocks = try activityBlocks([
            ("thinking", "思考"), ("error", "需要处理的错误"),
            ("notice", "过程提示"), ("tool_input", "继续执行"), ("markdown", "回复")
        ])
        XCTAssertEqual(RemoteActivityPresentation.activityBlockIndices(in: blocks), [0, 2, 3])
    }

    func testNoticeMovesIntoProcessWhenLaterWorkArrives() throws {
        let blocks = try activityBlocks([
            ("tool_output", "超时"), ("notice", "本次生成超时，积分已退回。"),
            ("tool_input", "重试生成")
        ])
        XCTAssertEqual(RemoteActivityPresentation.activityBlockIndices(in: Array(blocks.prefix(2))), [0])
        XCTAssertEqual(RemoteActivityPresentation.activityBlockIndices(in: blocks), [0, 1, 2])
    }

    private func activityBlocks(_ values: [(String, String)]) throws -> [RemoteContentBlock] {
        let data = try JSONSerialization.data(withJSONObject: values.enumerated().map { index, value in
            ["blockId": "block-\(index)", "type": value.0, "text": value.1]
        })
        return try JSONDecoder().decode([RemoteContentBlock].self, from: data)
    }

    func testHistoryTraversalContinuesBeyondEightSparseOrVisiblePages() {
        var history = RemoteHistoryPagination()
        // Page contents and rendered row counts deliberately do not determine
        // completion: only the authoritative cursor does.
        for index in 0..<24 {
            XCTAssertTrue(history.didLoad(cursor: "page-\(index)", next: "page-\(index + 1)"))
        }
        XCTAssertFalse(history.didLoad(cursor: "page-24", next: nil))
        XCTAssertFalse(history.isBlocked)
    }

    func testHistoryTraversalDetectsDirectAndLongCursorCycles() {
        var history = RemoteHistoryPagination()
        XCTAssertFalse(history.didLoad(cursor: "a", next: "a"))
        XCTAssertTrue(history.isBlocked)
        history.reset()
        XCTAssertTrue(history.didLoad(cursor: "a", next: "b"))
        XCTAssertTrue(history.didLoad(cursor: "b", next: "c"))
        XCTAssertFalse(history.didLoad(cursor: "c", next: "a"))
        XCTAssertTrue(history.isBlocked)
        history.reset()
        XCTAssertFalse(history.didLoad(cursor: "a", next: ""))
        XCTAssertFalse(history.isBlocked)
    }

    func testHistoryTransientRetriesAreBoundedAndProgressResetsFailures() {
        var history = RemoteHistoryPagination()
        XCTAssertEqual(history.retryDelay(), 2)
        XCTAssertEqual(history.retryDelay(), 4)
        XCTAssertEqual(history.retryDelay(), 8)
        XCTAssertNil(history.retryDelay())
        XCTAssertTrue(history.isBlocked)
        history.reset()
        XCTAssertEqual(history.retryDelay(), 2)
        XCTAssertTrue(history.didLoad(cursor: "a", next: "b"))
        XCTAssertEqual(history.retryDelay(), 2)
        XCTAssertFalse(history.isBlocked)
    }

    func testHistoryRetryDeadlineSurvivesOtherDetailWorkAndResetsOnProgress() {
        var history = RemoteHistoryPagination()
        XCTAssertEqual(history.retryDelay(now: 100), 2)
        XCTAssertEqual(history.retryRemaining(now: 100.5), 1.5)
        XCTAssertEqual(history.retryRemaining(now: 103), 0)
        XCTAssertEqual(history.retryDelay(now: 103), 4)
        XCTAssertEqual(history.retryRemaining(now: 104), 3)
        XCTAssertTrue(history.didLoad(cursor: "a", next: "b"))
        XCTAssertEqual(history.retryRemaining(now: 104), 0)
        _ = history.retryDelay(now: 105)
        history.reset()
        XCTAssertEqual(history.retryRemaining(now: 105), 0)
    }

    func testRepeatedInvalidHistoryCursorsCannotCauseUnboundedSnapshotRebuilds() {
        var history = RemoteHistoryPagination()
        for _ in 0..<3 {
            XCTAssertTrue(history.requestCursorReset())
            history.reset(preservingRecoveryBudget: true)
        }
        XCTAssertFalse(history.requestCursorReset())
        XCTAssertTrue(history.isBlocked)
        history.reset() // manual retry or another session
        XCTAssertTrue(history.requestCursorReset())
        history.reset(preservingRecoveryBudget: true)
        XCTAssertTrue(history.didLoad(cursor: "a", next: "b")) // actual progress
        for _ in 0..<3 { XCTAssertTrue(history.requestCursorReset()) }
        XCTAssertFalse(history.requestCursorReset())
    }

    func testDeletionAccessRequiresServerGuardEvenWithCurrentCapabilities() {
        let capabilities = RemoteTestFixture.capabilities(
            projectionVersions: [5],
            capabilityNames: ["question_response_v1", "session_delete_v1", "live_projections_v3"],
            sessionDeletion: .init(available: true, reason: nil)
        )
        XCTAssertEqual(RemoteSessionDeletionAccess.evaluate(
            networkAvailable: true, capabilities: capabilities,
            device: deletionDevice(), deletionGuard: nil
        ), .baselineUnavailable)
        XCTAssertEqual(RemoteSessionDeletionAccess.evaluate(
            networkAvailable: true, capabilities: capabilities,
            device: deletionDevice(), deletionGuard: .init(version: "12", runId: "run")
        ), .available)
    }

    func testDeletionAccessExplainsEachIndependentBlockingCondition() {
        let supported = RemoteTestFixture.capabilities(
            capabilityNames: ["session_delete_v1"], sessionDeletion: .init(available: true, reason: nil)
        )
        let baseline = RemoteSessionDeletionGuard(version: "12", runId: nil)
        let cases: [(Bool, RemoteCapabilities?, RemoteDesktopDevice?, RemoteSessionDeletionAccess)] = [
            (false, supported, deletionDevice(), .networkUnavailable),
            (true, nil, deletionDevice(), .serviceLoading),
            (true, RemoteTestFixture.capabilities(), deletionDevice(), .serviceUnsupported),
            (true, RemoteTestFixture.capabilities(capabilityNames: ["session_delete_v1"]), deletionDevice(), .serviceDisabled),
            (true, RemoteTestFixture.capabilities(capabilityNames: ["session_delete_v1"],
                sessionDeletion: .init(available: false, reason: "DELETION_DISABLED")), deletionDevice(), .serviceDisabled),
            (true, supported, nil, .deviceUnavailable),
            (true, supported, deletionDevice(supportsDeletion: false), .deviceUnsupported),
            (true, supported, deletionDevice(permissions: ["sessions:read"]), .controlDenied),
            (true, supported, deletionDevice(grantStatus: "revoked"), .controlDenied)
        ]
        for (network, capabilities, device, expected) in cases {
            let access = RemoteSessionDeletionAccess.evaluate(
                networkAvailable: network, capabilities: capabilities, device: device, deletionGuard: baseline
            )
            XCTAssertEqual(access, expected)
            XCTAssertNotNil(access.unavailableMessage)
        }
        XCTAssertNil(RemoteSessionDeletionAccess.available.unavailableMessage)
    }

    func testDeletionAccessAllowsOfflineComputerAndDoesNotDependOnMessageProjection() {
        for projection in [4, 5] {
            let capabilities = RemoteTestFixture.capabilities(
                projectionVersions: [projection], capabilityNames: ["session_delete_v1"],
                sessionDeletion: .init(available: true, reason: nil)
            )
            for connection in ["online", "offline"] {
                XCTAssertEqual(RemoteSessionDeletionAccess.evaluate(
                    networkAvailable: true, capabilities: capabilities,
                    device: deletionDevice(connectionStatus: connection),
                    deletionGuard: .init(version: "9007199254740993", runId: nil)
                ), .available)
            }
        }
    }

    func testDeletionPageFollowsOpaqueCursorsAndStopsCycles() {
        var visited = Set<String>()
        func next(_ cursor: String?) -> String? {
            RemoteSessionDeletionPage(items: [], nextCursor: cursor, serverTime: "")
                .nextUnseenCursor(&visited)
        }
        XCTAssertEqual(next("a+/="), "a+/=")
        XCTAssertEqual(next("b"), "b")
        XCTAssertNil(next("a+/="))
        XCTAssertNil(next(""))
        XCTAssertNil(next(nil))
        for index in 2..<199 { XCTAssertEqual(next(String(index)), String(index)) }
        XCTAssertNil(next("beyond-owner-limit"))
    }

    func testDeletionRequiresCurrentTokenAndDisplayedVersion() {
        let expiry = Date(timeIntervalSince1970: 1_800_000_000)
        func operation(version: String = "2", token: String = "token", canConfirm: Bool = true,
                       action: String = "stop_and_delete", state: String = "needs_confirmation") -> RemoteSessionDeletionOperation {
            RemoteSessionDeletionOperation(
                operationId: "op-1", sessionId: "session-1", deviceId: "desktop",
                deletionVersion: "1", stateVersion: version, state: state, reason: nil,
                action: "delete", canWithdraw: true, canConfirm: canConfirm,
                confirmation: .init(token: token, observedGuard: .init(version: "5", runId: "r"),
                                    requiredAction: action, expiresAt: RemoteCommandDate.string(expiry)),
                createdAt: nil, updatedAt: nil, completedAt: nil, retryAfterMs: nil
            )
        }
        let displayed = operation()
        let before = expiry.addingTimeInterval(-1)
        XCTAssertTrue(displayed.needsReview)
        XCTAssertEqual(displayed.pollDelay, 30)
        XCTAssertEqual(operation(state: "queued").pollDelay, 5)
        XCTAssertTrue(operation().matchesReview(displayed))
        XCTAssertFalse(operation(version: "3").matchesReview(displayed))
        XCTAssertFalse(operation(token: "changed").matchesReview(displayed))
        XCTAssertEqual(displayed.currentConfirmation(at: before)?.requiredAction, "stop_and_delete")
        XCTAssertNil(displayed.currentConfirmation(at: expiry))
        XCTAssertNil(operation(action: "unknown").currentConfirmation(at: before))
        XCTAssertNil(operation(token: "").currentConfirmation(at: before))
        XCTAssertNil(operation(state: "cancelled").currentConfirmation(at: before))
        XCTAssertNil(operation(state: "blocked").currentConfirmation(at: before))
        XCTAssertFalse(operation(canConfirm: false).matchesReview(displayed))
        XCTAssertTrue(operation(canConfirm: false).needsReview) // Can still withdraw.
        XCTAssertNil(operation(canConfirm: false).currentConfirmation(at: before))
    }

    func testArtifactCardsAndLinksDistinguishQuotaFromTemporaryTransferFailures() {
        let groups = [
            ("remote.delivery.limit", ["ARTIFACT_COUNT_LIMIT", "TASK_FILE_QUOTA_EXCEEDED",
                "ACCOUNT_FILE_QUOTA_EXCEEDED", "ACCOUNT_FILE_COUNT_LIMIT", "UPLOAD_DAILY_QUOTA_EXCEEDED",
                "UNBOUND_FILE_QUOTA_EXCEEDED"]),
            ("remote.delivery.transferBusy", ["FILE_TRANSFER_BUSY"]),
            ("remote.delivery.sourceChanged", ["FILE_SOURCE_CHANGED"]),
            ("artifact.status.syncUnavailable", ["FILE_INSPECTION_UNAVAILABLE", "FILE_LIMIT_SERVICE_UNAVAILABLE",
                "NOS_PRIVATE_STORAGE_UNAVAILABLE"])
        ]
        for (key, reasons) in groups {
            for reason in reasons {
                let padded = " " + reason + " "
                let link = RemoteMarkdownArtifactLinkContext.Availability.remoteFile("desktop_only", reason: padded)
                XCTAssertEqual(link.linkFeedback, L10n.text(key))
                XCTAssertEqual(RemoteConversationArtifacts.statusText(availability: "desktop_only", reason: padded), L10n.text(key))
                XCTAssertNil(RemoteConversationArtifacts.statusText(availability: " READY ", reason: padded))
                XCTAssertNil(RemoteConversationArtifacts.statusText(availability: "deleted", reason: padded))
                XCTAssertEqual(RemoteMarkdownArtifactLinkContext.Availability.remoteFile("missing", reason: padded), .unavailable)
            }
        }
    }

    func testPermanentFileErrorsDoNotSuggestWaitingForSnapshotPublication() {
        let statuses = [
            "FILE_TYPE_NOT_ALLOWED": "remote.delivery.unsupported",
            "FILE_CONTENT_INVALID": "remote.delivery.invalidContent",
            "FILE_TOO_LARGE": "remote.delivery.limit",
            "FINAL_SNAPSHOT_UNAVAILABLE": "remote.delivery.snapshotUnavailable",
            "UPLOAD_FAILED": "artifact.status.syncUnavailable"
        ]
        for (reason, key) in statuses {
            XCTAssertEqual(RemoteConversationArtifacts.statusText(availability: "desktop_only", reason: reason), L10n.text(key))
            XCTAssertNil(RemoteConversationArtifacts.statusText(availability: "ready", reason: reason))
        }
    }

    func testBusyMessageAndMetadataRetriesHonorServerAdvice() throws {
        let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data(#"{"retryAfterMs":31250}"#.utf8))
        let error = RemoteAPIError.server(status: 429, code: 47011, message: "", details: details)
        XCTAssertEqual(RemoteSessionService.readRetryDelay(for: error, attempt: 1), 31.25)
        let overloaded = RemoteAPIError.server(status: 503, code: 47003, message: "", details: details)
        XCTAssertEqual(RemoteSessionService.readRetryDelay(for: overloaded, attempt: 1), 31.25)
        var pagination = RemoteHistoryPagination()
        XCTAssertEqual(pagination.retryDelay(now: 1, minimum: 31.25), 31.25)
        XCTAssertEqual(pagination.retryRemaining(now: 31), 1.25)
        let busy = RemoteAPIError.server(status: 409, code: 47004, message: "resend", details: nil)
        XCTAssertNil(RemoteSessionService.readRetryDelay(for: busy, attempt: 0))
        XCTAssertEqual(busy.errorDescription, L10n.text("remote.session.busy"))
    }

    func testDeletionActiveRunAndTerminalOperationStates() {
        XCTAssertFalse(RemoteSessionDeletionAccess.isRunActive(nil))
        for active in [
            "starting", "queued", "running", "cancelling", "reconciling",
            "waiting_user", "waiting_approval", "waiting_local"
        ] {
            let run = RemoteSessionRun(
                runId: "run-1", status: active, statusVersion: "1",
                startedAt: nil, finishedAt: nil, error: nil
            )
            XCTAssertTrue(RemoteSessionDeletionAccess.isRunActive(run), "Expected \(active) to be active")
        }
        for terminal in ["succeeded", "failed", "cancelled", "interrupted"] {
            let run = RemoteSessionRun(
                runId: "run-1", status: terminal, statusVersion: "1",
                startedAt: nil, finishedAt: nil, error: nil
            )
            XCTAssertFalse(RemoteSessionDeletionAccess.isRunActive(run), "Expected \(terminal) to be inactive")
        }

        for state in ["completed", "cancelled", "failed", "expired"] {
            let operation = RemoteSessionDeletionOperation(
                operationId: "op-1", sessionId: "session-1", deviceId: "desktop",
                deletionVersion: "1", stateVersion: "2", state: state, reason: nil,
                action: "delete", canWithdraw: false, canConfirm: false,
                confirmation: nil, createdAt: nil, updatedAt: nil, completedAt: nil, retryAfterMs: nil
            )
            XCTAssertTrue(operation.isTerminal, "Expected \(state) to be terminal")
        }
        for state in ["queued", "running", "reconciling", "needs_confirmation", "blocked"] {
            let operation = RemoteSessionDeletionOperation(
                operationId: "op-1", sessionId: "session-1", deviceId: "desktop",
                deletionVersion: "1", stateVersion: "2", state: state, reason: nil,
                action: "delete", canWithdraw: true, canConfirm: state == "needs_confirmation",
                confirmation: nil, createdAt: nil, updatedAt: nil, completedAt: nil, retryAfterMs: nil
            )
            XCTAssertFalse(operation.isTerminal, "Expected \(state) to be non-terminal")
        }
    }

    private func deletionDevice(
        supportsDeletion: Bool = true, permissions: [String] = ["sessions:read", "sessions:control"],
        grantStatus: String = "active", connectionStatus: String = "online"
    ) -> RemoteDesktopDevice {
        RemoteDesktopDevice(
            deviceId: "desktop", name: "Desktop", hostName: nil, instanceLabel: "",
            platform: "macos", appVersion: "1.0", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: connectionStatus, connectionBlockReason: nil, lastSeenAt: nil,
            remoteEnabled: true, syncStatus: "synced", capabilities: supportsDeletion ? ["session_delete_v1"] : [],
            grant: .init(grantId: "grant", status: grantStatus, permissions: permissions)
        )
    }

    func testRateLimitedSnapshotHonorsServerWaitAndBoundsSilentRetries() {
        let key = RemoteSnapshotRetryCoordinator.Key(sessionId: "s", generation: 1)
        let intent = RemoteSnapshotRetryCoordinator.Intent(resubscribe: false, silent: true)
        var scheduled: [(TimeInterval, () -> Void)] = []
        var retries: [RemoteSnapshotRetryCoordinator.Intent] = []
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { scheduled.append(($0, $1)) }, retry: { _, intent in retries.append(intent) }
        )
        for wait in [nil, 12_000, 0] as [Int?] {
            XCTAssertTrue(coordinator.waitForRateLimit(for: key, retryAfterMs: wait, intent: intent))
            XCTAssertTrue(coordinator.coalesceIfWaiting(for: key, intent: intent))
            scheduled.last?.1()
        }
        XCTAssertFalse(coordinator.waitForRateLimit(for: key, retryAfterMs: nil, intent: intent))
        XCTAssertEqual(scheduled.map { $0.0 }, [2, 12, 8])
        XCTAssertEqual(retries, [intent, intent, intent])
        coordinator.resetRateLimitBudget()
        XCTAssertTrue(coordinator.waitForRateLimit(for: key, retryAfterMs: nil, intent: intent))
        XCTAssertEqual(scheduled.last?.0, 2)
        XCTAssertTrue(coordinator.coalesceIfWaiting(for: key, intent: .init(preservingHistory: false)))
        scheduled.last?.1()
        XCTAssertEqual(retries.last, .init(preservingHistory: false))
    }

    func testRateLimitedSnapshotDoesNotCarryRetriesIntoNextSession() {
        var scheduled: [(TimeInterval, () -> Void)] = []
        var fired: [RemoteSnapshotRetryCoordinator.Key] = []
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { scheduled.append(($0, $1)) }, retry: { key, _ in fired.append(key) }
        )
        let first = RemoteSnapshotRetryCoordinator.Key(sessionId: "first", generation: 1)
        let next = RemoteSnapshotRetryCoordinator.Key(sessionId: "second", generation: 2)
        XCTAssertTrue(coordinator.waitForRateLimit(for: first, retryAfterMs: nil, intent: .init()))
        scheduled[0].1()
        XCTAssertTrue(coordinator.waitForRateLimit(for: first, retryAfterMs: nil, intent: .init()))
        coordinator.cancel()
        XCTAssertTrue(coordinator.waitForRateLimit(for: next, retryAfterMs: nil, intent: .init()))
        XCTAssertEqual(scheduled.map { $0.0 }, [2, 4, 2])
        scheduled[1].1()
        XCTAssertTrue(coordinator.isWaiting(for: next))
        scheduled[2].1()
        XCTAssertEqual(fired, [first, next])
    }

    func testSnapshotSyncingBurstSharesOneServerRetryDeadline() {
        let key = RemoteSnapshotRetryCoordinator.Key(sessionId: "new-session", generation: 1)
        var scheduled: [(TimeInterval, () -> Void)] = []
        var retries: [RemoteSnapshotRetryCoordinator.Key] = []
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { scheduled.append(($0, $1)) }, retry: { key, _ in retries.append(key) }
        )
        coordinator.wait(for: key, retryAfterMs: 2000, intent: .init())
        for _ in 0..<100 {
            XCTAssertTrue(coordinator.coalesceIfWaiting(for: key, intent: .init()))
            coordinator.wait(for: key, retryAfterMs: 2000, intent: .init())
        }
        XCTAssertEqual(scheduled.count, 1)
        XCTAssertEqual(scheduled[0].0, 2)
        XCTAssertTrue(retries.isEmpty)
        scheduled[0].1()
        XCTAssertEqual(retries, [key])
        XCTAssertFalse(coordinator.isWaiting(for: key))
        // A recovered snapshot must not leave a timer or block subsequent normal reads.
        XCTAssertFalse(coordinator.coalesceIfWaiting(for: key, intent: .init()))
        scheduled[0].1()
        XCTAssertEqual(retries.count, 1)
    }

    func testSnapshotStillSyncingSchedulesNextRetryAfterPreviousRetryFires() {
        let key = RemoteSnapshotRetryCoordinator.Key(sessionId: "session", generation: 1)
        var scheduled: [(TimeInterval, () -> Void)] = []
        var retries = 0
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { scheduled.append(($0, $1)) }, retry: { _, _ in retries += 1 }
        )
        coordinator.wait(for: key, retryAfterMs: 2000, intent: .init())
        scheduled[0].1()
        coordinator.wait(for: key, retryAfterMs: 3000, intent: .init())
        XCTAssertEqual(scheduled.count, 2)
        XCTAssertEqual(scheduled[1].0, 3)
        scheduled[0].1() // A stale callback cannot consume the new retry.
        XCTAssertTrue(coordinator.isWaiting(for: key))
        XCTAssertEqual(retries, 1)
        scheduled[1].1()
        XCTAssertEqual(retries, 2)
    }

    func testSnapshotRetryMergesSubscriptionAndHistoryInvalidationRequirements() {
        let key = RemoteSnapshotRetryCoordinator.Key(sessionId: "session", generation: 1)
        var scheduled: [() -> Void] = []
        var intent: RemoteSnapshotRetryCoordinator.Intent?
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { _, work in scheduled.append(work) }, retry: { _, value in intent = value }
        )
        coordinator.wait(for: key, retryAfterMs: 2000,
                         intent: .init(resubscribe: false, preservingHistory: true))
        XCTAssertTrue(coordinator.coalesceIfWaiting(
            for: key, intent: .init(resubscribe: true, preservingHistory: false)))
        XCTAssertTrue(coordinator.coalesceIfWaiting(
            for: key, intent: .init(resubscribe: false, preservingHistory: true)))
        scheduled[0]()
        XCTAssertEqual(intent, .init(resubscribe: true, preservingHistory: false))
    }

    func testSnapshotRetryCancellationDropsWorkAfterClosePauseOrRevocation() {
        let key = RemoteSnapshotRetryCoordinator.Key(sessionId: "session", generation: 1)
        var scheduled: [() -> Void] = []
        var retries = 0
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { _, work in scheduled.append(work) }, retry: { _, _ in retries += 1 }
        )
        coordinator.wait(for: key, retryAfterMs: 2000, intent: .init())
        coordinator.cancel()
        scheduled[0]()
        XCTAssertEqual(retries, 0)
        XCTAssertFalse(coordinator.isWaiting(for: key))
    }

    func testSnapshotRetryIsScopedToSessionAndDetailGeneration() {
        let old = RemoteSnapshotRetryCoordinator.Key(sessionId: "session", generation: 1)
        let reopened = RemoteSnapshotRetryCoordinator.Key(sessionId: "session", generation: 2)
        let other = RemoteSnapshotRetryCoordinator.Key(sessionId: "other", generation: 1)
        var scheduled: [() -> Void] = []
        var retries: [RemoteSnapshotRetryCoordinator.Key] = []
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { _, work in scheduled.append(work) }, retry: { key, _ in retries.append(key) }
        )
        coordinator.wait(for: old, retryAfterMs: 2000, intent: .init())
        XCTAssertFalse(coordinator.coalesceIfWaiting(for: other, intent: .init()))
        XCTAssertFalse(coordinator.coalesceIfWaiting(for: reopened, intent: .init()))
        coordinator.wait(for: reopened, retryAfterMs: 2000, intent: .init())
        scheduled[0]()
        XCTAssertTrue(retries.isEmpty)
        XCTAssertTrue(coordinator.isWaiting(for: reopened))
        scheduled[1]()
        XCTAssertEqual(retries, [reopened])
    }

    func testSnapshotRetryHonorsLongServerDelayAndHandlesMissingOrInvalidDelay() {
        var delays: [TimeInterval] = []
        let coordinator = RemoteSnapshotRetryCoordinator(
            schedule: { delay, _ in delays.append(delay) }, retry: { _, _ in }
        )
        for delay in [nil, 0, -100, 2000, 12000] as [Int?] {
            coordinator.cancel()
            coordinator.wait(for: .init(sessionId: "session", generation: 1),
                             retryAfterMs: delay, intent: .init())
        }
        XCTAssertEqual(delays, [1, 0.5, 0.5, 2, 12])
    }

    func testSessionListTimeUsesLocalYearAndStableFormat() {
        let cases: [(String, String, String, String)] = [
            ("2026-01-02T01:04:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "01/02 09:04"),
            ("2025-10-19T07:19:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "2025/10/19 15:19"),
            ("2027-01-02T01:04:00Z", "2026-10-23T00:00:00Z", "Asia/Shanghai", "2027/01/02 09:04"),
            ("2025-12-31T16:30:00Z", "2026-01-01T01:00:00Z", "Asia/Shanghai", "01/01 00:30"),
            ("2025-12-31T15:59:00Z", "2025-12-31T16:01:00Z", "Asia/Shanghai", "2025/12/31 23:59"),
            ("2026-01-01T00:30:00Z", "2026-01-01T07:00:00Z", "America/Los_Angeles", "12/31 16:30"),
            ("2024-02-29T12:00:00Z", "2026-10-23T00:00:00Z", "UTC", "2024/02/29 12:00")
        ]
        let parser = ISO8601DateFormatter()
        for (date, now, zone, expected) in cases {
            XCTAssertEqual(RemoteSessionTimeFormatter.string(
                from: parser.date(from: date)!, now: parser.date(from: now)!,
                timeZone: TimeZone(identifier: zone)!), expected)
        }
    }

    func testCreditExhaustionRecognizesLegacyPurchaseLink() {
        XCTAssertTrue(RemoteCreditExhaustion.matches("积分额度已用完，请升级套餐后继续使用。[立即升级/充值](https://lobsterai.youdao.com/portal#/pricing)"))
        XCTAssertTrue(RemoteCreditExhaustion.matches("执行出错\nmodelSource: lobsterai-plan\nrawErrorPreview: 免费额度已用完，请升级套餐"))
        XCTAssertTrue(RemoteCreditExhaustion.matches("Credits exhausted. Please upgrade.\nmodelSource: lobsterai-plan"))
        XCTAssertTrue(RemoteCreditExhaustion.matches("Your credits have been used up. Upgrade your plan to continue.\n\n[Upgrade or recharge](https://lobsterai.youdao.com/portal#/pricing)"))
    }

    func testCreditExhaustionDoesNotRedirectUnrelatedErrors() {
        XCTAssertFalse(RemoteCreditExhaustion.matches("请求超时，请重试"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("积分额度已用完\nmodelSource: custom-provider"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("rate limit exceeded\nmodelSource: lobsterai-plan"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("\n"))
    }

    func testCreditExhaustionRequiresLobsterPlanEvidence() {
        XCTAssertFalse(RemoteCreditExhaustion.matches("Credits exhausted. Please upgrade."))
        XCTAssertFalse(RemoteCreditExhaustion.matches("积分额度已用完\nprovider: other-provider"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("积分额度已用完 [购买](https://lobsterai.youdao.com.example.org/portal#/pricing)"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("积分额度已用完 [购买](https://lobsterai.youdao.com/portal#/pricing)\nmodelSource: custom-provider"))
        XCTAssertFalse(RemoteCreditExhaustion.matches("请求超时\nmodelSource: lobsterai-plan\nmodel: credits exhausted"))
        XCTAssertTrue(RemoteCreditExhaustion.matches("  积分已用尽  \r\n modelSource: lobsterai-plan "))
    }

    private func modelDraftRequest(sessionId: String = "session", mode: RemoteInputModelMode = .selected) -> RemoteInputPreparationRequest {
        RemoteInputPreparationRequest(
            preparationId: "preparation-\(sessionId)", inputSchemaVersion: 2,
            purpose: "send_message", draftId: "draft", sessionId: sessionId,
            expectedControlVersion: "1", expectedInputVersion: "9",
            input: RemotePreparationInput(
                text: "Continue", agent: nil,
                model: RemotePreparationModel(mode: mode, modelRef: "selected", expectedVersion: "1"),
                options: RemotePreparationOptions(thinkingLevel: "high"), attachments: []
            )
        )
    }

    private func modelDraftSubmission() -> RemoteSessionModelDraftSubmissions {
        var state = RemoteSessionModelDraftSubmissions()
        state.begin(modelDraftRequest())
        state.bind(preparationId: "preparation-session", commandId: "command")
        return state
    }

    private func consumeModelDraft(
        _ state: inout RemoteSessionModelDraftSubmissions, version: String? = "10",
        modelRef: String = "desktop-new-model", thinking: String? = "high",
        commands: Set<String> = [], sessionId: String = "session"
    ) -> Bool {
        state.consumeIfSynced(
            sessionId: sessionId, inputVersion: version,
            inputModel: RemoteInputModel(modelRef: modelRef, version: "1", source: "subscription",
                                         displayName: modelRef, providerLabel: nil, thinkingLevel: thinking),
            userCommandIds: commands
        )
    }

    func testModelDraftWaitsForApplicationAndSyncedSession() {
        var state = modelDraftSubmission()
        for status: RemoteLocalCommandStatus in [.queuedLocal, .submitting, .accepted, .received, .reconciling] {
            state.observe(commandId: "command", status: status)
            XCTAssertFalse(consumeModelDraft(&state))
        }
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state, version: nil))
        XCTAssertFalse(consumeModelDraft(&state, version: "invalid"))
        XCTAssertFalse(consumeModelDraft(&state, version: "8"))
        XCTAssertFalse(consumeModelDraft(&state, version: "9"))
        XCTAssertTrue(consumeModelDraft(&state))
        XCTAssertFalse(consumeModelDraft(&state)) // Consumption is one-shot.
    }

    func testModelDraftSameModelAndThinkingNeedsNoVersionAdvance() {
        var state = modelDraftSubmission()
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state, version: "9", modelRef: "selected", thinking: "off"))
        XCTAssertTrue(consumeModelDraft(&state, version: "9", modelRef: "selected"))
    }

    func testModelDraftCorrelatedMessageConfirmsLostCommandResponse() {
        var state = modelDraftSubmission()
        XCTAssertFalse(consumeModelDraft(&state, commands: ["other-command"]))
        XCTAssertTrue(consumeModelDraft(&state, commands: ["command"]))
    }

    func testModelDraftApplicationBeforeSnapshotAndSnapshotBeforeApplication() {
        var state = modelDraftSubmission()
        XCTAssertFalse(consumeModelDraft(&state))
        state.observe(commandId: "command", status: .applied)
        XCTAssertTrue(consumeModelDraft(&state))
        state = modelDraftSubmission()
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state, version: "9"))
        XCTAssertTrue(consumeModelDraft(&state))
    }

    func testModelDraftRejectedAndExpiredKeepSelectionForRetry() {
        for status: RemoteLocalCommandStatus in [.rejected, .expired] {
            var state = modelDraftSubmission()
            state.observe(commandId: "command", status: status)
            XCTAssertFalse(consumeModelDraft(&state, commands: ["command"]))
            state.begin(modelDraftRequest())
            state.bind(preparationId: "preparation-session", commandId: "retry")
            state.observe(commandId: "command", status: .applied)
            XCTAssertFalse(consumeModelDraft(&state))
            state.observe(commandId: "retry", status: .applied)
            XCTAssertTrue(consumeModelDraft(&state))
        }
    }

    func testModelDraftLaterModelOrThinkingEditSurvivesOldCompletion() {
        var state = modelDraftSubmission()
        state.selectionChanged(sessionId: "session")
        // Re-selecting the same model is still a new user intent.
        state.bind(preparationId: "preparation-session", commandId: "command")
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state, commands: ["command"]))
    }

    func testModelDraftIsScopedToSessionAndIgnoresKeepSession() {
        var state = modelDraftSubmission()
        state.selectionChanged(sessionId: "other-session")
        state.observe(commandId: "other-command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state))
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state, sessionId: "other-session"))
        XCTAssertTrue(consumeModelDraft(&state))
        state.begin(modelDraftRequest(mode: .keepSession))
        state.bind(preparationId: "preparation-session", commandId: "command")
        state.observe(commandId: "command", status: .applied)
        XCTAssertFalse(consumeModelDraft(&state))
    }

    private func historySession(device: String, agent: String, name: String? = nil) throws -> RemoteSessionSummary {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(Self.snapshot().session)
        ) as? [String: Any])
        json["deviceId"] = device
        json["agent"] = ["agentId": agent, "name": name ?? agent,
                         "kind": "anonymous", "version": "1", "state": "available"]
        return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testAgentCatalogDrainsMalformedShortAndDuplicatePagesWithoutCrossingIdentities() throws {
        let original = try historySession(device: "d1", agent: "a", name: "Same")
        var template = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any])
        func rows(_ range: Range<Int>, agent: String) -> [[String: Any]] {
            range.map { index in
                template["sessionId"] = "\(agent)-\(index)"
                template["agent"] = ["agentId": agent, "name": "Same", "kind": "owned",
                                     "version": "1", "state": "available"]
                return template
            }
        }
        let partitions: [[[String: Any]]] = [
            [["sessionId": "bad"]], rows(0..<4, agent: "a"), rows(0..<30, agent: "b"),
            rows(29..<70, agent: "b"), rows(70..<120, agent: "b"), rows(4..<5, agent: "a")
        ]
        let pages = try partitions.enumerated().map { index, rows in
            var page: [String: Any] = ["items": rows, "serverTime": "1"]
            if index + 1 < partitions.count { page["nextCursor"] = String(index + 1) }
            return try JSONDecoder().decode(RemoteSessionListResponse.self, from: JSONSerialization.data(withJSONObject: page))
        }
        for (id, count) in [("a", 5), ("b", 120)] {
            var cursor: String?
            var loaded: [RemoteSessionSummary] = []
            var requests: [Int] = []
            repeat {
                RemoteSessionListResponse.readWindow(keeping: loaded, after: cursor) { value, reply in
                    let index = value.flatMap(Int.init) ?? 0
                    requests.append(index)
                    let page = pages[index]
                    let matches = page.items.filter {
                        RemoteDrawerAgentAttribution.belongs($0, to: id, defaultAgentId: "main", supportsMultiAgent: true)
                    }
                    reply(Result<RemoteSessionListResponse, NSError>.success(
                        .init(items: matches, nextCursor: page.nextCursor, serverTime: page.serverTime)))
                } completion: { result in
                    guard case .success(let window) = result else { return XCTFail("Expected a catalog page") }
                    loaded = window.items
                    cursor = window.nextCursor
                }
            } while cursor != nil && requests.count <= pages.count
            XCTAssertEqual(requests, Array(pages.indices))
            XCTAssertEqual(loaded.map(\.sessionId), (0..<count).map { "\(id)-\($0)" })
        }
    }

    func testHistoryAgentsSurviveEmptyAndFilteredPages() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [historySession(device: "computer", agent: "app")])
        filters.observe([]) // Clearing the list while changing the filter.
        XCTAssertEqual(filters.names(on: "computer"), ["app": "app"])
        filters.observe(try [historySession(device: "computer", agent: "main")])
        XCTAssertEqual(filters.names(on: "computer"), ["app": "app", "main": "main"])
        filters.observe([]) // A successful query with no matching tasks.
        XCTAssertEqual(filters.names(on: "computer").count, 2)
    }

    func testHistoryAgentsAccumulatePagesAndKeepComputersSeparate() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [historySession(device: "first", agent: "app")])
        filters.observe(try [historySession(device: "first", agent: "older")])
        filters.observe(try [historySession(device: "second", agent: "app", name: "Other app")])
        filters.observe(try [historySession(device: "first", agent: "app", name: "Renamed")])
        XCTAssertEqual(filters.names(on: "first"), ["app": "Renamed", "older": "older"])
        XCTAssertEqual(filters.names(on: "second"), ["app": "Other app"])
        XCTAssertTrue(filters.names(on: "unknown").isEmpty)
    }

    func testHistoryAgentsClearOnAccessLossAndBrowsingReset() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [historySession(device: "first", agent: "app"),
                             historySession(device: "second", agent: "older")])
        filters.retainDevices(["second"])
        XCTAssertTrue(filters.names(on: "first").isEmpty)
        XCTAssertEqual(filters.names(on: "second"), ["older": "older"])
        filters = RemoteHistoryAgentFilters()
        XCTAssertTrue(filters.names(on: "second").isEmpty)
    }

    func testHistoryAgentDirectRevocationDoesNotAffectOtherComputers() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [historySession(device: "first", agent: "app"),
                             historySession(device: "second", agent: "app")])
        filters.removeDevice("first")
        filters.removeDevice("unknown")
        XCTAssertTrue(filters.names(on: "first").isEmpty)
        XCTAssertEqual(filters.names(on: "second"), ["app": "app"])
    }

    func testHistoryAgentMissingMetadataDoesNotEraseDiscoveredOptions() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [historySession(device: "first", agent: "app")])
        var json = try XCTUnwrap(JSONSerialization.jsonObject(
            with: JSONEncoder().encode(Self.snapshot().session)
        ) as? [String: Any])
        json["deviceId"] = "first"
        json.removeValue(forKey: "agent")
        let legacy = try JSONDecoder().decode(
            RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json)
        )
        filters.observe([legacy])
        XCTAssertEqual(filters.names(on: "first"), ["app": "app"])
    }

    func testHistoryAgentsRemoveAndRetainPruneDeletedAgentsPerDevice() throws {
        var filters = RemoteHistoryAgentFilters()
        filters.observe(try [
            historySession(device: "first", agent: "main"),
            historySession(device: "first", agent: "deleted"),
            historySession(device: "second", agent: "deleted"),
        ])
        filters.removeAgents(["deleted"], on: "first")
        XCTAssertEqual(filters.names(on: "first"), ["main": "main"])
        XCTAssertEqual(filters.names(on: "second"), ["deleted": "deleted"])

        filters.observe(try [historySession(device: "first", agent: "stale")])
        filters.retainAgents(["main"], on: "first")
        XCTAssertEqual(filters.names(on: "first"), ["main": "main"])
        XCTAssertEqual(filters.names(on: "second"), ["deleted": "deleted"])

        filters.retainAgents([], on: "second")
        XCTAssertTrue(filters.names(on: "second").isEmpty)
    }

    func testSlowPreparationUsesServerValidityBeyondThirtySeconds() throws {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation", now: 100)
        let receipt = try preparationReceipt(expiresAt: "2026-10-20T00:01:30Z")
        lifecycle.updateDeadline(receipt, generation: generation, now: 101)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 130), 61)
        XCTAssertTrue(lifecycle.beginPoll(generation))
        lifecycle.endPoll(generation)
        XCTAssertTrue(lifecycle.finish(generation))
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 140), 0)
    }

    func testPreparationRenewalsCannotExtendForegroundWaitIndefinitely() throws {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation", now: 100)
        let receipt = try preparationReceipt(expiresAt: "2026-10-20T01:00:00Z")
        lifecycle.updateDeadline(receipt, generation: generation, now: 101)
        lifecycle.updateDeadline(receipt, generation: generation, now: 210)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 210), 10)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 220), 0)
    }

    func testStaleAndInvalidReceiptsCannotExtendPreparationWait() throws {
        var lifecycle = RemoteInputPreparationLifecycle()
        let old = lifecycle.begin("preparation", now: 100)
        let current = lifecycle.begin("retry", now: 110)
        let oldReceipt = try preparationReceipt(expiresAt: "2026-10-20T01:00:00Z")
        lifecycle.updateDeadline(oldReceipt, generation: old, now: 120)
        lifecycle.updateDeadline(oldReceipt, generation: current, now: 120)
        let invalid = try preparationReceipt(id: "retry", expiresAt: "invalid")
        lifecycle.updateDeadline(invalid, generation: current, now: 120)
        XCTAssertEqual(lifecycle.remainingWait(current, now: 130), 10)
    }

    func testPreparationWithoutReceiptRetainsThirtySecondLimit() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation", now: 100)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 129), 1)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 130), 0)
        XCTAssertTrue(lifecycle.finish(generation))
        XCTAssertFalse(lifecycle.beginPoll(generation))
    }

    func testExtendedPreparationInvalidationDoesNotAffectRetryDeadline() throws {
        var lifecycle = RemoteInputPreparationLifecycle()
        let original = lifecycle.begin("preparation", now: 100)
        let receipt = try preparationReceipt(expiresAt: "2026-10-20T01:00:00Z")
        lifecycle.updateDeadline(receipt, generation: original, now: 101)
        lifecycle.invalidate() // Background, logout, or sync-target change.
        let retry = lifecycle.begin("preparation", now: 110)
        lifecycle.updateDeadline(receipt, generation: original, now: 120)
        XCTAssertEqual(lifecycle.remainingWait(original, now: 120), 0)
        XCTAssertEqual(lifecycle.remainingWait(retry, now: 120), 20)
    }

    func testExpiredAndTerminalReceiptsDoNotExtendWait() throws {
        for status in ["failed", "cancelled", "expired", "invalidated", "bound"] {
            var lifecycle = RemoteInputPreparationLifecycle()
            let generation = lifecycle.begin("preparation", now: 100)
            let receipt = try preparationReceipt(
                expiresAt: "2026-10-20T01:00:00Z", status: status
            )
            lifecycle.updateDeadline(receipt, generation: generation, now: 101)
            XCTAssertEqual(lifecycle.remainingWait(generation, now: 130), 0, status)
        }
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation", now: 100)
        let expired = try preparationReceipt(expiresAt: "2026-10-19T23:59:59Z")
        lifecycle.updateDeadline(expired, generation: generation, now: 101)
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 130), 0)
    }

    func testReceiptAtTimeoutBoundaryKeepsPersistenceGatedPollAlive() throws {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation", now: 100)
        XCTAssertTrue(lifecycle.beginPoll(generation))
        let ready = try preparationReceipt(expiresAt: "2026-10-20T00:01:00Z", status: "ready")
        lifecycle.updateDeadline(ready, generation: generation, now: 129)
        // Storage has not completed when the original timeout fires.
        XCTAssertEqual(lifecycle.remainingWait(generation, now: 130), 59)
        XCTAssertFalse(lifecycle.beginPoll(generation))
        lifecycle.endPoll(generation)
        XCTAssertTrue(lifecycle.finish(generation))
        XCTAssertFalse(lifecycle.finish(generation))
    }

    private func preparationReceipt(
        id: String = "preparation", expiresAt: String, status: String = "preparing"
    ) throws -> RemoteInputPreparationReceipt {
        let data = try JSONSerialization.data(withJSONObject: [
            "preparationId": id, "status": status, "statusVersion": "1",
            "expiresAt": expiresAt, "serverTime": "2026-10-20T00:00:00Z"
        ])
        return try JSONDecoder().decode(RemoteInputPreparationReceipt.self, from: data)
    }

    func testPreparationNotificationDuringReceiptSaveDoesNotStartAnotherPoll() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("text-or-uploaded-attachments")
        XCTAssertTrue(lifecycle.beginPoll(generation))
        // HTTP has returned, but the recovery-store completion is still pending.
        XCTAssertFalse(lifecycle.beginPoll(generation))
        lifecycle.endPoll(generation)
        var commands = 0
        if lifecycle.finish(generation) { commands += 1 }
        // A queued notification and an already delivered duplicate ready cannot submit.
        XCTAssertFalse(lifecycle.beginPoll(generation))
        if lifecycle.finish(generation) { commands += 1 }
        XCTAssertEqual(commands, 1)
    }

    func testPreparingReceiptAllowsFurtherPollingUntilReady() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation")
        for _ in 0..<3 {
            XCTAssertTrue(lifecycle.beginPoll(generation))
            lifecycle.endPoll(generation)
            XCTAssertTrue(lifecycle.isCurrent(generation))
        }
        XCTAssertTrue(lifecycle.finish(generation))
        XCTAssertNil(lifecycle.activeId)
        XCTAssertFalse(lifecycle.isCurrent(generation))
    }

    func testLatePreparationFailureCannotOverwriteAcceptedCommand() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let generation = lifecycle.begin("preparation")
        XCTAssertTrue(lifecycle.finish(generation)) // Direct ready response is also valid.
        var submissionAccepted = true
        var failureCount = 0
        // Network error, storage error, and timeout all arrive after ready consumption.
        for _ in 0..<3 where lifecycle.isCurrent(generation) {
            submissionAccepted = false
            failureCount += 1
        }
        XCTAssertTrue(submissionAccepted)
        XCTAssertEqual(failureCount, 0)
    }

    func testPreparationTimeoutDuringSaveIgnoresLateCompletionAndAllowsRetry() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let old = lifecycle.begin("first")
        XCTAssertTrue(lifecycle.beginPoll(old))
        XCTAssertTrue(lifecycle.finish(old)) // Timeout or failure while saving.
        let retry = lifecycle.begin("retry")
        XCTAssertTrue(lifecycle.beginPoll(retry))
        // Old persistence completion must not release the retry's poll or consume it.
        lifecycle.endPoll(old)
        XCTAssertFalse(lifecycle.isCurrent(old))
        XCTAssertFalse(lifecycle.finish(old))
        XCTAssertFalse(lifecycle.beginPoll(retry))
        lifecycle.endPoll(retry)
        XCTAssertTrue(lifecycle.finish(retry))
    }

    func testPreparationInvalidationFencesOldCallbacksEvenWhenIdIsReused() {
        var lifecycle = RemoteInputPreparationLifecycle()
        let old = lifecycle.begin("same-id")
        XCTAssertTrue(lifecycle.beginPoll(old))
        lifecycle.invalidate() // Account/sync-target change or screen suspension.
        XCTAssertFalse(lifecycle.isCurrent(old))
        let current = lifecycle.begin("same-id")
        XCTAssertNotEqual(old, current)
        XCTAssertFalse(lifecycle.finish(old))
        XCTAssertTrue(lifecycle.beginPoll(current))
        lifecycle.endPoll(current)
        XCTAssertTrue(lifecycle.finish(current))
    }

    func testGeneratedImagePresentationHidesOnlyMatchingDeliveryDetails() throws {
        let artifact = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(
            #"{"type":"artifact","artifactId":"image1","name":"poster.png","availability":"ready"}"#.utf8))
        let link = "[poster.png](file:///D:/agent/%E4%B8%BB/poster.png)"
        XCTAssertEqual(RemoteGeneratedImagePresentation.text(link, type: "notice", artifacts: [artifact]), "")
        XCTAssertEqual(RemoteGeneratedImagePresentation.text(
            "已生成。\nMEDIA:D:/agent/主/poster.png\n描述", type: "markdown", artifacts: [artifact]), "已生成。\n描述")
        XCTAssertEqual(RemoteGeneratedImagePresentation.text(
            "MEDIA:`/tmp/poster.png`", type: "text", artifacts: [artifact]), "")
        for type in ["error", "tool_output", "thinking"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(link, type: type, artifacts: [artifact]), link)
        }
        for value in [link, "MEDIA:D:/agent/主/poster.png"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(value, type: "markdown", artifacts: []), value)
        }
        for value in ["失败：" + link, link + "\n下载失败", "[下载失败](file:///D:/poster.png)", "[other.png](file:///D:/other.png)"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(value, type: "notice", artifacts: [artifact]), value)
        }
        for value in ["MEDIA:/tmp/other.png", "MEDIA:https://example.com/poster.png",
                      "保存在 D:/agent/poster.png", "正文 " + link,
                      "```text\nMEDIA:/tmp/poster.png\n```",
                      "~~~\nMEDIA:/tmp/poster.png\n~~~",
                      "    MEDIA:/tmp/poster.png", "\tMEDIA:/tmp/poster.png"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(value, type: "markdown", artifacts: [artifact]), value)
        }
        XCTAssertEqual(artifact.availability, "ready")
    }

    func testGeneratedImageCleanupPreservesSurroundingMarkdownWhitespace() throws {
        let artifact = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(
            #"{"type":"artifact","artifactId":"image1","name":"poster.png"}"#.utf8))
        for text in ["    indented code", "正文  ", "\n正文\n", "\tcode", "```\ncode\n```"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(
                text + "\nMEDIA:/tmp/poster.png", type: "markdown", artifacts: [artifact]), text)
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(
                "MEDIA:/tmp/poster.png\n" + text, type: "markdown", artifacts: [artifact]), text)
        }
    }

    func testGeneratedImageCleanupPreservesPartialPathsAndEncodedNames() throws {
        func artifact(_ name: String) throws -> RemoteContentBlock {
            let data = try JSONSerialization.data(withJSONObject: [
                "type": "artifact", "artifactId": "image1", "name": name
            ])
            return try JSONDecoder().decode(RemoteContentBlock.self, from: data)
        }
        let image = try artifact("poster.png")
        for text in ["MEDIA:/tmp/post", "MEDIA:/tmp/%ZZ.png",
                     "````\n```\nMEDIA:/tmp/poster.png\n````"] {
            XCTAssertEqual(RemoteGeneratedImagePresentation.text(text, type: "markdown", artifacts: [image]), text)
        }
        XCTAssertEqual(RemoteGeneratedImagePresentation.text(
            "MEDIA:D:\\agent\\主\\poster.png", type: "markdown", artifacts: [image]), "")
        XCTAssertEqual(RemoteGeneratedImagePresentation.text(
            "MEDIA:/tmp/%E6%B5%B7%E6%8A%A5+1.png", type: "markdown", artifacts: [try artifact("海报+1.png")]), "")
    }

    func testTurnDurationIncludesEachTurnsUserMessage() throws {
        let firstUser = try timingMessage("1", role: "user", seconds: 0)
        let firstReply = try timingMessage("2", seconds: 12)
        let firstEnd = try timingMessage("3", seconds: 34)
        let secondUser = try timingMessage("4", role: "user", seconds: 100)
        let secondEnd = try timingMessage("5", seconds: 150)
        let messages = [firstUser, firstReply, firstEnd, secondUser, secondEnd]
        XCTAssertEqual(RemoteActivityPresentation.turnInterval(
            response: [firstReply, firstEnd], messages: messages, tools: [])?.duration, 34)
        XCTAssertEqual(RemoteActivityPresentation.turnInterval(
            response: [secondEnd], messages: messages, tools: [])?.duration, 50)
    }

    func testTurnDurationUsesOnlyRelatedToolMessageTimestamps() throws {
        let user = try timingMessage("1", role: "user", seconds: 0)
        let reply = try timingMessage("2", seconds: 10, toolId: "tool1")
        let tool = RemoteToolState(toolCallId: "tool1", runId: nil, revision: "1",
                                  name: "test", status: "succeeded", summary: "",
                                  startedAt: "2026-10-19T00:00:05Z",
                                  finishedAt: "2026-10-19T00:00:34Z",
                                  error: nil, summaryTruncated: nil)
        let unrelated = RemoteToolState(toolCallId: "other", runId: nil, revision: "1",
                                       name: "test", status: "succeeded", summary: "",
                                       startedAt: "2026-10-18T00:00:00Z",
                                       finishedAt: "2026-10-20T00:00:00Z",
                                       error: nil, summaryTruncated: nil)
        XCTAssertEqual(RemoteActivityPresentation.turnInterval(
            response: [reply], messages: [user, reply], tools: [tool, unrelated])?.duration, 34)
    }

    func testTurnDurationHandlesMissingUserAndInvalidDates() throws {
        let start = try timingMessage("1", seconds: 12)
        let end = try timingMessage("2", seconds: 34)
        XCTAssertEqual(RemoteActivityPresentation.turnInterval(
            response: [start, end], messages: [start, end], tools: [])?.duration, 22)
        XCTAssertNil(RemoteActivityPresentation.turnInterval(response: [], messages: [], tools: []))
        XCTAssertNil(RemoteResponseActivityDateParser.date(from: "invalid"))
        XCTAssertEqual(RemoteResponseActivityDateParser.date(from: "2026-10-19T00:00:00.500Z")?
            .timeIntervalSince(RemoteResponseActivityDateParser.date(from: "2026-10-19T00:00:00Z")!), 0.5)
    }

    private func timingMessage(
        _ ordinal: String, role: String = "assistant", seconds: Int, toolId: String = ""
    ) throws -> RemoteMessageItem {
        let date = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1792368000 + Double(seconds)))
        return .message(try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m\(ordinal)","ordinal":"\(ordinal)","revision":"1",
         "role":"\(role)","status":"complete","createdAt":"\(date)",
         "blocks":[{"type":"text","text":"test","toolCallId":"\(toolId)"}],
         "contentState":"complete","preview":"test"}
        """.utf8)))
    }

    func testRunFailureNoticeCoversFailuresTimeoutsAndInterruptions() {
        func run(_ status: String, error: RemoteCommonError? = nil) -> RemoteSessionRun {
            RemoteSessionRun(runId: "r1", status: status, statusVersion: "1",
                             startedAt: nil, finishedAt: nil, error: error)
        }
        for status in ["queued", "running", "succeeded", "cancelled", "reconciling"] {
            XCTAssertNil(RemoteActivityPresentation.runFailureNotice(run: run(status), messages: []))
        }
        XCTAssertNil(RemoteActivityPresentation.runFailureNotice(run: nil, messages: []))
        let fallback = RemoteConversationStatusNotice(title: "执行失败", detail: "尚未获取错误详情，请在电脑查看。", terminalRunID: "r1")
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(run: run("failed"), messages: []), fallback)
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(run: run("timed_out"), messages: []), fallback)
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(run: run("interrupted"), messages: []),
                       RemoteConversationStatusNotice(title: "已中断", detail: nil, terminalRunID: "r1"))
        let error = RemoteCommonError(code: 1, reason: "TEST", message: "  电脑端执行失败  ",
                                      retryable: false, retryAfterMs: nil, reasonDetail: nil)
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(run: run("failed", error: error), messages: [])?.detail,
                       "电脑端执行失败")
        let empty = RemoteCommonError(code: 1, reason: "TEST", message: " \n ",
                                      retryable: false, retryAfterMs: nil, reasonDetail: nil)
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(run: run("failed", error: empty), messages: []), fallback)
    }

    func testRunFailureNoticeDeduplicatesOnlyVisibleErrorsFromSameRun() throws {
        let run = RemoteSessionRun(runId: "r1", status: "failed", statusVersion: "1",
                                   startedAt: nil, finishedAt: nil, error: nil)
        func message(runId: String, role: String = "assistant", state: String = "complete",
                     type: String = "error") throws -> RemoteMessageItem {
            .message(try JSONDecoder().decode(RemoteMessage.self, from: Data("""
            {"messageId":"m1","ordinal":"1","revision":"1","runId":"\(runId)",
             "role":"\(role)","status":"complete","createdAt":"2026-10-16T00:00:00Z",
             "projectionVersion":4,"blocks":[{"type":"\(type)","text":"出错了"}],
             "contentState":"\(state)","preview":""}
            """.utf8)))
        }
        XCTAssertNil(RemoteActivityPresentation.runFailureNotice(run: run, messages: [try message(runId: "r1")]))
        for item in [try message(runId: "older"), try message(runId: "r1", role: "user"),
                     try message(runId: "r1", state: "desktop_only"), try message(runId: "r1", type: "text")] {
            XCTAssertNotNil(RemoteActivityPresentation.runFailureNotice(run: run, messages: [item]))
        }
    }

    func testHistoryPaginationKeepsOldestVisibleRowAndAdvancesPastDuplicatePages() throws {
        struct Item: Identifiable { let id: Int }
        struct Page: TaskHistoryPage {
            let items: [Item]
            let nextCursor: String?
        }
        let old = (0..<125).map(Item.init)
        let server = [-2, -1] + old.map(\.id) + [125, 126]
        var result: [Item] = []
        var next: String?
        var requests: [String?] = []
        Page.readWindow(keeping: old, after: nil) { (cursor: String?, reply: @escaping (Result<Page, NSError>) -> Void) in
            requests.append(cursor)
            let offset = cursor.flatMap(Int.init) ?? 0
            let end = min(offset + 25, server.count)
            reply(.success(Page(items: server[offset..<end].map(Item.init), nextCursor: end < server.count ? String(end) : nil)))
        } completion: { response in
            result = (try? response.get().items) ?? []
            next = try? response.get().nextCursor
        }
        XCTAssertEqual(requests, [nil, "25", "50", "75", "100", "125"])
        XCTAssertEqual(result.map(\.id), server)
        XCTAssertNil(next)

        requests = []
        Page.readWindow(keeping: old, after: "overlap") { (cursor: String?, reply: @escaping (Result<Page, NSError>) -> Void) in
            requests.append(cursor)
            let page = cursor == "overlap" ? Page(items: [Item(id: 124)], nextCursor: "older")
                : Page(items: [Item(id: 124), Item(id: 125)], nextCursor: "overlap")
            reply(.success(page))
        } completion: { response in
            result = (try? response.get().items) ?? []
            next = try? response.get().nextCursor
        }
        XCTAssertEqual(requests, ["overlap", "older"])
        XCTAssertEqual(result.map(\.id), Array(0...125))
        XCTAssertNil(next)
    }

    func testRecentSessionsIncludeAllAgentsOnlyOnSelectedComputer() throws {
        let template = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(Self.snapshot().session)) as? [String: Any])
        func session(_ id: String, device: String, agent: String?) throws -> RemoteSessionSummary {
            var json = template
            json["sessionId"] = id
            json["deviceId"] = device
            if let agent = agent {
                json["agent"] = ["agentId": agent, "name": agent, "kind": "owned", "version": "1", "state": "available"]
            }
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json))
        }
        let items = try [
            session("other", device: "d2", agent: "a"),
            session("1", device: "d1", agent: "a"),
            session("2", device: "d1", agent: "b"),
            session("2", device: "d1", agent: "b"),
            session("3", device: "d1", agent: nil),
            session("4", device: "d1", agent: "a"),
            session("5", device: "d1", agent: "b"),
            session("6", device: "d1", agent: "a")
        ]
        let recent = RemoteRecentSessionPolicy.visibleSessions(items, deviceId: "d1")
        XCTAssertEqual(recent.map(\.sessionId), ["1", "2", "3", "4", "5"])
        XCTAssertEqual(recent.prefix(2).compactMap { $0.agent?.agentId }, ["a", "b"])
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions([], deviceId: "d1"))
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(Array(recent.prefix(2)), deviceId: "d1"))
        XCTAssertTrue(RemoteRecentSessionPolicy.hasMoreSessions(Array(recent.prefix(2)), deviceId: "d1", nextCursor: "more"))
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(recent, deviceId: "d1"))
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(recent + [recent[0]], deviceId: "d1"))
        XCTAssertTrue(RemoteRecentSessionPolicy.hasMoreSessions(recent, deviceId: "d1", nextCursor: "next"))
        XCTAssertTrue(RemoteRecentSessionPolicy.hasMoreSessions(items, deviceId: "d1"))
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(items, deviceId: "d2"))
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(items, deviceId: nil))
        XCTAssertTrue(RemoteRecentSessionPolicy.visibleSessions(items, deviceId: nil).isEmpty)
        XCTAssertTrue(RemoteRecentSessionPolicy.visibleSessions(items, deviceId: "d1", readableDeviceIds: ["d2"]).isEmpty)
        XCTAssertEqual(RemoteRecentSessionPolicy.visibleSessions(items, deviceId: "d2", readableDeviceIds: ["d2"]).map(\.sessionId), ["other"])
        let expanded = RemoteRecentSessionPolicy.visibleSessions(items, deviceId: "d1", limit: RemoteRecentSessionPolicy.drawerTimelineLimit)
        XCTAssertEqual(expanded.map(\.sessionId), ["1", "2", "3", "4", "5", "6"])
        XCTAssertFalse(RemoteRecentSessionPolicy.hasMoreSessions(items, deviceId: "d1", limit: RemoteRecentSessionPolicy.drawerTimelineLimit))
    }

    func testActivityInterruptionKeepsTransportAndExecutionStatesSeparate() {
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: false,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 100),
            "连接中断，任务状态暂未更新。")
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 90),
            "消息同步中断，任务状态暂未更新。")
        for seconds: TimeInterval in [0, 89] {
            XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
                syncInterrupted: false, runStatus: "reconciling", noProgressSeconds: seconds))
        }
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: "reconciling", noProgressSeconds: 90),
            "任务状态暂未更新，请稍后查看。")
    }

    func testPendingContinuationWaitsForNewRunDespitePreviousRunBeingComplete() {
        XCTAssertTrue(RemoteActivityPresentation.awaitsUpdate(hasPendingInput: true, runStatus: "succeeded", hasStreaming: false))
        XCTAssertFalse(RemoteActivityPresentation.awaitsUpdate(hasPendingInput: false, runStatus: "succeeded", hasStreaming: true))
        XCTAssertTrue(RemoteActivityPresentation.awaitsUpdate(hasPendingInput: false, runStatus: "running", hasStreaming: false))
    }

    func testHistoryProgressTimeAndCountsAreOnlyShownWithUsableEvidence() throws {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let then = now.addingTimeInterval(-90)
        func coverage(_ state: String, _ when: Date, done: String = "3") throws -> RemoteHistoryCoverage {
            let body: [String: Any] = ["state": state, "lastProgressAt": RemoteCommandDate.string(when),
                "inventoryComplete": true, "messages": "9", "confirmedMessages": done]
            return try JSONDecoder().decode(RemoteHistoryCoverage.self, from: JSONSerialization.data(withJSONObject: body))
        }
        let active = try coverage("syncing", then)
        XCTAssertEqual(active.progressDate(now: now), then)
        XCTAssertEqual(active.status(offline: true), L10n.text("history.progress.paused"))
        XCTAssertEqual(try coverage("blocked", then).status(offline: false), L10n.text("history.progress.blocked"))
        XCTAssertNil(try coverage("unknown", then).progressDate(now: now))
        XCTAssertNil(try coverage("unknown", then).status(offline: false))
        XCTAssertNil(try coverage("syncing", now.addingTimeInterval(90)).progressDate(now: now))
        XCTAssertEqual(try coverage("syncing", then, done: "10").status(offline: false),
                       L10n.text("history.progress.preparing"))
    }

    func testHistoryCoverageIsAdvisoryAndDoesNotAdvanceReadOrControlState() throws {
        let original = try Self.snapshot().session
        var dto = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any])
        var proof: [String: Any] = [
            "state": "verified", "readSeq": original.latestSeq, "verifiedThrough": "9007199254740993",
            "manifestVersion": String(repeating: "a", count: 64), "inventoryComplete": true,
            "messages": "120", "tools": "2", "confirmedMessages": "120", "confirmedTools": "2",
            "gapCount": "0", "desktopOnlyCount": "0"
        ]
        func decode() throws -> RemoteSessionSummary {
            dto["historyCoverage"] = proof
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: dto))
        }
        let verified = try decode()
        XCTAssertEqual(verified.latestSeq, original.latestSeq)
        XCTAssertEqual(verified.controlVersion, original.controlVersion)
        XCTAssertNotEqual(original, verified)
        XCTAssertFalse(original.hasSameContent(as: verified))
        let coverage = try XCTUnwrap(verified.historyCoverage)
        XCTAssertTrue(coverage.isVerified)
        let stored = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONEncoder().encode(verified))
        XCTAssertEqual(stored.historyCoverage, coverage)
        XCTAssertEqual(original.merged(with: verified).historyCoverage, coverage)
        func label(_ count: Int, seq: String, current: Bool = true, earlier: Bool = false) -> String? {
            coverage.readingLabel(hasEarlierPage: earlier, loading: false, offline: false,
                                  currentRead: current, appliedSeq: seq, loaded: count)
        }
        XCTAssertEqual(label(120, seq: verified.latestSeq), L10n.text("history.progress.beginning"))
        XCTAssertNil(label(120, seq: verified.latestSeq, earlier: true))
        XCTAssertEqual(label(119, seq: verified.latestSeq), L10n.text("history.progress.available"))
        XCTAssertEqual(label(120, seq: "newer"), L10n.text("history.progress.available"))
        XCTAssertEqual(label(120, seq: verified.latestSeq, current: false), L10n.text("history.progress.available"))
        XCTAssertEqual(label(121, seq: verified.latestSeq), L10n.text("history.progress.available"))
        proof["readSeq"] = "not-a-version"
        XCTAssertFalse(try XCTUnwrap(decode().historyCoverage).isVerified)
        proof["readSeq"] = original.latestSeq
        proof["lastProgressAt"] = "2026-12-12T10:02:00Z"
        let latest = try decode()
        proof["lastProgressAt"] = "2026-12-12T10:01:00Z"
        proof["state"] = "syncing"
        XCTAssertEqual(try latest.merged(with: decode()).historyCoverage, latest.historyCoverage)
        proof["state"] = "verified"
        proof["confirmedMessages"] = "119"
        XCTAssertFalse(try XCTUnwrap(decode().historyCoverage).isVerified)
        proof["confirmedMessages"] = "120"
        proof["desktopOnlyCount"] = "1"
        XCTAssertFalse(try XCTUnwrap(decode().historyCoverage).isVerified)
        proof["state"] = "future"
        XCTAssertNil(try decode().historyCoverage)
        proof["state"] = "partial"
        proof["messages"] = [1]
        XCTAssertNil(try decode().historyCoverage)
    }

    func testHistoryStatusOnlyReportsRatiosForClosedInventories() throws {
        var dto: [String: Any] = ["state": "syncing", "messages": "120", "confirmedMessages": "92"]
        func coverage() throws -> RemoteHistoryCoverage {
            try JSONDecoder().decode(RemoteHistoryCoverage.self, from: JSONSerialization.data(withJSONObject: dto))
        }
        XCTAssertEqual(try coverage().status(offline: false), L10n.text("history.progress.preparing"))
        dto["inventoryComplete"] = true
        XCTAssertEqual(try coverage().status(offline: false), L10n.text("history.progress.messages", 92, 120))
        XCTAssertEqual(try coverage().status(offline: true), L10n.text("history.progress.paused"))
        dto["confirmedMessages"] = "121"
        XCTAssertEqual(try coverage().status(offline: false), L10n.text("history.progress.preparing"))
        dto["state"] = "blocked"
        XCTAssertEqual(try coverage().status(offline: false), L10n.text("history.progress.blocked"))
    }

    private func statusSummary(localStatus: String? = "completed", run: Any? = NSNull(),
                               controlVersion: String = "1") throws -> RemoteSessionSummary {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(Self.snapshot().session)) as? [String: Any])
        object["localStatus"] = localStatus
        object["run"] = run
        object["controlVersion"] = controlVersion
        return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func noticeSession(_ status: String) throws -> RemoteSessionSummary {
        try statusSummary(run: ["runId": "r1", "status": status, "statusVersion": "1"])
    }

    private func noticeApproval(runId: String = "r1", status: String = "pending") -> RemoteApproval {
        RemoteApproval(approvalId: "a1", runId: runId, approvalVersion: "1", title: "确认操作",
            summary: "操作详情", operationDigest: "digest", remoteAllowed: false, requiresLocalAction: true,
            expiresAt: nil, status: status, resolvedAt: nil, summaryTruncated: nil, resolution: nil)
    }

    func testConversationStatusFallbacksAndNormalStates() throws {
        for status in ["starting", "running", "succeeded", "cancelling", "reconciling"] {
            XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
                session: try noticeSession(status), messages: [], approvals: [], questions: []), status)
        }
        for (status, title) in [("cancelled", "本次任务已停止"), ("waiting_approval", "任务正在等待确认"),
                                ("waiting_local", "任务正在等待确认"), ("queued", "暂时无法确认任务状态"), ("future", "暂时无法确认任务状态"),
                                ("failed", "执行失败"), ("interrupted", "已中断")] {
            let notice = RemoteActivityPresentation.conversationStatusNotice(
                session: try noticeSession(status), messages: [], approvals: [], questions: [])
            XCTAssertEqual(notice?.title, title)
            XCTAssertEqual(notice?.isInformational, ["cancelled", "waiting_approval", "waiting_local"].contains(status))
        }
    }

    func testConversationConfirmationFallbackIsReplacedOnlyByCurrentPendingAction() throws {
        let session = try noticeSession("waiting_approval")
        for approval in [noticeApproval(runId: "old"), noticeApproval(status: "approved")] {
            XCTAssertNotNil(RemoteActivityPresentation.conversationStatusNotice(
                session: session, messages: [], approvals: [approval], questions: []))
        }
        XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
            session: session, messages: [], approvals: [noticeApproval()], questions: []))
        let question = RemoteQuestion(questionId: "q1", runId: "r1", questionVersion: "1",
            operationDigest: "digest", title: "确认问题", status: "pending", expiresAt: "2099-01-01T00:00:00Z",
            remoteAllowed: false, requiresLocalAction: true, allowCancel: true, questions: [],
            resolution: .init(phase: .idle, source: nil, answeredAt: nil, answers: nil))
        XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
            session: session, messages: [], approvals: [], questions: [question]))
        // The placeholder returns only if a still-waiting run has no visible action.
        XCTAssertNotNil(RemoteActivityPresentation.conversationStatusNotice(
            session: session, messages: [], approvals: [], questions: []))
    }

    func testConversationFallbackDoesNotRepeatErrorsOrPreviousTurnStatus() throws {
        let message = RemoteMessageItem.message(try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"1","runId":"r1","role":"assistant",
         "status":"complete","createdAt":"2026-10-30T00:00:00Z","projectionVersion":4,
         "blocks":[{"type":"error","text":"已有错误说明"}],"contentState":"complete","preview":""}
        """.utf8)))
        for status in ["failed", "interrupted", "cancelled", "future"] {
            XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
                session: try noticeSession(status), messages: [message], approvals: [], questions: []))
            XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
                session: try noticeSession(status), messages: [], approvals: [], questions: [], hasPendingInput: true))
        }
    }

    func testHistoricalUnknownFallbackRespectsReadEvidenceAndExistingBanner() throws {
        for local in ["running", "future"] {
            let session = try statusSummary(localStatus: local)
            XCTAssertEqual(RemoteActivityPresentation.conversationStatusNotice(
                session: session, messages: [], approvals: [], questions: [])?.title, "暂时无法确认任务状态")
            XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
                session: session, messages: [], approvals: [], questions: [], hasInterruptionNotice: true))
        }
        for session in [try statusSummary(run: nil), try statusSummary(localStatus: "completed"),
                        try statusSummary(localStatus: "idle")] {
            XCTAssertNil(RemoteActivityPresentation.conversationStatusNotice(
                session: session, messages: [], approvals: [], questions: []))
        }
        XCTAssertEqual(RemoteActivityPresentation.conversationStatusNotice(
            session: try statusSummary(run: ["runId": "", "status": "succeeded", "statusVersion": "1"]),
            messages: [], approvals: [], questions: [])?.title, "暂时无法确认任务状态")
    }

    func testHistoricalStatusUsesOnlyExplicitNullAndPreservesEvidenceOnDisk() throws {
        for (local, title, tone) in [("completed", "已完成", RemoteSessionStatusPresentation.Tone.success),
                                    ("error", "执行失败", .warning), ("idle", "空闲", .neutral),
                                    ("running", "状态待确认", .neutral), ("future", "未知状态", .neutral)] {
            let summary = try statusSummary(localStatus: local)
            XCTAssertTrue(summary.hasExplicitNullRun)
            XCTAssertNil(summary.run)
            XCTAssertEqual(summary.statusPresentation, .init(title: title, tone: tone))
            let restored = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONEncoder().encode(summary))
            XCTAssertEqual(restored, summary)
            XCTAssertNil(restored.run, "Presentation must never manufacture control facts")
        }
        let missing = try statusSummary(run: nil)
        XCTAssertFalse(missing.hasExplicitNullRun)
        XCTAssertNil(missing.statusPresentation)
        let restored = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONEncoder().encode(missing))
        XCTAssertNil(restored.statusPresentation, "Old caches missing run must stay unknown")
        XCTAssertEqual(try statusSummary(localStatus: nil).statusPresentation?.title, "未知状态")
        XCTAssertThrowsError(try statusSummary(run: ["status": "running"]))
        XCTAssertThrowsError(try statusSummary(run: "invalid"))
        XCTAssertEqual(try statusSummary(run: ["runId": "", "status": "succeeded", "statusVersion": "1"]).statusPresentation?.title, "未知状态")
        XCTAssertEqual(try statusSummary(run: ["runId": "r", "status": "succeeded", "statusVersion": "bad"]).statusPresentation?.title, "未知状态")
    }

    func testRealRunAlwaysWinsIncludingUnknownRunStates() throws {
        for status in ["running", "reconciling", "waiting_approval", "succeeded", "failed", "future"] {
            let summary = try statusSummary(run: ["runId": "run-new", "status": status, "statusVersion": "9"])
            XCTAssertFalse(summary.hasExplicitNullRun)
            XCTAssertEqual(summary.statusPresentation, .run(status))
            XCTAssertEqual(summary.run?.status, status)
        }
    }

    func testUnknownRunStatusesDoNotClaimExecutionOrHistoricalCompletion() throws {
        for status in ["queued", "accepted", "rejected", "future", ""] {
            let summary = try statusSummary(localStatus: "completed",
                run: ["runId": "real-run", "status": status, "statusVersion": "7"])
            XCTAssertEqual(summary.statusPresentation, .init(title: "未知状态", tone: .neutral))
            XCTAssertEqual(summary.run?.status, status)
            XCTAssertFalse(summary.hasExplicitNullRun)
        }
    }

    func testSessionSummaryDiskRoundTripPreservesEveryExistingField() throws {
        // Independent wire fixture: optional metadata/control fields must survive
        // the custom codec, not just the minimal historical-session fixture.
        let data = Data(#"""
        {"sessionId":"s1","deviceId":"d1","deviceName":"Mac","deviceHostName":"mac.local",
         "deviceInstanceLabel":"Work","devicePlatform":"macos","deviceAppVersion":"1",
         "deviceMetadataVersion":"3","title":"任务","origin":"desktop","workspaceId":"w1",
         "preview":"已有内容","createdAt":"2026-09-11T00:00:00Z","updatedAt":"2026-10-30T00:00:00Z",
         "localStatus":"completed","controlVersion":"15","inputVersion":"12",
         "inputModel":{"modelRef":"model","version":"4","source":"session","displayName":"Model",
           "providerLabel":"Provider","thinkingLevel":"high"},
         "latestSeq":"9007199254740993","syncStatus":"synced","syncedAt":"2026-10-30T00:00:01Z",
         "run":{"runId":"run-current","status":"running","statusVersion":"6",
           "startedAt":"2026-10-30T00:00:00Z","finishedAt":null,"error":null},
         "summaryTruncated":true,
         "agent":{"agentId":"agent","name":"Agent","icon":"icon","kind":"custom","version":"8","state":"active"},
         "deletionGuard":{"version":"19","runId":"run-current"}}
        """#.utf8)
        let summary = try JSONDecoder().decode(RemoteSessionSummary.self, from: data)
        let encoded = try JSONEncoder().encode(summary)
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var expected = original
        // The cache keeps this marker even for a non-fork, so literal title prefixes survive a round trip.
        expected["isForked"] = false
        // Existing synthesized Run encoding omits nil optionals.
        var run = try XCTUnwrap(expected["run"] as? [String: Any])
        run.removeValue(forKey: "finishedAt"); run.removeValue(forKey: "error")
        expected["run"] = run
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(actual as NSDictionary, expected as NSDictionary)
        XCTAssertEqual(try JSONDecoder().decode(RemoteSessionSummary.self, from: encoded), summary)
        XCTAssertEqual(summary.statusPresentation?.title, "执行中")
    }

    func testHistoricalStatusMergeCannotOverwriteNewRunWithOldPage() throws {
        let old = try statusSummary()
        let run = RemoteSessionRun(runId: "run-new", status: "running", statusVersion: "1",
                                   startedAt: nil, finishedAt: nil, error: nil)
        let current = old.replacing(run: run, controlVersion: "2")
        XCTAssertEqual(current.localStatus, "completed", "run.updated preserves historical metadata")
        XCTAssertEqual(current.statusPresentation, .run("running"))
        XCTAssertFalse(current.hasExplicitNullRun)
        XCTAssertEqual(current.merged(with: old).statusPresentation, .run("running"))
        XCTAssertEqual(old.merged(with: current).run, run)
        XCTAssertEqual(current.merged(with: old).updatedAt, current.updatedAt)
        let historical = try statusSummary(localStatus: "error", controlVersion: "3")
        let merged = old.merged(with: historical)
        XCTAssertTrue(merged.hasExplicitNullRun)
        XCTAssertEqual(merged.statusPresentation, .historical("error"))
    }

    func testAnnotationRepairReplacesEmptyUserBubbleAndRespectsTombstone() throws {
        func message(revision: String, text: String) throws -> RemoteMessage {
            let value: [String: Any] = ["messageId": "annotation", "ordinal": "1", "revision": revision,
                "role": "user", "status": "complete", "createdAt": "2026-10-30T00:00:00Z",
                "blocks": [["blockId": "same-block", "type": "text", "text": text]],
                "contentState": "complete", "preview": ""]
            return try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: value))
        }
        let old = try message(revision: "1", text: "")
        let repaired = try message(revision: "2", text: "网页注释\n1. 调整按钮文字")
        var cache = RemoteSessionCache(session: try Self.snapshot().session,
            messages: [.message(old)], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "10", cacheGeneration: 1)
        let payload = "{\"message\":" + String(decoding: try JSONEncoder().encode(repaired), as: UTF8.self) + "}"
        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(
            try Self.event(seq: "11", eventType: "message.upsert", payload: payload), into: cache) else {
            return XCTFail("Repair must apply to the existing message")
        }
        XCTAssertEqual(updated.messages, [.message(repaired)])
        XCTAssertTrue(RemoteConversationVisibility.isVisible(.message(repaired)))
        XCTAssertEqual(RemoteSessionMerge.messages(updated.messages, incoming: [.message(old)]), updated.messages)
        cache.messages = []; cache.messageTombstones["annotation"] = "3"
        guard case .applied(let deleted) = RemoteSessionEventReducer.reduce(
            try Self.event(seq: "11", eventType: "message.upsert", payload: payload), into: cache) else {
            return XCTFail("Older repair must preserve the tombstone")
        }
        XCTAssertTrue(deleted.messages.isEmpty)
        XCTAssertEqual(deleted.messageTombstones["annotation"], "3")
    }

    func testReadRecoverySeparatesInitialRepairAndUnknownCauses() {
        let repair = RemoteDetailSynchronizationState.afterReadFailure(code: 47014,
            reason: "SYNC_IN_PROGRESS", reasonDetail: "DISPLAY_REPAIR_DEFERRED")
        XCTAssertEqual(repair, .repairingDisplay)
        XCTAssertTrue(repair.pausesLiveActivity)
        XCTAssertNil(repair.waitingMessage(noProgressSeconds: 120))
        for detail: String? in [nil, "INPUT_CONTEXT_UNAVAILABLE", "OPERATION_RECEIPT_INVALID", "FUTURE_REASON"] {
            let state = RemoteDetailSynchronizationState.afterReadFailure(code: 47014,
                reason: "SYNC_IN_PROGRESS", reasonDetail: detail)
            XCTAssertEqual(state, .verifyingState)
            XCTAssertTrue(state.isWaitingForRead)
            XCTAssertTrue(state.pausesLiveActivity)
            XCTAssertNil(state.waitingMessage(noProgressSeconds: 89))
            XCTAssertEqual(state.waitingMessage(noProgressSeconds: 90), "任务状态暂未更新，请稍后查看。")
            XCTAssertNil(state.waitingMessage(noProgressSeconds: 120, networkAvailable: false))
            XCTAssertNil(state.waitingMessage(noProgressSeconds: 120, desktopOffline: true))
        }
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: 47014), .verifyingState)
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: 47014,
            reason: "FUTURE_REASON", reasonDetail: "INITIAL_IMPORT"), .verifyingState)
        for code in [401, 47002, 47010, 47015, 47019, 500] {
            XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: code,
                reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT"), .interrupted)
        }
    }

    func testInitialSessionSyncIsNotAReadFailure() {
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: 47014, reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT"), .waitingForProjection)
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: nil), .interrupted)
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: 47019), .interrupted)
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: nil, noProgressSeconds: 0))
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: nil, noProgressSeconds: 0))
    }

    func testInitialProjectionWaitUsesExistingGracePeriodBeforeShowingSyncNotice() {
        let pending = RemoteDetailSynchronizationState.afterReadFailure(code: 47014, reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT")
        // Real device reads recovered after 4.65s and 19.57s. None should
        // replace the normal new-task activity indicator with a warning.
        for seconds: TimeInterval in [0, 4.65, 19.57, 30, 89.999] {
            XCTAssertNil(pending.waitingMessage(noProgressSeconds: seconds))
        }
        XCTAssertEqual(pending.waitingMessage(noProgressSeconds: 90), "任务状态暂未更新，请稍后查看。")
        // Repeated 47014 responses keep the same notice; a successful snapshot
        // clears it. Ordinary cache refreshes and failures have separate feedback.
        XCTAssertEqual(RemoteDetailSynchronizationState.afterReadFailure(code: 47014, reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT").waitingMessage(noProgressSeconds: 120),
                       pending.waitingMessage(noProgressSeconds: 120))
        for state: RemoteDetailSynchronizationState in [.initial, .syncing, .ready, .interrupted] {
            XCTAssertNil(state.waitingMessage(noProgressSeconds: 120))
        }
    }

    func testProjectionWaitDoesNotMaskConnectivityFailure() {
        let pending = RemoteDetailSynchronizationState.afterReadFailure(code: 47014, reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT")
        for (network, desktopOffline, expected) in [(false, false, "连接中断，任务状态暂未更新。"),
                                                    (false, true, "连接中断，任务状态暂未更新。"),
                                                    (true, true, "电脑离线")] {
            let message = pending.waitingMessage(noProgressSeconds: 120,
                networkAvailable: network, desktopOffline: desktopOffline)
                ?? RemoteActivityPresentation.interruptionMessage(networkAvailable: network,
                    syncInterrupted: false, runStatus: "running", noProgressSeconds: 120,
                    desktopOffline: desktopOffline)
            XCTAssertEqual(message, expected)
        }
    }

    func testEmptyStartupFailureUsesSessionSummaryWithoutInventingRunDetails() {
        XCTAssertEqual(RemoteActivityPresentation.runFailureNotice(
            run: nil, messages: [], localStatus: "error"
        ), RemoteConversationStatusNotice(title: "执行失败", detail: "尚未获取错误详情，请在电脑查看。"))
        for status: String? in [nil, "idle", "running", "syncing", "completed"] {
            XCTAssertNil(RemoteActivityPresentation.runFailureNotice(
                run: nil, messages: [], localStatus: status
            ))
        }
    }

    func testCreationAndTransientReadFailuresDoNotFlashWarnings() {
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: nil, noProgressSeconds: 200, isCreatingSession: true))
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 89))
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 90),
            "消息同步中断，任务状态暂未更新。")
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: "running", noProgressSeconds: 90))
    }

    func testHealthyActivityDoesNotWarnDuringLongThinkingOrToolExecution() {
        for status: String? in [nil, "starting", "queued", "running"] {
            for seconds: TimeInterval in [0, 89, 90, 266, 600, 3600] {
                XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
                    syncInterrupted: false, runStatus: status, noProgressSeconds: seconds),
                    "Healthy activity must remain visible: status=\(status ?? "nil"), seconds=\(seconds)")
            }
        }
    }

    func testActivitySyncFailureAndRecoveryWithoutNewProgress() {
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 266),
            "消息同步中断，任务状态暂未更新。")
        // A recovered connection restores live activity even without a new message.
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: "running", noProgressSeconds: 266))
        // New progress still resets the grace period for transient sync failures.
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: true, runStatus: "running", noProgressSeconds: 0))
    }

    func testDesktopOfflineImmediatelySuppressesActivityAndReconnectRestoresIt() {
        for status: String? in [nil, "queued", "starting", "running", "reconciling"] {
            for seconds: TimeInterval in [0, 89, 90] {
                XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
                    syncInterrupted: false, runStatus: status, noProgressSeconds: seconds,
                    desktopOffline: true), "电脑离线")
            }
        }
        // No terminal run is fabricated: reconnect can show the same running task again.
        XCTAssertTrue(RemoteActivityPresentation.awaitsUpdate(hasPendingInput: false,
            runStatus: "running", hasStreaming: false))
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: "running", noProgressSeconds: 0,
            desktopOffline: false))
        XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: nil, noProgressSeconds: 0,
            isCreatingSession: true, desktopOffline: true), "电脑离线")
    }

    func testLongQuietActivityStillReportsRealConnectivityProblems() {
        for seconds: TimeInterval in [0, 89, 90, 3600] {
            XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: false,
                syncInterrupted: false, runStatus: "running", noProgressSeconds: seconds),
                "连接中断，任务状态暂未更新。")
        }
        for seconds: TimeInterval in [90, 3600] {
            XCTAssertEqual(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
                syncInterrupted: true, runStatus: "running", noProgressSeconds: seconds),
                "消息同步中断，任务状态暂未更新。")
        }
    }

    func testQuietActivityEndsWhenTerminalStateArrivesEvenWithStreamingMessage() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"reply","ordinal":"2","revision":"1","runId":"run",
         "role":"assistant","status":"streaming","createdAt":"2026-10-20T00:00:00Z",
         "projectionVersion":4,"blocks":[],"contentState":"complete","preview":"","originalContentBytes":"0"}
        """.utf8))
        XCTAssertNil(RemoteActivityPresentation.interruptionMessage(networkAvailable: true,
            syncInterrupted: false, runStatus: "running", noProgressSeconds: 3600))
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            let run = RemoteSessionRun(runId: "run", status: status, statusVersion: "2",
                startedAt: nil, finishedAt: nil, error: nil)
            XCTAssertFalse(RemoteActivityPresentation.awaitsUpdate(
                hasPendingInput: false, runStatus: status, hasStreaming: true))
            XCTAssertFalse(RemoteActivityPresentation.showsStreamingIndicator(for: message, run: run))
            XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [message], run: run))
        }
    }

    func testReadViewOnlyBecomesReplaceableWhenControlAndDisplayAreComplete() throws {
        let session = try Self.snapshot().session
        let sessionObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(session))
        var payload: [String: Any] = [
            "viewVersion": "1", "identity": ["sessionId": "s1", "deviceId": "d1"],
            "session": sessionObject, "sessionState": "complete",
            "control": ["state": "ready"],
            "messages": ["items": [], "beforeCursor": NSNull()],
            "tools": ["items": [], "nextCursor": NSNull()],
            "decisions": ["state": "complete", "approvals": [], "questions": [],
                          "approvalsNextCursor": "approval-next", "questionsNextCursor": NSNull()],
            "displayState": "complete", "readSeq": "10", "readerGeneration": "1",
            "activeSnapshotVersion": "1", "controlCheckpointVersion": "1",
            "serverTime": "2026-09-11T00:00:00Z"
        ]
        let complete = try JSONDecoder().decode(
            RemoteSessionReadView.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        XCTAssertEqual(complete.completeSnapshot?.approvalsNextCursor, "approval-next")
        XCTAssertTrue(complete.sessionForMerge?.hasExplicitNullRun == true)

        payload["displayState"] = "partial"
        let displayPartial = try JSONDecoder().decode(
            RemoteSessionReadView.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        XCTAssertTrue(displayPartial.decisionsReady)
        XCTAssertTrue(displayPartial.approvalsReady)
        XCTAssertNil(displayPartial.completeSnapshot)
        payload["sessionState"] = "unavailable"
        let incompleteSummary = try JSONDecoder().decode(
            RemoteSessionReadView.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        XCTAssertNil(incompleteSummary.sessionForMerge?.statusPresentation)
        // A sparse summary may still carry authoritative control and decision states.
        XCTAssertTrue(incompleteSummary.decisionsReady)
        XCTAssertFalse(incompleteSummary.approvalsReady)
        XCTAssertNil(incompleteSummary.completeSnapshot)
        XCTAssertEqual(incompleteSummary.sessionForMerge?.controlVersion, session.controlVersion)

        payload["session"] = NSNull()
        payload["sessionState"] = "unavailable"
        payload["decisions"] = ["state": "partial", "approvals": [], "questions": [],
                                "approvalsNextCursor": NSNull(), "questionsNextCursor": NSNull()]
        payload["displayState"] = "partial"
        let partial = try JSONDecoder().decode(
            RemoteSessionReadView.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        XCTAssertNil(partial.completeSnapshot)
        XCTAssertFalse(partial.decisionsReady)
        XCTAssertFalse(partial.approvalsReady)
        XCTAssertEqual(partial.identity.sessionId, "s1")
    }

    func testAuthoritativeApprovalListRemovesMissingPendingButKeepsTerminalVersions() throws {
        let pending = try Self.approval(resolution: nil)
        let finished = try Self.approval(resolution: nil, status: "denied", version: "2")
        XCTAssertEqual(RemoteSessionMerge.approvals([pending], incoming: []), [pending])
        XCTAssertTrue(RemoteSessionMerge.approvals([pending], incoming: [], replacingPending: true).isEmpty)
        XCTAssertEqual(RemoteSessionMerge.approvals([finished], incoming: [pending], replacingPending: true), [finished])
    }

    func testQuestionResponseRestrictionsAndRecovery() {
        let deadline = Date(timeIntervalSince1970: 1_800_000_000)
        func state(
            secondsLeft: TimeInterval = 60, localOnly: Bool = false,
            network: Bool = true, online: Bool = true, synced: Bool = true,
            supported: Bool = true, pending: Bool = false, phase: RemoteApprovalResolutionPhase = .idle
        ) -> RemoteQuestionResponseState {
            let device = RemoteDesktopDevice(
                deviceId: "desktop", name: "Desktop", hostName: nil, instanceLabel: "",
                platform: "macos", appVersion: "1", metadataVersion: "1", protocolVersion: 1,
                connectionStatus: online ? "online" : "offline", connectionBlockReason: nil,
                lastSeenAt: nil, remoteEnabled: true, syncStatus: "synced",
                capabilities: ["question_response_v1"],
                grant: .init(grantId: "grant", status: "active", permissions: ["sessions:control"])
            )
            let question = RemoteQuestion(
                questionId: "form", runId: "run", questionVersion: "2",
                operationDigest: String(repeating: "a", count: 64), title: "", status: "pending",
                expiresAt: RemoteCommandDate.string(deadline), remoteAllowed: !localOnly,
                requiresLocalAction: localOnly, allowCancel: true,
                questions: [.init(questionId: "q", header: "", question: "Notes?", options: [],
                                  multiSelect: false, isOther: true, allowSkip: false)],
                resolution: .init(phase: phase, source: nil, answeredAt: nil, answers: nil)
            )
            return .resolve(
                question: question, now: deadline.addingTimeInterval(-secondsLeft), networkAvailable: network,
                controlReady: synced, currentRunId: "run", device: device, serverSupportsAnswers: supported,
                hasPendingAnswer: pending, isSubmittingCommand: false
            )
        }
        XCTAssertEqual(state(secondsLeft: 0, localOnly: true), .expired)
        XCTAssertEqual(state(secondsLeft: -1), .expired)
        XCTAssertEqual(state(localOnly: true), .desktopOnly)
        XCTAssertEqual(state(network: false, synced: false), .phoneOffline)
        XCTAssertEqual(state(online: false), .desktopOffline)
        XCTAssertEqual(state(synced: false), .syncing)
        XCTAssertEqual(state(secondsLeft: 1), .ready)
        XCTAssertEqual(state(supported: false), .unsupported)
        XCTAssertEqual(state(pending: true), .verifying)
        XCTAssertEqual(state(localOnly: true, phase: .unknown), .verifying)
        XCTAssertEqual(state(phase: .submitting), .verifying)
    }

    func testQuestionMergeNeverResurrectsTerminalState() throws {
        let terminal = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {"questionId":"form","runId":"run","questionVersion":"2","operationDigest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"Choose","status":"answered","expiresAt":"2099-01-01T00:00:00Z","remoteAllowed":true,"requiresLocalAction":false,"allowCancel":true,"questions":[],"resolution":{"phase":"finished","source":"mobile","answeredAt":"2026-01-01T00:00:00Z","answers":{}}}
        """.utf8))
        let replay = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {"questionId":"form","runId":"run","questionVersion":"3","operationDigest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"Choose","status":"pending","expiresAt":"2099-01-01T00:00:00Z","remoteAllowed":true,"requiresLocalAction":false,"allowCancel":true,"questions":[],"resolution":{"phase":"idle","source":null,"answeredAt":null,"answers":null}}
        """.utf8))
        XCTAssertEqual(RemoteQuestionMerge.merge([terminal], incoming: [replay]).first?.status, "answered")
    }

    func testQuestionAnswerValidationMatchesOptionAndOtherRules() throws {
        let question = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {"questionId":"form","runId":"run","questionVersion":"1","operationDigest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"Choose","status":"pending","expiresAt":"2099-01-01T00:00:00Z","remoteAllowed":true,"requiresLocalAction":false,"allowCancel":true,"questions":[{"questionId":"q0","header":"","question":"Select","options":[{"label":"A","description":null}],"multiSelect":false,"isOther":false,"allowSkip":false}],"resolution":{"phase":"idle","source":null,"answeredAt":null,"answers":null}}
        """.utf8))

        XCTAssertTrue(question.accepts(action: .answer, answers: ["q0": ["A"]]))
        XCTAssertFalse(question.accepts(action: .answer, answers: ["q0": ["custom"]]))
        XCTAssertFalse(question.accepts(action: .answer, answers: [:]))
        XCTAssertTrue(question.accepts(action: .cancel, answers: [:]))
    }

    func testEightOptionsAndOtherRoundTripWithoutTruncation() {
        let labels = ["A", "B", "C", "D", "E", "F", "G", "H"]
        let item = RemoteQuestionItem(questionId: "q", header: "", question: "Choose",
            options: labels.map { RemoteQuestionOption(label: $0, description: nil) },
            multiSelect: true, isOther: true, allowSkip: false)
        let question = RemoteQuestion(questionId: "form", runId: "run", questionVersion: "1",
            operationDigest: String(repeating: "a", count: 64), title: "", status: "pending",
            expiresAt: "2099-01-01T00:00:00Z", remoteAllowed: true, requiresLocalAction: false,
            allowCancel: true, questions: [item],
            resolution: .init(phase: .idle, source: nil, answeredAt: nil, answers: nil))
        var flow = RemoteQuestionFlowState()
        flow.sync(with: question)
        for label in labels { flow.toggleOption(label, for: item) }
        flow.setOtherText("custom", for: item)
        XCTAssertTrue(flow.isItemValid(item))
        XCTAssertEqual(flow.answers(for: question), ["q": labels + ["custom"]])
        XCTAssertTrue(question.accepts(action: .answer, answers: flow.answers(for: question)))
    }

    func testQuestionResponseCommandUsesStructuredAnswers() throws {
        let question = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {"questionId":"form","runId":"run","questionVersion":"1","operationDigest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"Choose","status":"pending","expiresAt":"2099-01-01T00:00:00Z","remoteAllowed":true,"requiresLocalAction":false,"allowCancel":true,"questions":[],"resolution":{"phase":"idle","source":null,"answeredAt":null,"answers":null}}
        """.utf8))
        let request = RemoteCommandRequest.respondToQuestion(
            deviceId: "desktop", sessionId: "session", question: question,
            action: .answer, answers: ["q0": ["A"]], expiresAt: "2099-01-01T00:00:00Z"
        )
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteCommandCodec.encode(request)) as? [String: Any])
        XCTAssertEqual(object["type"] as? String, "question_response")
        let payload = try XCTUnwrap(object["payload"] as? [String: Any])
        XCTAssertEqual((payload["answers"] as? [String: [String]])?["q0"], ["A"])
    }

    func testQuestionFlowStateStepsThroughMultipleQuestionsAndPreservesDrafts() throws {
        let question = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {
          "questionId": "form-1",
          "runId": "run-1",
          "questionVersion": "1",
          "operationDigest": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          "title": "",
          "status": "pending",
          "expiresAt": "2099-01-01T00:00:00Z",
          "remoteAllowed": true,
          "requiresLocalAction": false,
          "allowCancel": true,
          "questions": [
            {"questionId": "q1", "header": "场景", "question": "你想做什么?", "options": [{"label": "写代码", "description": null}, {"label": "分析数据", "description": null}], "multiSelect": false, "isOther": true, "allowSkip": false},
            {"questionId": "q2", "header": "偏好", "question": "喜欢哪些风格?", "options": [{"label": "简洁", "description": null}, {"label": "详细", "description": null}], "multiSelect": true, "isOther": true, "allowSkip": true},
            {"questionId": "q3", "header": "", "question": "节奏?", "options": [{"label": "快", "description": null}, {"label": "稳", "description": null}], "multiSelect": false, "isOther": false, "allowSkip": false}
          ],
          "resolution": {"phase": "idle", "source": null, "answeredAt": null, "answers": null}
        }
        """.utf8))

        var flow = RemoteQuestionFlowState()
        flow.sync(with: question)

        // Step 1/3: required single-select with allowCancel fallback
        XCTAssertEqual(flow.clampedIndex(in: question), 0)
        XCTAssertFalse(flow.canStepPrevious(in: question))
        XCTAssertTrue(flow.canStepNext(in: question))
        XCTAssertEqual(flow.secondaryAction(for: question), .cancel)
        XCTAssertEqual(flow.primaryAction(for: question), .next(targetIndex: 1))
        XCTAssertFalse(flow.isPrimaryActionEnabled(for: question))

        // Single-select option vs custom text mutual exclusion
        flow.toggleOption("写代码", for: question.questions[0])
        XCTAssertTrue(flow.isPrimaryActionEnabled(for: question))
        XCTAssertEqual(flow.values(for: question.questions[0]), ["写代码"])

        flow.setOtherText("排查线上问题", for: question.questions[0])
        XCTAssertFalse(flow.isSelected("写代码", for: question.questions[0]))
        XCTAssertEqual(flow.values(for: question.questions[0]), ["排查线上问题"])

        flow.toggleOption("分析数据", for: question.questions[0])
        XCTAssertEqual(flow.otherInput(for: question.questions[0]), "")
        XCTAssertEqual(flow.values(for: question.questions[0]), ["分析数据"])

        // Step 2/3: skippable multi-select combines option + custom text and deduplicates
        flow.currentIndex = 1
        XCTAssertTrue(flow.canStepPrevious(in: question))
        XCTAssertTrue(flow.canStepNext(in: question))
        XCTAssertEqual(flow.secondaryAction(for: question), .skip)
        XCTAssertEqual(flow.primaryAction(for: question), .next(targetIndex: 2))
        XCTAssertFalse(flow.isPrimaryActionEnabled(for: question))

        flow.toggleOption("简洁", for: question.questions[1])
        flow.setOtherText("简洁", for: question.questions[1])
        XCTAssertEqual(flow.values(for: question.questions[1]), ["简洁"])
        flow.setOtherText("附带示例", for: question.questions[1])
        XCTAssertEqual(flow.values(for: question.questions[1]), ["简洁", "附带示例"])
        XCTAssertTrue(flow.isPrimaryActionEnabled(for: question))

        // Step 3/3: last step submits once all required items are answered
        flow.currentIndex = 2
        XCTAssertFalse(flow.canStepNext(in: question))
        XCTAssertEqual(flow.primaryAction(for: question), .submit)
        XCTAssertFalse(flow.isPrimaryActionEnabled(for: question))

        flow.toggleOption("稳", for: question.questions[2])
        XCTAssertEqual(flow.primaryAction(for: question), .submit)
        XCTAssertTrue(flow.isPrimaryActionEnabled(for: question))
        XCTAssertTrue(question.accepts(action: .answer, answers: flow.answers(for: question)))

        // Clearing Q1 while on Q3 guides user back to Q1 instead of leaving Submit dead
        flow.clearAnswer(for: question.questions[0])
        XCTAssertEqual(flow.primaryAction(for: question), .jumpToUnanswered(targetIndex: 0))
        XCTAssertTrue(flow.isPrimaryActionEnabled(for: question))

        // Syncing with same questionId preserves progress; syncing with new questionId resets
        flow.sync(with: question)
        XCTAssertEqual(flow.currentIndex, 2)
        XCTAssertEqual(flow.values(for: question.questions[2]), ["稳"])

        let nextQuestion = try JSONDecoder().decode(RemoteQuestion.self, from: Data("""
        {"questionId":"form-2","runId":"run-1","questionVersion":"1","operationDigest":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","title":"","status":"pending","expiresAt":"2099-01-01T00:00:00Z","remoteAllowed":true,"requiresLocalAction":false,"allowCancel":false,"questions":[{"questionId":"q0","header":"","question":"Only one","options":[{"label":"Yes","description":null}],"multiSelect":false,"isOther":false,"allowSkip":false}],"resolution":{"phase":"idle","source":null,"answeredAt":null,"answers":null}}
        """.utf8))
        flow.sync(with: nextQuestion)
        XCTAssertEqual(flow.questionId, "form-2")
        XCTAssertEqual(flow.currentIndex, 0)
        XCTAssertTrue(flow.selected.isEmpty)
        XCTAssertNil(flow.secondaryAction(for: nextQuestion))

        XCTAssertEqual(RemoteSessionStatusPresentation.run("waiting_user").title, "待回答")
        let localWaitingSession = RemoteSessionSummary(
            sessionId: "s-local", deviceId: "d1", deviceName: "Mac", deviceHostName: nil,
            deviceInstanceLabel: nil, devicePlatform: "macos", deviceAppVersion: "1.0",
            deviceMetadataVersion: "1", title: "Ask", origin: "mobile", workspaceId: nil,
            preview: "", createdAt: "2026-11-30T00:00:00Z", updatedAt: "2026-11-30T00:00:00Z",
            localStatus: "running", controlVersion: "1", inputVersion: nil, inputModel: nil,
            latestSeq: "1", syncStatus: "synced", syncedAt: nil,
            run: RemoteSessionRun(
                runId: "r-local", status: "waiting_local", statusVersion: "1",
                startedAt: nil, finishedAt: nil, error: nil
            ),
            summaryTruncated: nil, agent: nil, deletionGuard: nil
        )
        let askTool = RemoteToolState(
            toolCallId: "call-1", runId: "r-local", revision: "1", name: "ask_user_question",
            status: "running", summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil
        )
        let localQuestionNotice = RemoteActivityPresentation.conversationStatusNotice(
            session: localWaitingSession, messages: [], approvals: [], questions: [], tools: [askTool]
        )
        XCTAssertEqual(localQuestionNotice?.title, "电脑端有待回答的问题")
        XCTAssertEqual(localQuestionNotice?.detail, "请在电脑端查看并回复。")
    }

    func testDeviceFiltersKeepReadableComputersWhenSelectedTaskListIsEmpty() {
        let readable = RemoteDesktopDevice(
            deviceId: "desktop-1", name: "Work Mac", hostName: nil,
            instanceLabel: "默认配置", platform: "macos", appVersion: "1.0",
            metadataVersion: "1", protocolVersion: 1, connectionStatus: "online",
            connectionBlockReason: nil, lastSeenAt: nil, remoteEnabled: true,
            syncStatus: "synced", capabilities: [],
            grant: RemoteDeviceGrant(grantId: "grant-1", status: "active", permissions: ["sessions:read"])
        )
        let unreadable = RemoteDesktopDevice(
            deviceId: "desktop-2", name: "Private Mac", hostName: nil,
            instanceLabel: "默认配置", platform: "macos", appVersion: "1.0",
            metadataVersion: "1", protocolVersion: 1, connectionStatus: "online",
            connectionBlockReason: nil, lastSeenAt: nil, remoteEnabled: true,
            syncStatus: "synced", capabilities: [], grant: nil
        )

        let filters = RemoteSessionDeviceFilters.options(devices: [readable, unreadable], sessions: [])
        XCTAssertEqual(filters.map { $0.0 }, ["desktop-1"])
        XCTAssertEqual(filters.map { $0.1 }, ["Work Mac"])
    }

    func testDeviceFiltersPreferStableDeviceCatalogNameOverSessionSnapshotName() throws {
        let device = RemoteDesktopDevice(
            deviceId: "desktop-1", name: "liuzhq", hostName: "BIH-L-X18687.local",
            instanceLabel: "默认配置", platform: "macos", appVersion: "1.0",
            metadataVersion: "2", protocolVersion: 1, connectionStatus: "online",
            connectionBlockReason: nil, lastSeenAt: nil, remoteEnabled: true,
            syncStatus: "synced", capabilities: [],
            grant: RemoteDeviceGrant(grantId: "grant-1", status: "active", permissions: ["sessions:read"])
        )
        let session = try JSONDecoder().decode(RemoteSessionSummary.self, from: Data("""
        {"sessionId":"session-1","deviceId":"desktop-1","deviceName":"Old Name","deviceHostName":"BIH-L-X18687.local","deviceInstanceLabel":"默认配置","devicePlatform":"macos","deviceAppVersion":"1.0","deviceMetadataVersion":"1","title":"Task","origin":"mobile","workspaceId":null,"preview":"","createdAt":"2026-09-15T00:00:00Z","updatedAt":"2026-09-15T00:00:00Z","localStatus":"completed","controlVersion":"1","inputVersion":null,"inputModel":null,"latestSeq":"1","syncStatus":"synced","syncedAt":null,"run":null,"summaryTruncated":false,"agent":null}
        """.utf8))

        let filters = RemoteSessionDeviceFilters.options(devices: [device], sessions: [session])

        XCTAssertEqual(filters.map { $0.1 }, ["liuzhq"])
    }

    func testDecimalComparisonDoesNotOverflow() {
        XCTAssertEqual(RemoteDecimalString.compare("999999999999999999999999", "1000000000000000000000000"), .orderedAscending)
        XCTAssertEqual(RemoteDecimalString.compare("00042", "42"), .orderedSame)
        XCTAssertEqual(RemoteDecimalString.successor(of: "999999999999999999999999"), "1000000000000000000000000")
        XCTAssertNil(RemoteDecimalString.compare("-1", "1"))
    }

    func testMessageUnionDecodesReferenceAndFullMessage() throws {
        let references = try JSONDecoder().decode([RemoteMessageItem].self, from: Data("""
        [
          {"type":"reference","messageId":"m1","ordinal":"1","revision":"3","preview":"loading"},
          {"messageId":"m2","ordinal":"2","revision":"1","runId":null,"commandId":null,"role":"assistant","status":"complete","createdAt":"2026-09-11T00:00:00Z","blocks":[{"type":"future"}],"contentState":"complete","preview":"done","originalContentBytes":"2"}
        ]
        """.utf8))
        XCTAssertEqual(references.count, 2)
        if case .reference = references[0] {} else { XCTFail("Expected reference") }
        if case .message(let message) = references[1] {
            XCTAssertEqual(message.blocks.first?.type, "future")
        } else { XCTFail("Expected full message") }
    }

    func testConversationVisibilityExcludesToolOnlyAndLegacyPlaceholderMessages() throws {
        let items = try JSONDecoder().decode([RemoteMessageItem].self, from: Data("""
        [
          {"messageId":"user","ordinal":"1","revision":"1","role":"user","status":"complete","createdAt":"2026-09-11T00:00:00Z","blocks":[{"type":"text","text":"Hello"}],"contentState":"complete","preview":"Hello"},
          {"messageId":"tool","ordinal":"2","revision":"1","role":"assistant","status":"complete","createdAt":"2026-09-11T00:00:00Z","blocks":[{"type":"tool"}],"contentState":"complete","preview":""},
          {"messageId":"placeholder","ordinal":"3","revision":"1","role":"assistant","status":"complete","createdAt":"2026-09-11T00:00:00Z","blocks":[{"type":"markdown","text":"请升级 App 查看完整内容"}],"contentState":"complete","preview":""},
          {"type":"reference","messageId":"reference","ordinal":"4","revision":"1","preview":"Loading"}
        ]
        """.utf8))
        XCTAssertEqual(items.filter(RemoteConversationVisibility.isVisible).map(\.id), ["user", "reference"])
    }

    func testSameRevisionFullMessageReplacesReferenceButNotReverse() throws {
        let values = try JSONDecoder().decode([RemoteMessageItem].self, from: Data("""
        [
          {"type":"reference","messageId":"m1","ordinal":"1","revision":"3","preview":"loading"},
          {"messageId":"m1","ordinal":"1","revision":"3","runId":null,"commandId":null,"role":"assistant","status":"complete","createdAt":"2026-09-11T00:00:00Z","blocks":[],"contentState":"desktop_only","preview":"large","originalContentBytes":"600000"}
        ]
        """.utf8))
        let merged = RemoteSessionMerge.messages([values[0]], incoming: [values[1], values[0]])
        XCTAssertEqual(merged.count, 1)
        if case .message(let message) = merged[0] { XCTAssertEqual(message.contentState, "desktop_only") }
        else { XCTFail("Full message must not be downgraded") }
    }

    func testProjectionFourMessageDecodesThinkingAndContentReference() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"7","revision":"3","runId":"r1","commandId":null,
         "role":"assistant","status":"streaming","createdAt":"2026-09-16T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"2","contentState":"complete",
         "contentUnavailableReason":null,"preview":"正在思考","originalContentBytes":"128",
         "blocks":[{"blockId":"b1","type":"thinking","text":"分析中","toolCallId":null},
                   {"blockId":"b2","type":"markdown","contentRef":{"contentId":"c1","version":"4","sizeBytes":"10","sha256":"abc","format":"markdown"}}]}
        """.utf8))

        XCTAssertEqual(message.projectionVersion, 4)
        XCTAssertEqual(message.effectiveDisplayOrdinal, "2")
        XCTAssertEqual(message.blocks.first?.type, "thinking")
        XCTAssertEqual(message.blocks.last?.contentRef?.contentId, "c1")
    }

    func testMessageDeltaAppendsUsingUTF8ByteOffset() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"8","runId":"r1","commandId":null,
         "role":"assistant","status":"streaming","createdAt":"2026-09-16T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"3","blocks":[{"blockId":"b1","type":"thinking","text":"你好"}],
         "contentState":"complete","contentUnavailableReason":null,"preview":"你好","originalContentBytes":"80"}
        """.utf8))
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [.message(message)], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        let delta = try Self.event(
            seq: "11", eventType: "message.delta",
            payload: "{\"messageId\":\"m1\",\"blockId\":\"b1\",\"baseRevision\":\"8\",\"revision\":\"9\",\"operation\":\"append\",\"offsetBytes\":\"6\",\"text\":\"，继续\",\"preview\":\"你好，继续\",\"status\":\"streaming\",\"displayOrdinal\":\"3\",\"originalContentBytes\":\"91\"}"
        )

        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(delta, into: cache),
              case .message(let result) = updated.messages.first else {
            return XCTFail("Expected delta to apply")
        }
        XCTAssertEqual(result.blocks.first?.text, "你好，继续")
        XCTAssertEqual(result.revision, "9")
        XCTAssertEqual(updated.lastAppliedSeq, "11")
    }

    func testMessageDeltaWithWrongOffsetRequestsFullMessage() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"8","runId":null,"commandId":null,
         "role":"assistant","status":"streaming","createdAt":"2026-09-16T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"1","blocks":[{"blockId":"b1","type":"text","text":"你好"}],
         "contentState":"complete","preview":"你好","originalContentBytes":"20"}
        """.utf8))
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [.message(message)], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        let delta = try Self.event(
            seq: "11", eventType: "message.delta",
            payload: "{\"messageId\":\"m1\",\"blockId\":\"b1\",\"baseRevision\":\"8\",\"revision\":\"9\",\"operation\":\"append\",\"offsetBytes\":\"2\",\"text\":\"x\"}"
        )

        XCTAssertEqual(
            RemoteSessionEventReducer.reduce(delta, into: cache),
            .needsMessage(messageId: "m1", revision: "9")
        )
    }

    func testReplyContentValidationUsesUTF8BytesAndSHA256() {
        let text = "你好"
        XCTAssertTrue(RemoteReplyContentValidator.validates(
            text: text, sizeBytes: "6", sha256: RemoteCommandCodec.hash(Data(text.utf8))
        ))
        XCTAssertFalse(RemoteReplyContentValidator.validates(
            text: text, sizeBytes: "2", sha256: RemoteCommandCodec.hash(Data(text.utf8))
        ))
        XCTAssertFalse(RemoteReplyContentValidator.validates(
            text: text, sizeBytes: "06", sha256: RemoteCommandCodec.hash(Data(text.utf8))
        ))
        XCTAssertFalse(RemoteReplyContentValidator.validates(
            text: text, sizeBytes: "6",
            sha256: RemoteCommandCodec.hash(Data(text.utf8)).uppercased()
        ))
    }

    func testReplyContentLimitsUseStricterServerValuesAndHardCaps() throws {
        func limits(content: Int, chunk: Int) throws -> RemoteLimits {
            try JSONDecoder().decode(RemoteLimits.self, from: Data("""
            {"desktopLimitScope":"owner","maxRegisteredDesktops":10,"maxOnlineDesktops":5,
             "reconnectSlotRetentionSeconds":30,"maxSessionSubscriptions":5,"maxTextBytes":1000,
             "maxWsFrameBytes":65536,"maxRemoteMessageBytes":524288,"maxHttpResponseBytes":1048576,
             "maxPageSize":100,"heartbeatIntervalSeconds":25,"heartbeatTimeoutSeconds":75,
             "reconcileIntervalSeconds":45,"eventRetentionDays":7,
             "replyContentChunkBytes":\(chunk),"maxReplyContentBytes":\(content)}
            """.utf8))
        }
        let strict = RemoteReplyContentValidator.Limits(
            server: try limits(content: 1_000, chunk: 100)
        )
        XCTAssertEqual(strict.contentBytes, 1_000)
        XCTAssertEqual(strict.chunkBytes, 100)
        let capped = RemoteReplyContentValidator.Limits(
            server: try limits(content: 99_999_999, chunk: 99_999)
        )
        XCTAssertEqual(capped.contentBytes, 16_777_216)
        XCTAssertEqual(capped.chunkBytes, 32_768)
        XCTAssertEqual(capped.itemsPerPage, 4)
        XCTAssertEqual(capped.chunkCount, 1_024)
    }

    func testReplyContentRequestGateRejectsOldVersionAndCancelledCallbacks() {
        var gate = RemoteReplyContentRequestGate()
        let oldVersion = gate.begin(sessionId: "session_1", contentId: "content_1")
        XCTAssertTrue(gate.isCurrent(oldVersion))

        let newVersion = gate.begin(sessionId: "session_1", contentId: "content_1")
        XCTAssertFalse(gate.isCurrent(oldVersion))
        XCTAssertTrue(gate.isCurrent(newVersion))

        let independent = gate.begin(sessionId: "session_1", contentId: "content_2")
        XCTAssertTrue(gate.isCurrent(newVersion))
        XCTAssertTrue(gate.isCurrent(independent))

        gate.cancelAll()
        XCTAssertFalse(gate.isCurrent(newVersion))
        XCTAssertFalse(gate.isCurrent(independent))
    }

    func testSessionReadRequestGateRejectsCallbacksFromPreviousSnapshot() {
        var gate = RemoteSessionReadRequestGate()
        let initialPage = gate.token
        let initialReply = gate.token

        XCTAssertTrue(gate.isCurrent(initialPage))
        XCTAssertTrue(gate.isCurrent(initialReply))

        gate.invalidate()
        let replacementSnapshot = gate.token

        XCTAssertFalse(gate.isCurrent(initialPage))
        XCTAssertFalse(gate.isCurrent(initialReply))
        XCTAssertTrue(gate.isCurrent(replacementSnapshot))

        gate.invalidate()
        XCTAssertFalse(gate.isCurrent(replacementSnapshot))
    }

    func testReplyContentMetadataRejectsBadFormatHashIdentifiersAndBounds() {
        let text = "hello"
        let hash = RemoteCommandCodec.hash(Data(text.utf8))
        let limits = RemoteReplyContentValidator.Limits(server: nil)
        let reference = RemoteReplyContentReference(
            contentId: "content_1", version: "1", sizeBytes: "5",
            sha256: hash, format: "text"
        )
        let valid = RemoteReplyContentVersion(
            contentId: "content_1", version: "1", messageId: "message_1",
            blockId: "block_1", sizeBytes: "5", sha256: hash,
            format: "text", chunkCount: 1
        )
        XCTAssertTrue(RemoteReplyContentValidator.validatesMetadata(
            valid, reference: reference, messageId: "message_1", blockId: "block_1",
            limits: limits
        ))
        let badFormat = RemoteReplyContentReference(
            contentId: "content_1", version: "1", sizeBytes: "5",
            sha256: hash, format: "html"
        )
        XCTAssertFalse(RemoteReplyContentValidator.validatesReference(badFormat, limits: limits))
        let badHash = RemoteReplyContentReference(
            contentId: "content_1", version: "1", sizeBytes: "5",
            sha256: hash.uppercased(), format: "text"
        )
        XCTAssertFalse(RemoteReplyContentValidator.validatesReference(badHash, limits: limits))
        let badId = RemoteReplyContentReference(
            contentId: "content/1", version: "1", sizeBytes: "5",
            sha256: hash, format: "text"
        )
        XCTAssertFalse(RemoteReplyContentValidator.validatesReference(badId, limits: limits))
        let tooManyChunks = RemoteReplyContentVersion(
            contentId: "content_1", version: "1", messageId: "message_1",
            blockId: "block_1", sizeBytes: "5", sha256: hash,
            format: "text", chunkCount: 1_025
        )
        XCTAssertFalse(RemoteReplyContentValidator.validatesMetadata(
            tooManyChunks, reference: reference, messageId: "message_1", blockId: "block_1",
            limits: limits
        ))
    }

    func testReplyContentAssemblyHandlesOrderingDuplicatesAndCompleteness() {
        let first = "你好"
        let second = "abc"
        let combined = first + second
        let fullHash = RemoteCommandCodec.hash(Data(combined.utf8))
        let reference = RemoteReplyContentReference(
            contentId: "content_1", version: "2", sizeBytes: "9",
            sha256: fullHash, format: "markdown"
        )
        let metadata = RemoteReplyContentVersion(
            contentId: "content_1", version: "2", messageId: "message_1",
            blockId: "block_1", sizeBytes: "9", sha256: fullHash,
            format: "markdown", chunkCount: 2
        )
        let limits = RemoteReplyContentValidator.Limits(server: nil)
        func item(_ index: Int, _ text: String) -> RemoteReplyContentChunkPage.Item {
            .init(
                index: index, text: text,
                sha256: RemoteCommandCodec.hash(Data(text.utf8)),
                sizeBytes: String(text.utf8.count)
            )
        }
        func page(
            _ items: [RemoteReplyContentChunkPage.Item], cursor: String?
        ) -> RemoteReplyContentChunkPage {
            .init(
                contentId: reference.contentId, version: reference.version,
                sha256: reference.sha256, items: items, nextCursor: cursor
            )
        }

        var outOfOrder = RemoteReplyContentAssembly(
            reference: reference, metadata: metadata, limits: limits
        )
        XCTAssertEqual(outOfOrder.apply(page([item(1, second)], cursor: "cursor_1")),
                       .more(cursor: "cursor_1", partial: ""))
        XCTAssertEqual(outOfOrder.apply(page([item(0, first)], cursor: nil)), .complete(combined))

        var duplicate = RemoteReplyContentAssembly(
            reference: reference, metadata: metadata, limits: limits
        )
        XCTAssertNotNil(duplicate.apply(page([item(0, first)], cursor: "cursor_1")))
        XCTAssertEqual(
            duplicate.apply(page([item(0, first), item(1, second)], cursor: nil)),
            .complete(combined)
        )

        var conflict = RemoteReplyContentAssembly(
            reference: reference, metadata: metadata, limits: limits
        )
        XCTAssertNotNil(conflict.apply(page([item(0, first)], cursor: "cursor_1")))
        XCTAssertNil(conflict.apply(page([item(0, "different")], cursor: nil)))

        var missing = RemoteReplyContentAssembly(
            reference: reference, metadata: metadata, limits: limits
        )
        XCTAssertNil(missing.apply(page([item(0, first)], cursor: nil)))

        var repeatedCursor = RemoteReplyContentAssembly(
            reference: reference, metadata: metadata, limits: limits
        )
        XCTAssertNotNil(repeatedCursor.apply(page([item(0, first)], cursor: "cursor_1")))
        XCTAssertNil(repeatedCursor.apply(page([], cursor: "cursor_1")))

        let oversizedPage = page((0...4).map { item($0 % 2, $0 % 2 == 0 ? first : second) }, cursor: nil)
        XCTAssertFalse(RemoteReplyContentValidator.validatesPage(
            oversizedPage, reference: reference, limits: limits
        ))
    }

    func testEventReducerRejectsGapAndRequestsUnknownEventRebuild() throws {
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "10", cacheGeneration: 1
        )
        let gap = try Self.event(seq: "12", eventType: "session.reset", payload: "{\"reason\":\"SNAPSHOT_REPLACED\"}")
        XCTAssertEqual(RemoteSessionEventReducer.reduce(gap, into: cache), .invalid)
        let unknown = try Self.event(seq: "11", eventType: "future.event", payload: "{}")
        XCTAssertEqual(RemoteSessionEventReducer.reduce(unknown, into: cache), .rebuild)
    }

    func testDeleteEventCreatesTombstoneThatRejectsOlderMessage() throws {
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "10", cacheGeneration: 1
        )
        let deletion = try Self.event(seq: "11", eventType: "message.deleted", payload: "{\"messageId\":\"m1\",\"revision\":\"5\"}")
        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(deletion, into: cache) else {
            return XCTFail("Expected deletion to apply")
        }
        XCTAssertEqual(updated.messageTombstones["m1"], "5")
        XCTAssertNotEqual(RemoteDecimalString.compare(updated.messageTombstones["m1"]!, "4"), .orderedAscending)
    }

    func testExpectedResetRebuildsAndCatalogPublicationDefersOnlyDuringDetail() throws {
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "10", cacheGeneration: 1
        )
        let reset = try Self.event(
            seq: "11", eventType: "session.reset", payload: "{\"reason\":\"SNAPSHOT_REPLACED\"}"
        )

        XCTAssertEqual(RemoteSessionEventReducer.reduce(reset, into: cache), .rebuild)
        XCTAssertFalse(RemoteSessionCatalogPublicationPolicy.shouldDefer(
            activeSessionId: nil, navigationSessionId: nil
        ))
        XCTAssertTrue(RemoteSessionCatalogPublicationPolicy.shouldDefer(
            activeSessionId: "session", navigationSessionId: nil
        ))
        XCTAssertTrue(RemoteSessionCatalogPublicationPolicy.shouldDefer(
            activeSessionId: nil, navigationSessionId: "session"
        ))
    }

    func testRemoteCommandEncodingIsStableAndOmitsAbsentOptionalFields() throws {
        let request = RemoteCommandRequest.createSession(
            commandId: UUID(uuidString: "355f92a3-0c49-49be-8456-2a3b28ecb664")!,
            deviceId: "dev_pc_01", text: "hello",
            expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let first = try RemoteCommandCodec.encode(request)
        let second = try RemoteCommandCodec.encode(request)
        XCTAssertEqual(first, second)
        XCTAssertEqual(RemoteCommandCodec.hash(first).count, 64)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: first) as? [String: Any])
        XCTAssertNil(object["sessionId"])
        XCTAssertNil(object["expectedControlVersion"])
        XCTAssertEqual(object["type"] as? String, "create_session")
        let decoded = try JSONDecoder().decode(RemoteCommandRequest.self, from: first)
        XCTAssertEqual(decoded, request)
    }

    func testPreparedCommandUsesInputV2EnvelopeOnly() throws {
        let request = RemoteCommandRequest.preparedSendMessage(
            commandId: UUID(uuidString: "33333333-3333-4333-8333-333333333333")!,
            deviceId: "desktop", sessionId: "session", controlVersion: "8",
            inputVersion: "4",
            preparationId: "22222222-2222-4222-8222-222222222222",
            inputDigest: String(repeating: "a", count: 64),
            expiresAt: "2026-09-15T08:01:00.000Z"
        )
        let data = try RemoteCommandCodec.encode(request)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(object["inputSchemaVersion"] as? Int, 2)
        XCTAssertEqual(object["expectedInputVersion"] as? String, "4")
        let payload = try XCTUnwrap(object["payload"] as? [String: Any])
        XCTAssertEqual(Set(payload.keys), ["inputPreparationId", "inputDigest"])
        XCTAssertNil(payload["text"])
        XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: data), request)
    }

    func testInputCapabilitiesAndModelCatalogDecodeProjectionTwo() throws {
        let capabilities = try JSONDecoder().decode(RemoteInputCapabilities.self, from: Data("""
        {"deviceId":"desktop","inputSchemaVersions":[1,2],"modelCatalogVersion":"5",
         "capabilities":["input_schema_v2","model_selection_v1"],
         "purposes":{"create_session":{"supported":true,"available":true},"send_message":{"supported":true,"available":true}},
         "features":{"textInput":true,"fileUpload":false,"agentSelection":true,"modelSelection":true,"workspaceSelection":false,"expertSuiteSelection":false,"generationModelSelection":false},
         "limits":{"maxTextBytes":4096,"maxAttachments":10,"preparationLifetimeSeconds":1800,"readyLifetimeSeconds":900,"claimLeaseSeconds":30,"attachments":{}},
         "models":[{"modelRef":"model_ref","modelId":"GLM-5.1:Channel-A","version":"3","source":"subscription","displayName":"对话模型","providerLabel":"服务商","available":true,"unavailableReason":null,"inputCapabilities":{"text":true,"image":true,"toolCalling":true},"thinking":{"options":["off","high"],"default":"off"}}],
         "serverTime":"2026-09-15T08:00:00.000Z"}
        """.utf8))
        XCTAssertEqual(capabilities.models.first?.modelId, "GLM-5.1:Channel-A")
        XCTAssertEqual(capabilities.models.first?.id, "model_ref@3")
        XCTAssertEqual(capabilities.models.first?.source, .subscription)
        XCTAssertEqual(capabilities.models.first?.inputCapabilities.image, true)
        XCTAssertTrue(capabilities.purposes.sendMessage.available)
        XCTAssertEqual(capabilities.models.first?.thinking.options, ["off", "high"])
        XCTAssertTrue(capabilities.models.first?.thinking.supportsToggle == true)
        XCTAssertEqual(capabilities.models.first?.thinking.effectiveLevel(selected: nil), "off")
        XCTAssertEqual(capabilities.models.first?.thinking.preferredEnabledLevel, "high")
    }

    private func integrationModel(version: String = "2", source: RemoteModelSource = .subscription,
                                  available: Bool = true, options: [String] = []) -> RemoteModelCatalogItem {
        .init(modelRef: "preset-fast", version: version, source: source, displayName: "快速", providerLabel: nil,
              available: available, unavailableReason: nil,
              inputCapabilities: .init(text: true, image: true, toolCalling: true),
              thinking: .init(options: options, default: options.first))
    }

    func testModelSwitchConfirmationUsesCachedModelUntilNextTurn() {
        var state = RemoteLocalModelChanges()
        let fast = RemoteLocalModelChanges.Selection(modelRef: "fast", source: "subscription", name: "快速")
        let flash = RemoteLocalModelChanges.Selection(modelRef: "flash", source: "subscription", name: "DeepSeek-Flash")
        let custom = RemoteLocalModelChanges.Selection(modelRef: "flash", source: "custom", name: "DeepSeek-Flash")
        func cached(_ current: RemoteLocalModelChanges.Selection, _ next: RemoteLocalModelChanges.Selection,
                    user: String? = "u1", earlier: Bool = false) -> RemoteLocalModelChanges.Selection? {
            state.cachedModelRequiringConfirmation(previous: current, next: next, latestUserID: user, hasEarlierMessages: earlier)
        }

        XCTAssertNil(cached(fast, flash, user: nil))
        XCTAssertEqual(cached(fast, flash, user: nil, earlier: true), fast)
        XCTAssertNil(cached(fast, fast))
        XCTAssertEqual(cached(fast, flash), fast)
        XCTAssertTrue(state.notices.isEmpty)

        _ = state.record(previous: fast, next: flash, afterOrdinal: "1", latestUserID: "u1")
        XCTAssertNil(cached(flash, fast))
        XCTAssertNil(cached(flash, flash))
        XCTAssertEqual(cached(flash, custom), fast)
        XCTAssertEqual(cached(flash, fast, user: "u2"), flash)
        state.seal()
        XCTAssertEqual(cached(flash, fast), flash)
    }

    func testLocalModelChangesMergeUntilNextMessageAndCancelWhenReverted() {
        var state = RemoteLocalModelChanges()
        let a = RemoteLocalModelChanges.Selection(modelRef: "a", source: "subscription", name: "A")
        let b = RemoteLocalModelChanges.Selection(modelRef: "b", source: "subscription", name: "B")
        let c = RemoteLocalModelChanges.Selection(modelRef: "c", source: "custom", name: "C")
        XCTAssertNotNil(state.record(previous: a, next: b, afterOrdinal: "10", latestUserID: "u1"))
        XCTAssertNotNil(state.record(previous: b, next: c, afterOrdinal: "12", latestUserID: "u1"))
        XCTAssertEqual(state.notices.count, 1)
        XCTAssertEqual(state.notices.first?.previous, a)
        XCTAssertEqual(state.notices.first?.next, c)
        XCTAssertEqual(state.notices.first?.afterOrdinal, "10", "Streaming and history refresh must not move the anchor")
        XCTAssertNil(state.record(previous: c, next: a, afterOrdinal: "12", latestUserID: "u1"))
        XCTAssertTrue(state.notices.isEmpty)
    }

    func testLocalModelChangesPreserveEarlierTurnAndIgnoreSameSelection() {
        var state = RemoteLocalModelChanges()
        let a = RemoteLocalModelChanges.Selection(modelRef: "a", source: "subscription", name: "A")
        let b = RemoteLocalModelChanges.Selection(modelRef: "b", source: "subscription", name: "B")
        let firstID = state.record(previous: a, next: b, afterOrdinal: "10", latestUserID: "u1")
        XCTAssertNil(state.record(previous: b, next: b, afterOrdinal: "10", latestUserID: "u1"))
        XCTAssertEqual(state.notices.first?.id, firstID)
        state.seal()
        _ = state.record(previous: b, next: a, afterOrdinal: "10", latestUserID: "u1")
        XCTAssertEqual(state.notices.count, 2, "An accepted send freezes the earlier record even before projection arrives")
        XCTAssertEqual(state.notices.first?.id, firstID)
        state = RemoteLocalModelChanges()
        XCTAssertTrue(state.notices.isEmpty, "Leaving the screen discards all local records")
    }

    func testLocalModelChangesDoNotMergeAcrossRemoteUserMessages() {
        var state = RemoteLocalModelChanges()
        let a = RemoteLocalModelChanges.Selection(modelRef: "a", source: "subscription", name: "A")
        let b = RemoteLocalModelChanges.Selection(modelRef: "b", source: "subscription", name: "B")
        _ = state.record(previous: a, next: b, afterOrdinal: "10", latestUserID: "u1")
        _ = state.record(previous: b, next: a, afterOrdinal: "20", latestUserID: "u2")
        XCTAssertEqual(state.notices.count, 2)
        XCTAssertEqual(state.notices.map(\.afterOrdinal), ["10", "20"])
    }


    func testKeepSessionResolvesCurrentSameIdentityWithoutRewritingHistoricalModel() throws {
        let old = RemoteInputModel(modelRef: "preset-fast", version: "1", source: "subscription",
                                   displayName: "快速", providerLabel: nil, thinkingLevel: nil)
        let current = integrationModel()
        let resolved = RemoteInputModelSelection.effectiveSessionModel(selectedKey: "__keep_session__", sessionModel: old, models: [current])
        XCTAssertEqual(resolved?.id, current.id)
        XCTAssertTrue(resolved?.inputCapabilities.image == true)
        XCTAssertEqual(old.version, "1")
        let selection = try RemoteInputModelSelection.preparation(selectedKey: "__keep_session__", create: false,
                                                                 thinking: nil, models: [current])
        XCTAssertEqual(selection.model.mode, .keepSession)
        XCTAssertNil(selection.model.expectedVersion, "Server freezes the current version for a new preparation")
        XCTAssertNil(selection.thinking)
        XCTAssertFalse(current.thinking.supportsToggle)
        for unavailable in [integrationModel(version: "0"), integrationModel(source: .custom), integrationModel(available: false)] {
            XCTAssertNil(RemoteInputModelSelection.effectiveSessionModel(selectedKey: "__keep_session__", sessionModel: old, models: [unavailable]))
        }
    }

    func testExplicitModelChoiceCannotFallBackOrLoseThinkingWhenCatalogChanges() throws {
        for create in [false, true] {
            XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: "preset-fast@1", create: create,
                                                                           thinking: nil, models: [integrationModel()]))
            XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: "preset-fast@2", create: create,
                                                                           thinking: "high", models: [integrationModel()]))
            XCTAssertThrowsError(try RemoteInputModelSelection.preparation(selectedKey: "preset-fast@2", create: create,
                                                                           thinking: nil, models: [integrationModel(available: false)]))
            let selection = try RemoteInputModelSelection.preparation(selectedKey: "preset-fast@2", create: create,
                thinking: "high", models: [integrationModel(options: ["off", "high"])])
            XCTAssertEqual(selection.model.mode, .selected)
            XCTAssertEqual(selection.model.modelRef, "preset-fast")
            XCTAssertEqual(selection.model.expectedVersion, "2")
            XCTAssertEqual(selection.thinking, "high")
        }
    }

    func testEffectiveModelSelectionResolvesInheritedAndKeptModels() throws {
        let catalog = try JSONDecoder().decode(RemoteModelCatalog.self, from: Data("""
        {"deviceId":"desktop","catalogVersion":"1","lastPublicationId":null,
         "syncStatus":"ready","syncedAt":"2026-09-17T08:00:00Z",
         "items":[
          {"modelRef":"text","version":"1","source":"subscription","displayName":"Text",
           "providerLabel":null,"available":true,"unavailableReason":null,
           "inputCapabilities":{"text":true,"image":false,"toolCalling":true},
           "thinking":{"options":["off"],"default":"off"}},
          {"modelRef":"vision","version":"2","source":"subscription","displayName":"Vision",
           "providerLabel":null,"available":true,"unavailableReason":null,
           "inputCapabilities":{"text":true,"image":true,"toolCalling":true},
           "thinking":{"options":["off","high"],"default":"off"}}
         ],"serverTime":"2026-09-17T08:00:00Z"}
        """.utf8))
        let agentDefault = RemoteAgentDefaultInput(
            modelRef: "text", modelVersion: "1", thinkingLevel: "off"
        )
        let sessionModel = RemoteInputModel(
            modelRef: "text", version: "1", source: "subscription",
            displayName: "Text", providerLabel: nil, thinkingLevel: "off"
        )

        XCTAssertFalse(RemoteInputModelSelection.effectiveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: agentDefault,
            models: catalog.items
        )?.inputCapabilities.image ?? true)
        XCTAssertFalse(RemoteInputModelSelection.effectiveSessionModel(
            selectedKey: "__keep_session__", sessionModel: sessionModel,
            models: catalog.items
        )?.inputCapabilities.image ?? true)
        XCTAssertTrue(RemoteInputModelSelection.effectiveCreateModel(
            selectedKey: "vision@2", agentDefault: nil, models: catalog.items
        )?.inputCapabilities.image == true)
        XCTAssertNil(RemoteInputModelSelection.effectiveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: nil, models: catalog.items
        ))
    }

    func testCreateModelResolutionPrefersAgentThenMainAgentThenFastFallback() throws {
        let caps = RemoteModelInputCapabilities(text: true, image: true, toolCalling: true)
        let fast = RemoteModelCatalogItem(
            modelRef: "opaque-fast", version: "3", source: .subscription,
            displayName: "快速", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: [], default: nil), modelId: "yd-fast"
        )
        let customNamedFast = RemoteModelCatalogItem(
            modelRef: "custom-fast", version: "1", source: .custom,
            displayName: "快速", providerLabel: "custom", available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: [], default: nil), modelId: nil
        )
        let mainModel = RemoteModelCatalogItem(
            modelRef: "opaque-main", version: "2", source: .subscription,
            displayName: "Kimi-K3", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: ["off", "high"], default: "off"), modelId: "kimi-k3"
        )
        let lockedMain = RemoteModelCatalogItem(
            modelRef: "opaque-ultra", version: "1", source: .subscription,
            displayName: "旗舰", providerLabel: nil, available: false, unavailableReason: "PERMISSION_DENIED",
            inputCapabilities: caps, thinking: .init(options: ["off", "high"], default: "high"), modelId: "yd-ultra"
        )
        let models = [customNamedFast, lockedMain, mainModel, fast]

        // 1. Exact selected-agent match keeps protocol inherit_agent.
        let exactDefault = RemoteAgentDefaultInput(modelRef: "opaque-main", modelVersion: "2", thinkingLevel: "high")
        let exact = try XCTUnwrap(RemoteInputModelSelection.resolveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: exactDefault, mainAgentDefault: exactDefault, models: models
        ))
        XCTAssertEqual(exact.model, mainModel)
        XCTAssertEqual(exact.source, .inheritAgent)
        XCTAssertEqual(exact.thinkingLevel, "high")
        let exactPrep = try RemoteInputModelSelection.createPreparation(
            resolution: exact, selectedThinking: nil, models: models
        )
        XCTAssertEqual(exactPrep.model.mode, .inheritAgent)
        XCTAssertNil(exactPrep.thinking)

        // 2. Selected agent missing defaultInput falls back to main agent default and prepares selected.
        let fromMain = try XCTUnwrap(RemoteInputModelSelection.resolveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: nil, mainAgentDefault: exactDefault, models: models
        ))
        XCTAssertEqual(fromMain.model, mainModel)
        XCTAssertEqual(fromMain.source, .fallback)
        XCTAssertEqual(fromMain.thinkingLevel, "high")
        let mainPrep = try RemoteInputModelSelection.createPreparation(
            resolution: fromMain, selectedThinking: nil, models: models
        )
        XCTAssertEqual(mainPrep.model.mode, .selected)
        XCTAssertEqual(mainPrep.model.modelRef, "opaque-main")
        XCTAssertEqual(mainPrep.model.expectedVersion, "2")
        XCTAssertEqual(mainPrep.thinking, "high")

        // 3. Version-drifted agent default resolves newer catalog version of same modelRef, never older.
        let olderRef = RemoteAgentDefaultInput(modelRef: "opaque-main", modelVersion: "1", thinkingLevel: "high")
        let drifted = try XCTUnwrap(RemoteInputModelSelection.resolveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: olderRef, mainAgentDefault: olderRef, models: models
        ))
        XCTAssertEqual(drifted.model, mainModel)
        XCTAssertEqual(drifted.source, .fallback)
        let driftedPrep = try RemoteInputModelSelection.createPreparation(
            resolution: drifted, selectedThinking: nil, models: models
        )
        XCTAssertEqual(driftedPrep.model.mode, .selected)
        XCTAssertEqual(driftedPrep.model.expectedVersion, "2")

        let staleCatalogRef = RemoteAgentDefaultInput(modelRef: "opaque-main", modelVersion: "9", thinkingLevel: "high")
        let staleFallback = try XCTUnwrap(RemoteInputModelSelection.resolveCreateModel(
            selectedKey: "__inherit_agent__", agentDefault: staleCatalogRef, mainAgentDefault: staleCatalogRef, models: models
        ))
        XCTAssertEqual(staleFallback.model, fast, "Must not downgrade to an older model version")
        XCTAssertEqual(staleFallback.source, .fallback)

        // 4. Missing or unavailable (PERMISSION_DENIED) main agent default falls back to subscription Fast.
        let lockedDefault = RemoteAgentDefaultInput(modelRef: "opaque-ultra", modelVersion: "1", thinkingLevel: "high")
        for defaultInput in [nil, lockedDefault] {
            let fallback = try XCTUnwrap(RemoteInputModelSelection.resolveCreateModel(
                selectedKey: "__inherit_agent__", agentDefault: defaultInput, mainAgentDefault: defaultInput, models: models
            ))
            XCTAssertEqual(fallback.model, fast)
            XCTAssertEqual(fallback.source, .fallback)
            XCTAssertNil(fallback.thinkingLevel, "Fallback Fast model must not inherit an unavailable model's thinking level")
            let prep = try RemoteInputModelSelection.createPreparation(
                resolution: fallback, selectedThinking: nil, models: models
            )
            XCTAssertEqual(prep.model.mode, .selected)
            XCTAssertEqual(prep.model.modelRef, "opaque-fast")
            XCTAssertEqual(prep.model.expectedVersion, "3")
            XCTAssertNil(prep.thinking)
        }

        // 5. Legacy desktop without modelId falls back by subscription display name, never custom models.
        let legacyFast = RemoteModelCatalogItem(
            modelRef: "legacy-fast", version: "1", source: .subscription,
            displayName: "Fast", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: [], default: nil), modelId: nil
        )
        XCTAssertEqual(RemoteInputModelSelection.fastFallbackModel(in: [customNamedFast, legacyFast]), legacyFast)
        XCTAssertNil(RemoteInputModelSelection.fastFallbackModel(in: [customNamedFast, mainModel]))

        // 6. Explicit user selection that became unavailable never silently falls back to Fast.
        XCTAssertNil(RemoteInputModelSelection.resolveCreateModel(
            selectedKey: "removed-model@1", agentDefault: exactDefault, mainAgentDefault: exactDefault, models: models
        ))
    }

    func testCreateModelPresentationCoversCloudToDesktopLoadingAndResolution() {
        let caps = RemoteModelInputCapabilities(text: true, image: true, toolCalling: true)
        let mainModel = RemoteModelCatalogItem(
            modelRef: "opaque-main", version: "2", source: .subscription,
            displayName: "Kimi-K3", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: ["off", "high"], default: "off"), modelId: "kimi-k3"
        )
        let fastModel = RemoteModelCatalogItem(
            modelRef: "opaque-fast", version: "1", source: .subscription,
            displayName: "快速", providerLabel: nil, available: true, unavailableReason: nil,
            inputCapabilities: caps, thinking: .init(options: [], default: nil), modelId: "yd-fast"
        )
        let inheritResolution = RemoteInputModelSelection.CreateResolution(
            model: mainModel, source: .inheritAgent, thinkingLevel: "high"
        )
        let fallbackResolution = RemoteInputModelSelection.CreateResolution(
            model: fastModel, source: .fallback, thinkingLevel: nil
        )
        let explicitResolution = RemoteInputModelSelection.CreateResolution(
            model: mainModel, source: .explicit, thinkingLevel: nil
        )

        // Switching from cloud to desktop while input capabilities are still fetching shows loading, not unavailable.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: false, isLoadingInputCapabilities: true, isAwaitingBootstrap: false,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: false,
                hasInputMetadataError: false, isLoadingModels: true, isLoadingAgents: true,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: false, resolution: nil
            ),
            .loading
        )

        // Cached desktop before bootstrap completes shows loading when online and device advertises input v2.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: false, isLoadingInputCapabilities: false, isAwaitingBootstrap: true,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: false,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: false,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: false, resolution: nil
            ),
            .loading
        )

        // Offline launch or legacy desktop without input v2 stays unavailable rather than spinning forever.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: false, isLoadingInputCapabilities: false, isAwaitingBootstrap: true,
                isNetworkAvailable: false, deviceAdvertisesInputV2: true, hasInputCapabilities: false,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: false,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: false, resolution: nil
            ),
            .unavailable
        )
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: false, isLoadingInputCapabilities: false, isAwaitingBootstrap: true,
                isNetworkAvailable: true, deviceAdvertisesInputV2: false, hasInputCapabilities: false,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: false,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: false, resolution: nil
            ),
            .unavailable
        )

        // Before agent catalog finishes loading, inherit_agent waits instead of flashing a fallback model.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: true, isLoadingInputCapabilities: false, isAwaitingBootstrap: false,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: true,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: true,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: false, resolution: fallbackResolution
            ),
            .loading
        )

        // Returning to a desktop with ready metadata keeps showing the main agent default without flicker during background refresh.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: true, isLoadingInputCapabilities: true, isAwaitingBootstrap: false,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: true,
                hasInputMetadataError: false, isLoadingModels: true, isLoadingAgents: true,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: true, resolution: inheritResolution
            ),
            .model(inheritResolution)
        )

        // Explicit user model choice displays immediately even while agents are refreshing.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: true, isLoadingInputCapabilities: false, isAwaitingBootstrap: false,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: true,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: true,
                selectedKey: mainModel.id, hasReadyAgentCatalog: false, resolution: explicitResolution
            ),
            .model(explicitResolution)
        )

        // Empty available model set after loading finishes asks user to choose a model.
        XCTAssertEqual(
            RemoteInputModelSelection.createModelPresentation(
                supportsInputV2: true, isLoadingInputCapabilities: false, isAwaitingBootstrap: false,
                isNetworkAvailable: true, deviceAdvertisesInputV2: true, hasInputCapabilities: true,
                hasInputMetadataError: false, isLoadingModels: false, isLoadingAgents: false,
                selectedKey: "__inherit_agent__", hasReadyAgentCatalog: true, resolution: nil
            ),
            .selectModel
        )

        // Pending empty model catalog falls back to input-capabilities models, while ready empty catalog is authoritative.
        let inputCaps = RemoteInputCapabilities(
            deviceId: "dev_1",
            inputSchemaVersions: [2],
            modelCatalogVersion: "2",
            capabilities: ["input_schema_v2", "model_selection_v1"],
            purposes: .init(
                createSession: .init(supported: true, available: true),
                sendMessage: .init(supported: true, available: true)
            ),
            features: .init(
                textInput: true, fileUpload: true, agentSelection: true, modelSelection: true,
                workspaceSelection: false, expertSuiteSelection: false, generationModelSelection: false
            ),
            limits: .init(
                maxTextBytes: 10_000, maxAttachments: 10, preparationLifetimeSeconds: 60,
                readyLifetimeSeconds: 60, claimLeaseSeconds: 60, attachments: nil
            ),
            models: [mainModel],
            serverTime: "2026-12-01T10:00:00Z"
        )
        let pendingEmpty = RemoteModelCatalog(
            deviceId: "dev_1", catalogVersion: "0", lastPublicationId: nil,
            syncStatus: "pending", syncedAt: nil, items: [], serverTime: "2026-12-01T10:00:00Z"
        )
        let readyEmpty = RemoteModelCatalog(
            deviceId: "dev_1", catalogVersion: "3", lastPublicationId: "pub_1",
            syncStatus: "ready", syncedAt: "2026-12-01T10:00:00Z", items: [], serverTime: "2026-12-01T10:00:00Z"
        )
        XCTAssertEqual(
            RemoteInputModelSelection.catalogModels(modelCatalog: pendingEmpty, inputCapabilities: inputCaps),
            [mainModel]
        )
        XCTAssertEqual(
            RemoteInputModelSelection.catalogModels(modelCatalog: readyEmpty, inputCapabilities: inputCaps),
            []
        )
    }

    func testPreparationFailureUsesFriendlyMessagesWithoutExposingMachineCodes() {
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "AGENT_UNAVAILABLE"),
            "当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。"
        )
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "PREPARATION_FAILED"),
            "电脑端准备输入失败，请检查电脑状态后重试。"
        )
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "INPUT_UNSUPPORTED"),
            "当前模型或输入格式不受支持，请更换模型或移除附件后重试。"
        )
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "ASSET_UNAVAILABLE"),
            "电脑端未能读取或验证附件，请确认电脑在线后重试。"
        )
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "ATTACHMENT_INVALID"),
            "附件格式或内容无法处理，请更换附件后重试。"
        )
        XCTAssertEqual(
            RemoteInputPreparationFailure.message(for: "SOME_FUTURE_REASON"),
            "输入准备失败，请重试。"
        )
    }

    func testFilePolicyAndUploadedAttachmentEncodeExactly() throws {
        let policy = try JSONDecoder().decode(RemoteFilePolicy.self, from: Data("""
        {"policyVersion":"7","features":{"inputUpload":true,"desktopInputSync":false,"artifactPublish":false,"artifactDownload":false},
         "types":[{"category":"document","extensions":["pdf"],"maxFileBytes":"31457280","inputAllowed":true,"artifactAutoSync":true}],
         "limits":{"partBytes":"4194304","maxInputCount":10,"maxInputBytes":"104857600","maxImageBytes":"20971520","maxImageFrameBytes":"29434464","maxTaskArtifactCount":20,"maxTaskArtifactBytes":"209715200","maxAccountStoredBytes":"5368709120","maxAccountAssetCount":2000,"maxUnboundBytes":"524288000","dailyUploadBytes":"1073741824","dailyDownloadBytes":"5368709120"},
         "usage":{"storedBytes":"1","reservedBytes":"2","unboundBytes":"3","assetCount":4,"uploadRemainingBytes":"100","downloadRemainingBytes":"200"},
         "resetAt":"2026-09-16T00:00:00+08:00","serverTime":"2026-09-15T08:00:00Z"}
        """.utf8))
        XCTAssertTrue(policy.features.inputUpload)
        XCTAssertEqual(policy.types.first?.extensions, ["pdf"])

        let input = RemotePreparationInput(
            text: "", agent: nil, model: RemotePreparationModel(mode: .keepSession),
            options: RemotePreparationOptions(thinkingLevel: nil),
            attachments: [RemotePreparationAttachment(assetId: "asset", version: "1", intent: .file)]
        )
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? [String: Any])
        let attachment = try XCTUnwrap((object["attachments"] as? [[String: Any]])?.first)
        XCTAssertEqual(attachment["kind"] as? String, "uploaded_asset")
        XCTAssertEqual(attachment["assetId"] as? String, "asset")
        XCTAssertEqual(attachment["intent"] as? String, "file")
    }

    func testAgentCatalogDecodesMainAndOwnedAgent() throws {
        let catalog = try JSONDecoder().decode(RemoteAgentCatalog.self, from: Data("""
        {"deviceId":"d1","catalogVersion":"5","defaultAgentId":"main","syncStatus":"ready","syncedAt":"2026-09-10T08:00:00Z","items":[
          {"agentId":"main","name":"主 Agent","icon":null,"kind":"default","version":"3","enabled":true,"defaultWorkspaceId":"w1","workspaceAvailable":true,"unavailableReason":null,"defaultInput":{"modelRef":"m1","modelVersion":"2","thinkingLevel":"high"}},
          {"agentId":"a1","name":"周报助手","icon":"📋","kind":"owned","version":"7","enabled":false,"defaultWorkspaceId":"w2","workspaceAvailable":true,"unavailableReason":"AGENT_DISABLED"}
        ]}
        """.utf8))
        XCTAssertEqual(catalog.defaultAgentId, "main")
        XCTAssertTrue(catalog.items[0].canCreate)
        XCTAssertFalse(catalog.items[1].canCreate)
        XCTAssertNil(catalog.items[0].defaultModelLabel)
        XCTAssertEqual(catalog.items[0].defaultInput?.modelRef, "m1")
        XCTAssertEqual(catalog.items[0].defaultInput?.modelVersion, "2")
        XCTAssertEqual(catalog.items[0].defaultInput?.thinkingLevel, "high")
    }

    func testAgentSummaryKeepsNewerVersionAndKnownIdentity() {
        let current = RemoteAgentSummary(agentId: "a1", name: "新名称", icon: nil,
                                         kind: "owned", version: "10", state: "available")
        let older = RemoteAgentSummary(agentId: "a1", name: "旧名称", icon: nil,
                                       kind: "anonymous", version: "9", state: "available")
        XCTAssertEqual(RemoteAgentSummary.newer(current, incoming: older), current)
        XCTAssertEqual(RemoteAgentSummary.newer(current, incoming: nil), current)
        let different = RemoteAgentSummary(agentId: "a2", name: "其他", icon: nil,
                                           kind: "owned", version: "11", state: "available")
        XCTAssertEqual(RemoteAgentSummary.newer(current, incoming: different), current)
    }

    func testAgentCreateAvailabilityDistinguishesCatalogAndHistoryOnlyStates() {
        let readyItem = RemoteAgentCatalogItem(
            agentId: "main", name: "主 Agent", icon: nil, kind: "default", version: "1",
            enabled: true, defaultWorkspaceId: "w1", workspaceAvailable: true,
            unavailableReason: nil, defaultModelLabel: nil, defaultInput: nil
        )
        let disabledItem = RemoteAgentCatalogItem(
            agentId: "disabled", name: "停用助手", icon: nil, kind: "owned", version: "2",
            enabled: false, defaultWorkspaceId: "w2", workspaceAvailable: true,
            unavailableReason: "AGENT_DISABLED", defaultModelLabel: nil, defaultInput: nil
        )
        let badWorkspaceItem = RemoteAgentCatalogItem(
            agentId: "bad-ws", name: "坏目录助手", icon: nil, kind: "owned", version: "2",
            enabled: true, defaultWorkspaceId: "w3", workspaceAvailable: false,
            unavailableReason: "WORKSPACE_UNAVAILABLE", defaultModelLabel: nil, defaultInput: nil
        )
        let missingWorkspaceItem = RemoteAgentCatalogItem(
            agentId: "no-ws", name: "无目录助手", icon: nil, kind: "owned", version: "2",
            enabled: true, defaultWorkspaceId: nil, workspaceAvailable: true,
            unavailableReason: nil, defaultModelLabel: nil, defaultInput: nil
        )
        let readyCatalog = RemoteAgentCatalog(
            deviceId: "d1", catalogVersion: "5", defaultAgentId: "main", syncStatus: "ready",
            syncedAt: "2026-12-08T10:00:00Z",
            items: [readyItem, disabledItem, badWorkspaceItem, missingWorkspaceItem]
        )
        let pendingCatalog = RemoteAgentCatalog(
            deviceId: "d1", catalogVersion: "0", defaultAgentId: "main", syncStatus: "pending",
            syncedAt: nil, items: []
        )

        // Pending or missing catalog remains optimistically available until ready
        XCTAssertEqual(RemoteAgentCreateAvailability.resolve(catalog: nil, agentId: "blog"), .available)
        XCTAssertEqual(RemoteAgentCreateAvailability.resolve(catalog: pendingCatalog, agentId: "blog"), .available)

        // Ready catalog items resolve exact catalog reasons
        XCTAssertEqual(RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "main"), .available)
        XCTAssertTrue(RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "main").canCreate)
        XCTAssertFalse(RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "main").isHistoryOnly)

        let disabled = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "disabled")
        XCTAssertEqual(disabled, .disabled)
        XCTAssertFalse(disabled.canCreate)
        XCTAssertFalse(disabled.isHistoryOnly)
        XCTAssertNotNil(disabled.shortStatusLabel)
        XCTAssertNotNil(disabled.bannerMessage)

        let badWorkspace = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "bad-ws")
        XCTAssertEqual(badWorkspace, .workspaceUnavailable)
        XCTAssertFalse(badWorkspace.isHistoryOnly)

        let missingWorkspace = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "no-ws")
        XCTAssertEqual(missingWorkspace, .missingWorkspace)
        XCTAssertFalse(missingWorkspace.isHistoryOnly)

        // Missing from ready catalog resolves history-only states from latest session summary version
        let summaries = [
            RemoteAgentSummary(agentId: "blog", name: "博客自动发布", icon: nil, kind: "anonymous", version: "3", state: "available"),
            RemoteAgentSummary(agentId: "blog", name: "博客自动发布", icon: nil, kind: "owned", version: "1", state: "available"),
            RemoteAgentSummary(agentId: "gone", name: "已删助手", icon: nil, kind: "owned", version: "2", state: "available"),
            RemoteAgentSummary(agentId: "gone", name: "已删助手", icon: nil, kind: "owned", version: "10", state: "deleted"),
            RemoteAgentSummary(agentId: "local-owned", name: "仅本机归属", icon: nil, kind: "owned", version: "4", state: "available"),
        ]

        let anonymous = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "blog", summaries: summaries)
        XCTAssertEqual(anonymous, .localOnlyOnDesktop)
        XCTAssertFalse(anonymous.canCreate)
        XCTAssertTrue(anonymous.isHistoryOnly)
        XCTAssertNotNil(anonymous.shortStatusLabel)
        XCTAssertNotNil(anonymous.bannerMessage)

        let deleted = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "gone", summaries: summaries)
        XCTAssertEqual(deleted, .deletedOnDesktop)
        XCTAssertTrue(deleted.isHistoryOnly)

        let unsynced = RemoteAgentCreateAvailability.resolve(catalog: readyCatalog, agentId: "local-owned", summaries: summaries)
        XCTAssertEqual(unsynced, .notInCatalog)
        XCTAssertTrue(unsynced.isHistoryOnly)
    }

    func testDrawerAgentAttributionDoesNotAssignNilAgentToMainOnMultiAgentDevice() throws {
        func decodeSession(id: String, agentJSON: String) throws -> RemoteSessionSummary {
            try JSONDecoder().decode(RemoteSessionSummary.self, from: Data("""
            {"sessionId":"\(id)","deviceId":"d1","deviceName":"Mac","devicePlatform":"darwin",
             "deviceAppVersion":"1.0","deviceMetadataVersion":"1","title":"T","origin":"desktop",
             "preview":"P","createdAt":"2026-12-01T10:00:00Z","updatedAt":"2026-12-01T10:00:00Z",
             "localStatus":"completed","controlVersion":"1","latestSeq":"1","syncStatus":"synced",
             "agent":\(agentJSON)}
            """.utf8))
        }
        let unattributed = try decodeSession(id: "s-anon", agentJSON: "null")
        let mainSession = try decodeSession(
            id: "s-main",
            agentJSON: #"{"agentId":"main","name":"主 Agent","icon":null,"kind":"default","version":"1","state":"available"}"#
        )
        let customSession = try decodeSession(
            id: "s-custom",
            agentJSON: #"{"agentId":"a1","name":"助手","icon":null,"kind":"owned","version":"1","state":"available"}"#
        )

        XCTAssertFalse(RemoteDrawerAgentAttribution.belongs(unattributed, to: "main", defaultAgentId: "main", supportsMultiAgent: true))
        XCTAssertFalse(RemoteDrawerAgentAttribution.belongs(unattributed, to: "a1", defaultAgentId: "main", supportsMultiAgent: true))
        XCTAssertTrue(RemoteDrawerAgentAttribution.belongs(unattributed, to: "main", defaultAgentId: "main", supportsMultiAgent: false))
        XCTAssertFalse(RemoteDrawerAgentAttribution.belongs(unattributed, to: "a1", defaultAgentId: "main", supportsMultiAgent: false))

        XCTAssertTrue(RemoteDrawerAgentAttribution.belongs(mainSession, to: "main", defaultAgentId: "main", supportsMultiAgent: true))
        XCTAssertFalse(RemoteDrawerAgentAttribution.belongs(mainSession, to: "a1", defaultAgentId: "main", supportsMultiAgent: true))
        XCTAssertTrue(RemoteDrawerAgentAttribution.belongs(customSession, to: "a1", defaultAgentId: "main", supportsMultiAgent: true))
        XCTAssertFalse(RemoteDrawerAgentAttribution.belongs(customSession, to: "main", defaultAgentId: "main", supportsMultiAgent: true))
    }

    func testAgentPresentationAlignsMainAgentNameAndPreservesCustomNames() {
        let expectedMain = L10n.source("主 Agent")
        for raw in [nil, "", "   ", "main", "Lobster", "LobsterAI", "lobsterai", "Lobster AI", "主 Agent", "主Agent", "主助手", "Main Agent", "Primary Agent", "Default Agent"] {
            XCTAssertEqual(
                RemoteAgentPresentation.displayName(agentId: "main", name: raw, kind: "default"),
                expectedMain,
                "Expected main agent name \(String(describing: raw)) to resolve to \(expectedMain)"
            )
        }
        XCTAssertEqual(
            RemoteAgentPresentation.displayName(agentId: "main", name: "我的主助手", kind: "default"),
            "我的主助手"
        )
        let summary = RemoteAgentSummary(
            agentId: "main", name: "LobsterAI", icon: nil, kind: "default", version: "1", state: "active"
        )
        XCTAssertTrue(summary.isMainAgent)
        XCTAssertEqual(summary.displayName, expectedMain)

        let customNamedLobster = RemoteAgentCatalogItem(
            agentId: "custom-lobster", name: "LobsterAI", icon: "agent-avatar-svg:code", kind: "owned",
            version: "1", enabled: true, defaultWorkspaceId: "w1", workspaceAvailable: true,
            unavailableReason: nil, defaultModelLabel: nil, defaultInput: nil
        )
        XCTAssertFalse(customNamedLobster.isMainAgent)
        XCTAssertEqual(customNamedLobster.displayName, "LobsterAI")

        let customEmpty = RemoteAgentPresentation.displayName(agentId: "writer", name: "  ", kind: "owned")
        XCTAssertEqual(customEmpty, "writer")

        XCTAssertEqual(AgentAvatarIcon.mainAgentPalette.light, 0xFF785A)
        XCTAssertEqual(AgentAvatarIcon.mainAgentPalette.dark, 0xDF3F20)
    }

    func testSessionAgentSummaryDecodesAndOlderUpdateDoesNotEraseIt() throws {
        let original = try Self.snapshot().session
        var payload = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any]
        )
        payload["agent"] = [
            "agentId": "a1", "name": "新名称", "icon": "📋",
            "kind": "owned", "version": "10", "state": "available"
        ]
        let newer = try JSONDecoder().decode(
            RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        payload["agent"] = [
            "agentId": "a1", "name": "旧名称", "icon": "📋",
            "kind": "anonymous", "version": "9", "state": "available"
        ]
        let older = try JSONDecoder().decode(
            RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: payload)
        )
        XCTAssertEqual(newer.merged(with: older).agent?.name, "新名称")
        XCTAssertEqual(newer.merged(with: original).agent?.name, "新名称")
    }

    func testSessionMergeTracksInputVersionAndMessageWaterlineIndependently() throws {
        let original = try Self.snapshot().session
        var cachedPayload = try XCTUnwrap(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any]
        )
        cachedPayload["controlVersion"] = "9"
        cachedPayload["inputVersion"] = "3"
        cachedPayload["latestSeq"] = "20"

        var snapshotPayload = cachedPayload
        snapshotPayload["controlVersion"] = "8"
        snapshotPayload["inputVersion"] = "4"
        snapshotPayload["latestSeq"] = "21"

        let cached = try JSONDecoder().decode(
            RemoteSessionSummary.self,
            from: JSONSerialization.data(withJSONObject: cachedPayload)
        )
        let snapshot = try JSONDecoder().decode(
            RemoteSessionSummary.self,
            from: JSONSerialization.data(withJSONObject: snapshotPayload)
        )
        let merged = cached.merged(with: snapshot)

        XCTAssertEqual(merged.controlVersion, "9")
        XCTAssertEqual(merged.inputVersion, "4")
        XCTAssertEqual(merged.latestSeq, "21")

        snapshotPayload["controlVersion"] = "9"
        snapshotPayload["latestSeq"] = "19"
        snapshotPayload["preview"] = "older question"
        let late = try JSONDecoder().decode(
            RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: snapshotPayload)
        )
        let preserved = cached.merged(with: late)
        XCTAssertEqual(preserved.latestSeq, "20")
        XCTAssertEqual(preserved.preview, cached.preview)
        XCTAssertEqual(preserved.inputVersion, "4")
    }

    func testExplicitAgentCreateCommandRoundTripsAndRequiresVersion() throws {
        let request = RemoteCommandRequest.createSession(
            deviceId: "d1", text: "hello", agentId: "main", expectedAgentVersion: "3",
            expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let payload = try XCTUnwrap(object["payload"] as? [String: Any])
        XCTAssertEqual(payload["agentId"] as? String, "main")
        XCTAssertEqual(payload["expectedAgentVersion"] as? String, "3")
        XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: body), request)
        let invalid = RemoteCommandRequest.createSession(
            deviceId: "d1", text: "hello", agentId: "main",
            expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let invalidPayload = try XCTUnwrap(
            JSONSerialization.jsonObject(with: RemoteCommandCodec.encode(invalid)) as? [String: Any]
        )["payload"] as? [String: Any]
        XCTAssertEqual(invalidPayload?["agentId"] as? String, "main")
        XCTAssertNil(invalidPayload?["expectedAgentVersion"])
    }

    func testCreateCommandExecutionTargetDecodesWhenPresent() throws {
        let command = try JSONDecoder().decode(RemoteCommand.self, from: Data("""
        {"commandId":"c1","type":"create_session","deviceId":"d1","sessionId":"s1",
         "runId":null,"status":"accepted","statusVersion":"1","acceptedAt":null,
         "updatedAt":"2026-09-14T00:00:00Z","expiresAt":"2026-09-14T00:01:00Z",
         "result":null,"error":null,
         "executionTarget":{"agentId":"a1","agentVersion":"7","workspaceId":"w1"}}
        """.utf8))
        XCTAssertEqual(command.executionTarget?.agentId, "a1")
        XCTAssertEqual(command.executionTarget?.agentVersion, "7")
    }

    func testCommandAllowsPartialExecutionTargetForLegacyReceipts() throws {
        let command = try JSONDecoder().decode(RemoteCommand.self, from: Data("""
        {"commandId":"c1","type":"send_message","deviceId":"d1","sessionId":"s1",
         "runId":"r1","status":"received","statusVersion":"2","acceptedAt":"2026-09-14T00:00:00Z",
         "updatedAt":"2026-09-14T00:00:01Z","expiresAt":"2026-09-14T00:01:00Z",
         "result":null,"error":null,
         "executionTarget":{"agentId":null,"agentVersion":null,"workspaceId":null}}
        """.utf8))

        XCTAssertNotNil(command.executionTarget)
        XCTAssertNil(command.executionTarget?.agentId)
        XCTAssertNil(command.executionTarget?.agentVersion)
        XCTAssertNil(command.executionTarget?.workspaceId)
    }

    func testCommandReducerRejectsOlderAndTerminalRegression() throws {
        let request = RemoteCommandRequest.cancelRun(
            commandId: UUID(uuidString: "c555028b-af2c-488a-9c27-cd911cfbed14")!,
            deviceId: "desktop", sessionId: "session", runId: "run",
            expiresAt: "2026-09-11T00:00:30.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        var pending = RemotePendingCommand(
            request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .submitting, response: nil, firstSubmittedAt: Date(),
            nextReconcileAt: nil, updatedAt: Date()
        )
        func response(status: String, version: String) -> RemoteCommand {
            RemoteCommand(
                commandId: request.commandId, type: .cancelRun, deviceId: "desktop",
                sessionId: "session", runId: "run", status: status,
                statusVersion: version, acceptedAt: "2026-09-11T00:00:00.000Z",
                updatedAt: "2026-09-11T00:00:01.000Z", expiresAt: request.expiresAt,
                result: nil, error: nil
            )
        }
        pending = RemoteCommandReducer.merge(response(status: "applied", version: "3"), into: pending)
        XCTAssertEqual(pending.status, .applied)
        XCTAssertEqual(RemoteCommandReducer.merge(response(status: "received", version: "2"), into: pending), pending)
        XCTAssertEqual(RemoteCommandReducer.merge(response(status: "received", version: "4"), into: pending), pending)
    }

    func testRunControlUsesContinuationReceiptBeforeSessionProjectionCatchesUp() throws {
        let request = RemoteCommandRequest.sendMessage(
            deviceId: "desktop", sessionId: "session", controlVersion: "7", text: "continue",
            expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        let response = RemoteCommand(
            commandId: request.commandId, type: .sendMessage, deviceId: "desktop",
            sessionId: "session", runId: "new-run", status: "applied",
            statusVersion: "3", acceptedAt: "2026-09-11T00:00:00.000Z",
            updatedAt: "2026-09-11T00:00:01.000Z", expiresAt: request.expiresAt,
            result: nil, error: nil
        )
        let pending = RemotePendingCommand(
            request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .applied, response: response, firstSubmittedAt: Date(),
            nextReconcileAt: nil, updatedAt: Date()
        )
        let previousRun = RemoteSessionRun(
            runId: "old-run", status: "succeeded", statusVersion: "4",
            startedAt: nil, finishedAt: nil, error: nil
        )

        let run = RemoteRunControlResolver.currentRun(
            sessionId: "session", projectedRun: previousRun, pendingCommands: [pending]
        )

        XCTAssertEqual(run?.runId, "new-run")
        XCTAssertEqual(run?.status, "queued")
    }

    func testExpiredQuestionCanStopOnlyItsActiveTurn() {
        XCTAssertTrue(RemoteRunControlResolver.canRequestStop(status: "waiting_local", hasExpiredQuestion: true))
        XCTAssertFalse(RemoteRunControlResolver.canRequestStop(status: "waiting_local"))
        for status in ["cancelling", "cancelled", "succeeded", "failed", "interrupted"] {
            XCTAssertFalse(RemoteRunControlResolver.canRequestStop(status: status, hasExpiredQuestion: true))
        }
    }

    func testUnconfirmedStopCanBeRetriedOnlyAfterPriorSubmissionSettles() {
        XCTAssertTrue(RemoteRunControlResolver.canRequestStop(status: "reconciling"))
        XCTAssertFalse(RemoteRunControlResolver.stopBlocksRetry(commandStatus: .applied, runStatus: "reconciling"))
        for status: RemoteLocalCommandStatus in [.queuedLocal, .submitting, .accepted, .received, .reconciling] {
            XCTAssertTrue(RemoteRunControlResolver.stopBlocksRetry(commandStatus: status, runStatus: "reconciling"))
        }
        XCTAssertTrue(RemoteRunControlResolver.stopBlocksRetry(commandStatus: .applied, runStatus: "running"))
        XCTAssertTrue(RemoteRunControlResolver.stopBlocksRetry(commandStatus: .applied, runStatus: "cancelling"))
    }

    func testStopRecoveryPollsUnconfirmedStateButStopsAtTerminalState() {
        XCTAssertEqual(RemoteRunControlResolver.refreshInterval(status: "running"), 6)
        for status in ["cancelling", "reconciling"] {
            XCTAssertEqual(RemoteRunControlResolver.refreshInterval(status: status), 15)
        }
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            XCTAssertNil(RemoteRunControlResolver.refreshInterval(status: status))
            XCTAssertFalse(RemoteRunControlResolver.canRequestStop(status: status))
        }
        XCTAssertNil(RemoteRunControlResolver.refreshInterval(status: nil))
    }

    func testDetailRecoveryPollsStreamBeforeRunProjectionArrives() throws {
        let message = try activityFixture(id: "reply", ordinal: "2", role: "assistant", runId: nil)
        XCTAssertEqual(RemoteDetailRefreshPolicy.interval(run: nil, messages: [.message(message)]), 6)
        XCTAssertNil(RemoteDetailRefreshPolicy.interval(run: nil, messages: []))
        let starting = RemoteSessionRun(runId: "r1", status: "starting", statusVersion: "1",
                                       startedAt: nil, finishedAt: nil, error: nil)
        XCTAssertEqual(RemoteDetailRefreshPolicy.interval(run: starting, messages: []), 6)
    }

    private final class DetailRefreshClock {
        final class Job {
            let deadline: TimeInterval
            let fire: () -> Void
            var cancelled = false
            init(deadline: TimeInterval, fire: @escaping () -> Void) {
                self.deadline = deadline
                self.fire = fire
            }
        }
        var now: TimeInterval = 0
        var jobs: [Job] = []
        func scheduler(_ refresh: @escaping (RemoteDetailRefreshScheduler.Key) -> Void) -> RemoteDetailRefreshScheduler {
            RemoteDetailRefreshScheduler(now: { self.now }, schedule: { delay, work in
                let job = Job(deadline: self.now + delay, fire: work)
                self.jobs.append(job)
                return { job.cancelled = true }
            }, refresh: refresh)
        }
    }

    func testDetailRefreshBurstPreservesDeadlineAndUrgentHintAdvancesIt() {
        let clock = DetailRefreshClock()
        let key = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        var fired: [RemoteDetailRefreshScheduler.Key] = []
        let scheduler = clock.scheduler { fired.append($0) }
        scheduler.request(for: key, after: 6)
        for _ in 0..<100 {
            clock.now += 0.01
            scheduler.request(for: key, after: 6)
        }
        XCTAssertEqual(clock.jobs.count, 1)
        XCTAssertEqual(clock.jobs[0].deadline, 6)
        scheduler.request(for: key, after: 0.2)
        XCTAssertEqual(clock.jobs.count, 2)
        XCTAssertTrue(clock.jobs[0].cancelled)
        clock.jobs[0].fire() // A late cancelled callback must not refresh.
        XCTAssertTrue(fired.isEmpty)
        clock.jobs[1].fire()
        clock.jobs[1].fire()
        XCTAssertEqual(fired, [key])
    }

    func testDetailRefreshKeepsFallbackUntilCurrentTurnHasAVisibleAnswer() throws {
        let snapshot = try Self.snapshot()
        var cache = RemoteSessionCache.projectedSnapshot(snapshot, preservingHistoryFrom: nil, storageEpoch: 0)
        let run = RemoteSessionRun(runId: "second", status: "succeeded", statusVersion: "2",
                                   startedAt: nil, finishedAt: nil, error: nil)
        cache.session = cache.session.replacing(run: run, controlVersion: "2")
        func item(_ id: String, runId: String = "second", role: String = "assistant",
                  type: String = "markdown") throws -> RemoteMessageItem {
            try JSONDecoder().decode(RemoteMessageItem.self, from: Data("""
            {"messageId":"\(id)","ordinal":"\(id)","revision":"1","runId":"\(runId)",
             "role":"\(role)","status":"complete","createdAt":"","contentState":"complete",
             "blocks":[{"type":"\(type)","text":"Done"}],"preview":""}
            """.utf8))
        }
        cache.messages = [try item("1", runId: "first")]
        XCTAssertFalse(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
        cache.messages.append(try item("2", role: "user"))
        XCTAssertFalse(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
        cache.messages.append(try item("3", type: "tool_input"))
        XCTAssertFalse(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
        cache.messages.append(try item("4", role: "tool", type: "tool_output"))
        XCTAssertFalse(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
        cache.messages.append(try item("5"))
        XCTAssertTrue(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
        cache.lastAppliedSeq = "9"
        XCTAssertFalse(RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: cache))
    }

    func testCompletedTurnCancelsOnlyRoutineRefreshAndKeepsCoalescedHints() {
        let clock = DetailRefreshClock()
        let key = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        var fired = 0
        let scheduler = clock.scheduler { _ in fired += 1 }
        scheduler.request(for: key, after: 6, routine: true)
        scheduler.cancelRoutinePoll()
        clock.jobs[0].fire()
        XCTAssertEqual(fired, 0)

        scheduler.request(for: key, after: 6, routine: true)
        scheduler.request(for: key, after: 10)
        scheduler.cancelRoutinePoll()
        clock.jobs.last?.fire()
        XCTAssertEqual(fired, 1)

        scheduler.request(for: key, after: 10)
        scheduler.request(for: key, after: 6, routine: true)
        scheduler.cancelRoutinePoll()
        clock.jobs.last?.fire()
        XCTAssertEqual(fired, 2)
    }

    func testPartialReadRetryReplacesEarlierRoutineDeadline() {
        let clock = DetailRefreshClock()
        let key = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        var fired = 0
        let scheduler = clock.scheduler { _ in fired += 1 }
        scheduler.request(for: key, after: 6)
        clock.now = 1
        scheduler.request(for: key, after: 10, replacingDeadline: true)
        XCTAssertEqual(clock.jobs.last?.deadline, 11)
        XCTAssertTrue(clock.jobs[0].cancelled)
        clock.jobs[0].fire()
        XCTAssertEqual(fired, 0)
        clock.jobs[1].fire()
        XCTAssertEqual(fired, 1)
    }

    func testDetailRefreshCancellationAndNewSessionGenerationRejectOldCallbacks() {
        let clock = DetailRefreshClock()
        var fired: [RemoteDetailRefreshScheduler.Key] = []
        let scheduler = clock.scheduler { fired.append($0) }
        let old = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        let reopened = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 2)
        let other = RemoteDetailRefreshScheduler.Key(sessionId: "other", generation: 3)
        scheduler.request(for: old, after: 1)
        scheduler.cancel() // Close, pause, revocation, or server-directed 47014 wait.
        clock.jobs[0].fire()
        XCTAssertTrue(fired.isEmpty)
        scheduler.request(for: reopened, after: 1)
        scheduler.request(for: other, after: 10)
        clock.jobs[1].fire()
        XCTAssertTrue(fired.isEmpty)
        clock.jobs[2].fire()
        XCTAssertEqual(fired, [other])
    }

    func testDetailRefreshCanScheduleNextAttemptFromItsCallback() {
        let clock = DetailRefreshClock()
        let key = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        var scheduler: RemoteDetailRefreshScheduler!
        scheduler = clock.scheduler { key in scheduler.request(for: key, after: 3) }
        scheduler.request(for: key, after: 1)
        clock.now = 1
        clock.jobs[0].fire()
        XCTAssertEqual(clock.jobs.count, 2)
        XCTAssertEqual(clock.jobs[1].deadline, 4)
        scheduler.cancel()
        scheduler = nil
    }

    func testDetailRefreshProductionTimerFiresOnMainRunLoop() {
        let fired = expectation(description: "detail recovery")
        let key = RemoteDetailRefreshScheduler.Key(sessionId: "s", generation: 1)
        let scheduler = RemoteDetailRefreshScheduler { actual in
            XCTAssertTrue(Thread.isMainThread)
            XCTAssertEqual(actual, key)
            fired.fulfill()
        }
        scheduler.request(for: key, after: 0.01)
        wait(for: [fired], timeout: 2)
        scheduler.cancel()
    }

    func testDetailRecoveryIgnoresHistoricalStreamsAndStopsForConfirmedRun() throws {
        let old = try activityFixture(id: "old", ordinal: "2", role: "assistant", runId: "r1")
        let user = try activityFixture(id: "user", ordinal: "3", role: "user", runId: "r2")
        XCTAssertNil(RemoteDetailRefreshPolicy.interval(run: nil, messages: [.message(old), .message(user)]))
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            let terminal = RemoteSessionRun(runId: "r1", status: status, statusVersion: "2",
                                            startedAt: nil, finishedAt: nil, error: nil)
            XCTAssertNil(RemoteDetailRefreshPolicy.interval(run: terminal, messages: [.message(old)]))
            // A newer turn can start before its run replaces the old terminal run.
            let reply = try activityFixture(id: "new", ordinal: "4", role: "assistant", runId: "r2")
            XCTAssertEqual(RemoteDetailRefreshPolicy.interval(
                run: terminal, messages: [.message(old), .message(user), .message(reply)]
            ), 6)
        }
    }

    func testInputVersionRefreshWithoutMessageOrControlChanges() throws {
        let initial = try Self.snapshot().session
        var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(initial)) as? [String: Any])
        func summary(_ input: String, control: String = "1", device: String = "d1") throws -> RemoteSessionSummary {
            fields["inputVersion"] = input
            fields["controlVersion"] = control
            fields["deviceId"] = device
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        var cache = RemoteSessionCache(
            session: initial, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: initial.latestSeq, cacheGeneration: 1
        )
        XCTAssertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(try summary("1"), of: cache))
        cache.session = try summary("9")
        XCTAssertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(try summary("10"), of: cache))
        XCTAssertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(try summary("09"), of: cache))
        XCTAssertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(try summary("10", device: "d2"), of: cache))

        let conflict = RemoteInputVersionConflict(sessionId: "s1", deviceId: "d1", inputVersion: "9", controlVersion: "1")
        XCTAssertFalse(conflict.resolved(by: cache.session))
        XCTAssertFalse(conflict.resolved(by: try summary("10", device: "d2")))
        XCTAssertFalse(conflict.resolved(by: try summary("10", control: "0")))
        XCTAssertFalse(conflict.resolved(by: try summary("8", control: "2")))
        XCTAssertFalse(conflict.resolved(by: try summary("invalid", control: "2")))
        XCTAssertTrue(conflict.resolved(by: try summary("10")))
        XCTAssertTrue(conflict.resolved(by: try summary("9", control: "2")))
    }

    func testInputVersionRecoveryLimitsStaleReadsAndAllowsManualRetry() {
        var conflict = RemoteInputVersionConflict(sessionId: "s1", deviceId: "d1", inputVersion: "1", controlVersion: "1")
        for delay: TimeInterval in [1, 3, 6, 10] {
            XCTAssertEqual(conflict.nextRetryDelay(), delay)
            XCTAssertFalse(conflict.needsManualRetry)
        }
        XCTAssertNil(conflict.nextRetryDelay())
        XCTAssertTrue(conflict.needsManualRetry)
        conflict.restart()
        XCTAssertFalse(conflict.needsManualRetry)
        XCTAssertEqual(conflict.nextRetryDelay(), 1)
    }

    func testDetailRecoveryDetectsControlCompletionWithoutMessageSequenceChange() throws {
        let session = try Self.snapshot().session
        let running = RemoteSessionRun(runId: "r1", status: "running", statusVersion: "1",
                                       startedAt: nil, finishedAt: nil, error: nil)
        let terminal = RemoteSessionRun(runId: "r1", status: "succeeded", statusVersion: "2",
                                        startedAt: nil, finishedAt: nil, error: nil)
        let cache = RemoteSessionCache(
            session: session.replacing(run: running, controlVersion: "1"), messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: session.latestSeq, cacheGeneration: 1
        )
        XCTAssertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(cache.session, of: cache))
        XCTAssertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(
            session.replacing(run: terminal, controlVersion: "2"), of: cache
        ))
        XCTAssertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(
            session.replacing(run: terminal, controlVersion: "1"), of: cache
        ))
        var completed = cache
        completed.session = session.replacing(run: terminal, controlVersion: "2")
        XCTAssertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(cache.session, of: completed))
    }

    func testDetailRecoveryPollsOptimisticCreateAndDetectsFirstProjectedRun() throws {
        XCTAssertEqual(
            RemoteDetailRefreshPolicy.interval(run: nil, messages: [], awaitingProjection: true),
            3
        )
        let base = try Self.snapshot().session
        let withoutRun = RemoteSessionSummary(
            sessionId: base.sessionId, deviceId: base.deviceId, deviceName: base.deviceName,
            deviceHostName: base.deviceHostName, deviceInstanceLabel: base.deviceInstanceLabel,
            devicePlatform: base.devicePlatform, deviceAppVersion: base.deviceAppVersion,
            deviceMetadataVersion: base.deviceMetadataVersion, title: base.title, origin: base.origin,
            workspaceId: base.workspaceId, preview: base.preview, createdAt: base.createdAt,
            updatedAt: base.updatedAt, localStatus: "syncing", controlVersion: "1",
            inputVersion: base.inputVersion, inputModel: base.inputModel, latestSeq: "1",
            syncStatus: "syncing", syncedAt: nil, run: nil, summaryTruncated: false,
            agent: base.agent, deletionGuard: nil
        )
        let cache = RemoteSessionCache(
            session: withoutRun, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "1", cacheGeneration: 1
        )
        let startedRun = RemoteSessionRun(
            runId: "r-new", status: "running", statusVersion: "1",
            startedAt: nil, finishedAt: nil, error: nil
        )
        XCTAssertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(
            withoutRun.replacing(run: startedRun, controlVersion: "1"), of: cache
        ))
        // A stale catalog entry at an older controlVersion must not look ahead.
        XCTAssertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(
            withoutRun.replacing(run: startedRun, controlVersion: "0"), of: cache
        ))
    }

    func testRunControlDoesNotReviveAProjectedTerminalRun() throws {
        let request = RemoteCommandRequest.sendMessage(
            deviceId: "desktop", sessionId: "session", controlVersion: "7", text: "continue",
            expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        let response = RemoteCommand(
            commandId: request.commandId, type: .sendMessage, deviceId: "desktop",
            sessionId: "session", runId: "same-run", status: "applied",
            statusVersion: "3", acceptedAt: nil,
            updatedAt: "2026-09-11T00:00:01.000Z", expiresAt: request.expiresAt,
            result: nil, error: nil
        )
        let pending = RemotePendingCommand(
            request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .applied, response: response, firstSubmittedAt: Date(),
            nextReconcileAt: nil, updatedAt: Date()
        )
        let completedRun = RemoteSessionRun(
            runId: "same-run", status: "succeeded", statusVersion: "4",
            startedAt: nil, finishedAt: nil, error: nil
        )

        XCTAssertNil(RemoteRunControlResolver.currentRun(
            sessionId: "session", projectedRun: completedRun, pendingCommands: [pending]
        ))
    }

    func testServerClockUsesBoundedLifetimeForEachCommandKind() {
        var clock = RemoteServerClock()
        let local = Date(timeIntervalSince1970: 1_000)
        clock.update(serverTime: "1970-01-01T00:18:20.000Z", receivedAt: local)
        XCTAssertEqual(clock.now(localNow: local).timeIntervalSince1970, 1_100)
        XCTAssertEqual(RemoteCommandDate.date(clock.expiration(for: .createSession, now: local))?.timeIntervalSince1970, 1_160)
        XCTAssertEqual(RemoteCommandDate.date(clock.expiration(for: .approvalResponse, now: local))?.timeIntervalSince1970, 1_130)
    }

    func testApprovalResolutionDecodesCompleteMissingAndUnknownPhase() throws {
        let complete = try Self.approval(
            resolution: "{\"phase\":\"finished\",\"source\":\"desktop\",\"confirmedDecision\":\"approve\",\"confirmedAt\":\"2026-09-17T06:00:00.000Z\"}",
            status: "approved", version: "3"
        )
        XCTAssertEqual(complete.resolution?.phase, .finished)
        XCTAssertEqual(complete.resolution?.source, .desktop)
        XCTAssertEqual(complete.resolution?.confirmedDecision, .approve)

        let missing = try Self.approval(resolution: nil)
        XCTAssertNil(missing.resolution)

        let future = try Self.approval(
            resolution: "{\"phase\":\"waiting_for_attestation\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}"
        )
        XCTAssertEqual(future.resolution?.phase, .unsupported("waiting_for_attestation"))
    }

    func testPendingApprovalSurvivesCacheRoundTrip() throws {
        let pending = try Self.approval(
            resolution: #"{"phase":"idle","source":null,"confirmedDecision":null,"confirmedAt":null}"#
        )
        let data = try JSONEncoder().encode(pending)
        XCTAssertEqual(try JSONDecoder().decode(RemoteApproval.self, from: data), pending)
    }

    func testLegacyCachedResolutionAllowsOmittedNullsOnlyInLocalCache() throws {
        let data = Data(#"{"phase":"idle"}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(RemoteApprovalResolution.self, from: data))
        let decoder = JSONDecoder()
        decoder.userInfo[RemoteApprovalResolution.legacyCache] = true
        XCTAssertEqual(try decoder.decode(RemoteApprovalResolution.self, from: data).phase, .idle)
        XCTAssertThrowsError(try decoder.decode(RemoteApprovalResolution.self, from: Data("{}".utf8)))
    }

    func testApprovalResolutionRejectsMissingFieldsAndUnpairedConfirmation() {
        XCTAssertThrowsError(try Self.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null}"
        ))
        XCTAssertThrowsError(try Self.approval(
            resolution: "{\"phase\":\"finished\",\"source\":\"mobile\",\"confirmedDecision\":\"deny\",\"confirmedAt\":null}"
        ))
        XCTAssertThrowsError(try Self.approval(
            resolution: "{\"phase\":\"finished\",\"source\":\"mobile\",\"confirmedDecision\":\"deny\",\"confirmedAt\":\"not-a-date\"}"
        ))
    }

    func testApprovalResolutionRoundTripsNilFieldsAndRecoversLegacyCachePayloads() throws {
        let cases = [
            try Self.approval(
                resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}"
            ),
            try Self.approval(
                resolution: "{\"phase\":\"submitting\",\"source\":\"mobile\",\"confirmedDecision\":null,\"confirmedAt\":null}"
            ),
            try Self.approval(
                resolution: "{\"phase\":\"finished\",\"source\":null,\"confirmedDecision\":\"approve\",\"confirmedAt\":\"2026-09-17T06:00:00.000Z\"}",
                status: "approved", version: "2"
            )
        ]

        for approval in cases {
            let encoded = try JSONEncoder().encode(approval)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
            let resolution = try XCTUnwrap(object["resolution"] as? [String: Any])
            XCTAssertNotNil(resolution["phase"])
            XCTAssertNotNil(resolution["source"])
            XCTAssertNotNil(resolution["confirmedDecision"])
            XCTAssertNotNil(resolution["confirmedAt"])

            let roundTripped = try JSONDecoder().decode(RemoteApproval.self, from: encoded)
            XCTAssertEqual(roundTripped, approval)
        }

        let legacyPayload = Data("""
        {"approvalId":"approval-1","runId":"run-1","approvalVersion":"1","title":"确认执行","summary":"ls","operationDigest":"digest","remoteAllowed":true,"requiresLocalAction":false,"expiresAt":"2026-09-17T06:05:00.000Z","status":"pending","resolvedAt":null,"summaryTruncated":false,"resolution":{"phase":"idle"}}
        """.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(RemoteApproval.self, from: legacyPayload))

        let cacheDecoder = JSONDecoder()
        cacheDecoder.userInfo[RemoteApprovalResolution.allowsOmittedNilFieldsKey] = true
        let recovered = try cacheDecoder.decode(RemoteApproval.self, from: legacyPayload)
        XCTAssertEqual(recovered.resolution?.phase, .idle)
        XCTAssertNil(recovered.resolution?.source)
        XCTAssertNil(recovered.resolution?.confirmedDecision)
        XCTAssertNil(recovered.resolution?.confirmedAt)

        let invalidLegacy = Data("""
        {"approvalId":"approval-1","runId":"run-1","approvalVersion":"1","title":"确认执行","summary":"ls","operationDigest":"digest","remoteAllowed":true,"requiresLocalAction":false,"expiresAt":"2026-09-17T06:05:00.000Z","status":"approved","resolvedAt":null,"summaryTruncated":false,"resolution":{"phase":"finished","confirmedDecision":"approve"}}
        """.utf8)
        XCTAssertThrowsError(try cacheDecoder.decode(RemoteApproval.self, from: invalidLegacy))
    }

    func testApprovalControlPolicyRequiresDualCapabilityIdleCurrentRunAndNoPendingCommand() throws {
        let idle = try Self.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}"
        )
        let now = try XCTUnwrap(RemoteCommandDate.date("2026-09-17T06:00:00.000Z"))
        func allowed(
            server: [String] = ["approval_dual_control_v1"],
            desktop: [String] = ["approval_dual_control_v1", "approval.respond"],
            approval: RemoteApproval = idle,
            runId: String? = "run-1",
            pending: Bool = false
        ) -> Bool {
            RemoteApprovalControlPolicy.canRespond(
                to: approval, serverCapabilities: server, desktopCapabilities: desktop,
                sessionControlEnabled: true, remoteApprovalEnabled: true,
                deviceReadyForControl: true, currentRunId: runId,
                hasPendingLocalCommand: pending, now: now
            )
        }
        XCTAssertTrue(allowed())
        var truncated = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(idle)) as? [String: Any])
        truncated["summaryTruncated"] = true
        let incomplete = try JSONDecoder().decode(RemoteApproval.self, from: JSONSerialization.data(withJSONObject: truncated))
        XCTAssertFalse(allowed(approval: incomplete))
        XCTAssertFalse(allowed(server: []))
        XCTAssertFalse(allowed(desktop: ["approval.respond"]))
        XCTAssertFalse(allowed(runId: "run-2"))
        XCTAssertFalse(allowed(pending: true))
        let submitting = try Self.approval(
            resolution: "{\"phase\":\"submitting\",\"source\":\"mobile\",\"confirmedDecision\":null,\"confirmedAt\":null}"
        )
        XCTAssertFalse(allowed(approval: submitting))
        let missing = try Self.approval(resolution: nil)
        XCTAssertFalse(allowed(approval: missing))
    }

    func testWorkspaceTempWritePreviewAllowsOnlyDesktopAuthorizedDecisions() throws {
        let target = #"C:\Users\demo\project\.dsh-temp\pomodoro-qa\cdp-smoke.cjs"#
        let preview = String(repeating: "// timer smoke test\n", count: 180)
            + "…（共 12000 字符，完整内容请在电脑查看）"
        let summary = "仅本次允许放宽沙箱限制，创建或覆盖以下文件。\n\(target)\n\n\(preview)"
        let idle = try Self.approval(
            resolution: #"{"phase":"idle","source":null,"confirmedDecision":null,"confirmedAt":null}"#
        )
        let now = try XCTUnwrap(RemoteCommandDate.date("2026-09-17T06:00:00.000Z"))
        func canRespond(remote: Bool = true, local: Bool = false, truncated: Bool = false) -> Bool {
            let approval = RemoteApproval(
                approvalId: idle.approvalId, runId: idle.runId, approvalVersion: idle.approvalVersion,
                title: "确认写入文件", summary: summary, operationDigest: idle.operationDigest,
                remoteAllowed: remote, requiresLocalAction: local, expiresAt: idle.expiresAt,
                status: idle.status, resolvedAt: nil, summaryTruncated: truncated, resolution: idle.resolution
            )
            if remote && !local && !truncated {
                let card = RemoteApprovalPresentation.build(approval: approval)
                XCTAssertTrue(card.isSandboxEscalation)
                XCTAssertEqual(card.metadataItems.first?.value, target)
                XCTAssertEqual(card.command, preview)
            }
            return RemoteApprovalControlPolicy.canRespond(
                to: approval, serverCapabilities: ["approval_dual_control_v1"],
                desktopCapabilities: ["approval_dual_control_v1", "approval.respond"],
                sessionControlEnabled: true, remoteApprovalEnabled: true, deviceReadyForControl: true,
                currentRunId: idle.runId, hasPendingLocalCommand: false, now: now
            )
        }
        XCTAssertTrue(canRespond())
        XCTAssertFalse(canRespond(remote: false))
        XCTAssertFalse(canRespond(local: true))
        XCTAssertFalse(canRespond(truncated: true))
    }

    func testPendingApprovalHidesOnceOwningRunEndsOrIsReplaced() throws {
        let unknown = try Self.approval(
            resolution: "{\"phase\":\"unknown\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}"
        )
        func run(_ id: String, _ status: String) -> RemoteSessionRun {
            RemoteSessionRun(runId: id, status: status, statusVersion: "1",
                             startedAt: nil, finishedAt: nil, error: nil)
        }
        XCTAssertTrue(unknown.isPendingForDisplay)
        XCTAssertTrue(unknown.isPendingForDisplay(currentRun: nil))
        XCTAssertTrue(unknown.isPendingForDisplay(currentRun: run("run-1", "waiting_approval")))
        XCTAssertTrue(unknown.isPendingForDisplay(currentRun: run("run-1", "running")))
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            XCTAssertFalse(unknown.isPendingForDisplay(currentRun: run("run-1", status)), status)
        }
        XCTAssertFalse(unknown.isPendingForDisplay(currentRun: run("run-2", "running")))
    }

    func testApprovalTerminalUpdateWinsWithoutUsingCommandReceiptAsResult() throws {
        let idle = try Self.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}",
            version: "1"
        )
        // A command receipt is intentionally not an input to approval merging.
        XCTAssertEqual(RemoteSessionMerge.approvals([idle], incoming: []).first?.resolution?.phase, .idle)

        let terminal = try Self.approval(
            resolution: "{\"phase\":\"finished\",\"source\":\"mobile\",\"confirmedDecision\":\"approve\",\"confirmedAt\":\"2026-09-17T06:00:01.000Z\"}",
            status: "approved", version: "3"
        )
        let resolved = RemoteSessionMerge.approvals([idle], incoming: [terminal])
        XCTAssertEqual(resolved.first?.status, "approved")
        XCTAssertFalse(try XCTUnwrap(resolved.first).isPendingForDisplay)
        XCTAssertEqual(RemoteSessionMerge.approvals([terminal], incoming: [idle]).first?.status, "approved")
        let invalidReopen = try Self.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}",
            version: "4"
        )
        XCTAssertEqual(
            RemoteSessionMerge.approvals([terminal], incoming: [invalidReopen]).first?.status,
            "approved"
        )
    }

    func testStagedAttachmentReadsBoundedRangesAndCleansUp() throws {
        let data = Data("0123456789".utf8)
        let attachment = try RemoteUploadAttachment.stage(
            fileName: "notes.txt", mimeType: "text/plain", data: data, intent: .file
        )
        XCTAssertEqual(attachment.sizeBytes, 10)
        XCTAssertEqual(attachment.sha256, RemoteCommandCodec.hash(data))
        XCTAssertEqual(try attachment.read(offset: 3, count: 4), Data("3456".utf8))
        attachment.cleanup()
        XCTAssertThrowsError(try attachment.read(offset: 0, count: 1))
    }

    func testArtifactPageAndPinnedProjectionDecodeExactVersions() throws {
        let hash = String(repeating: "a", count: 64)
        let page = try JSONDecoder().decode(RemoteArtifactPage.self, from: Data("""
        {"items":[{"artifactId":"a1","sessionId":"s1","name":"report.md","revision":"12",
        "latestVersion":"3","lastCaptureSequence":"4","availability":"ready","syncState":"uploading",
        "reason":null,"latest":{"artifactVersion":"3","assetId":"asset3","assetVersion":"1",
        "fileName":"report.md","mimeType":"text/markdown","sizeBytes":"12","sha256":"\(hash)",
        "publishedAt":"2026-09-17T00:00:00Z"},"pendingArtifactVersion":"4","selectedVersion":null,
        "updatedAt":"2026-09-17T00:00:01Z"}],"nextCursor":"next","snapshotRevision":"99"}
        """.utf8))
        XCTAssertEqual(page.items.first?.latest?.artifactVersion, "3")
        XCTAssertEqual(page.items.first?.pendingArtifactVersion, "4")
        XCTAssertEqual(page.snapshotRevision, "99")

        let block = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"type":"artifact","artifactId":"a1","artifactVersion":"2","assetId":"asset2",
        "assetVersion":"1","referenceMode":"pinned","name":"report.md","mimeType":"text/markdown",
        "sizeBytes":"10","availability":"ready"}
        """.utf8))
        XCTAssertEqual(block.artifactVersion, "2")
        XCTAssertEqual(block.referenceMode, "pinned")
        XCTAssertEqual(block.assetVersion, "1")
    }

    func testPublishedArtifactsReplaceDesktopOnlyCardsInTheSameReply() throws {
        let names = ["汇报.pptx", "海报.png"]
        func message(revision: String, published: Bool) throws -> RemoteMessage {
            let blocks = names.enumerated().map { index, name -> [String: String] in
                var block = ["blockId": "file-\(index)", "type": "artifact", "name": name,
                             "artifactId": "local-\(index)", "availability": "desktop_only"]
                if published {
                    block["artifactId"] = "server-\(index)"
                    block["availability"] = "ready"
                    block["artifactVersion"] = "1"
                    block["assetId"] = "asset-\(index)"
                    block["assetVersion"] = "1"
                }
                return block
            }
            let row: [String: Any] = ["messageId": "reply", "ordinal": "1", "revision": revision,
                "role": "assistant", "status": "complete", "createdAt": "2026-12-04T08:30:00Z",
                "blocks": blocks, "contentState": "complete", "preview": ""]
            return try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: row))
        }
        let local = try message(revision: "1", published: false)
        let cache = RemoteSessionCache(session: try Self.snapshot().session, messages: [.message(local)],
            tools: [], approvals: [], messageTombstones: [:], messagesBeforeCursor: nil,
            toolsNextCursor: nil, approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1)
        let published = try message(revision: "2", published: true)
        let payload = "{\"message\":" + String(decoding: try JSONEncoder().encode(published), as: UTF8.self) + "}"
        let event = try Self.event(seq: "11", eventType: "message.upsert", payload: payload)
        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(event, into: cache) else {
            return XCTFail("Expected the published files to update the reply")
        }
        let cards = RemoteConversationArtifacts.blocks(in: updated.messages)
        XCTAssertEqual(cards.compactMap(\.name), names)
        XCTAssertEqual(cards.compactMap(\.availability), ["ready", "ready"])
        XCTAssertEqual(cards.compactMap(\.artifactId), ["server-0", "server-1"])
        XCTAssertEqual(cards.compactMap(\.assetId), ["asset-0", "asset-1"])
        XCTAssertEqual(cards.compactMap(\.artifactVersion), ["1", "1"])
        XCTAssertEqual(RemoteSessionMerge.messages(updated.messages, incoming: [.message(local)]), updated.messages)
    }

    func testArtifactChangedAdvancesWaterlineWithoutRebuildingSnapshot() throws {
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        let event = try Self.event(
            seq: "11", eventType: "artifact.changed",
            payload: "{\"sessionId\":\"s1\",\"artifactId\":\"a1\",\"revision\":\"12\",\"latestVersion\":\"3\",\"syncState\":\"idle\"}"
        )
        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(event, into: cache) else {
            return XCTFail("Expected artifact notification to advance the event waterline")
        }
        XCTAssertEqual(updated.lastAppliedSeq, "11")
        XCTAssertEqual(event.payload.artifactId, "a1")
    }

    func testActivityToolStateCannotReviveCompletedOrHistoricalResponse() throws {
        let input = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(#"{"type":"tool_input","toolCallId":"call","text":"{}"}"#.utf8))
        let output = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(#"{"type":"tool_output","toolCallId":"call","text":"ok"}"#.utf8))
        for status in ["pending", "queued", "starting", "running", "waiting_user", "waiting_approval", "succeeded", "failed", "cancelled", "interrupted", "unknown"] {
            let tool = RemoteToolState(toolCallId: "call", runId: "run", revision: "1", name: "Bash",
                status: status, summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
            XCTAssertFalse(RemoteActivityPresentation.isToolActive(
                block: input, output: nil, tool: tool, responseIsActive: false), status)
            XCTAssertEqual(RemoteActivityPresentation.isToolActive(
                block: input, output: nil, tool: tool, responseIsActive: true),
                ["pending", "queued", "starting", "running", "waiting_user", "waiting_approval"].contains(status), status)
        }
        XCTAssertFalse(RemoteActivityPresentation.isToolActive(block: input, output: nil, tool: nil, responseIsActive: false))
        XCTAssertTrue(RemoteActivityPresentation.isToolActive(block: input, output: nil, tool: nil, responseIsActive: true))
        XCTAssertFalse(RemoteActivityPresentation.isToolActive(block: input, output: output, tool: nil, responseIsActive: true))
        XCTAssertFalse(RemoteActivityPresentation.isToolActive(block: output, output: nil, tool: nil, responseIsActive: true))
    }

    func testActivityLabelsHandleMalformedArgumentsAndLongDescriptions() throws {
        for text in ["", "{", "[]", "null", "123", #"{"description":123,"file_path":false}"#] {
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Bash", text: text, isActive: false), "运行了命令")
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Read", text: text, isActive: true), "正在读取文件")
        }
        let description = String(repeating: "检查👩🏽‍💻", count: 40)
        let text = String(data: try JSONSerialization.data(withJSONObject: ["description": description]), encoding: .utf8)!
        let label = RemoteActivityPresentation.toolLabel(toolName: "Bash", text: text, isActive: false)
        XCTAssertEqual(label.count, 80)
        XCTAssertTrue(label.hasSuffix("..."))
        XCTAssertTrue(description.hasPrefix(String(label.dropLast(3))))
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Read",
            text: #"{"file_path":"/tmp/100% %@.md"}"#, isActive: false), "读取了 100% %@.md")
    }

    func testActivityDescriptiveLabelsMatchDesktopLiveAndDone() throws {
        let cases: [(String, String, String, String)] = [
            ("Edit", #"{"path":"/tmp/app.swift"}"#, "正在修改 app.swift", "已修改 app.swift"),
            ("MultiEdit", "{}", "正在修改文件", "已修改文件"),
            ("apply_patch", #"{"path":"/tmp/patch.swift"}"#, "正在修改 patch.swift", "已修改 patch.swift"),
            ("web_search", #"{"query":"  北京\n 今日天气  "}"#, "正在搜索「北京 今日天气」", "搜索了「北京 今日天气」"),
            ("web_search", #"{"queries":["Swift concurrency","SwiftUI"]}"#, "正在搜索「Swift concurrency / SwiftUI」", "搜索了「Swift concurrency / SwiftUI」"),
            ("search_web", #"{"q":"SwiftUI"}"#, "正在搜索「SwiftUI」", "搜索了「SwiftUI」"),
            ("tavily__tavily_search", #"{"keywords":"AI"}"#, "正在搜索「AI」", "搜索了「AI」"),
            ("process", #"{"action":" POLL "}"#, "正在等待命令输出", "查看了命令输出"),
            ("process", #"{"action":"kill"}"#, "正在操作后台命令", "操作了后台命令"),
            ("view_image", #"{"paths":["/tmp/cover.png"]}"#, "正在查看图片 cover.png", "查看了图片 cover.png"),
            ("image", #"{"paths":["/tmp/a.png",null,"",12,"/tmp/b.png"]}"#, "正在查看 2 张图片", "查看了 2 张图片"),
            ("view_image", #"{"path":"C:\\tmp\\cover.png"}"#, "正在查看图片 cover.png", "查看了图片 cover.png"),
            ("view_image", "{}", "正在查看图片", "查看了图片"),
            ("progress_card", #"{"plan":[{"step":"Research","status":"completed"},{"content":"Build","status":"running"},{"title":"Check","status":"pending"}]}"#,
             "正在更新任务清单", "更新了任务进度 1/3"),
            ("update_plan", #"{"explanation":"Planning"}"#, "正在更新任务清单", "更新了任务进度"),
            ("TodoWrite", #"{"todos":[{"content":"A","status":" COMPLETED "},{"activeForm":"B","status":"pending"}]}"#,
             "正在更新任务清单", "更新了任务进度 1/2"),
            ("sessions_spawn", "{}", "正在启动子 Agent", "启动了子 Agent"),
            ("sessions_yield", "{}", "正在等待子 Agent 完成", "等待子 Agent 完成"),
            ("lobsterai_image_generate", #"{"action":"status","taskId":"img"}"#, "图片生成中...", "生成了图片"),
            ("lobsterai_video_generate", #"{"action":"status","taskId":"vid"}"#, "视频生成中...", "生成了视频"),
            ("cron", "{}", "正在使用 Cron", "使用了 Cron"),
            ("lobster-excel__excel_read", "{}", "正在使用 excel read", "使用了 excel read"),
            ("server__nested__read--file", "{}", "正在使用 read file", "使用了 read file"),
            ("server__", "{}", "正在使用 server__", "使用了 server__"),
            ("memory_search", #"{"query":"history"}"#, "正在使用 memory_search", "使用了 memory_search"),
            ("ask_user", "{}", "正在使用 ask_user", "使用了 ask_user")
        ]
        for (name, input, running, done) in cases {
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: input, isActive: true), running, name)
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: input, isActive: false), done, name)
        }
        XCTAssertEqual(
            RemoteActivityPresentation.toolLabel(toolName: "Edit", text: #"{"path":"/tmp/app.swift"}"#, isActive: false, isFailed: true),
            "修改失败：app.swift"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.toolLabel(toolName: "Write", text: "{}", isActive: false, isFailed: true),
            "文件修改失败"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.toolLabel(toolName: "Edit", text: #"{"path":"/tmp/app.swift"}"#, isActive: false, isIncomplete: true),
            "尚未完成修改 app.swift"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.toolLabel(toolName: "Edit", text: "{}", isActive: false, isIncomplete: true),
            "有文件修改未完成"
        )
    }

    func testActivityLabelsUseDesktopFallbacksAndLimits() throws {
        for input in ["", "{", "[]", "null", #"{"plan":false,"todos":12,"paths":null,"query":123}"#] {
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "progress_card", text: input, isActive: false), "更新了任务进度")
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "view_image", text: input, isActive: false), "查看了图片")
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "web_search", text: input, isActive: false), "使用了 web_search")
        }
        // Tool names unknown to desktop must not be promoted to a built-in category.
        for name in ["exec_command", "update_todo", "web-fetch", "read-file"] {
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: "{}", isActive: false), "使用了 \(name)")
            let block = try JSONDecoder().decode(RemoteContentBlock.self, from: JSONSerialization.data(withJSONObject: ["type":"tool_input", "toolName": name]))
            XCTAssertFalse(RemoteResponseLayout.isTransient(block), name)
        }
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "progress_card",
            text: #"{"plan":[null,12,{}, {"step":" "}, {"title":"Valid","status":"completed"}]}"#, isActive: false), "更新了任务进度 1/1")
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "view_image",
            text: #"{"paths":[],"path":"ignored.png"}"#, isActive: false), "查看了图片")
        let query = String(repeating: "q", count: 60)
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "web_search", text: "{\"query\":\"\(query)\"}", isActive: false),
            "搜索了「" + String(repeating: "q", count: 37) + "...」")
        let filename = String(repeating: "a", count: 100) + ".swift"
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Read", text: "{\"path\":\"/tmp/\(filename)\"}", isActive: false),
            "读取了 " + String(repeating: "a", count: 93) + "...")
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Write", text: #"{"content":"hello\nworld"}"#, isActive: false), "已写入 hello")
    }

    func testActivityWebFetchLabelsMatchDesktopHostsAndAliases() throws {
        let language = L10n.language
        defer { L10n.configure(language: language) }
        L10n.configure(language: .simplifiedChinese)
        for name in ["web_fetch", "WebFetch", "fetch", "fetch_url", "fetch_page"] {
            for (url, host) in [
                ("https://wttr.in/Beijing?format=3", "wttr.in"),
                (" https://wttr.is/北京 ", "wttr.is"),
                ("https://user:password@IPINFO.IO:443/json?token=secret#location", "ipinfo.io"),
                ("https://api.open-meteo.com:8443/v1/forecast", "api.open-meteo.com:8443")
            ] {
                let text = String(data: try JSONSerialization.data(withJSONObject: ["url": url]), encoding: .utf8)!
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: text, isActive: true),
                    "正在读取网页 \(host)")
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: text, isActive: false),
                    "读取了网页 \(host)")
            }
        }
        for text in ["", "{", "[]", "null", "{}", #"{"url":123}"#, #"{"url":"  "}"#] {
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "web_fetch", text: text, isActive: true),
                "正在读取网页")
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "web_fetch", text: text, isActive: false),
                "读取了网页")
        }
        let invalid = String(repeating: "x", count: 60)
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "web_fetch",
            text: "{\"url\":\"\(invalid)\"}", isActive: false), "读取了网页 " + String(repeating: "x", count: 37) + "...")
    }

    func testActivityWebFetchGroupAndLiveHeaderUseInputHost() throws {
        let language = L10n.language
        L10n.configure(language: .simplifiedChinese)
        defer { L10n.configure(language: language) }
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data(#"[{"blockId":"input","type":"tool_input","toolCallId":"fetch","text":"{\"url\":\"https://wttr.in/Beijing\"}"},{"blockId":"output","type":"tool_output","toolCallId":"fetch","text":"Request failed"}]"#.utf8))
        for status in ["running", "succeeded", "failed", "cancelled"] {
            let tool = RemoteToolState(toolCallId: "fetch", runId: nil, revision: "1", name: "web_fetch",
                status: status, summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
            XCTAssertEqual(RemoteActivityPresentation.groupHeader(blocks: blocks, tools: [tool]), "读取了网页 wttr.in")
            XCTAssertEqual(RemoteActivityPresentation.header(blocks: blocks, messages: [], tools: [tool],
                isActive: true, fallback: "读取了网页 wttr.in"),
                status == "running" ? "正在读取网页 wttr.in" : "读取了网页 wttr.in")
        }
    }

    func testActivityCommandLabelsPreferDesktopDescriptionAndNeverExposeRawCommand() throws {
        let input = String(data: try JSONSerialization.data(withJSONObject: [
            "command": "python -c \"import pptx; print(pptx.__version__)\"",
            "description": "  检查 python-pptx\n 是否可用  "
        ]), encoding: .utf8)!
        for name in ["Bash", "exec", "shell"] {
            for active in [true, false] {
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: input, isActive: active),
                               "检查 python-pptx 是否可用")
            }
            for text in [#"{"command":"pwd"}"#, #"{"description":"   ","cmd":"pwd"}"#, "{", ""] {
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: text, isActive: true),
                               "正在运行命令")
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: text, isActive: false),
                               "运行了命令")
            }
        }
    }

    func testActivityFileLabelsUseBasenameOnWindowsAndPOSIX() throws {
        for path in ["/tmp/skills/SKILL.md", #"C:\Users\tester\skills\SKILL.md"#] {
            let input = String(data: try JSONSerialization.data(withJSONObject: ["file_path": path]), encoding: .utf8)!
            for name in ["Read", "read_file"] {
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: input, isActive: true),
                               "正在读取 SKILL.md")
                XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: name, text: input, isActive: false),
                               "读取了 SKILL.md")
            }
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Write", text: input, isActive: false),
                           "已写入 SKILL.md")
            XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "MultiEdit", text: input, isActive: false),
                           "已修改 SKILL.md")
        }
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "Read", text: "{}", isActive: false), "读取了文件")
        XCTAssertEqual(RemoteActivityPresentation.summary(blocks: [], tools: []), "深度思考")
    }

    func testActivityHeaderUsesTheSameCommandDescriptionAsStep() throws {
        let input = String(data: try JSONSerialization.data(withJSONObject: [
            "command": "pwd", "description": "检查工作目录与可用运行时"
        ]), encoding: .utf8)!
        let block = try JSONDecoder().decode(RemoteContentBlock.self, from: JSONSerialization.data(withJSONObject: [
            "blockId": "input", "type": "tool_input", "toolCallId": "call", "text": input
        ]))
        let tool = try JSONDecoder().decode(RemoteToolState.self, from: Data(#"{"toolCallId":"call","runId":"run","revision":"1","name":"Bash","status":"running","summary":"","summaryTruncated":false}"#.utf8))
        XCTAssertEqual(RemoteActivityPresentation.header(blocks: [block], messages: [], tools: [tool],
            isActive: true, fallback: "summary"), "检查工作目录与可用运行时")
        XCTAssertEqual(RemoteActivityPresentation.toolLabel(toolName: "unknown_tool", text: input, isActive: false),
                       "使用了 unknown_tool")
    }

    func testActivitySummaryDeduplicatesToolInputAndOutputAndClassifiesTools() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"think","type":"thinking","text":"分析"},
          {"blockId":"bash-in","type":"tool_input","text":"{\\\"command\\\":\\\"pwd\\\"}","toolCallId":"call-1","toolName":"Bash"},
          {"blockId":"bash-out","type":"tool_output","text":"ok","toolCallId":"call-1","toolName":"Bash"},
          {"blockId":"read","type":"tool_input","text":"{\\\"file_path\\\":\\\"/tmp/a.md\\\"}","toolCallId":"call-2","toolName":"read_file"},
          {"blockId":"edit","type":"tool_input","text":"{}","toolCallId":"call-3","toolName":"Edit"},
          {"blockId":"web","type":"tool_input","text":"{}","toolCallId":"call-4","toolName":"web_fetch"}
        ]
        """.utf8))

        XCTAssertEqual(
            RemoteActivityPresentation.summary(blocks: blocks, tools: []),
            "运行了 1 个命令、读取了 1 个文件、进行了 1 次编辑、调用了 1 次工具"
        )
    }

    func testShouldFoldActivityGroupMatchesDesktopRule() throws {
        let thinkingOnly = try activityBlocks([("thinking", "first"), ("thinking", "second")])
        XCTAssertFalse(RemoteResponseLayout.shouldFoldActivityGroup(thinkingOnly))

        let oneToolWithThoughts = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"t1","type":"thinking","text":"plan"},
          {"blockId":"c1","type":"tool_input","toolCallId":"call-1","toolName":"Read"},
          {"blockId":"o1","type":"tool_output","toolCallId":"call-1","toolName":"Read"},
          {"blockId":"t2","type":"thinking","text":"reflect"}
        ]
        """.utf8))
        XCTAssertFalse(RemoteResponseLayout.shouldFoldActivityGroup(oneToolWithThoughts))

        let twoTools = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"t1","type":"thinking","text":"plan"},
          {"blockId":"c1","type":"tool_input","toolCallId":"call-1","toolName":"Read"},
          {"blockId":"c2","type":"tool_input","toolCallId":"call-2","toolName":"Edit"}
        ]
        """.utf8))
        XCTAssertTrue(RemoteResponseLayout.shouldFoldActivityGroup(twoTools))
    }

    func testProcessNoticesFoldIntoProcessWhileTrailingAnswerAndErrorStayVisible() throws {
        func message(_ id: String, ordinal: String, blocks: [[String: Any]]) throws -> RemoteMessageItem {
            let base = try activityFixture(id: id, ordinal: ordinal, role: "assistant", runId: "run")
            var json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as! [String: Any]
            json["blocks"] = blocks
            return .message(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json)))
        }
        let item = try message("m1", ordinal: "1", blocks: [
            ["blockId": "think-1", "type": "thinking", "text": "inspect"],
            ["blockId": "reconnect-1", "type": "notice", "text": "已自动重连", "display": ["kind": "model_reconnect", "status": "recovered"]],
            ["blockId": "compact-1", "type": "notice", "text": "", "display": ["kind": "context_compaction", "mode": "auto", "status": "completed"]],
            ["blockId": "answer-1", "type": "markdown", "text": "Final answer."]
        ])
        let sections = RemoteResponseLayout.sections([item])
        let presentation = RemoteResponseLayout.processPresentation(in: sections, isInProgress: false, tools: [])
        XCTAssertEqual(presentation.folded.flatMap(\.blocks).map { $0.block.blockId! }, ["think-1", "reconnect-1", "compact-1"])
        XCTAssertEqual(presentation.visible.flatMap(\.blocks).map { $0.block.blockId! }, ["answer-1"])

        let failedReconnect = try message("m2", ordinal: "2", blocks: [
            ["blockId": "tool-1", "type": "tool_input", "toolCallId": "call-1", "toolName": "Bash"],
            ["blockId": "reconnect-fail", "type": "notice", "text": "重连失败", "display": ["kind": "model_reconnect", "status": "failed"]],
            ["blockId": "err-1", "type": "error", "text": "Connection lost"]
        ])
        let failedSections = RemoteResponseLayout.sections([failedReconnect])
        let failedPresentation = RemoteResponseLayout.processPresentation(in: failedSections, isInProgress: false, tools: [])
        XCTAssertEqual(failedPresentation.folded.flatMap(\.blocks).map { $0.block.blockId! }, ["tool-1", "reconnect-fail"])
        XCTAssertEqual(failedPresentation.visible.flatMap(\.blocks).map { $0.block.blockId! }, ["err-1"])
    }

    func testLiveWindowDropsSettledTransientStepsAndKeepsLiveTail() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"t1","type":"thinking","text":"first"},
          {"blockId":"plan","type":"tool_input","toolCallId":"p1","toolName":"progress_card","text":"{}"},
          {"blockId":"poll","type":"tool_input","toolCallId":"p2","toolName":"process","text":"{\\"action\\":\\"poll\\"}"},
          {"blockId":"cmd","type":"tool_input","toolCallId":"c1","toolName":"exec","text":"{}"}
        ]
        """.utf8))
        let settledTransient = RemoteResponseLayout.window(blocks, tools: [])
        XCTAssertEqual(settledTransient.recent, [0, 3])
        XCTAssertTrue(settledTransient.earlier.isEmpty)
        XCTAssertEqual(settledTransient.earlierStepCount, 0)

        let liveTailPoll = RemoteResponseLayout.window(Array(blocks.prefix(3)), tools: [])
        XCTAssertEqual(liveTailPoll.recent, [0, 2])
        XCTAssertTrue(liveTailPoll.earlier.isEmpty)
    }

    func testThinkingSummaryLiveTailAndCommandOutputLineMatchDesktop() {
        let signed = "<signature>abc123</signature>\n\n# **Check** `App.swift` layout\nSecond line of thinking"
        XCTAssertEqual(
            RemoteActivityPresentation.stripLeadingThinkingSignature(signed),
            "# **Check** `App.swift` layout\nSecond line of thinking"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.thinkingFirstLineSummary(signed),
            "Check `App.swift` layout"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.thinkingFirstLineSummary("<signature>unterminated"),
            nil
        )
        XCTAssertEqual(
            RemoteActivityPresentation.liveThinkingTail(signed),
            "# **Check** `App.swift` layout Second line of thinking"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.liveCommandOutputLine(toolName: "Bash", output: "line 1\n  line 2  \n\n"),
            "line 2"
        )
        XCTAssertNil(
            RemoteActivityPresentation.liveCommandOutputLine(toolName: "Read", output: "file contents")
        )
    }

    func testActivitySummaryCountsDistinctModifiedFilesAndEditFailuresInBothLanguages() throws {
        let language = L10n.language
        defer { L10n.configure(language: language) }
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"e1","type":"tool_input","toolCallId":"c1","toolName":"Edit","text":"{\\"path\\":\\"/tmp/app.swift\\"}"},
          {"blockId":"e2","type":"tool_input","toolCallId":"c2","toolName":"Write","text":"{\\"file_path\\":\\"/tmp/app.swift\\"}"},
          {"blockId":"e3","type":"tool_input","toolCallId":"c3","toolName":"apply_patch","text":"{\\"path\\":\\"/tmp/view.swift\\"}"},
          {"blockId":"e4","type":"tool_input","toolCallId":"c4","toolName":"Edit","text":"{\\"path\\":\\"/tmp/broken.swift\\"}"},
          {"blockId":"e5","type":"tool_input","toolCallId":"c5","toolName":"Edit","text":"{\\"path\\":\\"/tmp/partial.swift\\"}"}
        ]
        """.utf8))
        let tools = [
            RemoteToolState(toolCallId: "c4", runId: nil, revision: "1", name: "Edit", status: "failed",
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil),
            RemoteToolState(toolCallId: "c5", runId: nil, revision: "1", name: "Edit", status: "running",
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
        ]
        L10n.configure(language: .simplifiedChinese)
        XCTAssertEqual(
            RemoteActivityPresentation.summary(blocks: blocks, tools: tools),
            "已修改 2 个文件、有 1 次修改失败、有文件修改未完成"
        )
        XCTAssertTrue(RemoteActivityPresentation.groupHasEditError(blocks: blocks, tools: tools))
    }

    func testLiveStatusLabelMatchesDesktopAndAvoidsRepeatingStepLine() throws {
        let language = L10n.language
        defer { L10n.configure(language: language) }
        L10n.configure(language: .simplifiedChinese)

        // Generic running command repeats step line "正在运行命令" -> falls back to processing.
        XCTAssertEqual(
            RemoteActivityPresentation.liveToolStatusLabel(toolName: "exec", inputText: "{}"),
            L10n.text("remote.activity.status.processing")
        )
        // Command with concrete description keeps "正在运行命令" in the status indicator.
        XCTAssertEqual(
            RemoteActivityPresentation.liveToolStatusLabel(toolName: "exec", inputText: #"{"description":"检查测试环境"}"#),
            "正在运行命令"
        )
        // Web fetch with host keeps "正在读取网页" in the status indicator.
        XCTAssertEqual(
            RemoteActivityPresentation.liveToolStatusLabel(toolName: "web_fetch", inputText: #"{"url":"https://github.com/openclaw"}"#),
            "正在读取网页"
        )
        // Video / image generation never collapses to generic processing.
        XCTAssertEqual(
            RemoteActivityPresentation.liveToolStatusLabel(toolName: "lobsterai_video_generate", inputText: "{}"),
            "视频生成中..."
        )
        // Process poll repeats "正在等待命令输出" -> falls back to processing.
        XCTAssertEqual(
            RemoteActivityPresentation.liveToolStatusLabel(toolName: "process", inputText: #"{"action":"poll"}"#),
            L10n.text("remote.activity.status.processing")
        )

        let thinkingBlock = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(#"{"blockId":"t1","type":"thinking","text":"plan"}"#.utf8))
        let replyBlock = try JSONDecoder().decode(RemoteContentBlock.self, from: Data(#"{"blockId":"r1","type":"markdown","text":"Answer"}"#.utf8))
        let replyMessage = try activityFixture(id: "m-reply", ordinal: "2", role: "assistant", runId: "run")
        XCTAssertEqual(
            RemoteActivityPresentation.liveStatusLabel(
                sections: [RemoteResponseSection(message: nil, blocks: [RemoteResponseBlock(block: thinkingBlock, messageId: "m1")])],
                tools: []
            ),
            L10n.text("remote.activity.thinking")
        )
        XCTAssertEqual(
            RemoteActivityPresentation.liveStatusLabel(
                sections: [RemoteResponseSection(message: .message(replyMessage), blocks: [RemoteResponseBlock(block: replyBlock, messageId: "m-reply")])],
                tools: []
            ),
            L10n.text("remote.activity.status.replying")
        )
    }

    func testCloudStructuredThinkingAndToolInputsDriveRemoteActivityRows() throws {
        let decoder = JSONDecoder()
        let message = try decoder.decode(CloudTaskSnapshot.Item.self, from: Data(#"""
        {"blocks":[{"blockId":"thinking","type":"thinking","displayKind":"activity","text":"Thinking"},
                   {"blockId":"summary","type":"thinking","displayKind":"summary","text":"Checking files"},
                   {"blockId":"answer","type":"markdown","text":"Done"}]}
        """#.utf8))
        XCTAssertEqual(message.thinkingBlocks.compactMap(\.blockId), ["summary"])
        XCTAssertEqual(message.displayText, "Done")

        let tool = try decoder.decode(CloudTaskSnapshot.Item.self, from: Data(#"""
        {"name":"process","toolCallId":"t","status":"succeeded","blocks":[
          {"type":"tool_input","text":"{\"action\":\"poll\"}"},
          {"type":"tool_output","text":"Ready"}]}
        """#.utf8))
        let step = CloudTaskSnapshot.ActivityStep.tool(.init(kind: .tool, id: "t", item: tool))
        XCTAssertTrue(RemoteResponseLayout.isTransient(step.remoteBlock))
        XCTAssertEqual(tool.toolOutputText, "Ready")
    }

    func testLongCloudToolContentVerifiesRevisionOwnershipAndUTF8Bytes() throws {
        let data = Data("内容🙂".utf8)
        let ref = CloudTaskSnapshot.Item.ContentRef(url: "/api/cloud/v1/tasks/t/runs/r/tools/c/output/content?revision=2",
            sizeBytes: String(data.count), sha256: CloudWorkspace.digest(data), version: "2", format: "text")
        XCTAssertNotNil(ref.toolURL(task: "t", run: "r", call: "c", revision: "2", part: "output"))
        XCTAssertNil(ref.toolURL(task: "t", run: "r", call: "c", revision: "1", part: "output"))
        XCTAssertNil(ref.toolURL(task: "other", run: "r", call: "c", revision: "2", part: "output"))
        XCTAssertNil(ref.toolURL(task: "t", run: "r", call: "c", revision: "2", part: "input"))
        XCTAssertEqual(ref.verifiedText(data), "内容🙂")
        XCTAssertNil(ref.verifiedText(Data(repeating: 1, count: data.count)))
        XCTAssertNil(ref.verifiedText(Data()))
    }

    func testCloudProjectionResumesMixedToolAndAnswerRevisionsAtomically() throws {
        let page = #"{"snapshotId":"s","snapshotSeq":"2","items":[]}"#
        let json = #"{"task":{"id":"t","version":"1","title":"","canContinue":false},"snapshotId":"s","snapshotSeq":"2","messages":{"snapshotId":"s","snapshotSeq":"2","items":[{"messageId":"m","role":"assistant","runId":"r","revision":"1","blocks":[{"blockId":"answer","type":"markdown","text":"A"}]}]},"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
        let decoder = JSONDecoder()
        var snapshot = try decoder.decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        let tool = #"{"taskId":"t","runId":"r","seq":"3","eventType":"tool.upsert","payload":{"name":"read","revision":"1","toolCallId":"c","status":"running"}}"#
        let delta = #"{"taskId":"t","runId":"r","seq":"4","eventType":"message.delta","payload":{"messageId":"m","blockId":"answer","revision":"2","baseRevision":"1","text":"B"}}"#
        let done = #"{"taskId":"t","runId":"r","seq":"5","eventType":"tool.upsert","payload":{"name":"read","revision":"2","toolCallId":"c","status":"succeeded","outputSummary":"ok"}}"#
        func batch(_ events: [String]) throws -> CloudChatEvents {
            try decoder.decode(CloudChatEvents.self, from: Data(#"{"latestSeq":"5","items":[\#(events.joined(separator: ","))]}"#.utf8))
        }
        XCTAssertNil(try batch([tool, done]).applyMessages(to: &snapshot, after: "2"))
        XCTAssertTrue(snapshot.tools.items.isEmpty)
        XCTAssertEqual(try batch([tool, delta]).applyMessages(to: &snapshot, after: "2"), "4")
        XCTAssertEqual(try batch([delta, done]).applyMessages(to: &snapshot, after: "4"), "5")
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "AB")
        XCTAssertEqual(snapshot.tools.items.count, 1)
        XCTAssertEqual(snapshot.tools.items.first?.firstSeq, "3")
        XCTAssertEqual(snapshot.tools.items.first?.toolOutputText, "ok")
    }

    func testBudgetFailureIsDistinctFromQueueTimeout() throws {
        func run(_ reason: String) throws -> CloudTaskSnapshot.Run {
            try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(#"{"id":"r","status":"failed","version":"2","budgetSeconds":1800,"reason":"\#(reason)"}"#.utf8))
        }
        XCTAssertEqual(try run("RUN_BUDGET_EXCEEDED").budgetSeconds, 1800)
        XCTAssertEqual(try run("RUN_BUDGET_EXCEEDED").displayFailure?.message, L10n.text("cloud.turn.budgetExceeded"))
        XCTAssertNil(try run("QUEUE_TIMEOUT").displayFailure)
    }

    func testCloudCollapsesOnlyAdjacentMatchingThinkingNotices() throws {
        let notice = #"{"type":"thinking","displayKind":"activity","text":"模型思考"}"#
        let json = """
        {
          "task":{"id":"t","version":"1","title":"PPT","canContinue":true},
          "snapshotId":"s","snapshotSeq":"8","run":{"id":"r","status":"running","version":"1"},
          "messages":{"snapshotId":"s","snapshotSeq":"8","items":[
            {"messageId":"a","role":"assistant","runId":"r","firstSeq":"1","createdAt":"2026-12-24T10:00:00Z","blocks":[\(notice),\(notice)]},
            {"messageId":"b","role":"assistant","runId":"r","firstSeq":"2","createdAt":"2026-12-24T10:00:30Z","blocks":[
              {"type":"thinking","displayKind":"activity","text":" 模型思考 "},\(notice)]},
            {"messageId":"c","role":"assistant","runId":"r","firstSeq":"4","blocks":[
              \(notice),{"type":"thinking","text":"分析"},{"type":"thinking","text":"分析"},\(notice),
              {"type":"thinking","displayKind":"activity","text":"检索素材"},\(notice),
              {"type":"text","text":"生成中"}]},
            {"messageId":"d","role":"assistant","runId":"r","firstSeq":"5","blocks":[\(notice)]},
            {"messageId":"e","role":"assistant","runId":"next","firstSeq":"6","blocks":[\(notice)]}
          ]},
          "tools":{"snapshotId":"s","snapshotSeq":"8","items":[{"runId":"r","toolCallId":"read","firstSeq":"3"}]},
          "questions":{"snapshotId":"s","snapshotSeq":"8","items":[]},
          "artifacts":{"snapshotId":"s","snapshotSeq":"8","items":[]}
        }
        """
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        let entries = snapshot.conversationEntries
        XCTAssertEqual(entries.count, 2)
        XCTAssertEqual(snapshot.turnInterval(forResponseAt: 0, in: entries)?.duration, 30)
        guard case .response(_, _, let sections, let rowIDs) = entries.first,
              case .response(_, _, let next, _) = entries.last else {
            return XCTFail("Expected two runs")
        }
        let live = CloudTaskSnapshot.processPresentation(in: sections, isInProgress: true)
        let stopped = CloudTaskSnapshot.processPresentation(in: sections, isInProgress: false, interrupted: true)
        guard case .activity(_, let steps) = live.visible.first,
              case .activity(_, let afterText) = live.visible.last,
              case .activity(_, let replay) = stopped.folded.first,
              case .activity(_, let afterRun) = next.first else {
            return XCTFail("Expected activity before and after the answer and in the next run")
        }
        XCTAssertEqual(replay.map(\.id), steps.map(\.id))
        XCTAssertEqual(rowIDs.count, 5)
        XCTAssertEqual(steps.map(\.id), [
            "message/a/thinking/0", "tool/read", "message/c/thinking/0", "message/c/thinking/1",
            "message/c/thinking/2", "message/c/thinking/3", "message/c/thinking/4", "message/c/thinking/5"
        ])
        XCTAssertEqual(afterText.map(\.id), ["message/d/thinking/0"])
        XCTAssertEqual(afterRun.map(\.id), ["message/e/thinking/0"])
    }

    func testCloudConversationEntriesGroupProcessAndFoldLikeDesktop() throws {
        let language = L10n.language
        defer { L10n.configure(language: language) }
        L10n.configure(language: .simplifiedChinese)

        let page = #"{"snapshotId":"s","snapshotSeq":"10","items":ITEMS}"#
        func items(_ value: String) -> String { page.replacingOccurrences(of: "ITEMS", with: value) }
        let messages = items("""
        [
          {"messageId":"u1","role":"user","firstSeq":"1","text":"检查一下日志"},
          {"messageId":"a1","role":"assistant","runId":"r1","firstSeq":"4","blocks":[
            {"id":"th1","type":"thinking","text":"先整理结果"},
            {"id":"tx1","type":"text","text":"已完成日志检查。"}
          ]}
        ]
        """)
        let tools = items("""
        [
          {"toolCallId":"tc1","runId":"r1","firstSeq":"2","name":"read","status":"succeeded","summary":"/tmp/app.log"},
          {"toolCallId":"tc2","runId":"r1","firstSeq":"3","name":"exec","status":"succeeded","summary":"统计错误数量"}
        ]
        """)
        let json = """
        {
          "task":{"id":"t1","version":"1","title":"日志检查","canContinue":true},
          "snapshotId":"s","snapshotSeq":"10",
          "run":{"id":"r1","status":"succeeded","version":"1"},
          "messages":\(messages),"tools":\(tools),"questions":\(items("[]")),"artifacts":\(items(#"[{"artifactId":"report","runId":"r1","firstSeq":"2","version":"1"},{"artifactId":"legacy"}]"#))
        }
        """
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snapshot.messages.items[1].displayText, "已完成日志检查。")
        XCTAssertEqual(snapshot.messages.items[1].thinkingBlocks.count, 1)

        let entries = snapshot.conversationEntries
        XCTAssertEqual(entries.count, 2)
        guard case .user = entries[0],
              case .response(_, let runId, let sections, _) = entries[1] else {
            return XCTFail("Expected user entry followed by response entry")
        }
        XCTAssertEqual(runId, "r1")
        XCTAssertEqual(sections.count, 2)
        guard case .activity(_, let steps) = sections[0],
              case .row(let answerRow) = sections[1] else {
            return XCTFail("Expected activity section followed by answer row")
        }
        XCTAssertEqual(answerRow.files.compactMap(\.artifactId), ["report"])
        XCTAssertEqual(steps.count, 3)
        XCTAssertEqual(answerRow.item.displayText, "已完成日志检查。")
        XCTAssertTrue(RemoteResponseLayout.shouldFoldActivityGroup(steps.map(\.remoteBlock)))

        let settled = CloudTaskSnapshot.processPresentation(in: sections, isInProgress: false)
        XCTAssertEqual(settled.folded.count, 1)
        XCTAssertEqual(settled.visible.count, 1)

        let live = CloudTaskSnapshot.processPresentation(in: sections, isInProgress: true)
        XCTAssertTrue(live.folded.isEmpty)
        XCTAssertEqual(live.visible.count, 2)

        // Interrupted after progress text and another tool: process folds before the
        // separate terminal notice, while already published files remain accessible.
        let interrupted = CloudTaskSnapshot.processPresentation(in: [sections[1], sections[0]], isInProgress: false, interrupted: true)
        XCTAssertEqual(interrupted.folded.count, 2)
        XCTAssertEqual(interrupted.visible.count, 1)
        guard case .row(let file) = interrupted.visible.first else { return XCTFail("Missing published file") }
        XCTAssertEqual(file.kind, .artifact)
        XCTAssertEqual(file.item.artifactId, "report")

        // Without a trailing answer, process stays visible instead of collapsing to an empty header.
        let activityOnly = CloudTaskSnapshot.processPresentation(in: [sections[0]], isInProgress: false)
        XCTAssertTrue(activityOnly.folded.isEmpty)
        XCTAssertEqual(activityOnly.visible.count, 1)
    }

    func testActivityHeaderTracksStreamingThinkingAndRunningTool() throws {
        let thinking = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"think","type":"thinking","text":"分析"}
        """.utf8))
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"1","runId":"r1","commandId":null,
         "role":"assistant","status":"streaming","createdAt":"2026-09-17T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"1","blocks":[{"blockId":"think","type":"thinking","text":"分析"}],
         "contentState":"complete","contentUnavailableReason":null,"preview":"分析","originalContentBytes":"6"}
        """.utf8))
        XCTAssertTrue(RemoteActivityPresentation.isActive(messages: [message], run: nil))
        XCTAssertEqual(
            RemoteActivityPresentation.header(
                blocks: [thinking], messages: [message], tools: [],
                isActive: true, fallback: "思考过程"
            ),
            "思考中…"
        )

        let toolBlock = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"read","type":"tool_input","text":"{\\\"file_path\\\":\\\"/tmp/notes.md\\\"}",
         "toolCallId":"call-1","toolName":"read_file"}
        """.utf8))
        let tool = try JSONDecoder().decode(RemoteToolState.self, from: Data("""
        {"toolCallId":"call-1","runId":"r1","revision":"1","name":"read_file",
         "status":"running","summary":"","startedAt":"2026-09-17T00:00:01Z","finishedAt":null,
         "error":null,"summaryTruncated":false}
        """.utf8))
        XCTAssertEqual(
            RemoteActivityPresentation.header(
                blocks: [thinking, toolBlock], messages: [message], tools: [tool],
                isActive: true, fallback: "读取了 1 个文件"
            ),
            "正在读取 notes.md"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.header(
                blocks: [thinking, toolBlock], messages: [message], tools: [tool],
                isActive: false, fallback: "读取了 1 个文件"
            ),
            "读取了 1 个文件"
        )
    }

    func testActivityUsesMatchingRunStateOnly() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"1","runId":"r1","commandId":null,
         "role":"assistant","status":"complete","createdAt":"2026-09-17T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"1","blocks":[],"contentState":"complete",
         "contentUnavailableReason":null,"preview":"","originalContentBytes":"0"}
        """.utf8))
        let matching = RemoteSessionRun(
            runId: "r1", status: "running", statusVersion: "1",
            startedAt: "2026-09-17T00:00:00Z", finishedAt: nil, error: nil
        )
        let other = RemoteSessionRun(
            runId: "r2", status: "running", statusVersion: "1",
            startedAt: "2026-09-17T00:00:00Z", finishedAt: nil, error: nil
        )
        XCTAssertTrue(RemoteActivityPresentation.isActive(messages: [message], run: matching))
        XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [message], run: other))
    }

    func testHistoricalStreamingDoesNotRestartAfterNextUserTurn() throws {
        let old = try activityFixture(id: "old", ordinal: "8", role: "assistant", runId: "old-run")
        let laterUser = try activityFixture(id: "user", ordinal: "10", role: "user", runId: "new-run")
        let newReply = try activityFixture(id: "new", ordinal: "11", role: "assistant", runId: "new-run")
        let running = RemoteSessionRun(runId: "new-run", status: "running", statusVersion: "2",
            startedAt: nil, finishedAt: nil, error: nil)
        let latest = RemoteActivityPresentation.latestUserMessage(in: [.message(newReply), .message(laterUser), .message(old)])
        XCTAssertEqual(latest?.messageId, "user")
        XCTAssertFalse(RemoteActivityPresentation.showsStreamingIndicator(for: old, run: running, latestUser: latest))
        XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [old], run: running, latestUser: latest))
        XCTAssertTrue(RemoteActivityPresentation.isActive(messages: [newReply], run: running, latestUser: latest))
        // A stale session projection must not revive old activity or hide a newer reply.
        let stale = RemoteSessionRun(runId: "old-run", status: "running", statusVersion: "2",
            startedAt: nil, finishedAt: nil, error: nil)
        XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [old], run: stale, latestUser: latest))
        XCTAssertTrue(RemoteActivityPresentation.isActive(messages: [newReply], run: stale, latestUser: latest))
        let legacy = try activityFixture(id: "legacy", ordinal: "9", role: "assistant", runId: nil)
        XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [legacy], run: running, latestUser: latest))
    }

    func testTerminalRunClearsOnlyItsOwnOptimisticPlaceholderWithoutAssistantMessage() throws {
        let user = try activityFixture(id: "user", ordinal: "7", role: "user", runId: "stopped", commandId: "send")
        for status in ["cancelled", "succeeded", "failed", "interrupted"] {
            let run = RemoteSessionRun(runId: "stopped", status: status, statusVersion: "4",
                startedAt: nil, finishedAt: nil, error: nil)
            XCTAssertTrue(RemoteActivityPresentation.hasTerminalRun(commandId: "send", runId: nil,
                run: run, messages: [.message(user)]))
            XCTAssertTrue(RemoteActivityPresentation.hasTerminalRun(commandId: "send", runId: "stopped",
                run: run, messages: []))
            XCTAssertFalse(RemoteActivityPresentation.hasTerminalRun(commandId: "new-send", runId: nil,
                run: run, messages: [.message(user)]))
            XCTAssertFalse(RemoteActivityPresentation.hasTerminalRun(commandId: "new-send", runId: "next-run",
                run: run, messages: [.message(user)]))
            XCTAssertFalse(RemoteActivityPresentation.hasTerminalRun(commandId: nil, runId: nil,
                run: run, messages: [.message(user)]))
        }
    }

    func testContinuationIgnoresPreviousReplyRevisionAndLateBackfill() throws {
        let continuation = continuationFixture()
        let revisedWeather = try activityFixture(id: "weather", ordinal: "2", role: "assistant",
            runId: "weather-run", revision: "9")
        let lateWeather = try activityFixture(id: "late-weather", ordinal: "3", role: "assistant", runId: "weather-run")
        let messages: [RemoteMessageItem] = [.message(revisedWeather), .message(lateWeather)]
        XCTAssertFalse(continuation.hasResponse(in: messages))
        for status in ["running", "succeeded"] {
            let run = RemoteSessionRun(runId: "weather-run", status: status, statusVersion: "3",
                startedAt: nil, finishedAt: nil, error: nil)
            XCTAssertFalse(continuation.canRetire(run: run, messages: messages))
            XCTAssertFalse(RemoteActivityPresentation.showsStreamingIndicator(
                for: revisedWeather, run: run, continuation: continuation))
            XCTAssertFalse(RemoteActivityPresentation.isActive(
                messages: [revisedWeather, lateWeather], run: run, continuation: continuation))
        }
    }

    func testContinuationResponseBeforeUserProjectionKeepsLocalQuestion() throws {
        let continuation = continuationFixture()
        let reply = try activityFixture(id: "aqi", ordinal: "5", role: "assistant", runId: "aqi-run")
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "aqi-run", commandId: "send-aqi")
        XCTAssertTrue(continuation.hasResponse(in: [.message(reply)]))
        XCTAssertFalse(continuation.canRetire(run: nil, messages: [.message(reply)]))
        XCTAssertTrue(continuation.canRetire(run: nil, messages: [.message(reply), .message(user)]))
        XCTAssertTrue(RemoteActivityPresentation.showsStreamingIndicator(for: reply, run: nil, continuation: continuation))
    }

    func testContinuationTerminalBeforeUserProjectionKeepsLocalQuestion() throws {
        let continuation = continuationFixture()
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "aqi-run", commandId: "send-aqi")
        for status in ["succeeded", "failed", "cancelled", "interrupted"] {
            let run = RemoteSessionRun(runId: "aqi-run", status: status, statusVersion: "3",
                startedAt: nil, finishedAt: nil, error: nil)
            XCTAssertTrue(continuation.hasTerminalRun(run, messages: []))
            XCTAssertFalse(continuation.canRetire(run: run, messages: []))
            XCTAssertTrue(continuation.canRetire(run: run, messages: [.message(user)]))
        }
    }

    func testContinuationDoesNotMatchAnotherDevicesNewTurn() throws {
        let continuation = continuationFixture()
        let otherUser = try activityFixture(id: "other-user", ordinal: "4", role: "user",
            runId: "other-run", commandId: "other-command", preview: "实时aqi是什么")
        let otherReply = try activityFixture(id: "other-reply", ordinal: "5", role: "assistant",
            runId: "other-run", commandId: "other-command")
        XCTAssertNil(continuation.projectedUser(in: [.message(otherUser)]))
        XCTAssertFalse(continuation.hasResponse(in: [.message(otherUser), .message(otherReply)]))
    }

    func testContinuationWaitsForReceiptThenCorrelatesAlreadyProjectedMessages() throws {
        var continuation = continuationFixture()
        continuation.commandId = nil
        continuation.runId = nil
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "aqi-run", commandId: "send-aqi")
        let reply = try activityFixture(id: "aqi", ordinal: "5", role: "assistant", runId: "aqi-run")
        let messages: [RemoteMessageItem] = [.message(user), .message(reply)]
        XCTAssertFalse(continuation.canRetire(run: nil, messages: messages))
        continuation.commandId = "send-aqi"
        XCTAssertTrue(continuation.canRetire(run: nil, messages: messages))
    }

    func testContinuationLegacyProjectionRequiresMatchingTextAndLaterResponse() throws {
        let continuation = continuationFixture()
        let unrelated = try activityFixture(id: "other-user", ordinal: "3", role: "user", runId: nil, preview: "别的问题")
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: nil, preview: "实时aqi是什么")
        let oldBackfill = try activityFixture(id: "backfill", ordinal: "2", role: "assistant", runId: nil)
        let reply = try activityFixture(id: "aqi", ordinal: "5", role: "assistant", runId: nil)
        XCTAssertNil(continuation.projectedUser(in: [.message(unrelated)]))
        XCTAssertFalse(continuation.hasResponse(in: [.message(user), .message(oldBackfill)]))
        XCTAssertFalse(continuation.canRetire(run: nil, messages: [.message(user)]))
        XCTAssertTrue(continuation.canRetire(run: nil, messages: [.message(user), .message(reply)]))
    }

    func testContinuationLegacyRunCanArriveBeforeReceiptRunId() throws {
        var continuation = continuationFixture()
        continuation.runId = nil
        let user = try activityFixture(id: "question", ordinal: "4", role: "user",
            runId: "aqi-run", preview: "实时aqi是什么")
        let reply = try activityFixture(id: "reply", ordinal: "5", role: "assistant", runId: "aqi-run")
        XCTAssertEqual(continuation.projectedUser(in: [.message(user)])?.messageId, "question")
        XCTAssertTrue(continuation.canRetire(run: nil, messages: [.message(user), .message(reply)]))
        let terminal = RemoteSessionRun(runId: "aqi-run", status: "succeeded", statusVersion: "3",
            startedAt: nil, finishedAt: nil, error: nil)
        XCTAssertTrue(continuation.canRetire(run: terminal, messages: [.message(user)]))
    }

    func testContinuationPrefersCommandIdentityOverLegacyTextMatch() throws {
        let continuation = continuationFixture()
        let other = try activityFixture(id: "legacy", ordinal: "3", role: "user", runId: nil, preview: "实时aqi是什么")
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: nil, commandId: "send-aqi")
        let orders: [[RemoteMessageItem]] = [[.message(other), .message(user)], [.message(user), .message(other)]]
        for messages in orders {
            XCTAssertEqual(continuation.projectedUser(in: messages)?.messageId, "question")
        }
    }

    func testContinuationDoesNotMatchOlderHistoryLoadedAfterSubmission() throws {
        var continuation = continuationFixture()
        continuation.baselineDisplayOrdinal = "9007199254740993"
        let historical = try activityFixture(id: "historical", ordinal: "9007199254740992", role: "user",
            runId: nil, preview: "实时aqi是什么")
        let user = try activityFixture(id: "question", ordinal: "9007199254740994", role: "user",
            runId: nil, preview: "实时aqi是什么")
        XCTAssertNil(continuation.projectedUser(in: [.message(historical)]))
        XCTAssertEqual(continuation.projectedUser(in: [.message(historical), .message(user)])?.messageId, "question")
    }

    func testContinuationDoesNotGuessBetweenIdenticalUnlinkedQuestions() throws {
        let continuation = continuationFixture()
        let first = try activityFixture(id: "first", ordinal: "3", role: "user", runId: nil, preview: "实时aqi是什么")
        let second = try activityFixture(id: "second", ordinal: "4", role: "user", runId: nil, preview: "实时aqi是什么")
        XCTAssertNil(continuation.projectedUser(in: [.message(first), .message(second)]))
    }

    func testContinuationMatchesAttachmentOnlyMessageByCommandOrRun() throws {
        let continuation = RemoteOptimisticContinuation(id: UUID(), sessionId: "session", text: "", attachmentCount: 1,
            commandId: "send-attachment", runId: "attachment-run", baselineUserMessageIds: [],
            baselineResponseMessageIds: [], baselineRunId: "old-run")
        let commandUser = try activityFixture(id: "command-user", ordinal: "4", role: "user", runId: nil,
            commandId: "send-attachment")
        let runUser = try activityFixture(id: "run-user", ordinal: "4", role: "user", runId: "attachment-run")
        let reply = try activityFixture(id: "reply", ordinal: "5", role: "assistant", runId: "attachment-run")
        for user in [commandUser, runUser] {
            XCTAssertEqual(continuation.projectedUser(in: [.message(user)])?.messageId, user.messageId)
            XCTAssertFalse(continuation.canRetire(run: nil, messages: [.message(user)]))
            XCTAssertTrue(continuation.canRetire(run: nil, messages: [.message(user), .message(reply)]))
        }
    }

    func testContinuationRejectsKnownIdentityConflictsDespiteMatchingText() throws {
        let continuation = continuationFixture()
        let otherCommand = try activityFixture(id: "other-command", ordinal: "4", role: "user", runId: "aqi-run",
            commandId: "other", preview: "实时aqi是什么")
        let otherRun = try activityFixture(id: "other-run", ordinal: "4", role: "user", runId: "other",
            preview: "实时aqi是什么")
        let oldUser = try activityFixture(id: "weather-user", ordinal: "1", role: "user", runId: nil,
            preview: "实时aqi是什么")
        for user in [otherCommand, otherRun, oldUser] {
            XCTAssertNil(continuation.projectedUser(in: [.message(user)]))
        }
    }

    func testContinuationUnlinkedReplyCannotCrossAnotherUserTurn() throws {
        let continuation = continuationFixture()
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "aqi-run", commandId: "send-aqi")
        let otherUser = try activityFixture(id: "other", ordinal: "6", role: "user", runId: "other-run", commandId: "other")
        let ownReply = try activityFixture(id: "own-reply", ordinal: "5", role: "assistant", runId: nil)
        let otherReply = try activityFixture(id: "other-reply", ordinal: "7", role: "assistant", runId: nil)
        XCTAssertTrue(continuation.hasResponse(in: [.message(user), .message(ownReply), .message(otherUser)]))
        XCTAssertFalse(continuation.hasResponse(in: [.message(user), .message(otherUser), .message(otherReply)]))
    }

    func testContinuationPlacesBubbleBeforeResponseWhenUserProjectionIsDelayed() throws {
        let continuation = continuationFixture()
        let hiddenTool = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"tool-only","ordinal":"4","displayOrdinal":"4","revision":"1","runId":"aqi-run",
         "commandId":null,"role":"assistant","status":"complete","createdAt":"2026-10-16T13:12:00Z",
         "projectionVersion":4,"blocks":[{"blockId":"b1","type":"tool","text":null,"toolCallId":"t1"}],
         "contentState":"complete","preview":"","originalContentBytes":"0"}
        """.utf8))
        let reply = try activityFixture(id: "aqi-reply", ordinal: "5", role: "assistant", runId: "aqi-run")
        let user = try activityFixture(id: "question", ordinal: "3", role: "user", runId: "aqi-run", commandId: "send-aqi")
        XCTAssertEqual(
            continuation.placementResponseMessageID(in: [.message(hiddenTool), .message(reply)]),
            "aqi-reply"
        )
        XCTAssertNil(continuation.placementResponseMessageID(in: [.message(user), .message(hiddenTool), .message(reply)]))
    }

    func testContinuationDefersAnonymousLateAndCurrentFragmentsUntilUserProjection() throws {
        var turn = continuationFixture()
        turn.baselineDisplayOrdinal = "2"
        let baseline = try activityFixture(id: "weather", ordinal: "2", role: "assistant", runId: nil)
        let late = try activityFixture(id: "backfilled", ordinal: "3", role: "assistant", runId: nil)
        let current = try activityFixture(id: "fragment", ordinal: "5", role: "assistant", runId: nil)
        let linked = try activityFixture(id: "linked", ordinal: "6", role: "assistant", runId: "aqi-run")
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "aqi-run",
                                       commandId: "send-aqi")
        let unowned: [RemoteMessageItem] = [.message(baseline), .message(late), .message(current)]
        for runID: String? in [nil, "aqi-run"] {
            turn.runId = runID
            XCTAssertEqual(turn.messagesForDisplay(unowned).map(\.id), ["weather"])
            XCTAssertNil(turn.placementResponseMessageID(in: unowned))
            XCTAssertFalse(turn.hasResponse(in: unowned))
            let messages = unowned + [.message(linked)]
            let boundary = turn.placementResponseMessageID(in: messages)
            XCTAssertEqual(boundary, "linked")
            XCTAssertEqual(RemoteActivityTimingStore.groups(turn.messagesForDisplay(messages),
                startingResponseAt: boundary).map { $0.map(\.id) }, [["weather"], ["linked"]])
            let projected: [RemoteMessageItem] = [.message(baseline), .message(late), .message(user),
                                                  .message(current), .message(linked)]
            XCTAssertNil(turn.placementResponseMessageID(in: projected))
            XCTAssertEqual(RemoteActivityTimingStore.groups(turn.messagesForDisplay(projected)).map { $0.map(\.id) },
                           [["weather", "backfilled"], ["question"], ["fragment", "linked"]])
        }
        let foreign = try activityFixture(id: "other", ordinal: "5", role: "assistant", runId: "foreign")
        XCTAssertNil(turn.placementResponseMessageID(in: [.message(foreign)]))
    }

    func testContinuationPlacesBubbleAtCommandMatchedReplyDespiteEarlierUnownedRun() throws {
        var turn = continuationFixture()
        turn.runId = nil
        let foreign = try activityFixture(id: "other-reply", ordinal: "3", role: "assistant", runId: "other-run")
        let own = try activityFixture(id: "own-reply", ordinal: "5", role: "assistant",
                                      runId: nil, commandId: turn.commandId)
        let messages: [RemoteMessageItem] = [.message(foreign), .message(own)]
        let boundary = turn.placementResponseMessageID(in: messages)
        XCTAssertEqual(boundary, own.messageId)
        XCTAssertEqual(RemoteActivityTimingStore.groups(turn.messagesForDisplay(messages),
            startingResponseAt: boundary).map { $0.map(\.id) }, [["other-reply"], ["own-reply"]])
    }

    func testContinuationPlacesBubbleBeforeOrphanResponseBeforeReceiptRunId() throws {
        var continuation = continuationFixture()
        continuation.runId = nil
        continuation.baselineDisplayOrdinal = "2"
        let latePrevious = try activityFixture(id: "late-weather", ordinal: "3", role: "assistant", runId: "weather-run")
        let orphanReply = try activityFixture(id: "fast-reply", ordinal: "5", role: "assistant", runId: "fast-run")
        XCTAssertNil(continuation.placementResponseMessageID(in: [.message(latePrevious)]))
        XCTAssertEqual(
            continuation.placementResponseMessageID(in: [.message(latePrevious), .message(orphanReply)]),
            "fast-reply"
        )
    }

    func testContinuationDoesNotPlaceBubbleBeforeAnotherDevicesTurn() throws {
        var queued = continuationFixture()
        queued.runId = nil
        queued.baselineDisplayOrdinal = "2"
        let otherUser = try activityFixture(id: "other-user", ordinal: "3", role: "user",
            runId: "other-run", commandId: "other-cmd", preview: "别的问题")
        let otherReply = try activityFixture(id: "other-reply", ordinal: "4", role: "assistant",
            runId: "other-run")
        XCTAssertNil(queued.placementResponseMessageID(in: [.message(otherUser), .message(otherReply)]))

        let tracked = continuationFixture()
        let ownReply = try activityFixture(id: "own-reply", ordinal: "6", role: "assistant",
            runId: "aqi-run")
        XCTAssertEqual(
            tracked.placementResponseMessageID(in: [.message(otherUser), .message(otherReply), .message(ownReply)]),
            "own-reply"
        )
    }

    func testContinuationDerivesRunIdFromCommandMatchedResponseAndMatchesUnlinkedUser() throws {
        var continuation = continuationFixture()
        continuation.runId = nil
        continuation.baselineDisplayOrdinal = "2"
        let runOnlyUser = try activityFixture(id: "run-user", ordinal: "3", role: "user",
            runId: "aqi-run", commandId: nil, preview: "normalized text")
        let commandReply = try activityFixture(id: "cmd-reply", ordinal: "4", role: "assistant",
            runId: "aqi-run", commandId: "send-aqi")
        XCTAssertEqual(continuation.effectiveRunId(in: [.message(runOnlyUser), .message(commandReply)]), "aqi-run")
        XCTAssertEqual(continuation.projectedUser(in: [.message(runOnlyUser), .message(commandReply)])?.messageId, "run-user")
        XCTAssertTrue(continuation.canRetire(run: nil, messages: [.message(runOnlyUser), .message(commandReply)]))

        // Attachment-only or modified-text unlinked user immediately preceding authoritative response.
        let attachmentOnly = RemoteOptimisticContinuation(
            id: UUID(), sessionId: "session", text: "", attachmentCount: 1,
            commandId: "send-aqi", runId: "aqi-run", baselineUserMessageIds: ["weather-user"],
            baselineResponseMessageIds: ["weather"], baselineRunId: "weather-run",
            baselineDisplayOrdinal: "2"
        )
        let unlinkedUser = try activityFixture(id: "unlinked-user", ordinal: "3", role: "user",
            runId: nil, commandId: nil, preview: "")
        XCTAssertEqual(
            attachmentOnly.projectedUser(in: [.message(unlinkedUser), .message(commandReply)])?.messageId,
            "unlinked-user"
        )
        XCTAssertTrue(attachmentOnly.canRetire(run: nil, messages: [.message(unlinkedUser), .message(commandReply)]))
    }

    func testMessageMergeOrdersUserBeforeAssistantOnIdenticalOrdinalsWithStrictTotalOrder() throws {
        let reply = try activityFixture(id: "a-reply", ordinal: "10", role: "assistant", runId: "r1")
        let user = try activityFixture(id: "z-user", ordinal: "10", role: "user", runId: "r1")
        let merged = RemoteSessionMerge.messages([.message(reply)], incoming: [.message(user)])
        XCTAssertEqual(merged.map(\.id), ["z-user", "a-reply"])

        let earlierAssistant = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"b-prev","ordinal":"9","displayOrdinal":"10","revision":"1","runId":"r0",
         "commandId":null,"role":"assistant","status":"complete","createdAt":"2026-10-16T13:11:00Z",
         "projectionVersion":4,"blocks":[],"contentState":"complete","preview":"","originalContentBytes":"0"}
        """.utf8))
        let invalidOrdinal = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"c-bad","ordinal":"bad","displayOrdinal":"bad","revision":"1","runId":null,
         "commandId":null,"role":"assistant","status":"complete","createdAt":"2026-10-16T13:13:00Z",
         "projectionVersion":4,"blocks":[],"contentState":"complete","preview":"","originalContentBytes":"0"}
        """.utf8))
        let items: [RemoteMessageItem] = [
            .message(reply), .message(user), .message(earlierAssistant), .message(invalidOrdinal)
        ]
        let sorted = RemoteSessionMerge.messages([], incoming: items)
        XCTAssertEqual(sorted.map(\.id), ["b-prev", "z-user", "a-reply", "c-bad"])

        for a in items {
            XCTAssertFalse(RemoteSessionMerge.comesBefore(a, a))
            for b in items {
                if RemoteSessionMerge.comesBefore(a, b) {
                    XCTAssertFalse(RemoteSessionMerge.comesBefore(b, a))
                    for c in items where RemoteSessionMerge.comesBefore(b, c) {
                        XCTAssertTrue(RemoteSessionMerge.comesBefore(a, c))
                    }
                }
            }
        }
    }

    private func continuationFixture() -> RemoteOptimisticContinuation {
        RemoteOptimisticContinuation(id: UUID(), sessionId: "session", text: "实时aqi是什么", attachmentCount: 0,
            commandId: "send-aqi", runId: "aqi-run", baselineUserMessageIds: ["weather-user"],
            baselineResponseMessageIds: ["weather"], baselineRunId: "weather-run")
    }

    func testPendingPlaceholderDoesNotHideItsProjectedRunStatus() throws {
        var continuation = continuationFixture()
        let previous = RemoteSessionRun(runId: "weather-run", status: "cancelled", statusVersion: "1",
            startedAt: nil, finishedAt: nil, error: nil)
        XCTAssertTrue(continuation.awaitsRunProjection(previous, messages: []))
        XCTAssertTrue(continuation.awaitsRunProjection(nil, messages: []))
        for state in ["waiting_approval", "waiting_local", "cancelled", "failed", "interrupted", "future"] {
            let session = try statusSummary(run: ["runId": "aqi-run", "status": state, "statusVersion": "2"])
            let awaiting = continuation.awaitsRunProjection(session.run, messages: [])
            XCTAssertFalse(awaiting)
            XCTAssertNotNil(RemoteActivityPresentation.conversationStatusNotice(session: session,
                messages: [], approvals: [], questions: [], hasPendingInput: awaiting))
            XCTAssertFalse(continuation.canRetire(run: session.run, messages: []),
                "The optimistic bubble still exists until its user message arrives")
        }
        continuation.runId = nil // Run projection can beat its command receipt.
        XCTAssertTrue(continuation.awaitsRunProjection(previous, messages: []))
        XCTAssertFalse(continuation.awaitsRunProjection(try noticeSession("waiting_approval").run, messages: []))
        let user = try activityFixture(id: "question", ordinal: "4", role: "user",
            runId: "aqi-run", commandId: "send-aqi")
        XCTAssertTrue(continuation.awaitsRunProjection(previous, messages: [.message(user)]))
    }

    func testPendingCommandStatusUsesRunIdentityBeforeTerminalState() throws {
        let session = try noticeSession("waiting_approval")
        XCTAssertFalse(RemoteActivityPresentation.inputAwaitsRunProjection(commandId: "send", runId: "r1",
            run: session.run, messages: []))
        XCTAssertTrue(RemoteActivityPresentation.inputAwaitsRunProjection(commandId: "send", runId: "new-run",
            run: session.run, messages: []))
        XCTAssertTrue(RemoteActivityPresentation.inputAwaitsRunProjection(commandId: "send", runId: nil,
            run: session.run, messages: []))
        let user = try activityFixture(id: "question", ordinal: "4", role: "user", runId: "r1", commandId: "send")
        XCTAssertFalse(RemoteActivityPresentation.inputAwaitsRunProjection(commandId: "send", runId: nil,
            run: session.run, messages: [.message(user)]))
        XCTAssertTrue(RemoteActivityPresentation.inputAwaitsRunProjection(commandId: "other", runId: nil,
            run: session.run, messages: [.message(user)]))
    }

    func testCreateReceiptShowsDeliveryUntilFirstMatchingRun() {
        let run = RemoteSessionRun(runId: "new", status: "running", statusVersion: "1",
                                   startedAt: nil, finishedAt: nil, error: nil)
        func label(_ status: RemoteLocalCommandStatus, _ projected: RemoteSessionRun? = nil) -> String? {
            RemoteActivityPresentation.createDeliveryLabel(commandId: "create", status: status,
                runId: "new", run: projected, messages: [])
        }
        XCTAssertEqual(label(.accepted), L10n.source("已提交，等待电脑接收"))
        for status in [RemoteLocalCommandStatus.received, .applied] {
            XCTAssertEqual(label(status), L10n.source("电脑已接收，正在同步进度"))
            XCTAssertNil(label(status, run))
        }
        XCTAssertNil(label(.rejected))
        XCTAssertNil(label(.expired))
    }

    func testCreateAwaitsRunProjectionAcceptsFirstProjectedRunWithoutCommandRunId() throws {
        let running = RemoteSessionRun(
            runId: "r1", status: "running", statusVersion: "1",
            startedAt: nil, finishedAt: nil, error: nil
        )
        XCTAssertTrue(RemoteActivityPresentation.createAwaitsRunProjection(
            commandId: nil, runId: nil, run: running, messages: []
        ))
        XCTAssertTrue(RemoteActivityPresentation.createAwaitsRunProjection(
            commandId: "create-1", runId: nil, run: nil, messages: []
        ))
        XCTAssertFalse(RemoteActivityPresentation.createAwaitsRunProjection(
            commandId: "create-1", runId: nil, run: running, messages: []
        ))
        XCTAssertFalse(RemoteActivityPresentation.createAwaitsRunProjection(
            commandId: "create-1", runId: "r1", run: running, messages: []
        ))
        XCTAssertTrue(RemoteActivityPresentation.createAwaitsRunProjection(
            commandId: "create-1", runId: "r2", run: running, messages: []
        ))
    }

    private func activityFixture(id: String, ordinal: String, role: String, runId: String?, commandId: String? = nil,
                                 revision: String = "1", preview: String = "") throws -> RemoteMessage {
        var value: [String: Any] = ["messageId": id, "ordinal": ordinal, "displayOrdinal": ordinal,
            "revision": revision, "role": role, "status": "streaming", "createdAt": "2026-10-16T13:12:00Z",
            "projectionVersion": 4, "blocks": [], "contentState": "complete", "preview": preview, "originalContentBytes": "0"]
        value["runId"] = runId
        value["commandId"] = commandId
        return try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: value))
    }

    func testReplyAnimationRequiresCurrentLiveRun() throws {
        let message = try activityFixture(id: "m", ordinal: "1", role: "assistant", runId: "r1")
        func run(_ status: String, id: String = "r1") -> RemoteSessionRun {
            RemoteSessionRun(runId: id, status: status, statusVersion: "1",
                             startedAt: "2026-09-17T00:00:00Z", finishedAt: nil, error: nil)
        }
        XCTAssertTrue(RemoteActivityPresentation.canAnimateReply(message, run: run("running")))
        XCTAssertFalse(RemoteActivityPresentation.canAnimateReply(message, run: nil))
        XCTAssertFalse(RemoteActivityPresentation.canAnimateReply(message, run: run("running", id: "r2")))
        for status in ["succeeded", "failed", "cancelled", "interrupted", "timed_out"] {
            XCTAssertFalse(RemoteActivityPresentation.canAnimateReply(message, run: run(status)))
        }
    }

    func testTerminalRunSuppressesStaleStreamingIndicator() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"1","runId":"r1","commandId":null,
         "role":"assistant","status":"streaming","createdAt":"2026-09-17T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"1","blocks":[],"contentState":"complete",
         "contentUnavailableReason":null,"preview":"partial","originalContentBytes":"7"}
        """.utf8))
        let running = RemoteSessionRun(
            runId: "r1", status: "running", statusVersion: "1",
            startedAt: "2026-09-17T00:00:00Z", finishedAt: nil, error: nil
        )
        let cancelled = RemoteSessionRun(
            runId: "r1", status: "cancelled", statusVersion: "2",
            startedAt: "2026-09-17T00:00:00Z",
            finishedAt: "2026-09-17T00:00:05Z", error: nil
        )

        XCTAssertTrue(RemoteActivityPresentation.showsStreamingIndicator(for: message, run: nil))
        XCTAssertTrue(RemoteActivityPresentation.showsStreamingIndicator(for: message, run: running))
        XCTAssertFalse(RemoteActivityPresentation.showsStreamingIndicator(for: message, run: cancelled))
        XCTAssertFalse(RemoteActivityPresentation.isActive(messages: [message], run: cancelled))
    }

    func testConversationArtifactsStayWithinTheirResponseGroup() throws {
        let first = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m1","ordinal":"1","revision":"1","runId":"r1","commandId":null,
         "role":"assistant","status":"complete","createdAt":"2026-09-23T00:00:00Z",
         "projectionVersion":4,"displayOrdinal":"1","blocks":[
           {"blockId":"a1","type":"artifact","artifactId":"artifact-md","name":"report.md","availability":"ready"}
         ],"contentState":"complete","contentUnavailableReason":null,"preview":"","originalContentBytes":"0"}
        """.utf8))
        let second = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m2","ordinal":"2","revision":"1","runId":"r2","commandId":null,
         "role":"assistant","status":"complete","createdAt":"2026-09-23T00:01:00Z",
         "projectionVersion":4,"displayOrdinal":"2","blocks":[
           {"blockId":"a2","type":"artifact","artifactId":"artifact-pdf","name":"report.pdf","availability":"ready"},
           {"blockId":"a3","type":"artifact","artifactId":"artifact-docx","name":"report.docx","availability":"ready"},
           {"blockId":"a2-duplicate","type":"artifact","artifactId":"artifact-pdf","name":"report.pdf","availability":"ready"}
         ],"contentState":"complete","contentUnavailableReason":null,"preview":"","originalContentBytes":"0"}
        """.utf8))

        XCTAssertEqual(
            RemoteConversationArtifacts.blocks(in: [.message(first)]).compactMap(\.name),
            ["report.md"]
        )
        XCTAssertEqual(
            RemoteConversationArtifacts.blocks(in: [.message(second)]).compactMap(\.name),
            ["report.pdf", "report.docx"]
        )
    }

    func testHeaderDetailLabelResolvesActiveToolAndWaitingReason() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"blockId":"b1","type":"tool_input","text":"{\\"path\\":\\"README.md\\"}","toolName":"read","toolCallId":"t1"},
          {"blockId":"b2","type":"tool_output","text":"ok","toolName":"read","toolCallId":"t1"},
          {"blockId":"b3","type":"tool_input","text":"{\\"query\\":\\"swiftui\\"}","toolName":"web_search","toolCallId":"t2"}
        ]
        """.utf8))
        let tools = [
            RemoteToolState(toolCallId: "t1", runId: "r1", revision: "1", name: "read", status: "succeeded",
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil),
            RemoteToolState(toolCallId: "t2", runId: "r1", revision: "1", name: "web_search", status: "running",
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
        ]

        XCTAssertEqual(
            RemoteActivityPresentation.activeToolHeaderLabel(blocks: blocks, tools: tools),
            L10n.text("remote.activity.status.searchingWeb")
        )

        let fallbackToolOnly = [
            RemoteToolState(toolCallId: "t3", runId: "r1", revision: "1", name: "exec", status: "running",
                            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)
        ]
        XCTAssertEqual(
            RemoteActivityPresentation.activeToolHeaderLabel(blocks: [], tools: fallbackToolOnly),
            L10n.source("正在运行命令")
        )

        XCTAssertEqual(
            RemoteActivityPresentation.waitingHeaderLabel(runStatus: "waiting_user", tools: []),
            L10n.source("待回答")
        )
        XCTAssertEqual(
            RemoteActivityPresentation.waitingHeaderLabel(runStatus: "waiting_approval", tools: []),
            L10n.source("等待确认")
        )
        XCTAssertNil(
            RemoteActivityPresentation.waitingHeaderLabel(runStatus: "running", tools: [])
        )
    }

    func testCloudHeaderActivitySemantics() throws {
        func makeSnapshot(runStatus: String, toolsJSON: String = "[]", messagesJSON: String = "[]") throws -> CloudTaskSnapshot {
            func page(_ items: String) -> String {
                #"{"snapshotId":"snap-1","snapshotSeq":"1","items":\#(items)}"#
            }
            let json = """
            {
              "task": {"id":"task-1","title":"Test","version":"1","canContinue":true},
              "run": {"id":"run-1","status":"\(runStatus)","version":"1"},
              "messages": \(page(messagesJSON)),
              "tools": \(page(toolsJSON)),
              "questions": \(page("[]")),
              "artifacts": \(page("[]")),
              "snapshotId": "snap-1",
              "snapshotSeq": "1"
            }
            """
            return try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        }

        let runningTool = try makeSnapshot(
            runStatus: "running",
            toolsJSON: #"[{"toolCallId":"tc1","runId":"run-1","name":"read","status":"running","summary":"notes.md"}]"#
        ).headerActivity()
        XCTAssertEqual(runningTool.kind, .executing)
        XCTAssertEqual(runningTool.detailLabel, L10n.source("正在读取文件"))

        let runningReply = try makeSnapshot(
            runStatus: "running",
            messagesJSON: #"[{"messageId":"m1","runId":"run-1","role":"assistant","text":"Here is the draft"}]"#
        ).headerActivity()
        XCTAssertEqual(runningReply.kind, .responding)

        let runningThinking = try makeSnapshot(runStatus: "running").headerActivity()
        XCTAssertEqual(runningThinking.kind, .thinking)

        let waitingUser = try makeSnapshot(runStatus: "waiting_user").headerActivity()
        XCTAssertEqual(waitingUser.kind, .waiting)
        XCTAssertEqual(waitingUser.detailLabel, L10n.source("待回答"))

        let reconciling = try makeSnapshot(runStatus: "reconciling").headerActivity()
        XCTAssertEqual(reconciling.kind, .executing)
        XCTAssertEqual(reconciling.detailLabel, L10n.text("cloud.run.reconciling"))

        let failed = try makeSnapshot(runStatus: "failed").headerActivity()
        XCTAssertEqual(failed.kind, .failed)

        let succeeded = try makeSnapshot(runStatus: "succeeded").headerActivity()
        XCTAssertEqual(succeeded.kind, .succeeded)
    }

    func testMalformedSummaryKeepsOpaqueContinuationAndOtherRows() throws {
        let valid = try JSONSerialization.jsonObject(with: JSONEncoder().encode(Self.snapshot().session))
        let first = try JSONDecoder().decode(RemoteSessionListResponse.self, from: JSONSerialization.data(withJSONObject: [
            "items": [["deviceId": "d1"]], "nextCursor": "next.page", "serverTime": "1"
        ]))
        let second = try JSONDecoder().decode(RemoteSessionListResponse.self, from: JSONSerialization.data(withJSONObject: [
            "items": [valid, NSNull(), "bad"], "nextCursor": "next.page", "serverTime": "2"
        ]))
        var requests: [String?] = []
        RemoteSessionListResponse.readWindow(keeping: [], after: nil) { cursor, reply in
            requests.append(cursor)
            reply(Result<RemoteSessionListResponse, Error>.success(cursor == nil ? first : second))
        } completion: { result in
            guard case .success(let page) = result else { return XCTFail() }
            XCTAssertEqual(page.items.map(\.id), ["s1"])
            XCTAssertNil(page.nextCursor)
        }
        XCTAssertEqual(requests, [nil, "next.page"])
    }

    func testImagePagesRetainVersionsExcludeToolsAndRespectDownloadGates() throws {
        func row(_ role: String, _ block: [String: String]) throws -> RemoteMessageItem {
            let raw: [String: Any] = ["messageId": role, "ordinal": "1", "revision": "2", "runId": "run",
                "role": role, "status": "complete", "createdAt": "2026-09-11T00:00:00Z", "contentState": "complete",
                "preview": "", "blocks": [block]]
            return .message(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: raw)))
        }
        let attachment = try row("user", ["type":"attachment", "assetId":"a", "version":"1",
            "availability":"ready", "mimeType":"image/gif"])
        var file = ["type":"artifact", "artifactId":"p", "referenceMode":"pinned", "artifactVersion":"1",
            "availability":"ready", "mimeType":"image/png"]
        let first = try row("assistant", file)
        file["artifactVersion"] = "2"
        let second = try row("assistant", file)
        let tool = try row("tool", file)
        file["availability"] = "deleted"
        let rows = [attachment, first, first, second, tool, try row("assistant", file)]
        XCTAssertEqual(RemoteConversationImage.pages(rows, allowsAttachments: true, allowsArtifacts: true).map(\.id),
                       [["attachment","a","1"],["artifact","p","1"],["artifact","p","2"]])
        XCTAssertEqual(RemoteConversationImage.pages(rows, allowsAttachments: false, allowsArtifacts: true).count, 2)
        XCTAssertTrue(RemoteHistoryPagination.prefetch(rows, repairing: false))
        XCTAssertFalse(RemoteHistoryPagination.prefetch(rows + [attachment, attachment], repairing: false))
        XCTAssertTrue(RemoteHistoryPagination.prefetch(rows + [attachment, attachment], repairing: true))
        XCTAssertTrue(RemoteConversationImage.pages(rows, allowsAttachments: false, allowsArtifacts: false).isEmpty)
        let text = try row("assistant", ["type":"text", "text":String(repeating: "a", count: 2500)])
        XCTAssertFalse(RemoteResponseFolding.canFold([text], newerReplies: 1))
        XCTAssertTrue(RemoteResponseFolding.canFold([text], newerReplies: 2))
        XCTAssertFalse(RemoteResponseFolding.canFold([text, first], newerReplies: 3))
    }

    func testMobileZipRequiresCurrentPolicyAndHtmlRemainsOutputOnly() {
        let archive = RemoteFilePolicyType(category: "archive", extensions: ["zip", "html"], maxFileBytes: "4096",
            inputAllowed: true, artifactAutoSync: false)
        XCTAssertTrue(archive.permitsMobileDraft(extension: "ZIP", mime: "application/zip"))
        XCTAssertFalse(archive.permitsMobileDraft(extension: "zip", mime: "text/html"))
        XCTAssertFalse(archive.permitsMobileDraft(extension: "html", mime: "text/html"))
    }

    func testDeadlineBoundAndDeliveryRetries() throws {
        var clock = RemoteServerClock()
        let now = Date(timeIntervalSince1970: 500)
        clock.update(serverTime: RemoteCommandDate.string(now.addingTimeInterval(20)), receivedAt: now)
        let expiry = now.addingTimeInterval(24)
        XCTAssertEqual(RemoteCommandDate.date(clock.expiration(for: .approvalResponse, now: now, noLaterThan: expiry)), expiry)
        XCTAssertEqual(RemoteCommandDate.date(clock.expiration(for: .approvalResponse, now: now)), now.addingTimeInterval(50))
        var retries = RemoteTerminalDelivery()
        for delay in [2, 6, 15, 40] {
            XCTAssertEqual(retries.nextDelay, TimeInterval(delay))
            retries.didRequest()
        }
        XCTAssertNil(retries.nextDelay)
        XCTAssertEqual(retries.nextManifestDelay, 60)
        retries.didRequest()
        XCTAssertNil(retries.nextManifestDelay)
    }

    func testCatalogConflictDoesNotClassifyAnUncertainWriteAsRejected() {
        XCTAssertEqual(RemoteCatalogConflict.resolve(code: 47028, reason: nil), .agent)
        XCTAssertEqual(RemoteCatalogConflict.resolve(code: 47029, reason: nil), .agent)
        XCTAssertEqual(RemoteCatalogConflict.resolve(code: nil, reason: "MODEL_VERSION_CONFLICT"), .model)
        XCTAssertEqual(RemoteCatalogConflict.resolve(RemoteAPIError.server(status: 409, code: 47042, message: "", details: nil)), .model)
        XCTAssertNil(RemoteCatalogConflict.resolve(RemoteAPIError.server(status: 503, code: 47042, message: "", details: nil)))
        XCTAssertNil(RemoteCatalogConflict.resolve(RemoteAPIError.transport(URLError(.timedOut))))
    }

    func testKeychainIdentityRequiresCurrentInstallAfterLegacyMigration() {
        var device = RemoteLocalDeviceIdentity(installationId: "install", deviceKey: "key", registration: nil)
        XCTAssertTrue(device.matchesInstallation(nil))
        device.installMarker = "current"
        XCTAssertTrue(device.matchesInstallation("current"))
        XCTAssertFalse(device.matchesInstallation("previous"))
        XCTAssertFalse(device.matchesInstallation(nil))
    }

    static func snapshot() throws -> RemoteSessionSnapshot {
        try JSONDecoder().decode(RemoteSessionSnapshot.self, from: Data("""
        {"session":{"sessionId":"s1","deviceId":"d1","deviceName":"Mac","deviceHostName":"mac.local","deviceInstanceLabel":null,"devicePlatform":"macos","deviceAppVersion":"1","deviceMetadataVersion":"1","title":"Test","origin":"desktop","workspaceId":null,"preview":"","createdAt":"2026-09-11T00:00:00Z","updatedAt":"2026-09-11T00:00:00Z","localStatus":"idle","controlVersion":"1","latestSeq":"10","syncStatus":"synced","syncedAt":"2026-09-11T00:00:00Z","run":null},"snapshotSeq":"10","messages":{"items":[],"beforeCursor":null},"tools":[],"toolsNextCursor":null,"pendingApprovals":[],"approvalsNextCursor":null,"serverTime":"2026-09-11T00:00:00Z"}
        """.utf8))
    }

    static func event(seq: String, eventType: String, payload: String) throws -> RemoteSessionEvent {
        try JSONDecoder().decode(RemoteSessionEvent.self, from: Data("""
        {"protocolVersion":1,"type":"session.event","eventId":"e\(seq)","sessionId":"s1","deviceId":"d1","seq":"\(seq)","occurredAt":"2026-09-11T00:00:00Z","eventType":"\(eventType)","payload":\(payload)}
        """.utf8))
    }

    static func approval(
        resolution: String?, status: String = "pending", version: String = "1"
    ) throws -> RemoteApproval {
        let resolutionField = resolution.map { ",\"resolution\":\($0)" } ?? ""
        let resolvedAt = status == "pending" ? "null" : "\"2026-09-17T06:00:01.000Z\""
        return try JSONDecoder().decode(RemoteApproval.self, from: Data("""
        {"approvalId":"approval-1","runId":"run-1","approvalVersion":"\(version)",
         "title":"允许删除临时报告？","summary":"将永久删除工作区中的 draft-report.md，此操作无法撤销。",
         "operationDigest":"sha256:test","remoteAllowed":true,"requiresLocalAction":false,
         "expiresAt":"2026-09-17T06:05:00.000Z","status":"\(status)","resolvedAt":\(resolvedAt),
         "summaryTruncated":false\(resolutionField)}
        """.utf8))
    }

    func testActivityIndicatorPhasesAndPriorityMatchDesktop() {
        let phases = RemoteActivityPresentation.thinkingPhaseLabels(
            raw: "正在思考|正在分析|正在梳理要点|正在规划下一步|正在推进",
            fallback: "正在思考"
        )
        XCTAssertEqual(phases, ["正在思考", "正在分析", "正在梳理要点", "正在规划下一步", "正在推进"])
        XCTAssertEqual(
            RemoteActivityPresentation.thinkingPhaseLabels(raw: "   |  ", fallback: "正在思考"),
            ["正在思考"]
        )
        XCTAssertEqual(
            RemoteActivityPresentation.thinkingPhaseLabels(raw: "remote.activity.thinkingPhases", fallback: "正在思考"),
            ["正在思考"]
        )

        // Silent model rotates thinking phases every 2.2s and wraps around.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                phaseElapsed: 0,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在思考"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                phaseElapsed: 2.3,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在分析"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                phaseElapsed: 11.1,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在思考"
        )

        // Reduced motion / disabled rotation keeps the initial thinking label steady.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                phaseElapsed: 6.8,
                allowsPhaseRotation: false,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在思考"
        )

        // Start-request grace period (< 2s) avoids flashing engine/session start wait.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                awaitingRunStart: true,
                awaitingRunStartLabel: "正在创建会话…",
                elapsedSinceStart: 1.5,
                phaseElapsed: 1.5,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在思考"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: false,
                awaitingRunStart: true,
                awaitingRunStartLabel: "正在创建会话…",
                elapsedSinceStart: 2.5,
                phaseElapsed: 2.5,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在创建会话…"
        )

        // Running step always names itself and is never replaced by long-wait reassurance.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                liveStatusLabel: "正在运行命令",
                hasContent: true,
                silenceDuration: 45,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在运行命令"
        )

        // Silent gap after content reads as working, then switches to long-wait reassurance at 30s.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: true,
                silenceDuration: 5,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "正在处理"
        )
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                hasContent: true,
                silenceDuration: 30,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "模型仍在响应，请耐心等待…"
        )

        // Explicit status override always wins over engine wait, live steps, and long-wait hints.
        XCTAssertEqual(
            RemoteActivityPresentation.resolvedIndicatorLabel(
                statusOverride: "上传附件 40%",
                liveStatusLabel: "正在运行命令",
                hasContent: false,
                awaitingRunStart: true,
                awaitingRunStartLabel: "正在创建会话…",
                elapsedSinceStart: 10,
                silenceDuration: 60,
                thinkingPhases: phases,
                workingLabel: "正在处理",
                longWaitLabel: "模型仍在响应，请耐心等待…"
            ),
            "上传附件 40%"
        )
    }

    func testRemoteSessionCacheFreshnessPolicy() throws {
        func makeSummary(latestSeq: String) throws -> RemoteSessionSummary {
            let json = """
            {"sessionId":"s1","deviceId":"d1","deviceName":"Mac","devicePlatform":"macos",
             "deviceAppVersion":"1.0","deviceMetadataVersion":"1","title":"Test","origin":"desktop",
             "preview":"hello","createdAt":"2026-10-30T00:00:00Z","updatedAt":"2026-10-30T00:00:00Z",
             "localStatus":"completed","controlVersion":"1","latestSeq":"\(latestSeq)","syncStatus":"synced"}
            """
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: Data(json.utf8))
        }
        let messageJSON = """
        {"messageId":"m1","ordinal":"1","revision":"1","role":"user","status":"complete",
         "createdAt":"2026-10-30T00:00:00Z","projectionVersion":5,"blocks":[{"type":"text","text":"Hi"}],
         "contentState":"complete","preview":"Hi"}
        """
        let message = RemoteMessageItem.message(try JSONDecoder().decode(RemoteMessage.self, from: Data(messageJSON.utf8)))

        let summarySeq10 = try makeSummary(latestSeq: "10")
        let emptyCache = RemoteSessionCache(
            session: summarySeq10, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        XCTAssertFalse(RemoteSessionCacheFreshness.canDisplayImmediately(cache: emptyCache, session: summarySeq10, isNetworkAvailable: true))
        XCTAssertTrue(RemoteSessionCacheFreshness.canDisplayImmediately(cache: emptyCache, session: summarySeq10, isNetworkAvailable: false))

        let freshCache = RemoteSessionCache(
            session: summarySeq10, messages: [message], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        XCTAssertTrue(RemoteSessionCacheFreshness.canDisplayImmediately(cache: freshCache, session: summarySeq10, isNetworkAvailable: true))

        let staleCache = RemoteSessionCache(
            session: summarySeq10, messages: [message], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "8", cacheGeneration: 1
        )
        XCTAssertFalse(RemoteSessionCacheFreshness.canDisplayImmediately(cache: staleCache, session: summarySeq10, isNetworkAvailable: true))
        XCTAssertTrue(RemoteSessionCacheFreshness.canDisplayImmediately(cache: staleCache, session: summarySeq10, isNetworkAvailable: false))
        XCTAssertTrue(RemoteSessionCacheFreshness.canDisplayImmediately(cache: staleCache, session: summarySeq10, isNetworkAvailable: true, isDesktopOffline: true))
        XCTAssertFalse(RemoteSessionCacheFreshness.canDisplayImmediately(cache: emptyCache, session: summarySeq10, isNetworkAvailable: true, isDesktopOffline: true))
    }

    func testModelChangeCannotRestartACompletedRunOrBlockTheNextRun() throws {
        let complete = try statusSummary(run: ["runId": "r1", "status": "succeeded", "statusVersion": "3"])
        let stale = try statusSummary(run: ["runId": "r1", "status": "starting", "statusVersion": "1"],
                                      controlVersion: "2")
        let merged = complete.merged(with: stale)
        XCTAssertEqual(merged.controlVersion, "2")
        XCTAssertEqual(merged.run, complete.run)
        XCTAssertFalse(RemoteActivityPresentation.awaitsUpdate(hasPendingInput: false,
            runStatus: merged.run?.status, hasStreaming: true))
        let original = RemoteSessionCache(session: complete, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "10", cacheGeneration: 1)
        let update = try Self.event(seq: "11", eventType: "run.updated",
            payload: #"{"controlVersion":"2","run":{"runId":"r1","status":"queued","statusVersion":"4"}}"#)
        guard case .applied(let after) = RemoteSessionEventReducer.reduce(update, into: original) else {
            return XCTFail("A valid event should advance the waterline")
        }
        XCTAssertEqual(after.lastAppliedSeq, "11")
        XCTAssertEqual(after.session.controlVersion, "2")
        XCTAssertEqual(after.session.run, complete.run)
        XCTAssertTrue(RemoteTerminalDelivery.needsReply(after))
        let next = try statusSummary(run: ["runId": "r2", "status": "starting", "statusVersion": "1"],
                                     controlVersion: "3")
        XCTAssertEqual(after.session.merged(with: next).run, next.run)
    }

    func testDesktopUnavailableReasonResolution() {
        func makeDevice(
            status: String = "online",
            remoteEnabled: Bool = true,
            blockReason: String? = nil
        ) -> RemoteDesktopDevice {
            RemoteDesktopDevice(
                deviceId: "d1", name: "MacBook", hostName: "mac.local",
                instanceLabel: "default", platform: "macos", appVersion: "1.0",
                metadataVersion: "1", protocolVersion: 5,
                connectionStatus: status, connectionBlockReason: blockReason,
                lastSeenAt: "2026-12-01T08:00:00Z", remoteEnabled: remoteEnabled,
                syncStatus: "ready", capabilities: [], grant: nil
            )
        }

        XCTAssertNil(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "online"), connectionStatus: "online"))
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "offline"), connectionStatus: "offline"), .offline)
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "online", remoteEnabled: false), connectionStatus: "online"), .remoteDisabled)
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "offline", blockReason: "REMOTE_DISABLED"), connectionStatus: "offline"), .remoteDisabled)
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "offline", blockReason: "DEVICE_RETIRED"), connectionStatus: "offline"), .retired)
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: nil, connectionStatus: "offline"), .offline)
        XCTAssertEqual(RemoteSessionDesktopUnavailableReason.resolve(device: nil, connectionStatus: nil, errorCode: 47001), .offline)
        for status in ["online", "unknown"] {
            XCTAssertNil(RemoteSessionDesktopUnavailableReason.resolve(
                device: makeDevice(status: status), connectionStatus: "offline", errorCode: 47001))
            XCTAssertNil(RemoteSessionDesktopUnavailableReason.resolve(
                device: nil, connectionStatus: status, errorCode: 47001))
        }
        XCTAssertNil(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "offline"), connectionStatus: "offline", errorCode: 47009))
        XCTAssertNil(RemoteSessionDesktopUnavailableReason.resolve(device: makeDevice(status: "offline"), connectionStatus: "offline", errorCode: 47011))
    }

    func testCloudTaskSummaryAllowsComposingPreview() {
        let terminalFollowup = CloudTaskSummary(
            id: "t1", title: "Done", version: "1", canContinue: true,
            agentProfile: nil, recoveryState: "ready",
            run: .init(status: "succeeded", phase: nil), updatedAt: nil, preview: nil
        )
        XCTAssertTrue(terminalFollowup.allowsComposingPreview)

        let runningNoContinue = CloudTaskSummary(
            id: "t2", title: "Running", version: "1", canContinue: false,
            agentProfile: nil, recoveryState: "unavailable",
            run: .init(status: "running", phase: nil), updatedAt: nil, preview: nil
        )
        XCTAssertTrue(runningNoContinue.allowsComposingPreview)

        let historyOnly = CloudTaskSummary(
            id: "t3", title: "Archived", version: "1", canContinue: false,
            agentProfile: nil, recoveryState: "unavailable",
            run: .init(status: "succeeded", phase: nil), updatedAt: nil, preview: nil
        )
        XCTAssertFalse(historyOnly.allowsComposingPreview)
    }

    func testCompletedProcessTitleMatchesDesktopDurationFormatting() throws {
        for invalid: TimeInterval? in [nil, -5, 0, 0.99, .nan, .infinity] {
            XCTAssertEqual(
                RemoteActivityPresentation.completedProcessTitle(duration: invalid),
                L10n.source("执行过程")
            )
        }
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 1.0), .seconds(1))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 5.9), .seconds(5))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 59.9), .seconds(59))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 60), .minutes(1, 0))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 1305.8), .minutes(21, 45))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 3600), .hours(1, 0))
        XCTAssertEqual(RemoteActivityPresentation.turnDurationFormat(for: 3725), .hours(1, 2))
        XCTAssertEqual(
            RemoteActivityPresentation.completedProcessTitle(duration: 5.9),
            L10n.text("remote.process.duration.title", RemoteActivityPresentation.formatTurnDuration(5.9))
        )

        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        func renderTitle(_ duration: TimeInterval, lproj: String) throws -> String {
            let stringsURL = repoRoot.appendingPathComponent("LobsterAI/\(lproj).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: stringsURL) as? [String: String])
            let durationText: String
            switch RemoteActivityPresentation.turnDurationFormat(for: duration) {
            case .hours(let hours, let minutes):
                durationText = String(format: try XCTUnwrap(table["remote.process.duration.hours"]), hours, minutes)
            case .minutes(let minutes, let seconds):
                durationText = String(format: try XCTUnwrap(table["remote.process.duration.minutes"]), minutes, seconds)
            case .seconds(let seconds):
                durationText = String(format: try XCTUnwrap(table["remote.process.duration.seconds"]), seconds)
            }
            return String(format: try XCTUnwrap(table["remote.process.duration.title"]), durationText)
        }

        XCTAssertEqual(try renderTitle(5.9, lproj: "zh-Hans"), "耗时 5秒")
        XCTAssertEqual(try renderTitle(1305.8, lproj: "zh-Hans"), "耗时 21分钟 45秒")
        XCTAssertEqual(try renderTitle(3725, lproj: "zh-Hans"), "耗时 1小时 2分钟")
        XCTAssertEqual(try renderTitle(5.9, lproj: "en"), "Worked for 5s")
        XCTAssertEqual(try renderTitle(1305.8, lproj: "en"), "Worked for 21m 45s")
        XCTAssertEqual(try renderTitle(3725, lproj: "en"), "Worked for 1h 2m")
    }

    func testRemoteTurnUsageFooterFormattingMatchesDesktop() {
        let previousLanguage = L10n.language
        defer { L10n.configure(language: previousLanguage) }
        L10n.configure(language: .simplifiedChinese)

        let settled = RemoteTurnUsage(
            schemaVersion: 1, source: "desktop_ledger_snapshot", status: "settled",
            billingScope: "personal", displayCreditsUsed: "1.25",
            requestCount: 1, failedRequestCount: 0, mediaPending: false,
            updatedAt: "2026-10-30T00:00:00Z"
        )
        XCTAssertEqual(settled.formattedFooterValue, "1.25")
        XCTAssertEqual(settled.statusLabel, "已统计")

        let partial = RemoteTurnUsage(
            schemaVersion: 1, source: "desktop_ledger_snapshot", status: "partial",
            billingScope: "personal", displayCreditsUsed: "1.25",
            requestCount: 2, failedRequestCount: 0, mediaPending: false,
            updatedAt: "2026-10-30T00:00:00Z"
        )
        XCTAssertEqual(partial.formattedFooterValue, "≥1.25")
        XCTAssertEqual(partial.statusLabel, "部分统计")

        let pending = RemoteTurnUsage(
            schemaVersion: 1, source: "desktop_ledger_snapshot", status: "pending",
            billingScope: "personal", displayCreditsUsed: nil,
            requestCount: 1, failedRequestCount: 0, mediaPending: true,
            updatedAt: "2026-10-30T00:00:00Z"
        )
        XCTAssertEqual(pending.formattedFooterValue, "统计中")

        let failed = RemoteTurnUsage(
            schemaVersion: 1, source: "desktop_ledger_snapshot", status: "failed",
            billingScope: "personal", displayCreditsUsed: nil,
            requestCount: 1, failedRequestCount: 1, mediaPending: false,
            updatedAt: "2026-10-30T00:00:00Z"
        )
        XCTAssertEqual(failed.formattedFooterValue, "统计未完成")
    }

    func testCloudTaskSnapshotTurnIntervalMatchesDesktopBehavior() throws {
        let multiTurnJSON = """
        {
          "snapshotId": "snap1",
          "snapshotSeq": "10",
          "task": { "id": "t1", "title": "Multi", "version": "1", "canContinue": true },
          "run": { "id": "r2", "status": "succeeded", "version": "2", "createdAt": "2026-10-30T00:01:40Z" },
          "messages": {
            "snapshotId": "snap1", "snapshotSeq": "10",
            "items": [
              { "messageId": "u1", "runId": "r1", "firstSeq": "1", "role": "user", "text": "在吗", "createdAt": "2026-10-30T00:00:00Z" },
              { "messageId": "a1", "runId": "r1", "firstSeq": "3", "role": "assistant",
                "blocks": [
                  { "id": "th1", "type": "thinking", "text": "准备回复" },
                  { "id": "tx1", "type": "text", "text": "在。" }
                ],
                "createdAt": "2026-10-30T00:00:05Z"
              },
              { "messageId": "u2", "runId": "r2", "firstSeq": "4", "role": "user", "text": "总结一下", "createdAt": "2026-10-30T00:01:40Z" },
              { "messageId": "a2", "runId": "r2", "firstSeq": "5", "role": "assistant",
                "blocks": [
                  { "id": "th2", "type": "thinking", "text": "整理要点" },
                  { "id": "tx2", "type": "text", "text": "好的。" }
                ],
                "createdAt": "2026-10-30T00:02:45Z"
              }
            ]
          },
          "tools": {
            "snapshotId": "snap1", "snapshotSeq": "10",
            "items": [
              { "toolCallId": "tool1", "runId": "r1", "firstSeq": "2", "name": "read", "status": "succeeded",
                "createdAt": "2026-10-30T00:00:02Z", "finishedAt": "2026-10-30T00:00:04Z" }
            ]
          },
          "questions": { "snapshotId": "snap1", "snapshotSeq": "10", "items": [] },
          "artifacts": { "snapshotId": "snap1", "snapshotSeq": "10", "items": [] }
        }
        """
        let multi = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(multiTurnJSON.utf8))
        let multiEntries = multi.conversationEntries
        XCTAssertEqual(multiEntries.count, 4)
        XCTAssertEqual(multi.turnInterval(forResponseAt: 1, in: multiEntries)?.duration, 5)
        XCTAssertEqual(multi.turnInterval(forResponseAt: 3, in: multiEntries)?.duration, 65)

        let paginatedJSON = """
        {
          "snapshotId": "snap2",
          "snapshotSeq": "20",
          "task": { "id": "t2", "title": "Paged", "version": "1", "canContinue": true },
          "run": { "id": "r9", "status": "succeeded", "version": "1",
                   "createdAt": "2026-10-30T00:10:00Z", "finishedAt": "2026-10-30T00:10:32Z" },
          "messages": {
            "snapshotId": "snap2", "snapshotSeq": "20",
            "items": [
              { "messageId": "a9", "runId": "r9", "firstSeq": "2", "role": "assistant",
                "blocks": [
                  { "id": "th9", "type": "thinking", "text": "分析" },
                  { "id": "tx9", "type": "text", "text": "完成" }
                ],
                "createdAt": "2026-10-30T00:10:30Z"
              }
            ]
          },
          "tools": { "snapshotId": "snap2", "snapshotSeq": "20", "items": [] },
          "questions": { "snapshotId": "snap2", "snapshotSeq": "20", "items": [] },
          "artifacts": { "snapshotId": "snap2", "snapshotSeq": "20", "items": [] }
        }
        """
        let paged = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(paginatedJSON.utf8))
        let pagedEntries = paged.conversationEntries
        XCTAssertEqual(paged.turnInterval(forResponseAt: 0, in: pagedEntries)?.duration, 32)

        let questionSplitJSON = """
        {
          "snapshotId": "snap3",
          "snapshotSeq": "30",
          "task": { "id": "t3", "title": "Question", "version": "1", "canContinue": true },
          "run": { "id": "r3", "status": "succeeded", "version": "1", "createdAt": "2026-10-30T00:20:00Z" },
          "messages": {
            "snapshotId": "snap3", "snapshotSeq": "30",
            "items": [
              { "messageId": "u3", "runId": "r3", "firstSeq": "1", "role": "user", "text": "帮我处理", "createdAt": "2026-10-30T00:20:00Z" },
              { "messageId": "a3", "runId": "r3", "firstSeq": "4", "role": "assistant",
                "blocks": [
                  { "id": "th3", "type": "thinking", "text": "继续处理" },
                  { "id": "tx3", "type": "text", "text": "已处理。" }
                ],
                "createdAt": "2026-10-30T00:20:12Z"
              }
            ]
          },
          "tools": {
            "snapshotId": "snap3", "snapshotSeq": "30",
            "items": [
              { "toolCallId": "tool3", "runId": "r3", "firstSeq": "2", "name": "read", "status": "succeeded",
                "createdAt": "2026-10-30T00:20:02Z" }
            ]
          },
          "questions": {
            "snapshotId": "snap3", "snapshotSeq": "30",
            "items": [
              { "questionId": "q3", "runId": "r3", "firstSeq": "3", "prompt": "确认吗？", "status": "answered",
                "createdAt": "2026-10-30T00:20:03Z" }
            ]
          },
          "artifacts": { "snapshotId": "snap3", "snapshotSeq": "30", "items": [] }
        }
        """
        let split = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(questionSplitJSON.utf8))
        let splitEntries = split.conversationEntries
        XCTAssertEqual(splitEntries.count, 4)
        XCTAssertEqual(split.turnInterval(forResponseAt: 3, in: splitEntries)?.duration, 12)
    }

    @MainActor
    func testQuickLookUsesArtifactTitle() {
        let url = URL(fileURLWithPath: "/tmp/content.pptx")
        let title = "AI发展：三次跃迁与下一个十年.pptx"
        let source = RemoteQuickLookPreview(url: url, title: title).makeCoordinator()
        let item = source.previewController(QLPreviewController(), previewItemAt: 0)
        XCTAssertEqual(item.previewItemURL, url)
        XCTAssertEqual(item.previewItemTitle ?? nil, title)
    }

    func testOfficePreviewRequiresMatchingLocalFile() {
        for format in OfficePreview.Format.allCases {
            let ext = format.rawValue
            let url = URL(fileURLWithPath: "/tmp/content.\(ext.uppercased())")
            XCTAssertEqual(OfficePreview.Format(url: url, fileExtension: ext), format)
            XCTAssertNil(OfficePreview.Format(url: URL(string: "https://example.org/content.\(ext)")!, fileExtension: ext))
            XCTAssertNil(OfficePreview.Format(url: URL(fileURLWithPath: "/tmp/copy.pdf"), fileExtension: ext))
            for other in OfficePreview.Format.allCases where other != format {
                XCTAssertNil(OfficePreview.Format(url: url, fileExtension: other.rawValue))
            }
        }
        for ext in ["ppt", "doc", "xls", "csv", "pdf", "key"] {
            XCTAssertNil(OfficePreview.Format(url: URL(fileURLWithPath: "/tmp/content.\(ext)"), fileExtension: ext))
        }
    }

    @MainActor
    func testOfficePreviewOnlyServesBundledReaderAndSelectedFile() throws {
        let root = OfficePreview.Coordinator.entry.deletingLastPathComponent()
        for format in OfficePreview.Format.allCases {
            let file = URL(fileURLWithPath: "/tmp/content.\(format.rawValue)")
            let reader = OfficePreview.Coordinator(url: file, format: format) { XCTFail("Unexpected failure") }
            let source = format == .pptx ? "deck.pptx" : "source"
            XCTAssertEqual(reader.resource(for: root.appendingPathComponent(source))?.file, file)
            let scripts = format == .pptx ? ["viewer.js", "pptx-renderer.min.js"] : ["viewer.js", "jszip.min.js", "renderer.js"]
            for name in ["index.html"] + scripts {
                let resource = try XCTUnwrap(reader.resource(for: root.appendingPathComponent(name)))
                XCTAssertTrue(FileManager.default.fileExists(atPath: resource.file.path))
                if name == "renderer.js" { XCTAssertEqual(resource.file.lastPathComponent, "\(format.rawValue).min.js") }
            }
            XCTAssertNil(reader.resource(for: root.appendingPathComponent("another.pptx")))
            XCTAssertNil(reader.resource(for: root.appendingPathComponent("NOTICE.txt")))
            XCTAssertNil(reader.resource(for: file))
            XCTAssertNil(reader.resource(for: URL(string: "https://preview/\(source)")!))
        }
    }

    func testSpreadsheetPreviewOnlyUsesMatchingLocalRepresentations() {
        typealias Format = SpreadsheetPreview.Format
        let file = URL(fileURLWithPath: "/tmp/content.XLSX")
        XCTAssertEqual(Format(url: file, fileExtension: "xlsx"), .xlsx)
        XCTAssertEqual(Format(url: URL(fileURLWithPath: "/tmp/data.csv"), fileExtension: "CSV"), .csv)
        XCTAssertNil(Format(url: file, fileExtension: "csv"))
        XCTAssertNil(Format(url: URL(fileURLWithPath: "/tmp/data.pdf"), fileExtension: "xlsx"))
        XCTAssertNil(Format(url: URL(fileURLWithPath: "/tmp/data.docx"), fileExtension: "docx"))
        XCTAssertNil(Format(url: URL(string: "https://example.org/data.csv")!, fileExtension: "csv"))
    }

    func testArtifactDescriptorClassifiesFormatsAndPreviewModes() {
        let xlsx = ConversationArtifactDescriptor.describe(fileName: "采购清单示例.xlsx")
        XCTAssertEqual(xlsx.iconStyle, .excel)
        XCTAssertEqual(xlsx.previewMode, .quickLook)
        XCTAssertFalse(ConversationArtifactDescriptor.isInlinePreviewableImage(fileName: "采购清单示例.xlsx"))

        let md = ConversationArtifactDescriptor.describe(fileName: "README.md")
        XCTAssertEqual(md.iconStyle, .markdown)
        XCTAssertEqual(md.previewMode, .markdown)

        let py = ConversationArtifactDescriptor.describe(fileName: "build_report.py")
        XCTAssertEqual(py.iconStyle, .python)
        XCTAssertEqual(py.previewMode, .code(language: "python"))

        for filename in ["build_report.py", "index.mjs", "screen.tsx", "Dockerfile"] {
            let previous = ConversationArtifactDescriptor.describe(fileName: filename, mimeType: "text/plain")
            let negotiated = ConversationArtifactDescriptor.describe(fileName: filename, mimeType: "text/plain", previewKind: "code")
            XCTAssertEqual(negotiated, previous, filename)
        }

        let html = ConversationArtifactDescriptor.describe(fileName: "dashboard.html")
        XCTAssertEqual(html.iconStyle, .html)
        XCTAssertEqual(html.previewMode, .html)

        let png = ConversationArtifactDescriptor.describe(fileName: "chart.png", mimeType: "image/png")
        XCTAssertEqual(png.iconStyle, .image)
        XCTAssertEqual(png.previewMode, .image)
        XCTAssertTrue(ConversationArtifactDescriptor.isInlinePreviewableImage(fileName: "chart.png", sizeBytes: 512_000))
        XCTAssertFalse(ConversationArtifactDescriptor.isInlinePreviewableImage(fileName: "raw.png", sizeBytes: 15 * 1024 * 1024))

        let svg = ConversationArtifactDescriptor.describe(fileName: "diagram.svg")
        XCTAssertEqual(svg.iconStyle, .image)
        XCTAssertFalse(ConversationArtifactDescriptor.isInlinePreviewableImage(fileName: "diagram.svg"))

        XCTAssertEqual(ConversationArtifactDescriptor.describe(fileName: "bundle.zip", mimeType: "application/zip",
                                                              previewKind: "text").previewMode, .exportOnly)
        XCTAssertEqual(ConversationArtifactDescriptor.describe(fileName: ".env.report.html", mimeType: "text/plain",
                                                              previewKind: "code").previewMode, .code(language: "html"))
        let zip = ConversationArtifactDescriptor.describe(fileName: "bundle.zip")
        XCTAssertEqual(zip.iconStyle, .archive)
        XCTAssertEqual(zip.previewMode, .exportOnly)

        let mimeFallback = ConversationArtifactDescriptor.describe(fileName: "payload", mimeType: "application/pdf")
        XCTAssertEqual(mimeFallback.iconStyle, .pdf)
        XCTAssertEqual(mimeFallback.previewMode, .quickLook)
    }

    func testUserAttachmentGroupsKeepImageRunsAndFileOrder() throws {
        let message = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {
          "messageId":"m","ordinal":"1","revision":"1","role":"user","status":"complete",
          "createdAt":"2026-12-24T00:00:00Z","contentState":"complete","preview":"","blocks":[
            {"type":"text","text":"Compare"},
            {"type":"attachment","assetId":"a","name":"photo.png","mimeType":"image/png","availability":"ready"},
            {"type":"attachment","assetId":"b","name":"photo.png","mimeType":"image/png","availability":"ready"},
            {"type":"attachment","assetId":"c","mimeType":"application/pdf","availability":"ready"},
            {"type":"attachment","assetId":"d","mimeType":"image/jpeg","availability":"ready"},
            {"type":"artifact","artifactId":"e","mimeType":"image/png","availability":"desktop_only"},
            {"type":"attachment","assetId":"f","mimeType":"image/jpeg","availability":"ready"},
            {"type":"attachment","assetId":"g","mimeType":"image/png","availability":"ready"},
            {"type":"attachment","assetId":"h","mimeType":"image/png","availability":"ready"}
          ]
        }
        """.utf8))
        let groups = message.userAttachmentGroups
        XCTAssertEqual(groups.map(\.count), [2, 1, 1, 1, 3])
        XCTAssertEqual(groups.flatMap { $0 }, Array(message.blocks.dropFirst()))
        XCTAssertEqual([2, 3, 4, 5, 10].map(ConversationAttachmentLayout.columns(for:)), [2, 3, 2, 3, 3])
    }

    func testArtifactPartitionerSeparatesInlineImagesPrimaryAndProcessFiles() {
        struct StubItem: Equatable {
            let id: String
            let name: String
            let mime: String?
            let size: Int64?
            let ready: Bool
        }

        let items: [StubItem] = [
            .init(id: "img1", name: "preview.png", mime: "image/png", size: 200_000, ready: true),
            .init(id: "img2", name: "huge.jpg", mime: "image/jpeg", size: 12 * 1024 * 1024, ready: true),
            .init(id: "img3", name: "pending.png", mime: "image/png", size: 100_000, ready: false),
            .init(id: "xlsx", name: "采购清单.xlsx", mime: nil, size: 18_432, ready: true),
            .init(id: "py", name: "generate_sheet.py", mime: nil, size: 2_048, ready: true),
            .init(id: "log", name: "项目记录.md", mime: nil, size: 1_024, ready: true),
        ]

        let result = ConversationArtifactPartitioner.partition(
            items,
            trailingReplyTexts: ["已为你生成采购清单，请查看附件。"],
            id: \.id,
            fileName: \.name,
            mimeType: \.mime,
            sizeBytes: \.size,
            isReadyForInlineImage: \.ready
        )

        XCTAssertEqual(result.inlineImages.map(\.id), ["img1"])
        XCTAssertEqual(result.primaryFiles.map(\.id), ["img2", "img3", "xlsx"])
        XCTAssertEqual(result.processFiles.map(\.id), ["py", "log"])
    }

    func testArtifactPartitionerNeverFoldsSoleArtifactAndHonorsExplicitMentions() {
        struct StubItem: Equatable {
            let id: String
            let name: String
        }

        // Single process-like file must still remain primary so user never gets an empty deliverable card block.
        let single = ConversationArtifactPartitioner.partition(
            [StubItem(id: "draft", name: "draft.md")],
            trailingReplyTexts: [],
            id: \.id,
            fileName: \.name,
            mimeType: { _ in nil },
            sizeBytes: { _ in 512 },
            isReadyForInlineImage: { _ in true }
        )
        XCTAssertEqual(single.primaryFiles.map(\.id), ["draft"])
        XCTAssertTrue(single.processFiles.isEmpty)

        // Explicit mention in trailing reply promotes only the mentioned deliverable and demotes siblings.
        let mentioned = ConversationArtifactPartitioner.partition(
            [
                StubItem(id: "a", name: "Q1_Report.pdf"),
                StubItem(id: "b", name: "notes.md"),
                StubItem(id: "c", name: "raw_dump.json"),
            ],
            trailingReplyTexts: ["最终报告已保存在 Q1_Report.pdf，你可以直接打开查看。"],
            id: \.id,
            fileName: \.name,
            mimeType: { _ in nil },
            sizeBytes: { _ in 4096 },
            isReadyForInlineImage: { _ in true }
        )
        XCTAssertEqual(mentioned.primaryFiles.map(\.id), ["a"])
        XCTAssertEqual(mentioned.processFiles.map(\.id), ["b", "c"])

        // Multi-HTML site promotes index.html and demotes fragment pages.
        let site = ConversationArtifactPartitioner.partition(
            [
                StubItem(id: "slide1", name: "slide-01.html"),
                StubItem(id: "index", name: "index.html"),
                StubItem(id: "slide2", name: "slide-02.html"),
            ],
            trailingReplyTexts: ["网页已生成完毕。"],
            id: \.id,
            fileName: \.name,
            mimeType: { _ in "text/html" },
            sizeBytes: { _ in 2048 },
            isReadyForInlineImage: { _ in true }
        )
        XCTAssertEqual(site.primaryFiles.map(\.id), ["index"])
        XCTAssertEqual(site.processFiles.map(\.id), ["slide1", "slide2"])
    }

    func testCloudTaskSnapshotTurnDeliverablesSurfacesMidTurnArtifactsAndTrailingReply() throws {
        let json = """
        {
          "snapshotId": "snap-1",
          "snapshotSeq": "10",
          "task": { "id": "task-1", "version": "1", "title": "Export Sheet", "canContinue": true },
          "run": { "id": "run-1", "version": "1", "status": "completed" },
          "messages": {
            "snapshotId": "snap-1",
            "snapshotSeq": "10",
            "items": [
              { "messageId": "m1", "firstSeq": "1", "runId": "run-1", "role": "user", "text": "Make an Excel file" },
              { "messageId": "m2", "firstSeq": "2", "runId": "run-1", "role": "assistant", "text": "Creating file..." },
              { "messageId": "m3", "firstSeq": "5", "runId": "run-1", "role": "assistant", "text": "Done! See 采购清单.xlsx." }
            ]
          },
          "tools": {
            "snapshotId": "snap-1",
            "snapshotSeq": "10",
            "items": [
              { "toolCallId": "t1", "firstSeq": "3", "runId": "run-1", "name": "write_file", "status": "completed" }
            ]
          },
          "questions": { "snapshotId": "snap-1", "snapshotSeq": "10", "items": [] },
          "artifacts": {
            "snapshotId": "snap-1",
            "snapshotSeq": "10",
            "items": [
              { "artifactId": "a1", "version": "1", "firstSeq": "4", "runId": "run-1", "fileName": "采购清单.xlsx", "sizeBytes": "4096" },
              { "artifactId": "a2", "version": "1", "firstSeq": "6", "runId": "run-1", "fileName": "script.py", "sizeBytes": "512" }
            ]
          }
        }
        """
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        let entries = snapshot.conversationEntries
        guard case .response(_, _, let sections, _) = entries.last else {
            XCTFail("Expected assistant response entry")
            return
        }

        let deliverables = CloudTaskSnapshot.turnDeliverables(in: sections)
        XCTAssertEqual(deliverables.map(\.artifactVersionID), ["a1/1", "a2/1"])
        let replyTexts = CloudTaskSnapshot.trailingReplyTexts(in: sections)
        XCTAssertEqual(replyTexts, ["Done! See 采购清单.xlsx."])
    }

    func testCloudTurnDeliverablesKeepLatestSameNameFileAcrossAssetIDs() throws {
        let json = """
        {
          "snapshotId":"s","snapshotSeq":"206",
          "task":{"id":"t","version":"1","title":"Report","canContinue":true},
          "messages":{"snapshotId":"s","snapshotSeq":"206","items":[
            {"messageId":"m","runId":"r","firstSeq":"180","role":"assistant","text":"Done"}
          ]},
          "tools":{"snapshotId":"s","snapshotSeq":"206","items":[]},
          "questions":{"snapshotId":"s","snapshotSeq":"206","items":[]},
          "artifacts":{"snapshotId":"s","snapshotSeq":"206","items":[
            {"runId":"r","firstSeq":"190","artifactId":"draft","assetId":"old","version":"1","fileName":"年度总结.docx","sizeBytes":"81920"},
            {"runId":"r","firstSeq":"200","artifactId":"pdf","version":"1","fileName":"年度总结.pdf","sizeBytes":"81920"},
            {"runId":"r","firstSeq":"205","artifactId":"final","assetId":"new","version":"1","fileName":"年度总结.docx","sizeBytes":"81920","messageId":"m"}
          ]}
        }
        """
        var snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        // Linking the newest file to an earlier message can put it before the draft.
        for messageSeq in ["180", "206"] {
            snapshot.messages.items[0].firstSeq = messageSeq
            guard case .response(_, _, let sections, _) = snapshot.conversationEntries.last else {
                return XCTFail("Expected assistant response")
            }
            let files = CloudTaskSnapshot.turnDeliverables(in: sections)
            XCTAssertEqual(files.map(\.artifactVersionID), ["final/1", "pdf/1"])
            XCTAssertEqual(files.first?.assetId, "new")
            XCTAssertEqual(snapshot.artifacts.items.count, 3)
            let shared = CloudWorkspace().shareRows(snapshot).flatMap(\.messages).flatMap(\.blocks)
            XCTAssertEqual(shared.compactMap(\.assetId), ["new"])
        }
    }

    func testCloudTurnDeliverablesHandleStandaloneFilesWithoutSequenceNumbers() throws {
        let json = """
        [
          {"runId":"r","artifactId":"report","version":"10","fileName":"report.docx"},
          {"runId":"r","artifactId":"report","version":"9","fileName":"report.docx"},
          {"runId":"other","artifactId":"other","version":"1","fileName":"report.docx"},
          {"runId":"r","artifactId":"a","version":"1","fileName":"notes.txt","createdAt":"2026-12-23T10:02:00Z"},
          {"runId":"r","artifactId":"b","version":"1","fileName":"notes.txt","createdAt":"2026-12-23T10:01:00Z"},
          {"runId":"r","artifactId":"latest","firstSeq":"205","fileName":"file.docx","version":"1"},
          {"runId":"r","artifactId":"legacy","fileName":"file.docx","version":"1"},
          {"runId":"r","artifactId":"c","version":"1"},
          {"runId":"r","artifactId":"d","version":"1"},
          {"runId":"r","artifactId":"d","version":"1"}
        ]
        """
        let files = try JSONDecoder().decode([CloudTaskSnapshot.Item].self, from: Data(json.utf8))
        let sections = files.map { CloudTaskSnapshot.ResponseSection.row(
            .init(kind: .artifact, id: $0.artifactVersionID, item: $0)
        ) }
        let delivered = CloudTaskSnapshot.turnDeliverables(in: sections)
        XCTAssertEqual(delivered.map(\.artifactVersionID), ["report/10", "other/1", "a/1", "latest/1", "c/1", "d/1"])
    }

    func testRemoteArtifactDecodesOptionalLocalIdAndMessageIdAndMatchesPlaceholdersSafely() throws {
        let legacyJSON = """
        {
          "artifactId": "srv-legacy",
          "sessionId": "s1",
          "name": "legacy.md",
          "revision": "1",
          "latestVersion": "1",
          "lastCaptureSequence": "1",
          "availability": "ready",
          "syncState": "synced",
          "reason": null,
          "latest": {
            "artifactVersion": "1",
            "assetId": "asset-1",
            "assetVersion": "1",
            "fileName": "legacy.md",
            "mimeType": "text/markdown",
            "sizeBytes": "12",
            "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "publishedAt": "2026-12-09T09:00:00Z"
          },
          "pendingArtifactVersion": null,
          "selectedVersion": null,
          "updatedAt": "2026-12-09T09:00:00Z"
        }
        """
        let legacy = try JSONDecoder().decode(RemoteArtifact.self, from: Data(legacyJSON.utf8))
        XCTAssertNil(legacy.localArtifactId)
        XCTAssertNil(legacy.latest?.messageId)

        let uploadingJSON = """
        {
          "artifactId": "srv-1",
          "localArtifactId": "local-1",
          "sessionId": "s1",
          "name": "report.pdf",
          "revision": "2",
          "latestVersion": "0",
          "lastCaptureSequence": "0",
          "availability": "desktop_only",
          "syncState": "uploading",
          "reason": null,
          "latest": null,
          "pendingArtifactVersion": "1",
          "selectedVersion": null,
          "updatedAt": "2026-12-09T09:01:00Z"
        }
        """
        let uploading = try JSONDecoder().decode(RemoteArtifact.self, from: Data(uploadingJSON.utf8))
        XCTAssertEqual(uploading.localArtifactId, "local-1")

        let readyJSON = """
        {
          "artifactId": "srv-1",
          "localArtifactId": "local-1",
          "sessionId": "s1",
          "name": "report.pdf",
          "revision": "3",
          "latestVersion": "1",
          "lastCaptureSequence": "1",
          "availability": "ready",
          "syncState": "synced",
          "reason": null,
          "latest": {
            "artifactVersion": "1",
            "assetId": "asset-2",
            "assetVersion": "1",
            "messageId": "m1",
            "fileName": "report.pdf",
            "mimeType": "application/pdf",
            "sizeBytes": "2048",
            "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "publishedAt": "2026-12-09T09:01:05Z"
          },
          "pendingArtifactVersion": null,
          "selectedVersion": null,
          "updatedAt": "2026-12-09T09:01:05Z"
        }
        """
        let ready = try JSONDecoder().decode(RemoteArtifact.self, from: Data(readyJSON.utf8))
        XCTAssertEqual(ready.latest?.messageId, "m1")

        func restored(_ extra: String = "", manifests: [RemoteArtifact], session: String = "s1",
                      message: String = "m1", reason: String = "FINAL_SNAPSHOT_UNAVAILABLE") throws -> RemoteContentBlock {
            let reply = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
            {"messageId":"\(message)","ordinal":"2","revision":"1","runId":"r1",
             "role":"assistant","status":"complete","createdAt":"2026-09-23T00:00:00Z",
             "projectionVersion":4,"displayOrdinal":"2","blocks":[
               {"blockId":"b1","type":"artifact","artifactId":"local-1","availability":"desktop_only",
                "reason":"\(reason)"\(extra)}],"contentState":"complete","preview":"","originalContentBytes":"0"}
            """.utf8))
            let index = RemoteConversationArtifacts.manifestsByMessage(manifests, sessionId: session)
            let blocks = RemoteConversationArtifacts.blocks(in: [.message(reply)], manifestsByMessage: index)
            XCTAssertEqual(blocks.count, 1)
            return try XCTUnwrap(blocks.first)
        }
        let recoveredCard = try restored(manifests: [ready])
        XCTAssertEqual(recoveredCard.availability, "ready")
        XCTAssertEqual(recoveredCard.artifactId, "srv-1")
        XCTAssertEqual(recoveredCard.referenceMode, "latest")
        XCTAssertEqual(recoveredCard.assetId, ready.latest?.assetId)
        XCTAssertEqual(try restored(manifests: [ready], session: "other").availability, "desktop_only")
        XCTAssertEqual(try restored(manifests: [ready], message: "m2").availability, "desktop_only")
        XCTAssertEqual(try restored(manifests: [ready, ready]).availability, "desktop_only")
        XCTAssertEqual(try restored(manifests: [uploading]).availability, "desktop_only")
        for reason in ["FILE_TRANSFER_BUSY", "FILE_INSPECTION_UNAVAILABLE", "FILE_LIMIT_SERVICE_UNAVAILABLE", "NOS_PRIVATE_STORAGE_UNAVAILABLE"] {
            XCTAssertEqual(try restored(manifests: [ready], reason: reason).availability, "ready")
            XCTAssertEqual(try restored(manifests: [ready], message: "m2", reason: reason).availability, "desktop_only")
            XCTAssertEqual(try restored(manifests: [ready, ready], reason: reason).availability, "desktop_only")
            XCTAssertEqual(try restored(manifests: [uploading], reason: reason).availability, "desktop_only")
            XCTAssertEqual(try restored(#","referenceMode":"pinned","artifactVersion":"2""#,
                                        manifests: [ready], reason: reason).availability, "desktop_only")
        }
        for reason in ["FILE_TOO_LARGE", "FILE_TYPE_NOT_ALLOWED", "FILE_CONTENT_INVALID", "PERMISSION_DENIED", "FILE_SOURCE_CHANGED",
                       "ARTIFACT_COUNT_LIMIT", "TASK_FILE_QUOTA_EXCEEDED", "ACCOUNT_FILE_QUOTA_EXCEEDED",
                       "ACCOUNT_FILE_COUNT_LIMIT", "UPLOAD_DAILY_QUOTA_EXCEEDED", "UNBOUND_FILE_QUOTA_EXCEEDED"] {
            XCTAssertEqual(try restored(manifests: [ready], reason: reason).availability, "desktop_only")
        }
        let pinnedCard = try restored(#","referenceMode":"pinned","artifactVersion":"2""#, manifests: [ready])
        XCTAssertEqual(pinnedCard.availability, "desktop_only")
        XCTAssertEqual(pinnedCard.artifactVersion, "2")

        let placeholder = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b1","type":"artifact","artifactId":"local-1","name":"report.pdf","availability":"desktop_only"}
        """.utf8))
        let matchedUploading = RemoteArtifact.matchingManifest(for: placeholder, sessionId: "s1", in: [uploading])
        XCTAssertEqual(matchedUploading?.artifactId, "srv-1")
        XCTAssertEqual(
            RemoteMarkdownArtifactLinkContext.Availability.remoteFile(
                placeholder.availability, reason: placeholder.reason, syncState: matchedUploading?.syncState
            ),
            .syncing
        )
        XCTAssertFalse(uploading.canPromotePlaceholder(placeholder, inMessageIDs: ["m1"]))

        // Once server publishes version for m1, placeholder in m1's turn promotes immediately; other turns or failed placeholders do not.
        XCTAssertTrue(ready.canPromotePlaceholder(placeholder, inMessageIDs: ["m1", "m2"]))
        XCTAssertFalse(ready.canPromotePlaceholder(placeholder, inMessageIDs: ["m0"]))
        XCTAssertFalse(legacy.canPromotePlaceholder(placeholder, inMessageIDs: ["m1"]))

        let failedPlaceholder = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b2","type":"artifact","artifactId":"local-1","name":"report.pdf","availability":"desktop_only","reason":"FILE_TOO_LARGE"}
        """.utf8))
        XCTAssertFalse(ready.canPromotePlaceholder(failedPlaceholder, inMessageIDs: ["m1"]))

        let uploadPendingPlaceholder = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b3","type":"artifact","artifactId":"local-1","name":"report.pdf","availability":"desktop_only","reason":"UPLOAD_PENDING"}
        """.utf8))
        XCTAssertTrue(ready.canPromotePlaceholder(uploadPendingPlaceholder, inMessageIDs: ["m1"]))

        func cards(_ blocks: [RemoteContentBlock], messageIDs: Set<String> = ["m1", "m2"]) -> [RemoteContentBlock] {
            RemoteConversationArtifacts.cards(blocks, sessionId: "s1", messageIDs: messageIDs, manifests: [ready])
        }
        let published = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b4","type":"artifact","artifactId":"srv-1","name":"report.pdf","availability":"ready",
         "referenceMode":"latest","artifactVersion":"1"}
        """.utf8))
        let other = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b5","type":"artifact","artifactId":"srv-2","name":"report.pdf","availability":"ready"}
        """.utf8))
        let pinned = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"blockId":"b6","type":"artifact","artifactId":"srv-1","name":"report.pdf","availability":"ready",
         "referenceMode":"pinned","artifactVersion":"2"}
        """.utf8))
        XCTAssertEqual(cards([placeholder, published]), [published])
        XCTAssertEqual(cards([published, placeholder]), [published])
        XCTAssertEqual(cards([placeholder, other, published]), [published, other])
        XCTAssertEqual(cards([placeholder]), [placeholder])
        XCTAssertEqual(cards([placeholder, pinned]), [placeholder, pinned])
        XCTAssertEqual(cards([failedPlaceholder, published]), [failedPlaceholder, published])
        XCTAssertEqual(cards([placeholder, published], messageIDs: ["m0"]), [placeholder, published])

        func files(_ item: RemoteMessageItem, _ manifests: [RemoteArtifact], sessionId: String = "s1") -> [RemoteContentBlock] {
            let index = RemoteConversationArtifacts.manifestsByMessage(manifests, sessionId: sessionId)
            return RemoteConversationArtifacts.blocks(in: [item], manifestsByMessage: index)
        }
        let reply = try timingMessage("1", seconds: 1)
        let recovered = files(reply, [ready, ready])
        XCTAssertEqual(recovered.count, 1)
        XCTAssertEqual(recovered.first?.artifactId, "srv-1")
        XCTAssertEqual(recovered.first?.referenceMode, "pinned")
        XCTAssertEqual(recovered.first?.artifactVersion, "1")
        XCTAssertEqual(recovered.first?.assetId, "asset-2")
        XCTAssertEqual(recovered.first?.assetVersion, "1")
        XCTAssertEqual(recovered.first?.sizeBytes, "2048")
        XCTAssertTrue(files(try timingMessage("2", seconds: 2), [ready]).isEmpty)
        XCTAssertTrue(files(try timingMessage("1", role: "user", seconds: 1), [ready]).isEmpty)
        XCTAssertTrue(files(reply, [ready], sessionId: "s2").isEmpty)
        XCTAssertTrue(files(reply, [legacy, uploading]).isEmpty)
        for (original, replacement) in [("synced", "uploading"), ("\"artifactVersion\": \"1\"", "\"artifactVersion\": \"2\""),
                                        ("\"assetVersion\": \"1\"", "\"assetVersion\": \"0\""),
                                        ("\"assetId\":", "\"originalAvailable\": false, \"assetId\":")] {
            let text = readyJSON.replacingOccurrences(of: original, with: replacement)
            XCTAssertTrue(files(reply, [try JSONDecoder().decode(RemoteArtifact.self, from: Data(text.utf8))]).isEmpty)
        }
        for existing in [pinned, published, failedPlaceholder, placeholder, other] {
            let item = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
            {"messageId":"m1","ordinal":"1","revision":"1","role":"assistant","status":"complete",
             "createdAt":"","blocks":[\(String(decoding: try JSONEncoder().encode(existing), as: UTF8.self))],
             "contentState":"complete","preview":""}
            """.utf8))
            XCTAssertEqual(files(.message(item), [ready]), [existing])
        }

        // Case-insensitive upload/sync pending reason normalization.
        XCTAssertEqual(
            RemoteMarkdownArtifactLinkContext.Availability.remoteFile("desktop_only", reason: "UPLOAD_PENDING"),
            .syncing
        )
        XCTAssertEqual(
            RemoteMarkdownArtifactLinkContext.Availability.remoteFile("desktop_only", reason: "SYNC_PENDING"),
            .syncing
        )
    }

    func testArtifactChangedWithoutLatestVersionAdvancesWaterlineWithoutRebuild() throws {
        let snapshot = try Self.snapshot()
        let cache = RemoteSessionCache(
            session: snapshot.session, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        let uploadingEvent = try Self.event(
            seq: "11", eventType: "artifact.changed",
            payload: "{\"sessionId\":\"s1\",\"artifactId\":\"a1\",\"revision\":\"12\",\"latestVersion\":null,\"syncState\":\"uploading\"}"
        )
        guard case .applied(let updated) = RemoteSessionEventReducer.reduce(uploadingEvent, into: cache) else {
            return XCTFail("In-progress artifact.changed without latestVersion must advance waterline without rebuilding")
        }
        XCTAssertEqual(updated.lastAppliedSeq, "11")
    }

    func testSessionCacheHasSameContentIgnoresBookkeepingAndSyncedAt() throws {
        let firstSnapshot = try Self.snapshot()
        let baseline = RemoteSessionCache.projectedSnapshot(
            firstSnapshot, preservingHistoryFrom: nil, storageEpoch: 1
        )
        let resyncedSummary = RemoteSessionSummary(
            sessionId: firstSnapshot.session.sessionId,
            deviceId: firstSnapshot.session.deviceId,
            deviceName: firstSnapshot.session.deviceName,
            deviceHostName: firstSnapshot.session.deviceHostName,
            deviceInstanceLabel: firstSnapshot.session.deviceInstanceLabel,
            devicePlatform: firstSnapshot.session.devicePlatform,
            deviceAppVersion: firstSnapshot.session.deviceAppVersion,
            deviceMetadataVersion: firstSnapshot.session.deviceMetadataVersion,
            title: firstSnapshot.session.title,
            origin: firstSnapshot.session.origin,
            workspaceId: firstSnapshot.session.workspaceId,
            preview: firstSnapshot.session.preview,
            createdAt: firstSnapshot.session.createdAt,
            updatedAt: firstSnapshot.session.updatedAt,
            localStatus: firstSnapshot.session.localStatus,
            controlVersion: firstSnapshot.session.controlVersion,
            inputVersion: firstSnapshot.session.inputVersion,
            inputModel: firstSnapshot.session.inputModel,
            latestSeq: firstSnapshot.session.latestSeq,
            syncStatus: firstSnapshot.session.syncStatus,
            syncedAt: "2026-12-09T18:10:00Z",
            run: firstSnapshot.session.run,
            summaryTruncated: firstSnapshot.session.summaryTruncated,
            agent: firstSnapshot.session.agent,
            deletionGuard: firstSnapshot.session.deletionGuard,
            hasExplicitNullRun: firstSnapshot.session.hasExplicitNullRun,
            taskUsage: firstSnapshot.session.taskUsage
        )
        let identicalSnapshot = RemoteSessionSnapshot(
            session: resyncedSummary,
            snapshotSeq: firstSnapshot.snapshotSeq,
            messages: firstSnapshot.messages,
            tools: firstSnapshot.tools,
            toolsNextCursor: firstSnapshot.toolsNextCursor,
            pendingApprovals: firstSnapshot.pendingApprovals,
            approvalsNextCursor: firstSnapshot.approvalsNextCursor,
            pendingQuestions: firstSnapshot.pendingQuestions,
            questionsNextCursor: firstSnapshot.questionsNextCursor,
            serverTime: "2026-12-09T18:10:01Z"
        )
        var projected = RemoteSessionCache.projectedSnapshot(
            identicalSnapshot, preservingHistoryFrom: baseline, storageEpoch: 2
        )
        projected.cacheGeneration = baseline.cacheGeneration + 5
        XCTAssertTrue(baseline.hasSameContent(as: projected))

        var explicitNullChanged = projected
        explicitNullChanged.session.hasExplicitNullRun.toggle()
        XCTAssertFalse(baseline.hasSameContent(as: explicitNullChanged))

        var advanced = projected
        advanced.lastAppliedSeq = "11"
        XCTAssertFalse(baseline.hasSameContent(as: advanced))
    }

    func testMetadataHasSameContentIgnoresServerTimeAndSyncedAt() throws {
        let modelA = RemoteModelCatalog(
            deviceId: "d1",
            catalogVersion: "1",
            lastPublicationId: "pub-1",
            syncStatus: "ready",
            syncedAt: "2026-12-09T18:00:00Z",
            items: [],
            serverTime: "2026-12-09T18:00:01Z"
        )
        let modelB = RemoteModelCatalog(
            deviceId: "d1",
            catalogVersion: "1",
            lastPublicationId: "pub-1",
            syncStatus: "ready",
            syncedAt: "2026-12-09T18:05:00Z",
            items: [],
            serverTime: "2026-12-09T18:05:01Z"
        )
        let modelChanged = RemoteModelCatalog(
            deviceId: "d1",
            catalogVersion: "2",
            lastPublicationId: "pub-1",
            syncStatus: "ready",
            syncedAt: "2026-12-09T18:05:00Z",
            items: [],
            serverTime: "2026-12-09T18:05:01Z"
        )
        XCTAssertTrue(modelA.hasSameContent(as: modelB))
        XCTAssertFalse(modelA.hasSameContent(as: modelChanged))

        let capabilitiesJSON: (String, String) -> Data = { version, serverTime in
            Data("""
            {
              "deviceId": "d1",
              "inputSchemaVersions": [1],
              "modelCatalogVersion": "\(version)",
              "capabilities": ["text"],
              "purposes": {
                "create_session": {"supported": true, "available": true},
                "send_message": {"supported": true, "available": true}
              },
              "features": {
                "textInput": true,
                "fileUpload": true,
                "agentSelection": true,
                "modelSelection": true,
                "workspaceSelection": false,
                "expertSuiteSelection": false,
                "generationModelSelection": false
              },
              "limits": {
                "maxTextBytes": 65536,
                "maxAttachments": 5,
                "preparationLifetimeSeconds": 300,
                "readyLifetimeSeconds": 300,
                "claimLeaseSeconds": 60,
                "attachments": null
              },
              "models": [],
              "serverTime": "\(serverTime)"
            }
            """.utf8)
        }
        let decoder = JSONDecoder()
        let capA = try decoder.decode(RemoteInputCapabilities.self, from: capabilitiesJSON("1", "2026-12-09T18:00:00Z"))
        let capB = try decoder.decode(RemoteInputCapabilities.self, from: capabilitiesJSON("1", "2026-12-09T18:05:00Z"))
        let capChanged = try decoder.decode(RemoteInputCapabilities.self, from: capabilitiesJSON("2", "2026-12-09T18:05:00Z"))
        XCTAssertTrue(capA.hasSameContent(as: capB))
        XCTAssertFalse(capA.hasSameContent(as: capChanged))

        let policyJSON: (String, String) -> Data = { version, serverTime in
            Data("""
            {
              "policyVersion": "\(version)",
              "features": {
                "htmlPreviewBundle": true,
                "inputUpload": true,
                "desktopInputSync": true,
                "artifactPublish": true,
                "artifactDownload": true
              },
              "types": [],
              "limits": {
                "partBytes": "4194304",
                "maxInputCount": 5,
                "maxInputBytes": "10485760",
                "maxImageBytes": "10485760",
                "maxImageFrameBytes": "2097152",
                "maxTaskArtifactCount": 20,
                "maxTaskArtifactBytes": "52428800",
                "maxAccountStoredBytes": "104857600",
                "maxAccountAssetCount": 100,
                "maxUnboundBytes": "10485760",
                "dailyUploadBytes": "104857600",
                "dailyDownloadBytes": "104857600"
              },
              "usage": {
                "storedBytes": "0",
                "reservedBytes": "0",
                "unboundBytes": "0",
                "assetCount": 0,
                "uploadRemainingBytes": "104857600",
                "downloadRemainingBytes": "104857600"
              },
              "resetAt": "2026-12-10T00:00:00Z",
              "serverTime": "\(serverTime)"
            }
            """.utf8)
        }
        let policyA = try decoder.decode(RemoteFilePolicy.self, from: policyJSON("1", "2026-12-09T18:00:00Z"))
        let policyB = try decoder.decode(RemoteFilePolicy.self, from: policyJSON("1", "2026-12-09T18:05:00Z"))
        let policyChanged = try decoder.decode(RemoteFilePolicy.self, from: policyJSON("2", "2026-12-09T18:05:00Z"))
        XCTAssertTrue(policyA.hasSameContent(as: policyB))
        XCTAssertFalse(policyA.hasSameContent(as: policyChanged))
    }

    func testDetailRefreshBoostClearsOnlyWhenTurnSettles() throws {
        let terminalRun = RemoteSessionRun(
            runId: "r1", status: "succeeded", statusVersion: "2",
            startedAt: "2026-12-09T17:00:00Z", finishedAt: "2026-12-09T17:01:00Z", error: nil
        )
        let runningRun = RemoteSessionRun(
            runId: "r1", status: "running", statusVersion: "1",
            startedAt: "2026-12-09T17:00:00Z", finishedAt: nil, error: nil
        )
        let completeMessage = try JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"m2","ordinal":"2","revision":"2","runId":"r1","commandId":null,"role":"assistant","status":"complete","createdAt":"2026-12-09T17:01:00Z","blocks":[{"blockId":"b1","type":"markdown","text":"Done"}],"contentState":"complete","preview":"Done"}
        """.utf8))
        XCTAssertTrue(RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: terminalRun, messages: [.message(completeMessage)],
            awaitingProjection: false, hasPendingRunCommand: false
        ))
        XCTAssertFalse(RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: terminalRun, messages: [.message(completeMessage)],
            awaitingProjection: true, hasPendingRunCommand: false
        ))
        XCTAssertFalse(RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: terminalRun, messages: [.message(completeMessage)],
            awaitingProjection: false, hasPendingRunCommand: true
        ))
        XCTAssertFalse(RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: runningRun, messages: [.message(completeMessage)],
            awaitingProjection: false, hasPendingRunCommand: false
        ))
        XCTAssertFalse(RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: nil, messages: [.message(completeMessage)],
            awaitingProjection: false, hasPendingRunCommand: false
        ))
    }
}

// Sanitized v4 projection shape from the Shenyang weather turn (2026-10-29).
// Preserve ordering, roles, pairing and display fields; substitute all content.
enum RemoteWeatherProjectionFixture {
    static let json = #"""
[
  {
    "messageId": "weather-message-0",
    "ordinal": "14",
    "displayOrdinal": "14",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "assistant",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-0",
        "type": "thinking",
        "text": "考虑沈阳的日期范围，再查询天气。"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "48"
  },
  {
    "messageId": "weather-message-1",
    "ordinal": "15",
    "displayOrdinal": "15",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "tool",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-1",
        "type": "tool_input",
        "text": "{\"description\": \"查询沈阳过去一周天气数据\", \"command\": \"weather-query\"}",
        "toolName": "exec",
        "toolCallId": "weather-query"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "83"
  },
  {
    "messageId": "weather-message-2",
    "ordinal": "16",
    "displayOrdinal": "16",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "tool",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-2",
        "type": "tool_input",
        "text": "{\"action\": \"list\"}",
        "toolName": "automations",
        "toolCallId": "automation-list"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "18"
  },
  {
    "messageId": "weather-message-3",
    "ordinal": "17",
    "displayOrdinal": "17",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "tool",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-3",
        "type": "tool_output",
        "text": "{\"automations\":[]}",
        "toolName": "automations",
        "toolCallId": "automation-list"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "18"
  },
  {
    "messageId": "weather-message-4",
    "ordinal": "18",
    "displayOrdinal": "18",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "tool",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-4",
        "type": "tool_output",
        "text": "天气查询结果",
        "toolName": "exec",
        "toolCallId": "weather-query",
        "display": {
          "status": "completed",
          "startedAt": 1793232000000
        }
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "18"
  },
  {
    "messageId": "weather-message-5",
    "ordinal": "19",
    "displayOrdinal": "19",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "assistant",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-5",
        "type": "thinking",
        "text": "整理天气表格，然后给出出行建议。"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "48"
  },
  {
    "messageId": "weather-message-6",
    "ordinal": "20",
    "displayOrdinal": "20",
    "revision": "1",
    "runId": "weather-run",
    "commandId": null,
    "role": "assistant",
    "status": "complete",
    "createdAt": "2026-10-29T04:00:00Z",
    "projectionVersion": 4,
    "blocks": [
      {
        "blockId": "weather-block-6",
        "type": "markdown",
        "text": "沈阳最近一周天气：已整理每日天气。"
      }
    ],
    "contentState": "complete",
    "preview": "",
    "originalContentBytes": "51"
  }
]
"""#

    func testRemoteCommandDangerMatchesDesktopRules() {
        // Compound command matching real screenshot payload (cd + rm -f + ls -lh).
        let compound = #"cd "/Users/demo/Documents/Example Workspace" && rm -f "_work/example_task.py" && ls -lh "示例操作说明.docx""#
        let compoundAnalysis = RemoteCommandDanger.analyze(compound)
        XCTAssertEqual(compoundAnalysis.level, .caution)
        XCTAssertEqual(compoundAnalysis.reason, .fileDelete)
        XCTAssertEqual(compoundAnalysis.matchedSnippet, #"rm -f "_work/example_task.py""#)
        XCTAssertEqual(compoundAnalysis.matchedLineNumber, 1)
        XCTAssertTrue(compoundAnalysis.isEmbeddedInScript)

        // Destructive commands
        XCTAssertEqual(RemoteCommandDanger.analyze("rm -rf ./dist").level, .destructive)
        XCTAssertEqual(RemoteCommandDanger.analyze("rm -rf ./dist").reason, .recursiveDelete)
        XCTAssertEqual(RemoteCommandDanger.analyze("git push --force origin main").reason, .gitForcePush)
        XCTAssertEqual(RemoteCommandDanger.analyze("git reset --hard HEAD~1").reason, .gitResetHard)
        XCTAssertEqual(RemoteCommandDanger.analyze("dd if=/dev/zero of=/dev/disk2").reason, .diskOverwrite)
        XCTAssertEqual(RemoteCommandDanger.analyze("mkfs.ext4 /dev/sdb1").reason, .diskFormat)

        // Caution commands
        XCTAssertEqual(RemoteCommandDanger.analyze("git push origin main").reason, .gitPush)
        XCTAssertEqual(RemoteCommandDanger.analyze("kill -9 1234").reason, .processKill)
        XCTAssertEqual(RemoteCommandDanger.analyze("chmod 777 run.sh").reason, .permissionChange)
        XCTAssertEqual(RemoteCommandDanger.analyze("sudo launchctl list").reason, .privilegeEscalation)

        // Benign / non-executable data must remain safe
        XCTAssertEqual(RemoteCommandDanger.analyze("chmod 600 ~/.ssh/id_rsa").level, .safe)
        XCTAssertEqual(RemoteCommandDanger.analyze(#"echo "rm -rf /""#).level, .safe)
        XCTAssertEqual(RemoteCommandDanger.analyze("# rm -rf /\nls -la").level, .safe)
        XCTAssertEqual(
            RemoteCommandDanger.analyze("cat <<'EOF' > README.md\nrm -rf /tmp/demo\nEOF").level,
            .safe
        )

        // Embedded Python heredoc preserves exact 1-based line numbers
        let pythonScript = """
        cd /tmp
        python3 - <<'PY'
        import shutil
        shutil.rmtree('scratch')
        PY
        """
        let pyAnalysis = RemoteCommandDanger.analyze(pythonScript)
        XCTAssertEqual(pyAnalysis.level, .destructive)
        XCTAssertEqual(pyAnalysis.reason, .recursiveDelete)
        XCTAssertEqual(pyAnalysis.matchedLineNumber, 4)
        XCTAssertTrue(pyAnalysis.isEmbeddedInScript)
        XCTAssertTrue(pyAnalysis.matchedSnippet.contains("shutil.rmtree"))

        // Embedded Node -e
        let jsAnalysis = RemoteCommandDanger.analyze(#"node -e "require('fs').rmSync('build', { recursive: true })""#)
        XCTAssertEqual(jsAnalysis.level, .destructive)
        XCTAssertEqual(jsAnalysis.reason, .recursiveDelete)
        XCTAssertTrue(jsAnalysis.isEmbeddedInScript)

        // Command substitution
        let subAnalysis = RemoteCommandDanger.analyze(#"echo "$(rm -rf /tmp/a)""#)
        XCTAssertEqual(subAnalysis.level, .destructive)
        XCTAssertEqual(subAnalysis.reason, .recursiveDelete)
        XCTAssertTrue(subAnalysis.isEmbeddedInScript)
    }

    func testRemoteApprovalPresentationParsesNativeScriptAndMatchesPendingToolNote() throws {
        let originalLanguage = L10n.language
        defer { L10n.configure(language: originalLanguage) }
        L10n.configure(language: .simplifiedChinese)

        let command = #"cd "/Users/demo/Documents/Example Workspace" && rm -f "_work/example_task.py" && ls -lh "示例操作说明.docx""#
        let summary = "仅本次允许在以下目录运行所列完整命令。\n/Users/demo/Documents/Example Workspace\n\n\(command)"
        let approval = RemoteApproval(
            approvalId: "ap-script",
            runId: "run-1",
            approvalVersion: "1",
            title: "确认运行脚本（含文件删除操作）",
            summary: summary,
            operationDigest: String(repeating: "a", count: 64),
            remoteAllowed: true,
            requiresLocalAction: false,
            expiresAt: "2026-12-01T00:00:00Z",
            status: "pending",
            resolvedAt: nil,
            summaryTruncated: false,
            resolution: nil
        )

        let toolInputJSON = try String(
            data: JSONSerialization.data(withJSONObject: [
                "command": command,
                "description": "清理脚本并确认文件"
            ]),
            encoding: .utf8
        )!
        let toolBlock = try JSONDecoder().decode(
            RemoteContentBlock.self,
            from: JSONSerialization.data(withJSONObject: [
                "blockId": "b-tool",
                "type": "tool_input",
                "toolCallId": "tc-pending",
                "toolName": "bash",
                "text": toolInputJSON
            ])
        )
        let toolMessage = RemoteMessage(
            messageId: "m-tool",
            ordinal: "1",
            revision: "1",
            runId: "run-1",
            commandId: nil,
            role: "tool",
            status: "complete",
            createdAt: "2026-11-30T13:00:00Z",
            projectionVersion: 4,
            displayOrdinal: "1",
            blocks: [toolBlock],
            contentState: "complete",
            contentUnavailableReason: nil,
            preview: "",
            originalContentBytes: nil,
            inputModel: nil
        )

        let presentation = RemoteApprovalPresentation.build(
            approval: approval,
            messages: [.message(toolMessage)],
            tools: []
        )

        XCTAssertEqual(presentation.title, "确认运行脚本（含文件删除操作）")
        XCTAssertTrue(presentation.subtitle.contains("复合命令或脚本"))
        XCTAssertEqual(presentation.modelNoteLabel, "智能体操作说明")
        XCTAssertEqual(presentation.modelNote, "清理脚本并确认文件")
        XCTAssertEqual(presentation.metadataItems.count, 1)
        XCTAssertEqual(presentation.metadataItems[0].label, "执行目录")
        XCTAssertEqual(presentation.metadataItems[0].value, "/Users/demo/Documents/Example Workspace")
        XCTAssertEqual(presentation.command, command)
        XCTAssertEqual(presentation.dangerLevel, .caution)
        XCTAssertEqual(presentation.dangerHeadline, "需要确认 · 文件删除操作")
        XCTAssertEqual(presentation.dangerDetailText, "会直接从磁盘删除文件或目录，通常无法撤销。")
        XCTAssertTrue(presentation.showTriggeredSnippet)
        XCTAssertEqual(presentation.triggeredSnippet, #"rm -f "_work/example_task.py""#)
        XCTAssertFalse(presentation.isSandboxEscalation)

        // Completed tool calls must not supply modelNote
        let completedTool = RemoteToolState(
            toolCallId: "tc-pending", runId: "run-1", revision: "2", name: "bash",
            status: "succeeded", summary: "", startedAt: nil, finishedAt: nil,
            error: nil, summaryTruncated: nil
        )
        let presentationWithoutPendingTool = RemoteApprovalPresentation.build(
            approval: approval,
            messages: [.message(toolMessage)],
            tools: [completedTool]
        )
        XCTAssertNil(presentationWithoutPendingTool.modelNote)
    }

    func testRemoteApprovalPresentationCoversStructuredDesktopFormats() throws {
        let originalLanguage = L10n.language
        defer { L10n.configure(language: originalLanguage) }
        L10n.configure(language: .simplifiedChinese)

        func makeApproval(
            title: String,
            summary: String,
            requiresLocalAction: Bool = false,
            truncated: Bool = false
        ) -> RemoteApproval {
            RemoteApproval(
                approvalId: "ap-test",
                runId: "run-1",
                approvalVersion: "1",
                title: title,
                summary: summary,
                operationDigest: String(repeating: "b", count: 64),
                remoteAllowed: !requiresLocalAction,
                requiresLocalAction: requiresLocalAction,
                expiresAt: "2026-12-01T00:00:00Z",
                status: "pending",
                resolvedAt: nil,
                summaryTruncated: truncated,
                resolution: nil
            )
        }

        // 1. Sandbox-escalated safe command
        let escalated = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认运行命令",
                summary: "仅本次允许放宽沙箱限制，在以下目录运行所列完整命令。\n/Users/demo/work\n\nls -la ~/Desktop"
            )
        )
        XCTAssertEqual(escalated.title, "确认访问工作区外的位置")
        XCTAssertEqual(escalated.dangerLevel, .caution)
        XCTAssertTrue(escalated.isSandboxEscalation)
        XCTAssertEqual(escalated.command, "ls -la ~/Desktop")

        // 2. Recursive workspace deletion -> destructive
        let recursiveDelete = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认删除文件",
                summary: "工作区：Notes\n删除目标：archive、temp\n包含目录及其全部子项。直接删除，不移入废纸篓，可能无法恢复。仅允许本次执行。"
            )
        )
        XCTAssertEqual(recursiveDelete.dangerLevel, .destructive)
        XCTAssertEqual(recursiveDelete.headerBadgeTitle, "高危操作确认")
        XCTAssertEqual(recursiveDelete.metadataItems.map(\.value), ["Notes", "archive、temp"])

        // 3. Agent settings diff preview
        let settingsDiff = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认修改助手设置",
                summary: "助手记忆将发生以下变更（− 删除，+ 新增）：\n− \"old\"\n+ \"new\"\n仅允许本次修改。"
            )
        )
        XCTAssertTrue(settingsDiff.isDiffPreview)
        XCTAssertEqual(settingsDiff.metadataItems.first?.value, "助手记忆")
        XCTAssertEqual(settingsDiff.command, "− \"old\"\n+ \"new\"")

        // 4. Network access (English)
        L10n.configure(language: .english)
        let network = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "Confirm network access",
                summary: "Codex requests access to https://api.example.com.\nThis action can send or read data from that host. Approval applies once."
            )
        )
        XCTAssertEqual(network.metadataItems.first?.value, "https://api.example.com")
        XCTAssertEqual(network.metadataItems.first?.label, "Host")

        // 5. Fallback / local-only preserves exact title & truncation flag
        L10n.configure(language: .simplifiedChinese)
        let localOnly = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认继续操作",
                summary: "请在电脑确认本次操作的具体内容。",
                requiresLocalAction: true,
                truncated: true
            )
        )
        XCTAssertEqual(localOnly.title, "确认继续操作")
        XCTAssertEqual(localOnly.subtitle, "请在电脑确认本次操作的具体内容。")
        XCTAssertEqual(localOnly.dangerLevel, .safe)
        XCTAssertTrue(localOnly.isSummaryTruncated)

        // 6. Escalated native file write & edit & apply_patch
        let writeInputJSON = String(
            data: try JSONSerialization.data(withJSONObject: [
                "file_path": "/Users/demo/Documents/probe.md",
                "content": "# Hello",
                "sandbox_permissions": "danger-full-access",
                "justification": "Write probe file outside workspace"
            ]),
            encoding: .utf8
        )!
        let writeToolBlock = try JSONDecoder().decode(
            RemoteContentBlock.self,
            from: JSONSerialization.data(withJSONObject: [
                "blockId": "blk-write-1",
                "type": "tool_input",
                "toolCallId": "call-write-1",
                "toolName": "write",
                "text": writeInputJSON
            ])
        )
        let writeMsg = RemoteMessage(
            messageId: "msg-write-1",
            ordinal: "2",
            revision: "1",
            runId: "run-1",
            commandId: nil,
            role: "tool",
            status: "complete",
            createdAt: "2026-11-30T15:00:00Z",
            projectionVersion: 4,
            displayOrdinal: "2",
            blocks: [writeToolBlock],
            contentState: "complete",
            contentUnavailableReason: nil,
            preview: "",
            originalContentBytes: nil,
            inputModel: nil
        )
        let fileWrite = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认写入文件",
                summary: "仅本次允许放宽沙箱限制，创建或覆盖以下文件。\n/Users/demo/Documents/probe.md\n\n# Hello\nBody"
            ),
            messages: [.message(writeMsg)]
        )
        XCTAssertEqual(fileWrite.title, "确认访问工作区外的位置")
        XCTAssertEqual(fileWrite.dangerLevel, .caution)
        XCTAssertTrue(fileWrite.isSandboxEscalation)
        XCTAssertEqual(fileWrite.modelNote, "Write probe file outside workspace")
        XCTAssertEqual(fileWrite.metadataItems.first?.value, "/Users/demo/Documents/probe.md")
        XCTAssertEqual(fileWrite.command, "# Hello\nBody")
        XCTAssertFalse(fileWrite.isDiffPreview)

        let fileEdit = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认修改文件",
                summary: "仅本次允许放宽沙箱限制，修改以下文件。\n/Users/demo/Documents/notes.md\n\n- old line\n+ new line"
            )
        )
        XCTAssertEqual(fileEdit.dangerLevel, .caution)
        XCTAssertTrue(fileEdit.isDiffPreview)
        XCTAssertEqual(fileEdit.metadataItems.first?.value, "/Users/demo/Documents/notes.md")
        XCTAssertEqual(fileEdit.command, "- old line\n+ new line")

        let patchDelete = RemoteApprovalPresentation.build(
            approval: makeApproval(
                title: "确认应用文件补丁",
                summary: "仅本次允许放宽沙箱限制，应用以下文件补丁。\n/Users/demo/Documents/old.md\n\n*** Begin Patch\n*** Delete File: /Users/demo/Documents/old.md\n*** End Patch"
            )
        )
        XCTAssertEqual(patchDelete.dangerLevel, .destructive)
        XCTAssertTrue(patchDelete.isDiffPreview)
        XCTAssertEqual(patchDelete.headerBadgeTitle, "高危操作确认")
    }

    func testRemoteMediaConfirmationPresentationParsesImageVideoRepricedAndOrdinaryQuestions() {
        let digest = String(repeating: "a", count: 64)
        func makeQuestion(
            title: String,
            itemId: String,
            header: String = "",
            body: String,
            options: [RemoteQuestionOption],
            allowCancel: Bool = true
        ) -> RemoteQuestion {
            RemoteQuestion(
                questionId: String(repeating: "b", count: 64),
                runId: "run-1",
                questionVersion: "1",
                operationDigest: digest,
                title: title,
                status: "pending",
                expiresAt: "2026-12-01T13:00:00Z",
                remoteAllowed: true,
                requiresLocalAction: false,
                allowCancel: allowCancel,
                questions: [
                    RemoteQuestionItem(
                        questionId: itemId,
                        header: header,
                        question: body,
                        options: options,
                        multiSelect: false,
                        isOther: false,
                        allowSkip: false
                    )
                ],
                resolution: RemoteQuestionResolution(
                    phase: .idle,
                    source: nil,
                    answeredAt: nil,
                    answers: nil
                )
            )
        }

        // Ordinary remote question should NOT match media confirmation presentation.
        let ordinary = makeQuestion(
            title: "等待你的回答",
            itemId: "q_0",
            body: "Which style do you prefer?",
            options: [RemoteQuestionOption(label: "Minimal", description: nil)]
        )
        XCTAssertNil(RemoteMediaConfirmationPresentation(question: ordinary))

        // Image confirmation with turn-grant option and repriced notice.
        let imageQuestion = makeQuestion(
            title: "继续生成图片？",
            itemId: RemoteMediaConfirmationPresentation.imageQuestionId,
            header: "价格已更新，请确认新的费用后再生成。",
            body: "本轮已使用默认生图次数。继续生成或重试将再次消耗积分，请确认是否生成下一张。\n\n计费标准：22 积分/张，最终按实际用量结算。",
            options: [
                RemoteQuestionOption(label: "确认生成", description: "提交当前生成任务"),
                RemoteQuestionOption(label: "本轮全部继续", description: "选择「本轮全部继续」后，本轮后续图片按当前计费标准直接生成，不再逐张确认；价格或模型变化时仍会询问。"),
            ]
        )
        let imagePresentation = RemoteMediaConfirmationPresentation(question: imageQuestion)
        XCTAssertNotNil(imagePresentation)
        XCTAssertEqual(imagePresentation?.kind, .image)
        XCTAssertEqual(imagePresentation?.title, "继续生成图片？")
        XCTAssertEqual(imagePresentation?.repricedNotice, "价格已更新，请确认新的费用后再生成。")
        XCTAssertEqual(imagePresentation?.bodyText, "本轮已使用默认生图次数。继续生成或重试将再次消耗积分，请确认是否生成下一张。")
        XCTAssertEqual(imagePresentation?.costText, "计费标准：22 积分/张，最终按实际用量结算。")
        XCTAssertEqual(imagePresentation?.acceptLabel, "确认生成")
        XCTAssertEqual(imagePresentation?.turnGrantLabel, "本轮全部继续")
        XCTAssertEqual(imagePresentation?.turnGrantHint, "选择「本轮全部继续」后，本轮后续图片按当前计费标准直接生成，不再逐张确认；价格或模型变化时仍会询问。")
        XCTAssertTrue(imageQuestion.accepts(action: .answer, answers: [RemoteMediaConfirmationPresentation.imageQuestionId: ["确认生成"]]))
        XCTAssertTrue(imageQuestion.accepts(action: .answer, answers: [RemoteMediaConfirmationPresentation.imageQuestionId: ["本轮全部继续"]]))
        XCTAssertTrue(imageQuestion.accepts(action: .cancel, answers: [:]))

        // Video confirmation with specs and multi-paragraph prompt (zh & en).
        let videoQuestion = makeQuestion(
            title: "确认生成视频？",
            itemId: RemoteMediaConfirmationPresentation.videoQuestionId,
            body: """
            本次预计消耗约 120 积分，最终以实际用量结算。

            模型：kling-v2-master
            清晰度：1080p
            时长：5 秒
            画面比例：16:9
            含音频
            参考素材：1 × 参考图

            生成描述：日落海浪中的金毛犬

            第二段镜头缓慢推进
            """,
            options: [RemoteQuestionOption(label: "确认生成", description: "提交当前生成任务")]
        )
        let videoPresentation = RemoteMediaConfirmationPresentation(question: videoQuestion)
        XCTAssertNotNil(videoPresentation)
        XCTAssertEqual(videoPresentation?.kind, .video)
        XCTAssertNil(videoPresentation?.repricedNotice)
        XCTAssertEqual(videoPresentation?.costText, "本次预计消耗约 120 积分，最终以实际用量结算。")
        XCTAssertEqual(videoPresentation?.specs.count, 6)
        XCTAssertEqual(videoPresentation?.specs.first, .init(label: "模型", value: "kling-v2-master"))
        XCTAssertEqual(videoPresentation?.specs[4], .init(label: "", value: "含音频"))
        XCTAssertEqual(videoPresentation?.promptText, "日落海浪中的金毛犬\n\n第二段镜头缓慢推进")
        XCTAssertNil(videoPresentation?.turnGrantLabel)

        let englishVideo = makeQuestion(
            title: "Generate this video?",
            itemId: RemoteMediaConfirmationPresentation.videoQuestionId,
            body: """
            Estimated cost: about 90 credits. Final billing depends on actual usage.

            Model: kling-v2
            Resolution: 720p
            Duration: 5s
            With audio

            Description: Sunrise over misty mountains
            """,
            options: [RemoteQuestionOption(label: "Generate", description: "Submit this generation task")]
        )
        let enPresentation = RemoteMediaConfirmationPresentation(question: englishVideo)
        XCTAssertEqual(enPresentation?.costText, "Estimated cost: about 90 credits. Final billing depends on actual usage.")
        XCTAssertEqual(enPresentation?.specs.count, 4)
        XCTAssertEqual(enPresentation?.promptText, "Sunrise over misty mountains")
    }

    func testCloudTurnUsageValidationAndFormatting() {
        let settled = CloudTurnUsage(
            schemaVersion: 1,
            source: "cloud_ledger",
            billingScope: "personal",
            status: "settled",
            displayCreditsUsed: "19.14"
        )
        XCTAssertNotNil(settled.validated)
        XCTAssertFalse(settled.needsRefresh)
        XCTAssertEqual(settled.display(runIsTerminal: true)?.formattedFooterValue, "19.14")

        let zero = CloudTurnUsage(
            schemaVersion: 1,
            source: "cloud_ledger",
            billingScope: "enterprise",
            status: "settled",
            displayCreditsUsed: "0.00"
        )
        XCTAssertNotNil(zero.validated)
        XCTAssertEqual(zero.display(runIsTerminal: true)?.formattedFooterValue, "0.00")

        let partial = CloudTurnUsage(
            schemaVersion: 1,
            source: "cloud_ledger",
            billingScope: "personal",
            status: "partial",
            displayCreditsUsed: "12.38"
        )
        XCTAssertNotNil(partial.validated)
        XCTAssertTrue(partial.needsRefresh)
        XCTAssertEqual(partial.display(runIsTerminal: true)?.formattedFooterValue, "≥12.38")

        let pending = CloudTurnUsage(
            schemaVersion: 1,
            source: "cloud_ledger",
            billingScope: "personal",
            status: "pending",
            displayCreditsUsed: nil
        )
        XCTAssertNotNil(pending.validated)
        XCTAssertTrue(pending.needsRefresh)
        XCTAssertNil(pending.display(runIsTerminal: false))
        XCTAssertNotNil(pending.display(runIsTerminal: true))

        let unavailable = CloudTurnUsage(
            schemaVersion: 1,
            source: "cloud_ledger",
            billingScope: "personal",
            status: "unavailable",
            displayCreditsUsed: nil
        )
        XCTAssertNotNil(unavailable.validated)
        XCTAssertFalse(unavailable.needsRefresh)
        XCTAssertNil(unavailable.display(runIsTerminal: true))

        // Invalid combinations must be rejected
        XCTAssertNil(CloudTurnUsage(schemaVersion: 2, source: "cloud_ledger", billingScope: "personal", status: "settled", displayCreditsUsed: "1.00").validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "desktop_ledger_snapshot", billingScope: "personal", status: "settled", displayCreditsUsed: "1.00").validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "unknown", status: "settled", displayCreditsUsed: "1.00").validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "personal", status: "settled", displayCreditsUsed: nil).validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "personal", status: "settled", displayCreditsUsed: "19.1").validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "personal", status: "pending", displayCreditsUsed: "1.00").validated)
        XCTAssertNil(CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "personal", status: "unavailable", displayCreditsUsed: "0.00").validated)
    }

    func testCloudRunDecodesTurnUsageAndRecoverySafely() throws {
        let validJSON = """
        {
          "id": "run_1",
          "taskId": "task_1",
          "version": "3",
          "status": "reconciling",
          "phase": "checking_effects",
          "turnUsage": {
            "schemaVersion": 1,
            "source": "cloud_ledger",
            "billingScope": "personal",
            "status": "partial",
            "displayCreditsUsed": "3.20"
          },
          "recovery": {
            "state": "checking",
            "reason": "INSTANCE_LOST",
            "since": "2026-12-02T12:00:00+08:00",
            "deadlineAt": "2026-12-03T12:00:00+08:00",
            "effectCheckUntil": "2026-12-02T12:05:00+08:00",
            "checkError": {
              "code": "RECOVERY_DEPENDENCY_UNAVAILABLE",
              "message": "核对服务暂不可用"
            },
            "completedSteps": "4",
            "actions": ["cancel", "view_artifacts"]
          }
        }
        """
        let run = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(validJSON.utf8))
        XCTAssertEqual(run.turnUsage?.displayCreditsUsed, "3.20")
        XCTAssertEqual(run.turnUsage?.status, "partial")
        XCTAssertEqual(run.recovery?.state, "checking")
        XCTAssertEqual(run.recovery?.effectCheckUntil, "2026-12-02T12:05:00+08:00")
        XCTAssertTrue(run.recovery?.isDependencyUnavailable == true)
        XCTAssertEqual(run.recovery?.detailHint(), "核对服务暂不可用")

        // Bounded window hint when dependency is healthy
        let boundedJSON = """
        {
          "id": "run_2",
          "version": "2",
          "status": "reconciling",
          "phase": "checking_effects",
          "recovery": {
            "state": "checking",
            "effectCheckUntil": "2026-12-02T12:05:00+08:00"
          }
        }
        """
        let bounded = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(boundedJSON.utf8))
        let now = RemoteISO8601.date(from: "2026-12-02T12:01:30+08:00")!
        XCTAssertNotNil(bounded.recovery?.detailHint(now: now))
        XCTAssertTrue(bounded.recovery?.detailHint(now: now)?.contains("4") == true)

        // Malformed turnUsage / recovery must not fail Run decoding
        let malformedJSON = """
        {
          "id": "run_3",
          "version": "1",
          "status": "failed",
          "reason": "EXTERNAL_RESULT_UNCONFIRMED",
          "turnUsage": "invalid",
          "recovery": 12345
        }
        """
        let malformed = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(malformedJSON.utf8))
        XCTAssertNil(malformed.turnUsage)
        XCTAssertNil(malformed.recovery)
        XCTAssertEqual(malformed.displayFailure?.code, "EXTERNAL_RESULT_UNCONFIRMED")
        XCTAssertFalse(malformed.displayFailure?.message.isEmpty ?? true)

        let toolUnknownJSON = """
        {
          "id": "run_4",
          "version": "1",
          "status": "failed",
          "reason": "TOOL_OUTCOME_UNKNOWN"
        }
        """
        let toolUnknown = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(toolUnknownJSON.utf8))
        XCTAssertEqual(toolUnknown.displayFailure?.code, "TOOL_OUTCOME_UNKNOWN")
        XCTAssertFalse(toolUnknown.displayFailure?.message.isEmpty ?? true)
    }

    func testCloudCapabilitiesDecodesTurnCreditsFeature() throws {
        let json = """
        {
          "protocolVersions": [1],
          "environmentId": "env_test",
          "admission": { "available": true },
          "features": {
            "turnSelection": true,
            "turnCredits": true
          }
        }
        """
        let caps = try JSONDecoder().decode(CloudCapabilities.self, from: Data(json.utf8))
        XCTAssertEqual(caps.features.turnCredits, true)
    }

    func testCloudSnapshotMapsLastVisibleAssistantRowPerRun() throws {
        let snapshotJSON = """
        {
          "snapshotId": "snap_1",
          "snapshotSeq": "10",
          "task": {
            "id": "task_1",
            "title": "Test",
            "version": "2",
            "canContinue": true
          },
          "run": {
            "id": "run_2",
            "taskId": "task_1",
            "version": "1",
            "status": "failed",
            "reason": "TOOL_OUTCOME_UNKNOWN"
          },
          "messages": {
            "snapshotId": "snap_1",
            "snapshotSeq": "10",
            "items": [
              { "messageId": "m1", "runId": "run_1", "firstSeq": "1", "role": "user", "text": "hi" },
              { "messageId": "m2", "runId": "run_1", "firstSeq": "2", "role": "assistant", "text": "first" },
              { "messageId": "m3", "runId": "run_1", "firstSeq": "3", "role": "assistant", "text": "final answer" },
              { "messageId": "m4", "runId": "run_2", "firstSeq": "4", "role": "user", "text": "next" }
            ]
          },
          "tools": { "snapshotId": "snap_1", "snapshotSeq": "10", "items": [] },
          "questions": { "snapshotId": "snap_1", "snapshotSeq": "10", "items": [] },
          "artifacts": { "snapshotId": "snap_1", "snapshotSeq": "10", "items": [] }
        }
        """
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(snapshotJSON.utf8))
        let prevRunJSON = """
        { "id": "run_1", "taskId": "task_1", "version": "1", "status": "succeeded" }
        """
        let prevRun = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(prevRunJSON.utf8))
        let map = snapshot.lastVisibleAssistantRowIDByRun(
            entries: snapshot.conversationEntries,
            runs: ["run_1": prevRun]
        )
        XCTAssertEqual(map["run_1"], "m3")
        XCTAssertNil(map["run_2"])
    }

    func testUserAttachmentIconStyleMapsFoldersAndFileTypes() throws {
        let blocks = try JSONDecoder().decode([RemoteContentBlock].self, from: Data("""
        [
          {"type":"artifact","artifactId":"d1","name":"新建文件夹","mimeType":"inode/directory","sizeBytes":"0","availability":"desktop_only","reason":"FILE_TYPE_NOT_ALLOWED"},
          {"type":"artifact","artifactId":"d2","name":"notes.pdf","mimeType":"inode/directory","sizeBytes":"0","availability":"desktop_only","reason":"FILE_TYPE_NOT_ALLOWED"},
          {"type":"artifact","artifactId":"a1","name":"bundle.zip","mimeType":"application/octet-stream","sizeBytes":"1024","availability":"desktop_only","reason":"FILE_TYPE_NOT_ALLOWED"},
          {"type":"artifact","artifactId":"a2","name":"report.pdf","mimeType":"application/pdf","sizeBytes":"2048","availability":"desktop_only"},
          {"type":"artifact","artifactId":"a3","name":"sheet.xlsx","mimeType":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","sizeBytes":"2048","availability":"desktop_only"},
          {"type":"artifact","artifactId":"a4","name":"clip.mp4","mimeType":"video/mp4","sizeBytes":"2048","availability":"desktop_only"},
          {"type":"artifact","artifactId":"a5","name":"photo.png","mimeType":"image/png","sizeBytes":"2048","availability":"desktop_only"}
        ]
        """.utf8))
        XCTAssertTrue(blocks[0].isDirectoryAttachment)
        XCTAssertNil(blocks[0].userAttachmentIconStyle)
        XCTAssertTrue(blocks[1].isDirectoryAttachment)
        XCTAssertNil(blocks[1].userAttachmentIconStyle)
        XCTAssertFalse(blocks[2].isDirectoryAttachment)
        XCTAssertEqual(blocks[2].userAttachmentIconStyle, .archive)
        XCTAssertEqual(blocks[3].userAttachmentIconStyle, .pdf)
        XCTAssertEqual(blocks[4].userAttachmentIconStyle, .excel)
        XCTAssertEqual(blocks[5].userAttachmentIconStyle, .video)
        XCTAssertEqual(blocks[6].userAttachmentIconStyle, .image)
    }
}

extension RemoteSessionModelsTests {
    func testTextPreviewPreservesFullReaderAtLimitAndPagesLargerFiles() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        var data = Data(repeating: 65, count: TextPreviewPage.fullLimit)
        try data.write(to: url)
        let full = try TextPreviewPage.read(url, index: 0)
        XCTAssertEqual(full.count, 1)
        XCTAssertEqual(full.text.utf8.count, data.count)
        data.append(66)
        try data.write(to: url)
        let first = try TextPreviewPage.read(url, index: 0)
        XCTAssertGreaterThan(first.count, 1)
        XCTAssertEqual(try TextPreviewPage.read(url, index: first.count - 1).text, "B")
        XCTAssertThrowsError(try TextPreviewPage.read(url, index: first.count))
    }

    func testTextPreviewReassemblesUnicodeAndLineBreaksOutOfOrder() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let chunk = TextPreviewPage.pageBytes
        let original = String(repeating: "a", count: chunk - 1) + "🦞"
            + String(repeating: "b", count: chunk - 10) + "\r\n" + String(repeating: "中文🦞", count: 210_000)
        try Data(original.utf8).write(to: url)
        let first = try TextPreviewPage.read(url, index: 0)
        XCTAssertEqual(first.text.utf8.count, chunk - 1)
        XCTAssertTrue(try TextPreviewPage.read(url, index: 1).text.hasSuffix("\r\n"))
        let pages = try (0..<first.count).reversed().map { try TextPreviewPage.read(url, index: $0) }
        XCTAssertTrue(pages.allSatisfy { $0.text.utf8.count <= chunk + 1024 })
        XCTAssertEqual(pages.reversed().map(\.text).joined(), original)
    }

    func testTextPreviewHandlesUTF16SurrogatesAndSeeksToEndOfLargeFiles() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let prefix = String(repeating: "x", count: TextPreviewPage.pageBytes / 2 - 2)
        var data = Data([0xff, 0xfe])
        data.append(try XCTUnwrap((prefix + "🦞").data(using: .utf16LittleEndian)))
        try data.write(to: url)
        let file = try FileHandle(forWritingTo: url)
        try file.seek(toOffset: 12 * 1024 * 1024)
        try file.write(contentsOf: XCTUnwrap("尾".data(using: .utf16LittleEndian)))
        try file.close()
        let first = try TextPreviewPage.read(url, index: 0)
        XCTAssertEqual(first.text, prefix)
        XCTAssertEqual(try TextPreviewPage.read(url, index: first.count - 1).text, "尾")
        XCTAssertTrue(try TextPreviewPage.read(url, index: 1).text.hasPrefix("🦞"))
    }
}
