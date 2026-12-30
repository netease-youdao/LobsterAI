import XCTest

final class RemoteCommandServiceTests: XCTestCase {
    private var directory: URL!
    private let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "mobile-device")

    override func setUp() {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }

    override func tearDown() {
        RemoteURLProtocolStub.reset()
        try? FileManager.default.removeItem(at: directory)
        super.tearDown()
    }

    func testInitialPermissionOmittedByDefaultAndPreservedOnRetry() throws {
        let expiry = RemoteCommandDate.string(Date().addingTimeInterval(30))
        for var request in [
            RemoteCommandRequest.createSession(deviceId: "desktop", text: "test", expiresAt: expiry),
            RemoteCommandRequest.preparedCreateSession(deviceId: "desktop", preparationId: "prep", inputDigest: "hash", expiresAt: expiry)
        ] {
            let original = try JSONEncoder().encode(request)
            XCTAssertFalse(String(decoding: original, as: UTF8.self).contains("initialPermissionPreset"))
            request.initialPermissionPreset = .readOnly
            let encoded = try JSONEncoder().encode(request)
            XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: encoded), request)
        }
    }

    func testPermissionChangePostsSessionOnlyAndAcceptsRunlessReceipt() throws {
        let request = RemoteCommandRequest.setPermissionPreset(deviceId: "desktop", sessionId: "session",
            controlVersion: "7", preset: .readOnly, expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
        let applied = expectation(description: "session permission applied")
        RemoteURLProtocolStub.install { incoming in
            XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands")
            XCTAssertEqual(incoming.httpMethod, "POST")
            let body = try RemoteURLProtocolStub.bodyData(for: incoming)
            XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: body), request)
            var receipt = try XCTUnwrap(JSONSerialization.jsonObject(with: self.appliedResponse(request)) as? [String: Any])
            var data = try XCTUnwrap(receipt["data"] as? [String: Any])
            data["runId"] = NSNull()
            data["result"] = ["outcome": "permission_applied"]
            receipt["data"] = data
            return .init(statusCode: 200, data: try JSONSerialization.data(withJSONObject: receipt))
        }
        let service = makeService()
        service.submit(request, maxTextBytes: 100, scope: scope,
                       user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().status, .applied)
            XCTAssertNil(try? result.get().runId)
            applied.fulfill()
        }
        wait(for: [applied], timeout: 4)
    }

    func testEarlyStopKeepsSameRequestAndRecoveryJoinsSubmission() throws {
        let request = cancelRequest()
        let firstPost = expectation(description: "first POST started")
        let submitted = expectation(description: "stop applied")
        let recovered = expectation(description: "recovery joined stop")
        var bodies: [Data] = []
        var queries = 0
        RemoteURLProtocolStub.install { incoming in
            if incoming.httpMethod != "POST" {
                queries += 1
                return .init(statusCode: 404, data: Data("{\"code\":47016,\"message\":\"missing\"}".utf8))
            }
            bodies.append(try RemoteURLProtocolStub.bodyData(for: incoming))
            if bodies.count == 1 {
                firstPost.fulfill()
                return .init(statusCode: 400, data: Data("{\"code\":47019,\"message\":\"Unknown run\"}".utf8), delay: 0.2)
            }
            return .init(statusCode: 200, data: try self.appliedResponse(request))
        }
        let service = makeService()
        service.submit(request, maxTextBytes: 100, scope: scope,
                       user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().status, .applied)
            submitted.fulfill()
        }
        wait(for: [firstPost], timeout: 2)
        service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
                                  localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().first?.status, .applied)
            recovered.fulfill()
        }
        wait(for: [submitted, recovered], timeout: 4)
        XCTAssertEqual(bodies.count, 2)
        XCTAssertEqual(bodies.first, bodies.last, "Retry must retain commandId, runId and expiration")
        XCTAssertEqual(queries, 0, "Recovery must not query an in-flight POST and repost on 404")
    }

    func testVersionedStopRetainsProtocolAndExactBodyAcrossRetryAndStoreReopen() throws {
        let request = RemoteCommandRequest.cancelRun(deviceId: "desktop", sessionId: "session",
            runId: "starting-run", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)), controlVersion: "8")
        XCTAssertTrue(RemoteCommandService.isValid(request, maxTextBytes: 100))
        let body = try RemoteCommandCodec.encode(request)
        let pending = RemotePendingCommand(request: request, requestBody: body,
            bodyHash: RemoteCommandCodec.hash(body), status: .submitting, response: nil,
            firstSubmittedAt: Date(), nextReconcileAt: nil, updatedAt: Date())
        let stored = expectation(description: "versioned stop persisted")
        var store: RemoteStore? = RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite"))
        store?.persistCommand(pending, scope: scope) { result in
            XCTAssertNotNil(try? result.get())
            stored.fulfill()
        }
        wait(for: [stored], timeout: 2)
        store = nil
        var postBodies: [Data] = []
        RemoteURLProtocolStub.install { incoming in
            if incoming.httpMethod == "GET" {
                XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands/\(request.commandId)")
                return .init(statusCode: 404, data: Data("{\"code\":47016,\"message\":\"missing\"}".utf8))
            }
            XCTAssertEqual(incoming.url?.path, "/api/remote/v4/sessions/session/run-cancellations")
            let posted = try RemoteURLProtocolStub.bodyData(for: incoming)
            postBodies.append(posted)
            let fields = try XCTUnwrap(JSONSerialization.jsonObject(with: posted) as? [String: String])
            XCTAssertEqual(fields, ["commandId": request.commandId, "deviceId": "desktop", "runId": "starting-run",
                                    "expectedControlVersion": "8", "expiresAt": request.expiresAt])
            if postBodies.count == 1 {
                return .init(statusCode: 400, data: Data("{\"code\":47019,\"message\":\"Unknown run\"}".utf8))
            }
            return .init(statusCode: 200, data: try self.appliedResponse(request))
        }
        let service = makeService()
        let recovered = expectation(description: "versioned stop recovered")
        service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().first?.status, .applied)
                recovered.fulfill()
            }
        wait(for: [recovered], timeout: 4)
        XCTAssertEqual(postBodies.count, 2)
        XCTAssertEqual(postBodies.first, postBodies.last)
    }

    func testRecoveryPublishesPersistedRejectionInsteadOfStaleSubmittingState() {
        let request = cancelRequest()
        let firstPost = expectation(description: "POST started")
        let submitted = expectation(description: "rejection returned")
        let recovered = expectation(description: "terminal state recovered")
        var posts = 0
        var queries = 0
        RemoteURLProtocolStub.install { incoming in
            if incoming.httpMethod == "POST" {
                posts += 1
                firstPost.fulfill()
                return .init(statusCode: 400, data: Data("{\"code\":47019,\"message\":\"Invalid expiresAt\"}".utf8), delay: 0.2)
            }
            queries += 1
            return .init(statusCode: 404, data: Data("{\"code\":47016,\"message\":\"missing\"}".utf8))
        }
        let service = makeService()
        service.submit(request, maxTextBytes: 100, scope: scope,
                       user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
            if case .success = result { XCTFail("Expected rejection") }
            submitted.fulfill()
        }
        wait(for: [firstPost], timeout: 2)
        service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
                                  localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().first?.status, .rejected)
            recovered.fulfill()
        }
        wait(for: [submitted, recovered], timeout: 3)
        XCTAssertEqual(posts, 1)
        XCTAssertEqual(queries, 0)
    }

    func testOnlyUnknownRunStopRejectionCanRetryWithinOriginalLifetime() throws {
        let started = Date()
        var pending = try pendingCommand(started: started)
        let unknown = RemoteAPIError.server(status: 400, code: 47019, message: "Unknown run", details: nil)
        XCTAssertEqual(RemoteCommandService.missingRunRetryDelay(pending: pending, error: unknown, attempt: 0, now: started), 0.5)
        XCTAssertNil(RemoteCommandService.missingRunRetryDelay(pending: pending, error: unknown, attempt: 5, now: started.addingTimeInterval(24)))
        XCTAssertNil(RemoteCommandService.missingRunRetryDelay(pending: pending, error: unknown, attempt: 12, now: started))
        XCTAssertNil(RemoteCommandService.missingRunRetryDelay(pending: pending,
            error: .server(status: 400, code: 47019, message: "Invalid expiresAt", details: nil), attempt: 0, now: started))
        XCTAssertNil(RemoteCommandService.missingRunRetryDelay(pending: pending,
            error: .transport(URLError(.timedOut)), attempt: 0, now: started))
        pending.firstSubmittedAt = nil
        XCTAssertNil(RemoteCommandService.missingRunRetryDelay(pending: pending, error: unknown, attempt: 0, now: started))
    }

    func testLateRecoveryCannotReviveRejectedStop() throws {
        let stale = try pendingCommand(started: Date())
        var rejected = stale
        rejected.status = .rejected
        XCTAssertEqual(RemoteCommandReducer.mergeLocal(stale, into: rejected).status, .rejected)
        XCTAssertEqual(RemoteCommandReducer.mergeLocal(rejected, into: stale).status, .rejected)
    }

    func testNewTaskAndAnotherStopProceedWhileOldStopWaitsForRun() throws {
        let oldStop = cancelRequest()
        let newTask = RemoteCommandRequest.createSession(deviceId: "desktop", text: "new task",
            expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(120)))
        let otherStop = RemoteCommandRequest.cancelRun(deviceId: "desktop", sessionId: "other-session",
            runId: "other-run", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
        let firstPost = expectation(description: "old stop started")
        let oldFinished = expectation(description: "old stop finished")
        let newFinished = expectation(description: "new task finished independently")
        let otherFinished = expectation(description: "other stop finished independently")
        var oldBodies: [Data] = []
        var oldCompleted = false
        RemoteURLProtocolStub.install { incoming in
            let body = try RemoteURLProtocolStub.bodyData(for: incoming)
            let decoded = try JSONDecoder().decode(RemoteCommandRequest.self, from: body)
            if decoded.commandId == oldStop.commandId {
                oldBodies.append(body)
                if oldBodies.count == 1 {
                    firstPost.fulfill()
                    return .init(statusCode: 400,
                        data: Data("{\"code\":47019,\"message\":\"Unknown run\"}".utf8), delay: 0.2)
                }
            }
            return .init(statusCode: 200, data: try self.appliedResponse(decoded))
        }
        let service = makeService()
        service.submit(oldStop, maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().runId, "starting-run")
                oldCompleted = true
                oldFinished.fulfill()
            }
        wait(for: [firstPost], timeout: 2)
        service.submit(newTask, maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().commandId, newTask.commandId)
                XCTAssertFalse(oldCompleted, "A stop must not serialize creation of another task")
                newFinished.fulfill()
            }
        service.submit(otherStop, maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().runId, "other-run")
                XCTAssertFalse(oldCompleted)
                otherFinished.fulfill()
            }
        wait(for: [newFinished, otherFinished, oldFinished], timeout: 4)
        XCTAssertEqual(oldBodies.count, 2)
        XCTAssertEqual(oldBodies.first, oldBodies.last, "New tasks must never retarget an old stop")
    }

    func testInvalidationPreventsDelayedStopFromReachingNextAccount() {
        let firstPost = expectation(description: "old account POST")
        let completed = expectation(description: "invalidated completion")
        completed.isInverted = true
        var posts = 0
        RemoteURLProtocolStub.install { _ in
            posts += 1
            firstPost.fulfill()
            return .init(statusCode: 400, data: Data("{\"code\":47019,\"message\":\"Unknown run\"}".utf8))
        }
        let service = makeService()
        service.submit(cancelRequest(), maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { _ in completed.fulfill() }
        wait(for: [firstPost], timeout: 2)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { service.invalidate() }
        wait(for: [completed], timeout: 1)
        XCTAssertEqual(posts, 1)
    }

    func testCoalescingDoesNotAcceptChangedBodyForSameCommandId() {
        let request = cancelRequest()
        let changed = RemoteCommandRequest(commandId: request.commandId, type: .cancelRun,
            deviceId: request.deviceId, sessionId: "different-session", expectedControlVersion: nil,
            expiresAt: request.expiresAt, payload: .cancelRun(runId: "different-run"))
        let started = expectation(description: "original POST")
        let finished = expectation(description: "original completed")
        let conflict = expectation(description: "changed request rejected")
        var posts = 0
        RemoteURLProtocolStub.install { _ in
            posts += 1
            started.fulfill()
            return .init(statusCode: 200, data: try self.appliedResponse(request), delay: 0.2)
        }
        let service = makeService()
        service.submit(request, maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().runId, "starting-run")
                finished.fulfill()
            }
        wait(for: [started], timeout: 2)
        service.submit(changed, maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                guard case .failure(let error) = result,
                      case RemoteStoreError.commandConflict = error else {
                    XCTFail("Changed command body must retain the existing conflict protection")
                    conflict.fulfill()
                    return
                }
                conflict.fulfill()
            }
        wait(for: [conflict, finished], timeout: 2)
        XCTAssertEqual(posts, 1)
    }

    func testInvalidatedRecoveryReleasesServiceAndDoesNotPublishStaleResults() {
        let started = expectation(description: "POST started")
        let released = expectation(description: "recovery invalidated")
        let callback = expectation(description: "no stale callback")
        callback.isInverted = true
        RemoteURLProtocolStub.install { _ in
            started.fulfill()
            return .init(statusCode: 400, data: Data("{\"code\":47019,\"message\":\"Unknown run\"}".utf8), delay: 0.3)
        }
        var service: RemoteCommandService? = makeService()
        weak var weakService = service
        service?.submit(cancelRequest(), maxTextBytes: 100, scope: scope,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { _ in callback.fulfill() }
        wait(for: [started], timeout: 2)
        service?.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice) { _ in callback.fulfill() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            service?.invalidate()
            service = nil
            released.fulfill()
        }
        wait(for: [released, callback], timeout: 0.8)
        XCTAssertNil(weakService, "Cancelled recovery must not retain the command service")
    }

    func testPreviouslyPersistedStopRecoversWithOriginalBodyAfterReopeningStore() throws {
        let pending = try pendingCommand(started: Date().addingTimeInterval(-3))
        let stored = expectation(description: "legacy pending stop stored")
        var store: RemoteStore? = RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite"))
        store?.persistCommand(pending, scope: scope) { result in
            XCTAssertNotNil(try? result.get())
            stored.fulfill()
        }
        wait(for: [stored], timeout: 2)
        store = nil
        var methods: [String] = []
        RemoteURLProtocolStub.install { request in
            methods.append(request.httpMethod ?? "")
            if request.httpMethod == "GET" {
                return .init(statusCode: 404, data: Data("{\"code\":47016,\"message\":\"missing\"}".utf8))
            }
            XCTAssertEqual(request.url?.path, "/api/remote/v1/commands")
            XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), pending.requestBody)
            return .init(statusCode: 200, data: try self.appliedResponse(pending.request))
        }
        let service = makeService()
        let recovered = expectation(description: "stored stop recovered")
        service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().first?.status, .applied)
                recovered.fulfill()
            }
        wait(for: [recovered], timeout: 3)
        XCTAssertEqual(methods, ["GET", "POST"])
    }

    func testStaleLocalRejectionCannotEraseConfirmedStopReceipt() throws {
        var confirmed = try pendingCommand(started: Date())
        confirmed.response = try JSONDecoder().decode(RemoteCommandEnvelopeForTest.self,
            from: appliedResponse(confirmed.request)).data
        confirmed.status = .applied
        var stale = confirmed
        stale.response = nil
        stale.status = .rejected
        XCTAssertEqual(RemoteCommandReducer.mergeLocal(stale, into: confirmed).status, .applied)
    }

    func testServerReceiptCanResolvePreviouslyLocalRejection() throws {
        var rejected = try pendingCommand(started: Date())
        rejected.status = .rejected
        var accepted = rejected
        let data = try JSONSerialization.jsonObject(with: appliedResponse(rejected.request)) as! [String: Any]
        var response = data["data"] as! [String: Any]
        response["status"] = "accepted"
        accepted.response = try JSONDecoder().decode(RemoteCommand.self,
            from: JSONSerialization.data(withJSONObject: response))
        accepted.status = .accepted
        XCTAssertEqual(RemoteCommandReducer.mergeLocal(accepted, into: rejected).status, .accepted)
    }

    func testTimeoutAndMissingReceiptNeverRepostLaunchOrContinuation() throws {
        let expiry = RemoteCommandDate.string(Date().addingTimeInterval(55))
        for request in [
            RemoteCommandRequest.createSession(deviceId: "desktop", text: "start", expiresAt: expiry),
            RemoteCommandRequest.sendMessage(deviceId: "desktop", sessionId: "session", controlVersion: "9",
                                             text: "next", expiresAt: expiry)
        ] {
            var methods: [String] = []
            RemoteURLProtocolStub.install { incoming in
                methods.append(incoming.httpMethod ?? "")
                if incoming.httpMethod == "POST" {
                    return .init(statusCode: 500, data: Data(#"{"code":-1,"message":"uncertain"}"#.utf8))
                }
                XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands/\(request.commandId)")
                return .init(statusCode: 404, data: Data(#"{"code":47016,"message":"missing"}"#.utf8))
            }
            let submitted = expectation(description: "keep original identity")
            let service = makeService()
            service.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                           localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().status, .reconciling)
                XCTAssertEqual(try? result.get().commandId, request.commandId)
                submitted.fulfill()
            }
            wait(for: [submitted], timeout: 4)
            let reopened = makeService()
            let recovered = expectation(description: "restart honors persisted deadline")
            reopened.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                            localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().status, .reconciling)
                recovered.fulfill()
            }
            withExtendedLifetime(reopened) { wait(for: [recovered], timeout: 4) }
            XCTAssertEqual(methods, ["POST", "GET"])
        }
    }

    func testAcceptedLaunchSurvivesMissingReceiptAndStaleLocalWrites() throws {
        let request = RemoteCommandRequest.createSession(deviceId: "desktop", text: "start",
            expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(55)))
        let body = try RemoteCommandCodec.encode(request)
        let original = RemotePendingCommand(request: request, requestBody: body,
            bodyHash: RemoteCommandCodec.hash(body), status: .submitting, response: nil,
            firstSubmittedAt: Date(), nextReconcileAt: nil, updatedAt: Date())
        let applied = try JSONDecoder().decode(RemoteCommandEnvelopeForTest.self, from: appliedResponse(request)).data
        let accepted = RemoteCommand(commandId: request.commandId, type: request.type, deviceId: request.deviceId,
            sessionId: applied.sessionId, runId: applied.runId, status: "accepted", statusVersion: "1",
            acceptedAt: applied.acceptedAt, updatedAt: applied.updatedAt, expiresAt: request.expiresAt, result: nil, error: nil)
        let pending = RemoteCommandReducer.merge(accepted, into: original)
        let store = RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite"))
        let saved = expectation(description: "accepted")
        store.persistCommand(pending, scope: scope) { _ in saved.fulfill() }
        wait(for: [saved], timeout: 3)
        var methods: [String] = []
        RemoteURLProtocolStub.install { incoming in
            methods.append(incoming.httpMethod ?? "")
            return .init(statusCode: 404, data: Data(#"{"code":47016,"message":"missing"}"#.utf8))
        }
        let service = makeService()
        let recovered = expectation(description: "accepted identity retained")
        service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
                                  localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().first?.response, accepted)
            recovered.fulfill()
        }
        withExtendedLifetime(service) { wait(for: [recovered], timeout: 4) }
        XCTAssertEqual(methods, ["GET"])
        let committed = expectation(description: "confirmed result wins over stale snapshots")
        committed.expectedFulfillmentCount = 4
        var rejected = original
        rejected.status = .rejected
        for command in [RemoteCommandReducer.merge(applied, into: pending), pending, rejected] {
            store.updateCommand(command, scope: scope) { result in
                XCTAssertEqual(try? result.get().response, applied)
                committed.fulfill()
            }
        }
        store.loadCommand(commandId: request.commandId, scope: scope) { result in
            XCTAssertEqual(try? result.get()?.status, .applied)
            committed.fulfill()
        }
        wait(for: [committed], timeout: 4)
    }

    func testOnlyKnownUnacknowledgedUnexpiredStopCanRetryOnCommandNotFound() throws {
        let now = Date()
        let stop = try pendingCommand(started: now)
        let missing = RemoteAPIError.server(status: 404, code: 47016, message: "", details: nil)
        XCTAssertTrue(RemoteCommandService.canRetryStop(stop, after: missing, now: now))
        for code in [-1, 47002, 47000, 47019] {
            XCTAssertFalse(RemoteCommandService.canRetryStop(stop,
                after: .server(status: 404, code: code, message: "", details: nil), now: now))
        }
        for status: RemoteLocalCommandStatus in [.accepted, .received, .applied, .reconciling, .rejected, .expired] {
            var advanced = stop
            advanced.status = status
            XCTAssertFalse(RemoteCommandService.canRetryStop(advanced, after: missing, now: now))
        }
        XCTAssertFalse(RemoteCommandService.canRetryStop(stop, after: missing, now: now.addingTimeInterval(26)))
        XCTAssertFalse(RemoteCommandService.canRetryStop(stop, after: missing, now: now.addingTimeInterval(-5)))
    }

    func testUnrelatedOrRegressingReceiptCannotChangeCommandIdentity() throws {
        let pending = try pendingCommand(started: Date())
        let valid = try JSONDecoder().decode(RemoteCommandEnvelopeForTest.self, from: appliedResponse(pending.request)).data
        let applied = RemoteCommandReducer.merge(valid, into: pending)
        for (key, value) in [("type", "send_message"), ("deviceId", "other"), ("sessionId", "other"),
                             ("runId", "other"), ("statusVersion", "-1"), ("commandId", "other")] {
            var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(valid)) as? [String: Any])
            fields[key] = value
            let invalid = try JSONDecoder().decode(RemoteCommand.self, from: JSONSerialization.data(withJSONObject: fields))
            XCTAssertEqual(RemoteCommandReducer.merge(invalid, into: pending), pending)
        }
        let later = RemoteCommand(commandId: valid.commandId, type: valid.type, deviceId: valid.deviceId,
            sessionId: valid.sessionId, runId: valid.runId, status: "expired", statusVersion: "4",
            acceptedAt: nil, updatedAt: valid.updatedAt, expiresAt: valid.expiresAt, result: nil, error: nil)
        XCTAssertEqual(RemoteCommandReducer.merge(later, into: applied), applied)
    }

    func testRateLimitAndBusyReceiptBackoffSurvivesRestartAndRepeatedRecovery() throws {
        let store = RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite"))
        let saved = expectation(description: "seed commands")
        saved.expectedFulfillmentCount = 8
        for _ in 0..<8 {
            let command = try pendingCommand(started: Date())
            store.persistCommand(command, scope: scope) { _ in saved.fulfill() }
        }
        wait(for: [saved], timeout: 5)
        var methods: [String] = []
        let lock = NSLock()
        RemoteURLProtocolStub.install { incoming in
            lock.lock()
            defer { lock.unlock() }
            methods.append(incoming.httpMethod ?? "")
            let busy = methods.count.isMultiple(of: 2)
            let data = Data("""
            {"code":\(busy ? 47003 : 47011),"message":"busy","data":{"retryAfterMs":31000}}
            """.utf8)
            return .init(statusCode: busy ? 503 : 429, data: data, delay: 0.05)
        }
        let start = Date()
        for _ in 0..<3 {
            let service = makeService()
            let done = expectation(description: "recovery")
            service.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
                                      localDevice: RemoteTestFixture.localDevice) { result in
                let commands = (try? result.get()) ?? []
                XCTAssertEqual(commands.count, 8)
                XCTAssertTrue(commands.allSatisfy { ($0.nextReconcileAt?.timeIntervalSince(start) ?? 0) >= 31 })
                done.fulfill()
            }
            withExtendedLifetime(service) { wait(for: [done], timeout: 6) }
        }
        XCTAssertEqual(methods, Array(repeating: "GET", count: 8))
    }

    func testNoCredentialBeforeFirstDispatchPreservesDraftUntilExplicitRetry() throws {
        let auth = RemoteAuthStub()
        auth.accessTokens = [.failure(URLError(.notConnectedToInternet))]
        let service = RemoteCommandService(api: RemoteAPIClient(baseURL: URL(string: "https://remote.test")!,
            session: RemoteURLProtocolStub.session()), auth: auth,
            store: RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite")))
        let request = RemoteCommandRequest.createSession(deviceId: "desktop", text: "draft",
            expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(55)))
        var methods: [String] = []
        let response = try appliedResponse(request)
        RemoteURLProtocolStub.install { incoming in
            methods.append(incoming.httpMethod ?? "")
            return .init(statusCode: 200, data: response)
        }
        let failed = expectation(description: "missing token")
        service.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                       localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertNil(try? result.get())
            failed.fulfill()
        }
        wait(for: [failed], timeout: 3)
        let reopened = makeService()
        let recovered = expectation(description: "never submitted")
        reopened.recoverUnresolved(scope: scope, user: RemoteTestFixture.user,
                                   localDevice: RemoteTestFixture.localDevice) { result in
            XCTAssertEqual(try? result.get().first?.status, .queuedLocal)
            XCTAssertNil(try? result.get().first?.firstSubmittedAt)
            recovered.fulfill()
        }
        wait(for: [recovered], timeout: 3)
        XCTAssertTrue(methods.isEmpty)
        let readOnly = expectation(description: "missing control cannot launch a queued draft")
        reopened.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                        localDevice: RemoteTestFixture.localDevice, mode: .receiptOnly) { result in
            XCTAssertNil(try? result.get())
            readOnly.fulfill()
        }
        wait(for: [readOnly], timeout: 3)
        XCTAssertTrue(methods.isEmpty)
        let explicit = expectation(description: "first explicit dispatch")
        reopened.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                        localDevice: RemoteTestFixture.localDevice, mode: .resumeUnsent) { result in
            XCTAssertEqual(try? result.get().status, .applied)
            explicit.fulfill()
        }
        wait(for: [explicit], timeout: 3)
        XCTAssertEqual(methods, ["POST"])
    }

    func testOneDraftAcrossApprovalHistoryInputConflictAndUncertainContinuationSendsOnlyOnce() throws {
        let db = directory.appendingPathComponent("test.sqlite")
        let store = RemoteStore(databaseURL: db)
        let fixture = try RemoteSessionModelsTests.snapshot()
        let session = fixture.session
        let draft = RemoteDraft(deviceId: session.deviceId, sessionKey: session.sessionId, text: "follow up", updatedAt: Date())
        store.saveDraft(draft, scope: scope)
        func checkDraft(_ expected: String?) {
            let loaded = expectation(description: "draft")
            store.loadDraft(deviceId: draft.deviceId, sessionKey: draft.sessionKey, scope: scope) { result in
                if case .failure = result { XCTFail("Unreadable draft") }
                XCTAssertEqual(try? result.get()?.text, expected)
                loaded.fulfill()
            }
            wait(for: [loaded], timeout: 5)
        }
        let approval = try RemoteSessionModelsTests.approval(resolution: nil)
        func project(_ version: String, pending: Bool) throws -> RemoteSessionCache {
            let run = RemoteSessionRun(runId: approval.runId, status: pending ? "running" : "succeeded",
                                       statusVersion: version, startedAt: nil, finishedAt: nil, error: nil)
            let snapshot = RemoteSessionSnapshot(
                session: session.replacing(run: run, controlVersion: version), snapshotSeq: "1" + version,
                messages: .init(items: [], beforeCursor: pending ? "older" : nil),
                tools: [], toolsNextCursor: nil, pendingApprovals: pending ? [approval] : [],
                approvalsNextCursor: nil, pendingQuestions: [], questionsNextCursor: nil, serverTime: fixture.serverTime
            )
            let saved = expectation(description: "projection committed")
            var value: RemoteSessionCache?
            store.replaceSessionSnapshot(snapshot, scope: scope) { result in
                value = try? result.get()
                saved.fulfill()
            }
            wait(for: [saved], timeout: 5)
            return try XCTUnwrap(value)
        }
        let blocked = try project("1", pending: true)
        XCTAssertTrue(blocked.approvals.contains { $0.isPendingForDisplay(currentRun: blocked.session.run) })
        checkDraft(draft.text)
        var history = RemoteHistoryPagination()
        XCTAssertEqual(history.retryDelay(now: 100), 2)
        XCTAssertGreaterThan(history.retryRemaining(now: 101), 0)
        let conflict = RemoteInputVersionConflict(sessionId: draft.sessionKey, deviceId: draft.deviceId,
            inputVersion: "0", controlVersion: blocked.session.controlVersion)
        XCTAssertFalse(conflict.resolved(by: blocked.session))
        checkDraft(draft.text)
        let ready = try project("2", pending: false)
        XCTAssertFalse(ready.approvals.contains { $0.isPendingForDisplay(currentRun: ready.session.run) })
        XCTAssertTrue(history.didLoad(cursor: try XCTUnwrap(blocked.messagesBeforeCursor), next: "last"))
        XCTAssertFalse(history.didLoad(cursor: "last", next: nil))
        XCTAssertFalse(history.isBlocked)
        XCTAssertEqual(history.retryRemaining(now: 102), 0)
        XCTAssertTrue(conflict.resolved(by: ready.session))
        checkDraft(draft.text)

        let request = RemoteCommandRequest.sendMessage(deviceId: draft.deviceId, sessionId: draft.sessionKey,
            controlVersion: ready.session.controlVersion, text: draft.text,
            expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(55)))
        let response = try appliedResponse(request)
        var methods: [String] = []
        RemoteURLProtocolStub.install { incoming in
            methods.append(incoming.httpMethod ?? "")
            if incoming.httpMethod == "POST" {
                let body = try RemoteURLProtocolStub.bodyData(for: incoming)
                XCTAssertEqual(try JSONDecoder().decode(RemoteCommandRequest.self, from: body), request)
                return .init(statusCode: 500, data: Data(#"{"code":-1,"message":"uncertain"}"#.utf8))
            }
            XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands/\(request.commandId)")
            if methods.count == 2 {
                return .init(statusCode: 429, data: Data(#"{"code":47011,"data":{"retryAfterMs":2100}}"#.utf8))
            }
            return .init(statusCode: 200, data: response)
        }
        let service = makeService()
        let submitted = expectation(description: "repeated submit joins original")
        submitted.expectedFulfillmentCount = 2
        var deadline: Date?
        for _ in 0..<2 {
            service.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                           localDevice: RemoteTestFixture.localDevice) { result in
                XCTAssertEqual(try? result.get().status, .reconciling)
                deadline = try? result.get().nextReconcileAt
                submitted.fulfill()
            }
        }
        wait(for: [submitted], timeout: 5)
        checkDraft(draft.text)
        let reopened = makeService()
        func recover(_ status: RemoteLocalCommandStatus) throws -> RemotePendingCommand {
            let done = expectation(description: "recover original")
            var value: RemotePendingCommand?
            reopened.recoverUnresolved(scope: scope, user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) {
                value = try? $0.get().first
                done.fulfill()
            }
            wait(for: [done], timeout: 5)
            XCTAssertEqual(value?.status, status)
            XCTAssertEqual(value?.commandId, request.commandId)
            return try XCTUnwrap(value)
        }
        _ = try recover(.reconciling)
        XCTAssertEqual(methods, ["POST", "GET"])
        checkDraft(draft.text)
        let retry = expectation(description: "respect server delay")
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, try XCTUnwrap(deadline).timeIntervalSinceNow) + 0.05) {
            retry.fulfill()
        }
        wait(for: [retry], timeout: 6)
        let applied = try recover(.applied)
        checkDraft(draft.text)
        store.deleteSubmittedDraft(for: applied, text: draft.text, scope: scope)
        checkDraft(nil)
        XCTAssertEqual(methods, ["POST", "GET", "GET"])
    }

    func testOrphanedInputOnlyChecksTheOriginalReceiptAndCannotBeReposted() throws {
        let request = RemoteCommandRequest.preparedCreateSession(deviceId: "desktop",
            preparationId: UUID().uuidString, inputDigest: String(repeating: "a", count: 64),
            expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(55)))
        var methods: [String] = []
        RemoteURLProtocolStub.install { incoming in
            methods.append(incoming.httpMethod ?? "")
            XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands/\(request.commandId)")
            return .init(statusCode: 404, data: Data(#"{"code":47016,"message":"missing"}"#.utf8))
        }
        for mode: RemoteCommandService.Submission in [.resumeUnsent, .receiptOnly, .new] {
            let service = makeService()
            let done = expectation(description: "orphaned input stays pending")
            service.submit(request, maxTextBytes: 100, scope: scope, user: RemoteTestFixture.user,
                           localDevice: RemoteTestFixture.localDevice, mode: mode) { result in
                XCTAssertEqual(try? result.get().status, .reconciling)
                done.fulfill()
            }
            withExtendedLifetime(service) { wait(for: [done], timeout: 4) }
        }
        XCTAssertEqual(methods, ["GET"])
    }

    func testAppliedMessageRefreshIsReadOnlyAndCoalescedAcrossReceiptAndReconciliation() throws {
        var gate = RemoteMessageRefreshGate()
        let request = RemoteCommandRequest.sendMessage(deviceId: "desktop", sessionId: "session",
            controlVersion: "7", text: "fixture", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
        let applied = try appliedResponse(request)
        var envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: applied) as? [String: Any])
        var receipt = try XCTUnwrap(envelope["data"] as? [String: Any])
        receipt["status"] = "accepted"
        receipt["statusVersion"] = "1"
        receipt["runId"] = NSNull()
        envelope["data"] = receipt
        let accepted = try JSONSerialization.data(withJSONObject: envelope)
        var methods: [String] = []
        RemoteURLProtocolStub.install { incoming in
            methods.append(incoming.httpMethod ?? "")
            if incoming.httpMethod == "POST" { return .init(statusCode: 200, data: accepted) }
            XCTAssertEqual(incoming.url?.path, "/api/remote/v1/commands/\(request.commandId)")
            return .init(statusCode: 200, data: applied)
        }
        let service = makeService()
        let submitted = expectation(description: "initial acknowledgement")
        var result: RemotePendingCommand?
        service.submit(request, maxTextBytes: 100, scope: scope,
                       user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { reply in
            result = try? reply.get()
            submitted.fulfill()
        }
        wait(for: [submitted], timeout: 4)
        var command = try XCTUnwrap(result)
        func plan(session: String = "session", device: String = "desktop", generation: Int = 1,
                  projected: Bool = false, pending: Bool = false) -> RemoteMessageRefreshGate.Plan {
            gate.plan(command, sessionId: session, deviceId: device, generation: generation,
                      projected: projected, readPending: pending)
        }
        XCTAssertEqual(command.status, .accepted)
        XCTAssertEqual(plan(), .delayed)
        let reconciled = expectation(description: "applied acknowledgement")
        service.reconcile(command, scope: scope, user: RemoteTestFixture.user,
                          localDevice: RemoteTestFixture.localDevice) { reply in
            result = try? reply.get()
            reconciled.fulfill()
        }
        wait(for: [reconciled], timeout: 4)
        command = try XCTUnwrap(result)
        XCTAssertEqual(command.status, .applied)
        XCTAssertEqual(methods, ["POST", "GET"])
        XCTAssertEqual(plan(session: "other"), .none)
        XCTAssertEqual(plan(device: "other"), .none)
        XCTAssertEqual(plan(), .immediateAndDelayed)
        XCTAssertEqual(plan(), .none)
        XCTAssertEqual(plan(generation: 2, projected: true), .delayed)
        XCTAssertEqual(plan(generation: 3, pending: true), .delayed)
        XCTAssertEqual(plan(generation: 3), .none)
    }

    private struct RemoteCommandEnvelopeForTest: Decodable {
        let data: RemoteCommand
    }

    private func cancelRequest() -> RemoteCommandRequest {
        .cancelRun(deviceId: "desktop", sessionId: "session", runId: "starting-run",
                   expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
    }

    private func pendingCommand(started: Date) throws -> RemotePendingCommand {
        let request = cancelRequest()
        let body = try RemoteCommandCodec.encode(request)
        return RemotePendingCommand(request: request, requestBody: body,
            bodyHash: RemoteCommandCodec.hash(body), status: .submitting, response: nil,
            firstSubmittedAt: started, nextReconcileAt: nil, updatedAt: started)
    }

    private func appliedResponse(_ request: RemoteCommandRequest) throws -> Data {
        let runId: String
        if case .cancelRun(let value) = request.payload { runId = value } else { runId = "new-run" }
        return try JSONSerialization.data(withJSONObject: ["code": 0, "data": [
            "commandId": request.commandId, "type": request.type.rawValue, "deviceId": request.deviceId,
            "sessionId": request.sessionId ?? "new-session", "runId": runId, "status": "applied", "statusVersion": "3",
            "acceptedAt": RemoteCommandDate.string(Date()), "updatedAt": RemoteCommandDate.string(Date()),
            "expiresAt": request.expiresAt
        ]])
    }

    private func makeService() -> RemoteCommandService {
        RemoteCommandService(api: RemoteAPIClient(baseURL: URL(string: "https://remote.test")!,
            session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub(),
            store: RemoteStore(databaseURL: directory.appendingPathComponent("test.sqlite")))
    }
}
