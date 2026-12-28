import XCTest

final class RemoteRealtimeModelsTests: XCTestCase {
    func testThumbnailQueueLimitsConcurrencyAndSharesPendingAndActiveRequests() {
        let queue = RemoteThumbnailQueue<Int>()
        var starts: [String] = []
        var callbacks: [RemoteThumbnailQueue<Int>.Completion] = []
        var results: [Int] = []
        for key in ["a", "b", "c", "a", "c"] {
            queue.enqueue(key: key, start: { finish in
                starts.append(key)
                callbacks.append(finish)
            }, completion: { result in
                if let value = try? result.get() { results.append(value) }
            })
        }
        XCTAssertEqual(starts, ["a", "b"])
        callbacks.removeFirst()(.success(1))
        XCTAssertEqual(starts, ["a", "b", "c"])
        callbacks.removeFirst()(.success(2))
        callbacks.removeFirst()(.success(3))
        XCTAssertEqual(results, [1, 1, 2, 3, 3])
    }

    func testThumbnailQueueRetriesTransientFailuresAndAllowsManualRetry() {
        var timers: [(TimeInterval, () -> Void)] = []
        let queue = RemoteThumbnailQueue<Int>(schedule: { timers.append(($0, $1)) })
        var failures = 0
        var attempts = 0
        queue.enqueue(key: "image", start: { finish in
            attempts += 1
            finish(.failure(RemoteAPIError.server(status: attempts == 1 ? 429 : 500, code: -1, message: "", details: nil)))
        }, completion: { _ in failures += 1 })
        for delay in [1.0, 3.0, 5.0] {
            XCTAssertEqual(timers.first?.0, delay)
            guard !timers.isEmpty else { return }
            timers.removeFirst().1()
        }
        XCTAssertEqual(attempts, 4)
        XCTAssertEqual(failures, 1)
        XCTAssertTrue(timers.isEmpty)
        queue.enqueue(key: "image", start: { $0(.success(42)) }, completion: { XCTAssertEqual(try? $0.get(), 42) })
    }

    func testThumbnailQueueCancelsOldSessionAndDoesNotRetryMissingFiles() {
        var timers: [() -> Void] = []
        let queue = RemoteThumbnailQueue<Int>(schedule: { _, work in timers.append(work) })
        var attempts = 0
        queue.enqueue(key: "image", start: { finish in
            attempts += 1
            finish(.failure(RemoteAPIError.transport(URLError(.timedOut))))
        }, completion: { _ in XCTFail("Stale result") })
        XCTAssertEqual(timers.count, 1)
        queue.cancel()
        timers.popLast()?()
        XCTAssertEqual(attempts, 1)
        var finished = false
        queue.enqueue(key: "image", start: {
            $0(.failure(RemoteAPIError.server(status: 410, code: -1, message: "", details: nil)))
        }, completion: { _ in finished = true })
        XCTAssertTrue(finished)
        XCTAssertTrue(timers.isEmpty)
    }

    func testCatalogQueueBacksOffAllPagesAndHonorsServerDelay() {
        var time: TimeInterval = 0
        var timers: [(TimeInterval, () -> Void)] = []
        var starts: [String] = []
        var replies: [(Result<Int, Error>) -> Void] = []
        var results: [Int] = []
        let queue = RemoteCatalogRequestQueue<Int>(now: { time }, schedule: { timers.append(($0, $1)) },
            retryDelay: { _, attempt in max(7, pow(2, Double(attempt))) })
        for key in ["history", "agent-a", "agent-b"] {
            queue.enqueue(key: key, start: { starts.append(key); replies.append($0) }, completion: {
                if case .success(let value) = $0 { results.append(value) }
            })
        }
        XCTAssertEqual(starts, ["history"])
        replies.removeFirst()(.failure(NSError(domain: "429", code: 429)))
        XCTAssertEqual(timers.first?.0, 7)
        XCTAssertTrue(results.isEmpty)
        time = 7; timers.removeFirst().1()
        XCTAssertEqual(starts, ["history", "history"])
        replies.removeFirst()(.success(1))
        time += 0.2; timers.removeFirst().1()
        XCTAssertEqual(starts.last, "agent-a")
        replies.removeFirst()(.success(2))
        time += 0.2; timers.removeFirst().1()
        XCTAssertEqual(starts.last, "agent-b")
        replies.removeFirst()(.success(3))
        XCTAssertEqual(results, [1, 2, 3])
    }

    func testCatalogQueueCancelsActiveAndDelayedWorkOnScopeChange() {
        var time: TimeInterval = 0
        var timers: [() -> Void] = []
        var reply: ((Result<Int, Error>) -> Void)?
        var oldCompletions = 0
        var newStarts = 0
        let queue = RemoteCatalogRequestQueue<Int>(now: { time }, schedule: { _, work in timers.append(work) },
                                                   retryDelay: { _, _ in 3 })
        queue.enqueue(key: "old", start: { reply = $0 }, completion: { _ in oldCompletions += 1 })
        reply?(.failure(NSError(domain: "429", code: 429)))
        queue.cancel()
        queue.enqueue(key: "new", start: { _ in newStarts += 1 }, completion: { _ in })
        time = 3; timers.removeFirst()()
        reply?(.success(1))
        XCTAssertEqual(newStarts, 1)
        XCTAssertEqual(oldCompletions, 0)
    }

    func testCatalogQueueBoundsRetriesAndKeepsCooldownAfterExhaustion() {
        var time: TimeInterval = 0
        var timers: [(TimeInterval, () -> Void)] = []
        var starts = 0
        var failures = 0
        var otherStarts = 0
        let queue = RemoteCatalogRequestQueue<Int>(now: { time }, schedule: { timers.append(($0, $1)) },
                                                   retryDelay: { _, attempt in pow(2, Double(attempt)) })
        queue.enqueue(key: "limited", start: { reply in
            starts += 1; reply(.failure(NSError(domain: "429", code: 429)))
        }, completion: { _ in failures += 1 })
        queue.enqueue(key: "other", start: { _ in otherStarts += 1 }, completion: { _ in })
        for delay in [1.0, 2.0, 4.0] {
            let timer = timers.removeFirst()
            XCTAssertEqual(timer.0, delay)
            time += delay; timer.1()
        }
        XCTAssertEqual(starts, 4)
        XCTAssertEqual(failures, 1)
        XCTAssertEqual(otherStarts, 0)
        let timer = timers.removeFirst()
        XCTAssertEqual(timer.0, 8)
        time += timer.0; timer.1()
        XCTAssertEqual(otherStarts, 1)
    }

    func testCatalogQueueDoesNotLoseNewInvalidationOrPagination() {
        var time: TimeInterval = 0
        var timers: [() -> Void] = []
        var replies: [(Result<Int, Error>) -> Void] = []
        var starts: [String] = []
        var delivered = 0
        let queue = RemoteCatalogRequestQueue<Int>(now: { time }, schedule: { _, work in timers.append(work) },
                                                   retryDelay: { _, _ in nil })
        for key in ["first", "first", "first", "page-two"] {
            queue.enqueue(key: key, start: { starts.append(key); replies.append($0) }, completion: { _ in delivered += 1 })
        }
        XCTAssertEqual(starts, ["first"])
        replies.removeFirst()(.success(1))
        time += 1; timers.removeFirst()()
        XCTAssertEqual(starts, ["first", "first"], "A newer invalidation gets a fresh response")
        replies.removeFirst()(.success(2))
        XCTAssertEqual(delivered, 3, "Queued identical reads share one response")
        time += 1; timers.removeFirst()()
        XCTAssertEqual(starts.last, "page-two")
        replies.removeFirst()(.success(3))
        XCTAssertEqual(delivered, 4)
    }

    func testCatalogHintsSelectOnlyTheirHTTPResources() throws {
        for (resource, expected) in [
            ("agents", RemoteCatalogRefreshPlan(agentDeviceIds: ["desktop"])),
            ("models", RemoteCatalogRefreshPlan(inputDeviceIds: ["desktop"])),
            ("sessions", RemoteCatalogRefreshPlan(sessions: true))
        ] {
            let json = "{\"type\":\"catalog.changed\",\"deviceId\":\"desktop\",\"resource\":\"\(resource)\"}"
            guard case .invalidation(.catalog, let change) = try RemoteFrameCodec.decode(
                Data(json.utf8), maximumBytes: 4096
            ) else { return XCTFail("Expected catalog hint") }
            XCTAssertEqual(RemoteCatalogRefreshPlan.catalog(change), expected)
        }
        let json = #"{"type":"catalog.changed","deviceId":"desktop","sessionId":"session"}"#
        guard case .invalidation(.catalog, let change) = try RemoteFrameCodec.decode(
            Data(json.utf8), maximumBytes: 4096
        ) else { return XCTFail("Expected session catalog hint") }
        XCTAssertEqual(RemoteCatalogRefreshPlan.catalog(change), .init(sessionIdsByDevice: ["desktop": ["session"]]))
    }

    func testSessionHintsMergeWithoutCrossingDevicesOrDroppingLegacyRefresh() {
        var plan = RemoteCatalogRefreshPlan.catalog(.init(deviceId: "A", resource: nil, sessionId: "one"))
        plan.merge(.catalog(.init(deviceId: "A", resource: "sessions", sessionId: "two")))
        plan.merge(.catalog(.init(deviceId: "B", resource: nil, sessionId: "one")))
        XCTAssertEqual(plan.sessionIdsByDevice, ["A": ["one", "two"], "B": ["one"]])
        XCTAssertFalse(plan.sessions)
        plan.merge(.catalog(.init(deviceId: "A", resource: "sessions")))
        XCTAssertTrue(plan.sessions, "Older servers without session IDs still reconcile the full catalog")
    }

    func testIncompleteAndFutureCatalogHintsRetainFullReconciliation() {
        for change in [nil, RemoteCatalogChange(deviceId: nil, resource: "agents"),
                       .init(deviceId: "", resource: "models"),
                       .init(deviceId: "desktop", resource: "future-resource")] {
            XCTAssertTrue(RemoteCatalogRefreshPlan.catalog(change).fullRefresh)
        }
    }

    func testCatalogBurstIsDeduplicatedWithoutLosingDifferentResources() {
        var scheduled: [() -> Void] = []
        var delivered: [RemoteCatalogRefreshPlan] = []
        let coalescer = RemoteCatalogRefreshCoalescer(
            schedule: { scheduled.append($0) }, deliver: { delivered.append($0) }
        )
        for _ in 0..<100 {
            coalescer.enqueue(.init(sessions: true))
            coalescer.enqueue(.init(agentDeviceIds: ["desktop-a"]))
        }
        coalescer.enqueue(.init(agentDeviceIds: ["desktop-b"], inputDeviceIds: ["desktop-a"]))
        XCTAssertEqual(scheduled.count, 2, "Metadata promotes the slow window once; continuous hints never extend it")
        XCTAssertTrue(delivered.isEmpty)
        scheduled[0]()
        XCTAssertTrue(delivered.isEmpty, "Promoted slow timer is obsolete")
        scheduled[1]()
        XCTAssertEqual(delivered, [.init(sessions: true, agentDeviceIds: ["desktop-a", "desktop-b"],
                                        inputDeviceIds: ["desktop-a"])])
        coalescer.enqueue(.init(sessions: true))
        XCTAssertEqual(scheduled.count, 3)
        scheduled[2]()
        XCTAssertEqual(delivered.count, 2)
    }

    func testAccessOrReconcileHintCannotBeOverwrittenByCatalogHints() {
        for fullRefreshFirst in [true, false] {
            var scheduled: [() -> Void] = []
            var delivered: [RemoteCatalogRefreshPlan] = []
            let coalescer = RemoteCatalogRefreshCoalescer(
                schedule: { scheduled.append($0) }, deliver: { delivered.append($0) }
            )
            let plans: [RemoteCatalogRefreshPlan] = [.init(fullRefresh: true), .init(sessions: true)]
            for plan in fullRefreshFirst ? plans : plans.reversed() { coalescer.enqueue(plan) }
            for work in scheduled { work() }
            XCTAssertEqual(delivered.count, 1)
            XCTAssertTrue(delivered[0].fullRefresh)
        }
    }

    func testPromptHintsPreemptSessionDelayAndOldTimerCannotConsumeNextBatch() {
        var slow: [() -> Void] = [], prompt: [() -> Void] = []
        var delivered: [RemoteCatalogRefreshPlan] = []
        let coalescer = RemoteCatalogRefreshCoalescer(
            schedule: { slow.append($0) }, schedulePrompt: { prompt.append($0) },
            deliver: { delivered.append($0) })
        coalescer.enqueue(.init(sessionIdsByDevice: ["A": ["one"]]))
        XCTAssertEqual(slow.count, 1)
        XCTAssertTrue(prompt.isEmpty)
        coalescer.enqueue(.init(fullRefresh: true))
        XCTAssertEqual(prompt.count, 1)
        prompt[0]()
        XCTAssertTrue(delivered[0].fullRefresh)
        XCTAssertEqual(delivered[0].sessionIdsByDevice, ["A": ["one"]])
        coalescer.enqueue(.init(sessionIdsByDevice: ["B": ["two"]]))
        slow[0]()
        XCTAssertEqual(delivered.count, 1)
        slow[1]()
        XCTAssertEqual(delivered.last?.sessionIdsByDevice, ["B": ["two"]])
    }

    func testCatalogQueueDoesNotRetryNonRateLimitErrorsAndStopsDeliveryAfterCancel() {
        var reply: ((Result<Int, Error>) -> Void)?
        var timers: [() -> Void] = []
        var time: TimeInterval = 0
        var failures = 0
        let queue = RemoteCatalogRequestQueue<Int>(now: { time }, schedule: { _, work in timers.append(work) },
                                                   retryDelay: { _, _ in nil })
        queue.enqueue(key: "first", start: { reply = $0 }, completion: { _ in failures += 1 })
        reply?(.failure(URLError(.notConnectedToInternet)))
        XCTAssertEqual(failures, 1)
        XCTAssertTrue(timers.isEmpty)
        queue.enqueue(key: "next", start: { reply = $0 }, completion: { _ in queue.cancel() })
        queue.enqueue(key: "next", start: { _ in XCTFail("Should coalesce") }, completion: { _ in
            XCTFail("Cancellation during delivery must discard other callbacks")
        })
        time = 1; timers.removeFirst()()
        reply?(.success(1))
    }

    func testPauseOrScopeChangeDropsPendingBatchWithoutConsumingNewBatch() {
        var scheduled: [() -> Void] = []
        var delivered: [RemoteCatalogRefreshPlan] = []
        let coalescer = RemoteCatalogRefreshCoalescer(
            schedule: { scheduled.append($0) }, deliver: { delivered.append($0) }
        )
        coalescer.enqueue(.init(fullRefresh: true))
        coalescer.cancel()
        coalescer.enqueue(.init(agentDeviceIds: ["new-account-desktop"]))
        scheduled[0]()
        XCTAssertTrue(delivered.isEmpty)
        scheduled[1]()
        XCTAssertEqual(delivered, [.init(agentDeviceIds: ["new-account-desktop"])])
    }

    func testOutboundFramesUseTextJSON() throws {
        let frame = try RemoteFrameCodec.encode(RemoteCatalogSubscribeFrame(requestId: "sub_catalog"))
        guard case .string(let payload) = frame else {
            return XCTFail("Remote server accepts text JSON frames only")
        }
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any])
        XCTAssertEqual(object["type"] as? String, "subscribe")
        XCTAssertEqual(object["catalog"] as? Bool, true)
    }

    func testAckFrameUsesServerSessionAndSeqFields() throws {
        let frame = try RemoteFrameCodec.encode(RemoteAckFrame(sessionId: "session_01", seq: "105"))
        guard case .string(let payload) = frame else { return XCTFail("Expected text JSON") }
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(payload.utf8)) as? [String: Any])
        XCTAssertEqual(object["type"] as? String, "ack")
        XCTAssertEqual(object["sessionId"] as? String, "session_01")
        XCTAssertEqual(object["seq"] as? String, "105")
        XCTAssertNil(object["sessions"])
    }

    func testIndependentSubscriptionFramesAndPartialResults() throws {
        let frame = RemoteSessionSubscribeFrame(
            requestId: "request-1", isolateSessions: true,
            sessions: [.init(sessionId: "session-1", afterSeq: "12")]
        )
        let encoded = try JSONEncoder().encode(frame)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(object["isolateSessions"] as? Bool, true)

        let response = Data("{\"type\":\"subscribed\",\"requestId\":\"request-1\",\"catalog\":false,\"sessions\":[],\"failedSessions\":[{\"sessionId\":\"session-1\",\"code\":47014,\"reason\":\"SYNC_IN_PROGRESS\",\"details\":{\"retryAfterMs\":2000}}]}".utf8)
        guard case .subscribed(let ack) = try RemoteFrameCodec.decode(response, maximumBytes: 4_096) else {
            return XCTFail("Expected subscription result")
        }
        XCTAssertTrue(ack.sessions?.isEmpty == true)
        XCTAssertEqual(ack.failedSessions?.first?.sessionId, "session-1")
        XCTAssertEqual(ack.failedSessions?.first?.details?.retryAfterMs, 2000)

        let legacy = try JSONEncoder().encode(RemoteSessionSubscribeFrame(
            requestId: "request-2", isolateSessions: nil,
            sessions: [.init(sessionId: "session-1", afterSeq: "12")]
        ))
        let legacyObject = try XCTUnwrap(JSONSerialization.jsonObject(with: legacy) as? [String: Any])
        XCTAssertNil(legacyObject["isolateSessions"])
    }

    func testTicketRequiresUnexpiredSameOriginWSSURL() throws {
        let baseURL = URL(string: "https://remote.test")!
        let valid = RemoteConnectionTicket(
            wsUrl: "wss://remote.test/api/remote/v1/ws?ticket=single-use",
            expiresAt: "2099-09-11T01:00:00Z",
            protocolVersion: 1,
            projectionVersion: 4
        )
        XCTAssertEqual(
            try valid.validatedURL(baseURL: baseURL, requestedProjectionVersion: .v4).host,
            "remote.test"
        )

        let crossOrigin = RemoteConnectionTicket(
            wsUrl: "wss://other.test/api/remote/v1/ws?ticket=secret",
            expiresAt: "2099-09-11T01:00:00Z",
            protocolVersion: 1,
            projectionVersion: 4
        )
        XCTAssertThrowsError(try crossOrigin.validatedURL(
            baseURL: baseURL, requestedProjectionVersion: .v4
        ))

        let expired = RemoteConnectionTicket(
            wsUrl: "wss://remote.test/api/remote/v1/ws?ticket=secret",
            expiresAt: "2020-01-01T00:00:00Z",
            protocolVersion: 1,
            projectionVersion: 4
        )
        XCTAssertThrowsError(try expired.validatedURL(
            baseURL: baseURL, requestedProjectionVersion: .v4
        ))
    }

    func testProjectionTicketEncodingAndValidation() throws {
        let v1Data = try JSONEncoder().encode(RemoteConnectionTicketRequest(projectionVersion: .v1))
        let v1 = try XCTUnwrap(JSONSerialization.jsonObject(with: v1Data) as? [String: Any])
        XCTAssertNil(v1["projectionVersion"])

        let v4Data = try JSONEncoder().encode(RemoteConnectionTicketRequest(projectionVersion: .v4))
        let v4 = try XCTUnwrap(JSONSerialization.jsonObject(with: v4Data) as? [String: Any])
        XCTAssertEqual(v4["projectionVersion"] as? Int, 4)

        let ticket = RemoteConnectionTicket(
            wsUrl: "wss://remote.test/api/remote/v1/ws?ticket=single-use",
            expiresAt: "2099-09-11T01:00:00Z",
            protocolVersion: 1,
            projectionVersion: 4
        )
        XCTAssertNoThrow(try ticket.validatedURL(
            baseURL: URL(string: "https://remote.test")!,
            requestedProjectionVersion: .v4
        ))
        XCTAssertThrowsError(try ticket.validatedURL(
            baseURL: URL(string: "https://remote.test")!,
            requestedProjectionVersion: .v3
        ))
    }

    func testTicketDecodesMobileAdmissionHint() throws {
        let ticket = try JSONDecoder().decode(RemoteConnectionTicket.self, from: Data("""
        {"wsUrl":"wss://remote.test/api/remote/v1/ws?ticket=single-use","expiresAt":"2099-09-11T01:00:00Z","protocolVersion":1,"projectionVersion":4,"admissionHint":{"limitScope":"account_scope","limit":3,"current":3,"counts":{"active":2,"pending":0,"recovering":1,"closing":0},"managementAvailable":true}}
        """.utf8))
        XCTAssertEqual(ticket.admissionHint?.limit, 3)
        XCTAssertEqual(ticket.admissionHint?.counts.recovering, 1)
        XCTAssertEqual(ticket.admissionHint?.managementAvailable, true)
    }

    func testProjectionV5RequiresQuestionCapabilityAndFallsBackToV4() {
        XCTAssertEqual(
            RemoteProjectionPolicy.negotiate(
                serverVersions: [4, 5],
                serverCapabilities: ["reply_content_v1", "question_response_v1"]
            ),
            .v5
        )
        XCTAssertEqual(
            RemoteProjectionPolicy.negotiate(
                serverVersions: [4, 5], serverCapabilities: ["reply_content_v1"]
            ),
            .v4
        )
    }

    func testFrameCodecDecodesHelloAndInvalidations() throws {
        let hello = Data("{\"type\":\"hello\",\"protocolVersion\":1,\"projectionVersion\":4,\"connectionId\":\"connection\",\"connectionGeneration\":\"12\",\"heartbeatIntervalSeconds\":25,\"heartbeatTimeoutSeconds\":75,\"revalidateAt\":\"2099-09-11T01:00:00Z\",\"serverTime\":\"2026-09-11T00:00:00Z\"}".utf8)
        guard case .hello(let decoded) = try RemoteFrameCodec.decode(hello, maximumBytes: 4_096) else {
            return XCTFail("Expected hello")
        }
        XCTAssertEqual(decoded.connectionGeneration, "12")
        XCTAssertEqual(decoded.projectionVersion, 4)

        let changed = Data("{\"type\":\"device.changed\",\"deviceId\":\"private-id\"}".utf8)
        XCTAssertEqual(
            try RemoteFrameCodec.decode(changed, maximumBytes: 4_096),
            .invalidation(.device)
        )
    }

    func testFrameCodecRejectsOversizedAndMalformedFrames() {
        XCTAssertThrowsError(try RemoteFrameCodec.decode(Data(repeating: 0, count: 11), maximumBytes: 10))
        XCTAssertThrowsError(try RemoteFrameCodec.decode(Data("{}".utf8), maximumBytes: 10))
    }

    func testFrameCodecDecodesSessionResyncRequest() throws {
        let data = Data("{\"type\":\"resync.required\",\"sessionId\":\"private\",\"reason\":\"CURSOR_EXPIRED\",\"code\":47008}".utf8)
        guard case .resyncRequired(let request) = try RemoteFrameCodec.decode(data, maximumBytes: 4_096) else {
            return XCTFail("Expected session resync request")
        }
        XCTAssertEqual(request.reason, "CURSOR_EXPIRED")
        XCTAssertEqual(request.code, 47008)
    }

    func testFrameCodecDecodesInputPreparationUpdate() throws {
        let data = Data("{\"type\":\"input.preparation.updated\",\"preparationId\":\"prep\",\"status\":\"ready\",\"statusVersion\":\"3\"}".utf8)
        guard case .inputPreparationUpdated(let update) = try RemoteFrameCodec.decode(data, maximumBytes: 4_096) else {
            return XCTFail("Expected input preparation update")
        }
        XCTAssertEqual(update.preparationId, "prep")
        XCTAssertEqual(update.status, "ready")
        XCTAssertEqual(update.statusVersion, "3")
    }

    func testFrameCodecDecodesSessionDeletionUpdateWithoutExposingIdentifiersInType() throws {
        let data = Data("{\"type\":\"deletion.changed\",\"operationId\":\"operation-1\",\"stateVersion\":\"7\",\"deviceId\":\"desktop-1\"}".utf8)
        guard case .sessionDeletionUpdated(let update) = try RemoteFrameCodec.decode(
            data, maximumBytes: 4_096
        ) else {
            return XCTFail("Expected session deletion update")
        }
        XCTAssertEqual(update.operationId, "operation-1")
        XCTAssertEqual(update.stateVersion, "7")
        XCTAssertEqual(update.deviceId, "desktop-1")
    }

    func testReconnectPolicyUsesFullJitterWithThirtySecondCap() {
        XCTAssertEqual(RemoteReconnectPolicy.delay(attempt: 0, randomUnit: 0.5), 0.5)
        XCTAssertEqual(RemoteReconnectPolicy.delay(attempt: 4, randomUnit: 1), 16)
        XCTAssertEqual(RemoteReconnectPolicy.delay(attempt: 20, randomUnit: 1), 30)
        XCTAssertEqual(RemoteReconnectPolicy.delay(attempt: 2, randomUnit: -1), 0)
    }

    func testReconnectPolicyDoesNotCapLongerServerDelay() {
        XCTAssertEqual(
            RemoteReconnectPolicy.delay(attempt: 20, randomUnit: 1, serverDelayMs: 45_000),
            45
        )
        XCTAssertEqual(
            RemoteReconnectPolicy.delay(attempt: 4, randomUnit: 1, serverDelayMs: 5_000),
            16
        )
        XCTAssertEqual(
            RemoteReconnectPolicy.delay(attempt: 0, randomUnit: 0, serverDelayMs: -1),
            0
        )
    }
}
