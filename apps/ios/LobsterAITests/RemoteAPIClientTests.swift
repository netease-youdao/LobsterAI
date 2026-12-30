import PDFKit
import SwiftUI
import XCTest
import WebKit
import ZIPFoundation

final class RemoteAPIClientTests: XCTestCase {
    func testScheduleRateLimitKeepsFieldAndVersion() {
        let completed = expectation(description: "retry metadata")
        RemoteURLProtocolStub.install { _ in
            let body = #"{"code":48018,"message":"busy","data":{"field":"rule.date","currentVersion":"9","retryAfterMs":200}}"#
            return .init(statusCode: 429, data: Data(body.utf8), headers: ["Retry-After":"2"])
        }
        makeClient().get(path: "/api/cloud/v1/schedules", accessToken: "token") {
            (result: Result<ScheduleList, RemoteAPIError>) in
            defer { completed.fulfill() }
            guard case .failure(.server(_,_,_,let details)) = result else { XCTFail("Expected 429"); return }
            XCTAssertEqual(details?.field, "rule.date")
            XCTAssertEqual(details?.currentVersion, "9")
            XCTAssertEqual(details?.retryAfterMs, 2000)
        }
        wait(for: [completed], timeout: 2)
    }

    func testRateLimitPreservesLongerHeaderOrBodyWaitIncludingNonJSONResponses() {
        for (body, expected) in [
            (#"{"code":47011,"message":"busy","data":{"retryAfterMs":1000}}"#, 7_000),
            (#"{"code":47011,"message":"busy","data":{"retryAfterMs":12000}}"#, 12_000),
            ("Too many requests", 7_000)
        ] {
            let completed = expectation(description: "retry delay")
            RemoteURLProtocolStub.install { _ in
                .init(statusCode: 429, data: Data(body.utf8), headers: ["Retry-After": "7"])
            }
            makeClient().get(path: "/api/remote/v1/sessions", accessToken: "token") {
                (result: Result<RemoteSessionListResponse, RemoteAPIError>) in
                guard case .failure(let error) = result else { XCTFail("Expected 429"); completed.fulfill(); return }
                XCTAssertEqual(error.retryAfterMs, expected)
                completed.fulfill()
            }
            wait(for: [completed], timeout: 1)
        }
    }

    func testHistoryPagingOptsIntoAnchorsAndSendsPriorityOnlyOnExplicitRead() {
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v5)
        for explicit in [false, true] {
            let finished = expectation(description: "read message page")
            RemoteURLProtocolStub.install { request in
                XCTAssertEqual(request.httpMethod, "GET")
                let components = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)
                let fields = components?.queryItems ?? []
                XCTAssertEqual(fields.first { $0.name == "historyAnchor" }?.value, "1")
                XCTAssertEqual(fields.first { $0.name == "historyPriority" }?.value, explicit ? "1" : nil)
                XCTAssertEqual(fields.first { $0.name == "beforeCursor" }?.value, "opaque")
                let json = #"{"code":0,"data":{"items":[],"beforeCursor":"next","readSeq":"9","tools":[],"toolsNextCursor":null,"orderChanged":true}}"#
                return .init(statusCode: 200, data: Data(json.utf8))
            }
            service.fetchMessages(sessionId: "s1", beforeCursor: "opaque", prioritizeHistory: explicit,
                                  user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                let page = try? result.get()
                XCTAssertEqual(page?.orderChanged, true)
                XCTAssertEqual(page?.beforeCursor, "next")
                finished.fulfill()
            }
            wait(for: [finished], timeout: 3)
        }
    }

    func testReadQueryIgnoresInvalidAndUnrequestedReceiptsAndRefreshesAuthenticationOnce() {
        let finished = expectation(description: "read query")
        var attempts = 0
        RemoteURLProtocolStub.install { request in
            attempts += 1
            XCTAssertEqual(request.url?.path, "/api/remote/v1/session-reads/query")
            XCTAssertEqual(request.httpMethod, "POST")
            if attempts == 1 {
                return .init(statusCode: 401, data: Data(#"{"code":40100,"message":"expired"}"#.utf8))
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            return .init(statusCode: 200, data: Data(#"""
            {"code":0,"data":{"items":[null,{"sessionId":"s","runId":false},
             {"sessionId":"s","runId":"wrong","deviceId":"another"},
             {"sessionId":"not_requested","runId":"r"},{"sessionId":"s","runId":"r"}]}}
            """#.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.sessionReadsEnabled = true
        service.queryReads(deviceId: "d", sessionIds: ["s"], user: RemoteTestFixture.user,
                           localDevice: RemoteTestFixture.localDevice) { receipts in
            XCTAssertEqual(receipts, [.init(deviceId: "d", sessionId: "s", runId: "r")])
            finished.fulfill()
        }
        wait(for: [finished], timeout: 3)
        XCTAssertEqual(attempts, 2)
    }

    func testCatalogServicePausesOtherAgentsDuringRateLimitAndRetriesReadOnly() {
        let finished = expectation(description: "both lists complete")
        finished.expectedFulfillmentCount = 2
        var paths: [String] = []
        var times: [TimeInterval] = []
        RemoteURLProtocolStub.install { request in
            let fields = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            XCTAssertTrue(fields.contains(URLQueryItem(name: "historyCoverage", value: "1")))
            paths.append(URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
                .queryItems!.first(where: { $0.name == "agentId" })!.value!)
            times.append(ProcessInfo.processInfo.systemUptime)
            if paths.count == 1 {
                return .init(statusCode: 429, data: Data(#"{"code":47011,"message":"busy","data":{"retryAfterMs":1000}}"#.utf8))
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[],"nextCursor":null,"serverTime":"2026-11-05T00:00:00Z"}}"#.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        for agent in ["main", "custom"] {
            service.fetchSessions(deviceId: "desktop", agentId: agent,
                user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                if case .failure(let error) = result { XCTFail("Unexpected failure: \(error)") }
                finished.fulfill()
            }
        }
        wait(for: [finished], timeout: 5)
        XCTAssertEqual(paths, ["main", "main", "custom"])
        if times.count == 3 { XCTAssertGreaterThanOrEqual(times[1] - times[0], 1) }
    }

    func testCatalogCredentialChangeDropsOldRetriesAndQueuedCallbacks() {
        let limited = expectation(description: "old request limited")
        let fresh = expectation(description: "new credential request")
        let obsolete = expectation(description: "old callback must not publish")
        obsolete.isInverted = true
        var count = 0
        RemoteURLProtocolStub.install { _ in
            count += 1
            if count == 1 {
                limited.fulfill()
                return .init(statusCode: 429, data: Data(#"{"code":47011,"message":"busy","data":{"retryAfterMs":1000}}"#.utf8))
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[],"nextCursor":null,"serverTime":"2026-11-05T00:00:00Z"}}"#.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.fetchSessions(user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { _ in obsolete.fulfill() }
        wait(for: [limited], timeout: 1)
        let previous = RemoteTestFixture.localDevice
        let renewed = RemoteLocalDeviceIdentity(installationId: previous.installationId,
                                                deviceKey: "renewed", registration: previous.registration)
        service.fetchSessions(user: RemoteTestFixture.user, localDevice: renewed) { _ in fresh.fulfill() }
        wait(for: [fresh], timeout: 1)
        wait(for: [obsolete], timeout: 1.2)
        XCTAssertEqual(count, 2)
    }

    func testReadFallbackInvalidationDoesNotStartAnotherRequest() {
        let fallback = expectation(description: "fallback requested")
        let completion = expectation(description: "invalidated completion")
        completion.isInverted = true
        var requests = 0
        RemoteURLProtocolStub.install { request in
            requests += 1
            XCTAssertTrue(request.url?.path.hasSuffix("read-view") == true)
            return .init(statusCode: 400, data: Data("{\"code\":47017,\"message\":\"unsupported\"}".utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v5)
        service.fetchSessionRead(
            sessionId: "s1", allowsPartialRead: true,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
            onFallback: {
                service.invalidate()
                fallback.fulfill()
            }
        ) { _ in completion.fulfill() }
        wait(for: [fallback], timeout: 1)
        wait(for: [completion], timeout: 0.2)
        XCTAssertEqual(requests, 1)
        XCTAssertFalse(service.readViewUnavailable)
    }

    func testHealthyPartialReadIsNotConvertedToAnEmptySnapshot() throws {
        let completed = expectation(description: "partial result preserved")
        let payload: [String: Any] = [
            "viewVersion": "1", "identity": ["sessionId": "s1", "deviceId": "d1"],
            "session": NSNull(), "sessionState": "unavailable", "control": ["state": "pending"],
            "messages": ["items": [], "beforeCursor": NSNull()],
            "tools": ["items": [], "nextCursor": NSNull()],
            "decisions": ["state": "partial", "approvals": [], "questions": []],
            "displayState": "partial", "readSeq": "10", "readerGeneration": "1",
            "activeSnapshotVersion": "1", "controlCheckpointVersion": "1",
            "serverTime": "2026-10-10T00:00:00Z"
        ]
        let body = try JSONSerialization.data(withJSONObject: ["code": 0, "data": payload])
        RemoteURLProtocolStub.install { request in
            XCTAssertTrue(request.url?.path.hasSuffix("read-view") == true)
            return .init(statusCode: 200, data: body)
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v5)
        service.fetchSessionRead(
            sessionId: "s1", allowsPartialRead: true,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
            onFallback: { XCTFail("Healthy partial data must not fall back") }
        ) { result in
            guard case .success(.view(let view)) = result else {
                XCTFail("Expected partial view: \(result)"); completed.fulfill(); return
            }
            XCTAssertNil(view.completeSnapshot)
            XCTAssertEqual(view.decisions.state, "partial")
            XCTAssertFalse(service.readViewUnavailable)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testPartialDisplayCollectsApprovalPagesFromTheSameRead() throws {
        let session = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(RemoteSessionModelsTests.snapshot().session)) as? [String: Any])
        let localApproval = try RemoteSessionModelsTests.approval(resolution: nil)
        let approval = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(localApproval)) as? [String: Any])
        for scenario in ["valid", "changedRead", "wrongSession"] {
            let completed = expectation(description: "approval pages received")
            var cursors: [String?] = []
            RemoteURLProtocolStub.install { request in
                let cursor = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                    .queryItems?.first { $0.name == "approvalsCursor" }?.value
                cursors.append(cursor)
                var item = approval
                item["approvalId"] = cursor == nil ? "first" : "second"
                let decisions: [String: Any] = ["state": "complete", "approvals": [item], "questions": [],
                    "approvalsNextCursor": cursor == nil ? "next" as Any : NSNull()]
                let view: [String: Any] = [
                    "viewVersion": "1", "identity": ["sessionId": "s1", "deviceId": "d1"],
                    "session": scenario == "wrongSession" && cursor != nil
                        ? session.merging(["sessionId": "another"]) { _, new in new } : session,
                    "sessionState": "complete", "control": ["state": "ready"],
                    "messages": ["items": []], "tools": ["items": []], "decisions": decisions,
                    "displayState": "partial", "readSeq": scenario == "changedRead" && cursor != nil ? "11" : "10",
                    "readerGeneration": "1", "activeSnapshotVersion": "1", "controlCheckpointVersion": "1",
                    "serverTime": "2026-10-10T00:00:00Z"
                ]
                return .init(statusCode: 200, data: try JSONSerialization.data(withJSONObject: ["code": 0, "data": view]))
            }
            let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
            service.configureProjection(.v5)
            service.fetchSessionRead(sessionId: "s1", allowsPartialRead: true, user: RemoteTestFixture.user,
                                     localDevice: RemoteTestFixture.localDevice) { result in
                defer { completed.fulfill() }
                if scenario != "valid" {
                    guard case .failure = result else { return XCTFail("Mixed approval pages") }
                } else {
                    guard case .success(.view(let view)) = result else { return XCTFail("Missing approval view") }
                    XCTAssertTrue(view.approvalsReady)
                    XCTAssertFalse(view.isComplete)
                    XCTAssertEqual(view.decisions.approvals.map(\.approvalId), ["first", "second"])
                    XCTAssertNil(view.decisions.approvalsNextCursor)
                }
            }
            wait(for: [completed], timeout: 2)
            XCTAssertEqual(cursors, [nil, "next"])
        }
    }

    func testReadViewFallsBackOnceAndKeepsProjectionAndIdentity() throws {
        let completed = expectation(description: "fallback and subsequent snapshot")
        let session = try RemoteSessionModelsTests.snapshot().session
        let snapshot: [String: Any] = [
            "session": try JSONSerialization.jsonObject(with: JSONEncoder().encode(session)),
            "snapshotSeq": "10", "messages": ["items": [], "beforeCursor": NSNull()],
            "tools": [], "pendingApprovals": [], "serverTime": "2026-10-10T00:00:00Z"
        ]
        let body = try JSONSerialization.data(withJSONObject: ["code": 0, "data": snapshot])
        var paths: [String] = []
        var fallbackCount = 0
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url).path
            paths.append(path)
            XCTAssertEqual(request.httpMethod, "GET")
            let fields = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            XCTAssertTrue(fields.contains(URLQueryItem(name: "historyAnchor", value: "1")))
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "5")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"),
                           RemoteTestFixture.localDevice.credentialHeader)
            if path.hasSuffix("read-view") {
                return .init(statusCode: 400, data: Data("{\"code\":47017,\"message\":\"unsupported\"}".utf8))
            }
            XCTAssertEqual(path, "/api/remote/v1/sessions/s1/snapshot")
            XCTAssertFalse(try XCTUnwrap(request.url).absoluteString.contains("Cursor"))
            return .init(statusCode: 200, data: body)
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v5)
        service.fetchSessionRead(sessionId: "s1", allowsPartialRead: true,
                                 user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                                 onFallback: { fallbackCount += 1 }) { result in
            XCTAssertEqual(fallbackCount, 1)
            guard case .success(.snapshot(let snapshot)) = result else {
                XCTFail("Expected snapshot fallback: \(result)"); completed.fulfill(); return
            }
            XCTAssertEqual(snapshot.session.sessionId, "s1")
            XCTAssertTrue(service.readViewUnavailable)
            // Re-announcing the same projection must not cause a retry loop.
            service.configureProjection(.v5)
            service.fetchSessionRead(sessionId: "s1", allowsPartialRead: true,
                                     user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { next in
                guard case .success(.snapshot) = next else {
                    XCTFail("Expected sticky fallback"); completed.fulfill(); return
                }
                XCTAssertEqual(paths, ["/api/remote/v2/sessions/s1/read-view",
                                       "/api/remote/v1/sessions/s1/snapshot",
                                       "/api/remote/v1/sessions/s1/snapshot"])
                service.invalidate()
                XCTAssertFalse(service.readViewUnavailable)
                completed.fulfill()
            }
        }
        wait(for: [completed], timeout: 3)
    }

    func testReadViewDoesNotFallbackForAccessDeletionOrDependencyErrors() {
        for (status, code) in [(403, 47002), (404, 47010), (404, 404),
                               (429, 47011), (503, 47003), (503, 47017)] {
            let completed = expectation(description: "preserve \(status)/\(code)")
            var requests = 0
            RemoteURLProtocolStub.install { request in
                requests += 1
                XCTAssertTrue(request.url?.path.hasSuffix("read-view") == true)
                return .init(statusCode: status, data: Data("{\"code\":\(code),\"message\":\"failure\"}".utf8))
            }
            let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
            service.configureProjection(.v5)
            service.fetchSessionRead(sessionId: "s1", allowsPartialRead: true,
                                     user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                guard case .failure(let error) = result,
                      case let RemoteAPIError.server(actualStatus, actualCode, _, _) = error else {
                    XCTFail("Expected original error"); completed.fulfill(); return
                }
                XCTAssertEqual(actualStatus, status)
                XCTAssertEqual(actualCode, code)
                XCTAssertEqual(requests, 1)
                XCTAssertFalse(service.readViewUnavailable)
                completed.fulfill()
            }
            wait(for: [completed], timeout: 2)
        }
    }

    func testReadViewPaginationUnsupportedSelectsSnapshotUntilContextInvalidated() {
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v5)
        XCTAssertFalse(service.disableReadViewIfUnsupported(RemoteAPIError.transport(URLError(.timedOut))))
        XCTAssertTrue(service.disableReadViewIfUnsupported(
            RemoteAPIError.server(status: 400, code: 47017, message: "unsupported", details: nil)
        ))
        XCTAssertTrue(service.readViewUnavailable)
        service.invalidate()
        XCTAssertFalse(service.readViewUnavailable)
    }

    func testSessionDeletionUsesDedicatedEndpointAndPreservesGuard() throws {
        let completed = expectation(description: "session deletion requested")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "POST")
            let path = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.percentEncodedPath
            XCTAssertEqual(path, "/api/remote/v1/sessions/session%2Fone/deletions")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            XCTAssertEqual(
                request.value(forHTTPHeaderField: "X-Remote-Device-Credential"),
                RemoteTestFixture.localDevice.credentialHeader
            )
            let body = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request))
                as? [String: Any]
            XCTAssertEqual(body?["requestId"] as? String, "request-1")
            XCTAssertEqual(body?["expectedDeletionGuard"] as? String, "12")
            XCTAssertEqual(body?["expectedRunId"] as? String, "run-1")
            XCTAssertEqual(body?["action"] as? String, "stop_and_delete")
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"success","data":{
              "operationId":"operation-1","sessionId":"session/one","deviceId":"desktop-1",
              "deletionVersion":"1","stateVersion":"1","state":"queued","reason":null,
              "action":"stop_and_delete","canWithdraw":true,"canConfirm":false,
              "completedAt":null,"retryAfterMs":5000
            }}
            """.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        let deletion = RemoteSessionDeletionRequest(
            requestId: "request-1", deviceId: "desktop-1", expectedControlVersion: "18",
            expectedDeletionGuard: "12", expectedRunId: "run-1", action: "stop_and_delete"
        )

        service.requestSessionDeletion(
            sessionId: "session/one", request: deletion,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            XCTAssertEqual(try? result.get().operationId, "operation-1")
            XCTAssertEqual(try? result.get().state, "queued")
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testSessionDeletionRecoveryEndpointsPreserveIdsAndStateVersions() throws {
        let completed = expectation(description: "session deletion recovery endpoints")
        var step = 0
        RemoteURLProtocolStub.install { request in
            step += 1
            let url = try XCTUnwrap(request.url)
            let encodedPath = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath
            switch step {
            case 1:
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertEqual(encodedPath, "/api/remote/v1/session-deletion-requests/request%2F1")
            case 2:
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertEqual(url.path, "/api/remote/v1/session-deletions")
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                XCTAssertEqual(query?.first(where: { $0.name == "state" })?.value, "unresolved")
                XCTAssertEqual(query?.first(where: { $0.name == "limit" })?.value, "50")
                return .init(statusCode: 200, data: Data("""
                {"code":0,"message":"success","data":{"items":[\(Self.deletionOperationJSON(state: "needs_confirmation", stateVersion: "3", confirmation: true))],"nextCursor":null,"serverTime":"2026-09-21T03:00:00.000Z"}}
                """.utf8))
            case 3:
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(encodedPath, "/api/remote/v1/session-deletions/operation%2F1/confirm")
                let body = try JSONSerialization.jsonObject(
                    with: RemoteURLProtocolStub.bodyData(for: request)
                ) as? [String: Any]
                XCTAssertEqual(body?["confirmationId"] as? String, "confirmation-1")
                XCTAssertEqual(body?["expectedStateVersion"] as? String, "3")
                XCTAssertEqual(body?["confirmationToken"] as? String, "opaque-token")
            case 4:
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(encodedPath, "/api/remote/v1/session-deletions/operation%2F1/withdraw")
                let body = try JSONSerialization.jsonObject(
                    with: RemoteURLProtocolStub.bodyData(for: request)
                ) as? [String: Any]
                XCTAssertEqual(body?["withdrawalId"] as? String, "withdrawal-1")
                XCTAssertEqual(body?["expectedStateVersion"] as? String, "4")
            default:
                XCTFail("Unexpected deletion recovery request")
            }
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"success","data":\(Self.deletionOperationJSON(state: step == 4 ? "cancelled" : "queued", stateVersion: String(step), confirmation: false))}
            """.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())

        service.fetchSessionDeletionRequest(
            requestId: "request/1", user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice
        ) { requestResult in
            XCTAssertEqual(try? requestResult.get().operationId, "operation/1")
            service.fetchUnresolvedSessionDeletions(
                limit: 100, user: RemoteTestFixture.user,
                localDevice: RemoteTestFixture.localDevice
            ) { pageResult in
                let operation = try? pageResult.get().items.first
                XCTAssertEqual(operation?.state, "needs_confirmation")
                XCTAssertEqual(operation?.confirmation?.observedGuard.version, "13")
                service.confirmSessionDeletion(
                    operationId: "operation/1",
                    request: .init(
                        confirmationId: "confirmation-1", expectedStateVersion: "3",
                        confirmationToken: "opaque-token", action: "stop_and_delete"
                    ),
                    user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
                ) { confirmResult in
                    XCTAssertEqual(try? confirmResult.get().stateVersion, "3")
                    service.withdrawSessionDeletion(
                        operationId: "operation/1",
                        request: .init(withdrawalId: "withdrawal-1", expectedStateVersion: "4"),
                        user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
                    ) { withdrawResult in
                        XCTAssertEqual(try? withdrawResult.get().state, "cancelled")
                        completed.fulfill()
                    }
                }
            }
        }

        wait(for: [completed], timeout: 2)
        XCTAssertEqual(step, 4)
    }

    func testDeletionErrorClassificationSeparatesDefiniteRejectionsAndMissingRequests() throws {
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.transport(URLError(.timedOut))))
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.invalidResponse))
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.responseTooLarge))
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.decoding))
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(
            RemoteAPIError.server(status: 408, code: -1, message: "timeout", details: nil)
        ))
        XCTAssertTrue(RemoteAPIError.isUncertainDeletionSubmission(
            RemoteAPIError.server(status: 502, code: -1, message: "bad gateway", details: nil)
        ))

        XCTAssertFalse(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.invalidConfiguration))
        XCTAssertFalse(RemoteAPIError.isUncertainDeletionSubmission(RemoteAPIError.requestEncoding))
        XCTAssertFalse(RemoteAPIError.isUncertainDeletionSubmission(RemoteSessionServiceError.invalidIdentifier))
        for status in [400, 401, 403, 404, 409, 422] {
            XCTAssertFalse(
                RemoteAPIError.isUncertainDeletionSubmission(
                    RemoteAPIError.server(status: status, code: 47005, message: "rejected", details: nil)
                ),
                "Expected HTTP \(status) to be a definite rejection"
            )
        }

        let opNotFoundDetails = try JSONDecoder().decode(
            RemoteErrorDetails.self, from: Data("{\"reason\":\"OPERATION_NOT_FOUND\"}".utf8)
        )
        XCTAssertTrue(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 404, code: 47016, message: "not found", details: nil)
        ))
        XCTAssertTrue(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 404, code: 47019, message: "not found", details: nil)
        ))
        XCTAssertTrue(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 404, code: -1, message: "not found", details: opNotFoundDetails)
        ))
        XCTAssertFalse(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 404, code: -1, message: "gateway 404", details: nil)
        ))
        XCTAssertFalse(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 404, code: 47000, message: "route missing", details: nil)
        ))
        XCTAssertFalse(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.server(status: 409, code: 47016, message: "conflict", details: nil)
        ))
        XCTAssertFalse(RemoteAPIError.isMissingSessionDeletion(
            RemoteAPIError.transport(URLError(.notConnectedToInternet))
        ))
    }

    func testMultipartUploadUsesBearerAndPreservesBinaryWAVPayload() throws {
        let completed = expectation(description: "multipart upload completed")
        let wav = Data([0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0x10, 0x0d, 0x0a])
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/mobile/asr/recognize")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer asr-token")
            XCTAssertEqual(request.timeoutInterval, 60)
            let contentType = try XCTUnwrap(request.value(forHTTPHeaderField: "Content-Type"))
            XCTAssertTrue(contentType.hasPrefix("multipart/form-data; boundary=LobsterAI-"))
            let body = try RemoteURLProtocolStub.bodyData(for: request)
            XCTAssertNotNil(body.range(of: Data(
                "Content-Disposition: form-data; name=\"file\"; filename=\"recording.wav\"".utf8
            )))
            XCTAssertNotNil(body.range(of: Data("Content-Type: audio/wav".utf8)))
            XCTAssertNotNil(body.range(of: wav))
            return .init(
                statusCode: 200,
                data: Data("""
                {"code":0,"message":"success","data":{"text":"测试成功"}}
                """.utf8)
            )
        }

        struct Response: Decodable { let text: String }
        makeClient().postMultipart(
            path: "/api/mobile/asr/recognize",
            fieldName: "file",
            fileName: "recording.wav",
            mimeType: "audio/wav",
            fileData: wav,
            accessToken: "asr-token",
            timeout: 60
        ) { (result: Result<Response, RemoteAPIError>) in
            XCTAssertEqual(try? result.get().text, "测试成功")
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testMultipartUploadRejectsHeaderInjection() {
        let completed = expectation(description: "invalid multipart rejected")
        makeClient().postMultipart(
            path: "/api/mobile/asr/recognize",
            fieldName: "file",
            fileName: "recording.wav\r\nX-Evil: true",
            mimeType: "audio/wav",
            fileData: Data([1]),
            accessToken: "token",
            timeout: 60
        ) { (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .failure(.requestEncoding) = result else {
                XCTFail("Expected request encoding failure")
                completed.fulfill()
                return
            }
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testMobileConnectionLimitErrorPreservesClassificationAndRetryDelay() {
        let completed = expectation(description: "mobile connection limit decoded")
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 429, data: Data("""
            {"code":47011,"message":"capacity reached","data":{"reason":"RATE_LIMITED","retryable":true,"retryAfterMs":45000,"reasonDetail":null,"requestId":null,"limitKind":"mobile_connections","limit":3,"current":3,"counts":{"active":2,"pending":0,"recovering":1,"closing":0}}}
            """.utf8))
        }
        makeClient().get(path: "/api/remote/v1/mobile-connections", accessToken: "token") {
            (result: Result<RemoteMobileConnectionSnapshot, RemoteAPIError>) in
            guard case .failure(let error) = result else {
                XCTFail("Expected mobile connection limit")
                completed.fulfill()
                return
            }
            XCTAssertTrue(error.isMobileConnectionLimit)
            XCTAssertEqual(error.retryAfterMs, 45_000)
            XCTAssertEqual(error.errorDescription, L10n.source("当前空间 App 连接数已达上限，请断开其他设备后重试。"))
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testMobileManagementRateLimitDoesNotReportDeviceCapacity() throws {
        for kind in ["mobile_connection_management", "device_handshake", "mobile_capacity"] {
            let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data("""
            {"reason":"RATE_LIMITED","retryable":true,"retryAfterMs":30000,"limitKind":"\(kind)"}
            """.utf8))
            let error = RemoteAPIError.server(
                status: 429, code: 47011,
                message: "App 连接或请求达到限制，请稍后重试", details: details
            )
            XCTAssertFalse(error.isMobileConnectionLimit)
            XCTAssertEqual(error.errorDescription, L10n.source("请求过于频繁，请稍后重试。"))
            XCTAssertEqual(error.retryAfterMs, 30_000)
        }
    }

    func testMobileReconnectCooldownDoesNotReportDeviceCapacity() throws {
        let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data("""
        {"reason":"RATE_LIMITED","retryable":true,"retryAfterMs":3000,"limitKind":"device_reconnect_cooldown"}
        """.utf8))
        let error = RemoteAPIError.server(status: 429, code: 47011, message: "limit", details: details)
        XCTAssertFalse(error.isMobileConnectionLimit)
        XCTAssertEqual(error.errorDescription, L10n.source("设备连接正在断开或等待恢复，请稍后重试。"))
    }

    func testSyncTargetHeadersAreProtectedAcrossJSONAndBinaryRequests() {
        let completed = expectation(description: "sync target headers sent")
        let target = RemoteSyncTarget(version: 1, dataSpaceId: "space_1", dataGeneration: "9007199254740993")
        var step = 0
        RemoteURLProtocolStub.install { request in
            step += 1
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Data-Space-Id"), "space_1")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Data-Generation"), "9007199254740993")
            if step == 1 {
                return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: []))
            }
            return .init(statusCode: 200, data: Data("binary".utf8))
        }
        let client = makeClient()
        client.get(
            path: "/api/remote/v1/devices",
            accessToken: "token",
            deviceCredential: "credential",
            syncTarget: target,
            additionalHeaders: [
                "X-Remote-Data-Space-Id": "attacker",
                "X-Remote-Data-Generation": "2"
            ]
        ) { (result: Result<RemoteDesktopList, RemoteAPIError>) in
            XCTAssertNotNil(try? result.get())
            client.getBinary(
                path: "/api/remote/v1/files/content",
                accessToken: "token",
                deviceCredential: "credential",
                syncTarget: target,
                maximumBytes: 64
            ) { binaryResult in
                XCTAssertEqual(try? binaryResult.get().data, Data("binary".utf8))
                completed.fulfill()
            }
        }
        wait(for: [completed], timeout: 1)
        XCTAssertEqual(step, 2)
    }

    func testSyncTargetChangedIsDecodedAndBroadcast() {
        let completed = expectation(description: "sync target change returned")
        let notified = expectation(forNotification: .remoteSyncTargetChanged, object: nil)
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 409, data: Data("""
            {"code":47039,"message":"changed","data":{"reason":"SYNC_TARGET_CHANGED","retryable":false,
            "syncTarget":{"version":1,"dataSpaceId":"space_2","dataGeneration":"2"}}}
            """.utf8))
        }
        makeClient().get(path: "/api/remote/v1/devices", accessToken: "token") {
            (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .failure(let error) = result else {
                XCTFail("Expected target change")
                completed.fulfill()
                return
            }
            XCTAssertTrue(error.isSyncTargetChanged)
            if case .server(_, _, _, let details) = error {
                XCTAssertEqual(details?.syncTarget, RemoteSyncTarget(
                    version: 1, dataSpaceId: "space_2", dataGeneration: "2"
                ))
            }
            completed.fulfill()
        }
        wait(for: [notified, completed], timeout: 1)
    }

    func testReplyContentServiceUsesPinnedVersionEndpointsAndCursorPagination() throws {
        let completed = expectation(description: "reply content pages completed")
        let content = "hello world"
        let hash = RemoteCommandCodec.hash(Data(content.utf8))
        let first = "hello "
        let second = "world"
        var requests: [(path: String, cursor: String?)] = []
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "cursor" })?.value
            requests.append((url.path, cursor))
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "4")
            switch (url.path, cursor) {
            case ("/api/remote/v1/sessions/session_1/contents/content_1/versions/7", nil):
                return .init(statusCode: 200, data: Self.replyContentVersionEnvelope(
                    version: "7", sizeBytes: content.utf8.count, hash: hash, chunkCount: 2
                ))
            case ("/api/remote/v1/sessions/session_1/contents/content_1/versions/7/chunks", nil):
                return .init(statusCode: 200, data: Self.replyContentChunkEnvelope(
                    version: "7", fullHash: hash, index: 0, text: first,
                    nextCursor: "page_2"
                ))
            case ("/api/remote/v1/sessions/session_1/contents/content_1/versions/7/chunks", "page_2"):
                return .init(statusCode: 200, data: Self.replyContentChunkEnvelope(
                    version: "7", fullHash: hash, index: 1, text: second,
                    nextCursor: nil
                ))
            default:
                XCTFail("Unexpected reply content request: \(url.absoluteString)")
                throw URLError(.badURL)
            }
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v4)
        let reference = RemoteReplyContentReference(
            contentId: "content_1", version: "7", sizeBytes: String(content.utf8.count),
            sha256: hash, format: "markdown"
        )

        service.fetchReplyContentVersion(
            sessionId: "session_1", reference: reference,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            XCTAssertEqual(try? result.get().chunkCount, 2)
            service.fetchReplyContentChunks(
                sessionId: "session_1", reference: reference, cursor: nil,
                user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
            ) { firstResult in
                XCTAssertEqual(try? firstResult.get().nextCursor, "page_2")
                service.fetchReplyContentChunks(
                    sessionId: "session_1", reference: reference, cursor: "page_2",
                    user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
                ) { secondResult in
                    XCTAssertNil(try? secondResult.get().nextCursor)
                    XCTAssertEqual(requests.map(\.cursor), [nil, nil, "page_2"])
                    completed.fulfill()
                }
            }
        }

        wait(for: [completed], timeout: 2)
    }

    func testReplyContentServicePreserves403And404ForSnapshotReconciliation() {
        let completed = expectation(description: "reply access failures completed")
        completed.expectedFulfillmentCount = 2
        RemoteURLProtocolStub.install { request in
            let status = request.url?.path.hasSuffix("/chunks") == true ? 404 : 403
            return .init(
                statusCode: status,
                data: Data("{\"code\":47002,\"message\":\"content changed\",\"data\":null}".utf8)
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v4)
        let reference = RemoteReplyContentReference(
            contentId: "content_1", version: "1", sizeBytes: "1",
            sha256: String(repeating: "a", count: 64), format: "text"
        )
        let verify: (Result<RemoteReplyContentVersion, Error>) -> Void = { result in
            guard case .failure(let error) = result else {
                XCTFail("Expected metadata access failure")
                completed.fulfill()
                return
            }
            XCTAssertTrue((error as? RemoteAPIError)?.requiresReplyContentReconciliation == true)
            completed.fulfill()
        }
        service.fetchReplyContentVersion(
            sessionId: "session_1", reference: reference,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
            completion: verify
        )
        service.fetchReplyContentChunks(
            sessionId: "session_1", reference: reference, cursor: nil,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure(let error) = result else {
                XCTFail("Expected chunk access failure")
                completed.fulfill()
                return
            }
            XCTAssertTrue((error as? RemoteAPIError)?.requiresReplyContentReconciliation == true)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testReplyContentServiceInvalidationDropsDelayedCallback() {
        let requestStarted = expectation(description: "reply request started")
        let callback = expectation(description: "cancelled callback is dropped")
        callback.isInverted = true
        RemoteURLProtocolStub.install { _ in
            requestStarted.fulfill()
            return .init(
                statusCode: 200,
                data: Self.replyContentVersionEnvelope(
                    version: "1", sizeBytes: 1,
                    hash: String(repeating: "a", count: 64), chunkCount: 1
                ),
                delay: 0.2
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v4)
        let reference = RemoteReplyContentReference(
            contentId: "content_1", version: "1", sizeBytes: "1",
            sha256: String(repeating: "a", count: 64), format: "text"
        )
        service.fetchReplyContentVersion(
            sessionId: "session_1", reference: reference,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { _ in callback.fulfill() }

        wait(for: [requestStarted], timeout: 1)
        service.invalidate()
        wait(for: [callback], timeout: 0.35)
    }

    func testReplyContentAccessErrorsRequireSnapshotReconciliation() {
        XCTAssertTrue(RemoteAPIError.server(
            status: 403, code: 47002, message: "denied", details: nil
        ).requiresReplyContentReconciliation)
        XCTAssertTrue(RemoteAPIError.server(
            status: 404, code: 40400, message: "missing", details: nil
        ).requiresReplyContentReconciliation)
        XCTAssertTrue(RemoteAPIError.server(
            status: 409, code: 47002, message: "changed", details: nil
        ).requiresReplyContentReconciliation)
        XCTAssertFalse(RemoteAPIError.server(
            status: 500, code: 50000, message: "failed", details: nil
        ).requiresReplyContentReconciliation)
        XCTAssertFalse(RemoteAPIError.transport(URLError(.timedOut))
            .requiresReplyContentReconciliation)
    }

    func testTechnicalServiceIdentityMessageIsPresentedAsServiceReadiness() {
        let error = RemoteAPIError.server(
            status: 503,
            code: 50000,
            message: "服务数据身份尚未就绪，请稍后重试",
            details: nil
        )

        XCTAssertEqual(error.errorDescription, L10n.source("服务尚未就绪，请稍后重试。"))
    }

    override func tearDown() {
        RemoteURLProtocolStub.reset()
        super.tearDown()
    }

    func testGetBuildsSafeQueryAndHeadersAndDecodesStringVersions() {
        let completed = expectation(description: "request completed")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v1/devices")
            let query = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems
            XCTAssertEqual(query?.first(where: { $0.name == "kind" })?.value, "desktop & laptop")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer secret-token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"), "device.credential")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), L10n.language.rawValue)
            return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: [RemoteTestFixture.deviceJSON(id: "desktop-1")]))
        }
        let client = makeClient()

        client.get(
            path: "/api/remote/v1/devices",
            queryItems: [URLQueryItem(name: "kind", value: "desktop & laptop")],
            accessToken: "secret-token",
            deviceCredential: "device.credential"
        ) { (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .success(let list) = result else {
                XCTFail("Expected a decoded device list")
                completed.fulfill()
                return
            }
            XCTAssertEqual(list.items.first?.metadataVersion, "9007199254740993")
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testProjectionHeaderIsSentOnlyWhenExplicitlyRequested() {
        let completed = expectation(description: "projection request completed")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "2")
            return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: []))
        }

        makeClient().get(
            path: "/api/remote/v1/devices",
            accessToken: "token",
            projectionVersion: .v2
        ) { (result: Result<RemoteDesktopList, RemoteAPIError>) in
            XCTAssertNotNil(try? result.get())
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testAdditionalHeadersCannotOverrideSecurityOrNegotiationHeaders() {
        let completed = expectation(description: "protected headers")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"), "credential")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "2")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/octet-stream")
            XCTAssertNotNil(request.value(forHTTPHeaderField: "X-Request-ID").flatMap(UUID.init(uuidString:)))
            XCTAssertNotEqual(request.value(forHTTPHeaderField: "X-Request-ID"), "caller-supplied-id")
            return .init(statusCode: 200, data: Self.partEnvelope(number: 1, bytes: 1))
        }
        makeClient().put(
            path: "/api/remote/v1/input-assets/asset/parts/1", bodyData: Data([1]),
            accessToken: "token", deviceCredential: "credential", projectionVersion: .v2,
            additionalHeaders: [
                "Authorization": "Bearer attacker", "X-Remote-Device-Credential": "attacker",
                "X-Request-ID": "caller-supplied-id",
                "X-Remote-Projection-Version": "1", "Content-Type": "text/plain"
            ]
        ) { (result: Result<RemoteInputAssetPartReceipt, RemoteAPIError>) in
            XCTAssertNotNil(try? result.get())
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testPutSendsRawPartAndFilePolicyHeaders() throws {
        let completed = expectation(description: "binary part uploaded")
        let body = Data([0x00, 0x01, 0xfe, 0xff])
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "PUT")
            XCTAssertEqual(request.url?.path, "/api/remote/v1/input-assets/asset/parts/1")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/octet-stream")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Content-SHA256"), "part-hash")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-File-Policy-Version"), "7")
            XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), body)
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"success","data":{"assetId":"asset","partNo":1,"status":"ready","sha256":"part-hash","sizeBytes":"4"}}
            """.utf8))
        }

        makeClient().put(
            path: "/api/remote/v1/input-assets/asset/parts/1", bodyData: body,
            accessToken: "token", deviceCredential: "device.credential", projectionVersion: .v2,
            additionalHeaders: [
                "X-Content-SHA256": "part-hash",
                "X-Remote-File-Policy-Version": "7",
                "Content-Length": "4"
            ]
        ) { (result: Result<RemoteInputAssetPartReceipt, RemoteAPIError>) in
            XCTAssertEqual(try? result.get().partNo, 1)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    private static let attachmentFilePolicy = Data("""
        {"code":0,"message":"success","data":{"policyVersion":"7","features":{"inputUpload":true,"desktopInputSync":false,"artifactPublish":false,"artifactDownload":false},"types":[{"category":"text","extensions":["txt"],"maxFileBytes":"10","inputAllowed":true,"artifactAutoSync":true}],"limits":{"partBytes":"3","maxInputCount":10,"maxInputBytes":"20","maxImageBytes":"10","maxImageFrameBytes":"20","maxTaskArtifactCount":20,"maxTaskArtifactBytes":"100","maxAccountStoredBytes":"1000","maxAccountAssetCount":20,"maxUnboundBytes":"100","dailyUploadBytes":"100","dailyDownloadBytes":"100"},"usage":{"storedBytes":"0","reservedBytes":"0","uploadRemainingBytes":"100","downloadRemainingBytes":"100"},"resetAt":"2026-09-16T00:00:00+08:00","serverTime":"2026-09-15T08:00:00Z"}}
        """.utf8)

    func testInputStorageMessagesDoNotExposePrivateReasons() throws {
        for (code, reason, detail, key) in [
            (47060, "PRIVATE_INPUT_STORAGE_UNAVAILABLE", "WRITE_OUTCOME_UNKNOWN", "remote.delivery.inputUnconfirmed"),
            (47060, "PRIVATE_INPUT_STORAGE_UNAVAILABLE", "", "remote.delivery.inputUnavailable"),
            (47100, "NOS_PRIVATE_STORAGE_UNAVAILABLE", "", "artifact.status.syncUnavailable"),
            (47100, "FILE_SOURCE_CHANGED", "", "remote.delivery.sourceChanged")
        ] {
            let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data("""
            {"reason":"\(reason)","reasonDetail":"\(detail)","retryable":true}
            """.utf8))
            let error = RemoteAPIError.server(status: 503, code: code, message: "private-file-path", details: details)
            XCTAssertEqual(error.errorDescription, L10n.text(key))
            XCTAssertEqual(details.reasonDetail, detail)
        }
    }

    func testUnknownInputWriteChecksOnlyOriginalAssetWithoutResending() throws {
        for scenario in ["create", "unconfirmed", "regressed", "unrelated"] {
            let completed = expectation(description: scenario)
            let content = Data("abcde".utf8)
            let hash = RemoteCommandCodec.hash(content)
            let failure = Data(#"{"code":47060,"message":"private-file-path","data":{"reason":"PRIVATE_INPUT_STORAGE_UNAVAILABLE","reasonDetail":"WRITE_OUTCOME_UNKNOWN","retryable":true}}"#.utf8)
            var paths: [String] = []
            RemoteURLProtocolStub.install { request in
                let path = try XCTUnwrap(request.url?.path)
                paths.append("\(request.httpMethod ?? "") \(path)")
                switch (request.httpMethod, path) {
                case ("GET", "/api/remote/v1/file-policy"):
                    return .init(statusCode: 200, data: Self.attachmentFilePolicy)
                case ("POST", "/api/remote/v1/devices/desktop/input-assets"):
                    if scenario == "create" { return .init(statusCode: 503, data: failure) }
                    return .init(statusCode: 200, data: Self.assetEnvelope(hash: hash, status: "uploading", completedParts: [1]))
                case ("PUT", "/api/remote/v1/input-assets/asset/parts/2"):
                    return .init(statusCode: 503, data: failure)
                case ("GET", "/api/remote/v1/input-assets/asset"):
                    let parts = scenario == "regressed" ? [2] : scenario == "unrelated" ? [1, 2] : [1]
                    return .init(statusCode: 200, data: Self.assetEnvelope(
                        hash: hash, status: "uploading", completedParts: parts, assetId: scenario == "unrelated" ? "other" : "asset"
                    ))
                default:
                    XCTFail("Unexpected retransmission or completion")
                    throw URLError(.badURL)
                }
            }
            let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
            service.configureProjection(.v2)
            let attachment = try RemoteUploadAttachment.stage(
                fileName: "notes.txt", mimeType: "text/plain", data: content, intent: .file
            )
            defer { attachment.cleanup() }
            let recovery = try RemoteInputRecoveryAttachment(
                uploadRequestId: "11111111-1111-4111-8111-111111111111", attachment: attachment
            )
            service.uploadInputAttachments(
                deviceId: "desktop", draftId: "draft", attachments: [attachment],
                recovery: [recovery], user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                progress: { _, _ in }
            ) { result in
                defer { completed.fulfill() }
                guard case .failure(let error) = result else { XCTFail("Expected unknown write"); return }
                XCTAssertEqual((error as? RemoteAPIError)?.errorDescription, L10n.text("remote.delivery.inputUnconfirmed"))
                var expected = ["GET /api/remote/v1/file-policy", "POST /api/remote/v1/devices/desktop/input-assets"]
                if scenario != "create" {
                    expected += ["PUT /api/remote/v1/input-assets/asset/parts/2", "GET /api/remote/v1/input-assets/asset"]
                }
                XCTAssertEqual(paths, expected)
            }
            wait(for: [completed], timeout: 2)
        }
    }

    func testInputAttachmentUploadUsesFixedRecoveryIdentityPolicyChunksAndCompletes() throws {
        let completed = expectation(description: "attachment upload completed")
        let content = Data("abcde".utf8)
        let wholeHash = RemoteCommandCodec.hash(content)
        var paths: [String] = []
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            paths.append("\(request.httpMethod ?? "") \(path)")
            switch (request.httpMethod, path) {
            case ("GET", "/api/remote/v1/file-policy"):
                return .init(statusCode: 200, data: Self.attachmentFilePolicy)
            case ("POST", "/api/remote/v1/devices/desktop/input-assets"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-File-Policy-Version"), "7")
                let body = try RemoteURLProtocolStub.bodyData(for: request)
                let decoded = try JSONDecoder().decode(RemoteInputAssetCreateRequest.self, from: body)
                XCTAssertEqual(decoded.uploadRequestId, "11111111-1111-4111-8111-111111111111")
                return .init(statusCode: 200, data: Self.assetEnvelope(hash: wholeHash, status: "uploading", completedParts: []))
            case ("PUT", "/api/remote/v1/input-assets/asset/parts/1"):
                let part = Data("abc".utf8)
                XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), part)
                return .init(statusCode: 200, data: Self.partEnvelope(
                    number: 1, bytes: 3, hash: RemoteCommandCodec.hash(part)
                ))
            case ("PUT", "/api/remote/v1/input-assets/asset/parts/2"):
                let part = Data("de".utf8)
                XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), part)
                return .init(statusCode: 200, data: Self.partEnvelope(
                    number: 2, bytes: 2, hash: RemoteCommandCodec.hash(part)
                ))
            case ("POST", "/api/remote/v1/input-assets/asset/complete"):
                return .init(statusCode: 200, data: Self.assetEnvelope(hash: wholeHash, status: "ready", completedParts: [1, 2]))
            default:
                XCTFail("Unexpected request: \(request.httpMethod ?? "") \(path)")
                throw URLError(.badURL)
            }
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v2)
        let attachment = try RemoteUploadAttachment.stage(
            fileName: "notes.txt", mimeType: "text/plain", data: content, intent: .file
        )
        let recovery = try RemoteInputRecoveryAttachment(
            uploadRequestId: "11111111-1111-4111-8111-111111111111", attachment: attachment
        )
        var checkpoints: [[Int]] = []

        service.uploadInputAttachments(
            deviceId: "desktop", draftId: "draft",
            attachments: [attachment], recovery: [recovery],
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
            progress: { _, _ in },
            checkpoint: { _, _, asset in checkpoints.append(asset.completedParts) }
        ) { result in
            XCTAssertEqual(try? result.get().first?.assetId, "asset")
            XCTAssertEqual(paths, [
                "GET /api/remote/v1/file-policy",
                "POST /api/remote/v1/devices/desktop/input-assets",
                "PUT /api/remote/v1/input-assets/asset/parts/1",
                "PUT /api/remote/v1/input-assets/asset/parts/2",
                "POST /api/remote/v1/input-assets/asset/complete"
            ])
            XCTAssertTrue(checkpoints.contains([1]))
            XCTAssertTrue(checkpoints.contains([1, 2]))
            attachment.cleanup()
            completed.fulfill()
        }

        wait(for: [completed], timeout: 2)
    }

    func testRecoveredInputAttachmentSkipsServerCompletedParts() throws {
        let completed = expectation(description: "recovered attachment completed")
        let content = Data("abcde".utf8)
        let wholeHash = RemoteCommandCodec.hash(content)
        var paths: [String] = []
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            paths.append("\(request.httpMethod ?? "") \(path)")
            switch (request.httpMethod, path) {
            case ("GET", "/api/remote/v1/file-policy"):
                return .init(statusCode: 200, data: Self.attachmentFilePolicy)
            case ("GET", "/api/remote/v1/input-assets/asset"):
                return .init(statusCode: 200, data: Self.assetEnvelope(
                    hash: wholeHash, status: "uploading", completedParts: [1]
                ))
            case ("PUT", "/api/remote/v1/input-assets/asset/parts/2"):
                let part = Data("de".utf8)
                XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), part)
                return .init(statusCode: 200, data: Self.partEnvelope(
                    number: 2, bytes: 2, hash: RemoteCommandCodec.hash(part)
                ))
            case ("POST", "/api/remote/v1/input-assets/asset/complete"):
                return .init(statusCode: 200, data: Self.assetEnvelope(
                    hash: wholeHash, status: "ready", completedParts: [1, 2]
                ))
            default:
                XCTFail("Unexpected request: \(request.httpMethod ?? "") \(path)")
                throw URLError(.badURL)
            }
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v2)
        let attachment = try RemoteUploadAttachment.stage(
            fileName: "notes.txt", mimeType: "text/plain", data: content, intent: .file
        )
        var recovery = try RemoteInputRecoveryAttachment(
            uploadRequestId: "11111111-1111-4111-8111-111111111111", attachment: attachment
        )
        recovery.asset = try JSONDecoder().decode(
            RemoteAPIEnvelope<RemoteInputAssetReceipt>.self,
            from: Self.assetEnvelope(hash: wholeHash, status: "uploading", completedParts: [1])
        ).data

        service.uploadInputAttachments(
            deviceId: "desktop", draftId: "draft", attachments: [attachment],
            recovery: [recovery], user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            XCTAssertEqual(try? result.get().first?.assetId, "asset")
            XCTAssertEqual(paths, [
                "GET /api/remote/v1/file-policy",
                "GET /api/remote/v1/input-assets/asset",
                "PUT /api/remote/v1/input-assets/asset/parts/2",
                "POST /api/remote/v1/input-assets/asset/complete"
            ])
            attachment.cleanup()
            completed.fulfill()
        }

        wait(for: [completed], timeout: 2)
    }

    func testArtifactBinaryGetSendsRangeAndReturnsSecurityHeaders() throws {
        let completed = expectation(description: "artifact range returned")
        let data = Data("bc".utf8)
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=1-2")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "4")
            return .init(statusCode: 206, data: data, headers: [
                "Content-Type": "text/plain",
                "Content-Length": "2",
                "Content-Range": "bytes 1-2/3",
                "Content-Disposition": "attachment; filename=note.txt",
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
                "ETag": "\"digest\""
            ])
        }

        makeClient().getBinary(
            path: "/api/remote/v1/sessions/s/artifacts/a/versions/1/content",
            accessToken: "token", deviceCredential: "credential",
            projectionVersion: .v4, range: "bytes=1-2", maximumBytes: 2
        ) { result in
            let response = try? result.get()
            XCTAssertEqual(response?.statusCode, 206)
            XCTAssertEqual(response?.data, data)
            XCTAssertEqual(response?.header("content-range"), "bytes 1-2/3")
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    private func makePreviewZip(in root: URL, files: [(String, Data)]) throws -> URL {
        let url = root.appendingPathComponent(UUID().uuidString + ".zip")
        let archive = try Archive(url: url, accessMode: .create)
        for (path, bytes) in files {
            try archive.addEntry(with: path, type: .file, uncompressedSize: Int64(bytes.count),
                                 compressionMethod: .deflate) { offset, count in
                bytes.subdata(in: Int(offset)..<(Int(offset) + count))
            }
        }
        return url
    }

    func testLegacyPinnedArtifactUsesHistoricalFilenameForExport() {
        let version = RemoteArtifactVersion(artifactVersion: "1", assetId: "asset", assetVersion: "1",
            fileName: nil, mimeType: "application/zip", sizeBytes: "10", sha256: "", publishedAt: "")
        let url = URL(fileURLWithPath: "/cache/content.zip")
        XCTAssertEqual(RemoteDownloadedArtifact(url: url, version: version, artifactName: "新版.html",
                                                pinnedName: "历史.zip").name, "历史.zip")
        XCTAssertEqual(RemoteDownloadedArtifact(url: url, version: version, artifactName: "当前.zip").name, "当前.zip")
    }

    func testLongPreviewCopyFilenameCanBeExportedWithItsLabelAndExtension() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let original = root.appendingPathComponent("content.pdf")
        let bytes = Data("preview-only PDF".utf8)
        try bytes.write(to: original)
        for stem in [String(repeating: "a", count: 251), String(repeating: "报", count: 83)] {
            let expectedSuffix = " (" + L10n.text("artifact.preview.copyOnly") + ").pdf"
            let name = ConversationArtifactFileExporter.previewCopyName(stem + ".pdf")
            XCTAssertTrue(name.hasSuffix(expectedSuffix))
            XCTAssertLessThanOrEqual(name.utf8.count, 255)
            let done = expectation(description: "export the verified copy")
            ConversationArtifactFileExporter.prepare(url: original, name: name) { result in
                defer { done.fulfill() }
                do {
                    let file = try result.get()
                    defer { try? FileManager.default.removeItem(at: file.directory) }
                    XCTAssertEqual(file.url.lastPathComponent, name)
                    XCTAssertEqual(try Data(contentsOf: file.url), bytes)
                } catch { XCTFail(error.localizedDescription) }
            }
            wait(for: [done], timeout: 5)
        }
    }

    func testShareOriginalZIPKeepsSelectedFilenameAndArchiveBytes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let zip = try makePreviewZip(in: root, files: [("报告.html", Data("<p>报告</p>".utf8)),
                                                       ("styles.css", Data("p{color:blue}".utf8))])
        let original = try Data(contentsOf: zip)
        let selected = RemoteArtifactVersion(artifactVersion: "2", assetId: "zip", assetVersion: "1",
            fileName: "原始交付.zip", mimeType: "application/zip", sizeBytes: String(original.count),
            sha256: RemoteCommandCodec.hash(original), publishedAt: "")
        let manifest = Self.artifactFixture(content: Data("latest".utf8)).artifact
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v1/sessions/session/artifacts/artifact/versions/2/content")
            var response = Self.artifactContentStub(original, total: original.count, hash: selected.sha256)
            response.headers["Content-Type"] = "application/zip"
            return response
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(),
            artifactFiles: RemoteArtifactFileStore(rootURL: root.appendingPathComponent("cache")))
        let done = expectation(description: "system share receives original archive")
        service.downloadArtifact(sessionId: "session", artifact: manifest, version: selected, purpose: .preview,
            scope: RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone"),
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }) { result in
            guard case .success(let url) = result else { XCTFail("ZIP download failed"); done.fulfill(); return }
            let file = RemoteDownloadedArtifact(url: url, version: selected, artifactName: manifest.name, pinnedName: "旧标题.html")
            ConversationArtifactFileExporter.prepare(url: file.url, name: file.name) { result in
                defer { done.fulfill() }
                do {
                    let shared = try result.get()
                    defer { try? FileManager.default.removeItem(at: shared.directory) }
                    XCTAssertEqual(shared.url.lastPathComponent, "原始交付.zip")
                    XCTAssertEqual(try Data(contentsOf: shared.url), original)
                } catch { XCTFail(error.localizedDescription) }
            }
        }
        wait(for: [done], timeout: 5)
    }

    // A hosted test needs an active scene to keep WebKit in the foreground.
    // The standalone XCTest runner has no UIApplication or connected scenes.
    @MainActor
    private final class HTMLReader: NSObject, WKNavigationDelegate {
        let origin: RemoteHTMLPreviewOrigin
        let web: WKWebView
        let window: UIWindow
        private var loading: XCTestExpectation?
        private(set) var finished: WKNavigation?

        init(entry: URL) {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            let origin = RemoteHTMLPreviewOrigin(entry: entry)
            origin.register(in: config)
            self.origin = origin
            let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
            self.web = web
            if Bundle.main.bundleURL.pathExtension == "app",
               let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }) {
                window = UIWindow(windowScene: scene)
            } else {
                window = UIWindow(frame: web.frame)
            }
            super.init()
            let controller = UIViewController()
            controller.view = web
            window.rootViewController = controller
            window.makeKeyAndVisible()
            window.layoutIfNeeded()
            XCTAssertTrue(web.window === window)
            web.navigationDelegate = self
        }

        func load(_ expectation: XCTestExpectation) throws -> WKNavigation {
            loading = expectation
            return try XCTUnwrap(web.load(URLRequest(url: origin.entryURL, cachePolicy: .reloadIgnoringLocalCacheData)))
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            finished = navigation
            loading?.fulfill()
            loading = nil
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            fail(error.localizedDescription)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            fail(error.localizedDescription)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            fail("WebKit content process terminated")
        }

        private func fail(_ reason: String) {
            XCTFail(reason)
            loading?.fulfill()
            loading = nil
        }

        func close() {
            web.navigationDelegate = nil
            web.stopLoading()
            window.isHidden = true
        }
    }

    @MainActor
    func testPinnedHTMLBundleDownloadsRendersAndExportsOriginal() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: root) }
        let name = "周报.htm"
        let html = Data("""
        <!doctype html><meta charset="utf-8"><link rel="stylesheet" href="assets/theme.css">
        <button id="open" onclick="document.title='已展开'">展开</button><script src="assets/chart.js"></script><script type="module" src="assets/chart.mjs"></script>
        """.utf8)
        let zip = try Data(contentsOf: makePreviewZip(in: root, files: [
            (name, html), ("assets/chart.mjs", Data("document.body.dataset.module = 'loaded'".utf8)), ("assets/data.json", Data(#"{"label":"图表"}"#.utf8)), ("assets/theme.css", Data("button{color:rgb(12, 34, 56)}".utf8)),
            ("assets/chart.js", Data("document.title='周报';document.addEventListener('securitypolicyviolation',()=>document.body.dataset.blocked='yes');fetch('https://invalid.invalid/data').catch(()=>{});".utf8))
        ]))
        let hash = RemoteCommandCodec.hash(html), zipHash = RemoteCommandCodec.hash(zip)
        let version = RemoteArtifactVersion(artifactVersion: "2", assetId: "id", assetVersion: "1",
            fileName: name, mimeType: "text/html", sizeBytes: String(html.count), sha256: hash, publishedAt: "",
            previewBundle: RemotePreviewBundle(sizeBytes: String(zip.count), sha256: zipHash))
        let latest = Self.artifactFixture(content: Data("new version".utf8)).version
        let manifest = RemoteArtifact(artifactId: "artifact", sessionId: "session", name: "renamed.txt",
            revision: "4", latestVersion: latest.artifactVersion, lastCaptureSequence: nil, availability: "ready",
            syncState: "idle", reason: nil, latest: latest, pendingArtifactVersion: nil, selectedVersion: version, updatedAt: "")
        let envelope = try JSONSerialization.data(withJSONObject: ["code": 0, "message": "ok",
            "data": JSONSerialization.jsonObject(with: JSONEncoder().encode(manifest))])
        var paths = [String]()
        var serveDamagedZip = true
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            paths.append(url.path)
            if url.path.hasSuffix("/artifact") {
                XCTAssertEqual(url.query, "version=2")
                return .init(statusCode: 200, data: envelope)
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
            let isBundle = url.path.hasSuffix("/preview-bundle")
            var data = isBundle ? zip : html
            if isBundle, serveDamagedZip {
                data[0] ^= 1
                serveDamagedZip = false
            }
            var response = Self.artifactContentStub(data, total: data.count, hash: isBundle ? zipHash : hash)
            response.headers["Content-Type"] = isBundle ? "application/zip" : "text/html"
            return response
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(),
                                           artifactFiles: RemoteArtifactFileStore(rootURL: root.appendingPathComponent("cache")))
        service.configureProjection(.v4)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var artifact: RemoteArtifact?
        let detail = expectation(description: "pinned manifest")
        service.fetchArtifact(sessionId: "session", artifactId: "artifact", version: "2", user: RemoteTestFixture.user,
                              localDevice: RemoteTestFixture.localDevice) { artifact = try? $0.get(); detail.fulfill() }
        wait(for: [detail], timeout: 5)
        let selected = try XCTUnwrap(artifact?.selected(requestedVersion: "2"))
        func download(preview: Bool, version: RemoteArtifactVersion) throws -> URL {
            let done = expectation(description: "fixed-version download")
            var result: Result<URL, Error>?
            service.downloadArtifact(sessionId: "session", artifact: manifest, version: version, purpose: preview ? .preview : .content,
                scope: scope, user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                progress: { _, _ in }) { result = $0; done.fulfill() }
            wait(for: [done], timeout: 5)
            return try XCTUnwrap(result).get()
        }
        XCTAssertThrowsError(try download(preview: true, version: selected)) { error in
            XCTAssertEqual(error as? RemoteArtifactFileError, .checksumMismatch)
        }
        let entry = try download(preview: true, version: selected)
        XCTAssertTrue(RemoteHTMLPreview.isBundleEntry(entry))
        XCTAssertEqual(entry.lastPathComponent, name)
        let exported = expectation(description: "share the complete website")
        ConversationArtifactFileExporter.prepare(url: entry, name: name) { result in
            defer { exported.fulfill() }
            do {
                let file = try result.get()
                defer { try? FileManager.default.removeItem(at: file.directory) }
                XCTAssertEqual(file.url.lastPathComponent, "周报.zip")
                XCTAssertEqual(try Data(contentsOf: file.url), zip)
            } catch { XCTFail(error.localizedDescription) }
        }
        wait(for: [exported], timeout: 5)
        XCTAssertEqual(try download(preview: true, version: selected), entry)
        let original = try download(preview: false, version: selected)
        XCTAssertFalse(RemoteHTMLPreview.isBundleEntry(original))
        XCTAssertEqual(try Data(contentsOf: original), html)
        var legacy = selected
        legacy.previewBundle = nil
        XCTAssertEqual(try download(preview: true, version: legacy), original)
        XCTAssertEqual(paths.map { ($0 as NSString).lastPathComponent }, ["artifact", "preview-bundle", "preview-bundle", "content"])
        XCTAssertTrue(paths.dropFirst().allSatisfy { $0.contains("/versions/2/") })

        let reader = HTMLReader(entry: entry)
        defer { reader.close() }
        let web = reader.web
        let loaded = expectation(description: "WebKit finished local HTML")
        let navigation = try reader.load(loaded)
        wait(for: [loaded], timeout: 15)
        XCTAssertTrue(reader.finished === navigation)
        let interaction = expectation(description: "relative CSS and JS, CSP and DOM interaction")
        web.callAsyncJavaScript("""
            // WebKit can deliver the CSP event after the page finishes loading.
            if (!document.body.dataset.blocked) {
                await new Promise(resolve => document.addEventListener('securitypolicyviolation', resolve, {once:true}));
            }
            const button = document.querySelector('button');
            const before = document.title;
            button.click();
            return [before, document.title, getComputedStyle(button).color, document.body.dataset.blocked];
            """, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): XCTAssertEqual(value as? [String], ["周报", "已展开", "rgb(12, 34, 56)", "yes"])
                case .failure(let error): XCTFail(error.localizedDescription)
                }
                interaction.fulfill()
            }
        wait(for: [interaction], timeout: 5)
        let module = expectation(description: "load the module from a nested directory")
        web.callAsyncJavaScript("""
            await import('./assets/chart.mjs');
            return document.body.dataset.module;
            """, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): XCTAssertEqual(value as? String, "loaded")
            case .failure(let error): XCTFail(String(describing: error))
            }
            module.fulfill()
        }
        wait(for: [module], timeout: 5)
        let json = expectation(description: "load bundled JSON for interactive charts")
        web.callAsyncJavaScript("return (await (await fetch('assets/data.json')).json()).label", arguments: [:],
                                in: nil, in: .page) { result in
            switch result {
            case .success(let value): XCTAssertEqual(value as? String, "图表")
            case .failure(let error): XCTFail(error.localizedDescription)
            }
            json.fulfill()
        }
        wait(for: [json], timeout: 5)
    }

    @MainActor
    func testHTMLPreviewResolvesLocalBaseAndRejectsRemoteBase() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // All three archives replace index.html under the same root. Reuse one
        // reader to avoid repeated WebContent launches, checking each fresh DOM.
        var reader: HTMLReader?
        defer { reader?.close() }
        for (base, local) in [("./assets/", true), ("https://invalid.invalid/", false), ("//invalid.invalid/", false)] {
            let html = Data("<base href='\(base)'><link rel='stylesheet' href='theme.css'><p>Preview</p>".utf8)
            let zip = try makePreviewZip(in: root, files: [
                ("index.html", html), ("assets/theme.css", Data("p{color:rgb(12,34,56)}".utf8)),
                ("theme.css", Data("p{color:rgb(65,43,21)}".utf8))
            ])
            let entry = try RemoteHTMLPreview.unpack(zip, entryName: "index.html", size: Int64(html.count),
                                                     sha256: RemoteCommandCodec.hash(html))
            if reader == nil { reader = HTMLReader(entry: entry) }
            let current = try XCTUnwrap(reader)
            let loaded = expectation(description: "WebKit resolved the base URL")
            let navigation = try current.load(loaded)
            await fulfillment(of: [loaded], timeout: 15)
            XCTAssertTrue(current.finished === navigation)
            let checked = expectation(description: "only local stylesheets resolve")
            current.web.evaluateJavaScript("""
                [document.querySelector('base').getAttribute('href'), document.baseURI,
                 getComputedStyle(document.querySelector('p')).color]
                """) { value, error in
                XCTAssertNil(error)
                XCTAssertEqual(value as? [String], [base, local ? "lobster-preview://artifact/assets/" : current.origin.entryURL.absoluteString,
                                                    local ? "rgb(12, 34, 56)" : "rgb(65, 43, 21)"])
                checked.fulfill()
            }
            await fulfillment(of: [checked], timeout: 5)
        }
    }

    func testHTMLPreviewCachesResourceOnlyUpdatesPerVersionAndOwner() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = RemoteArtifactFileStore(rootURL: root.appendingPathComponent("cache"))
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "other", scopeKey: "personal", mobileDeviceId: "phone")
        let html = Data("<link rel='stylesheet' href='a.css'>".utf8)
        let manifest = Self.artifactFixture(content: html).artifact
        func publish(_ number: String, css: String, owner: RemoteOwnerScope) throws -> URL {
            let archive = try makePreviewZip(in: root, files: [("报告.html", html), ("a.css", Data(css.utf8))])
            let bytes = try Data(contentsOf: archive)
            let version = RemoteArtifactVersion(artifactVersion: number, assetId: "asset", assetVersion: "1",
                fileName: "preview.zip", mimeType: "application/zip", sizeBytes: String(bytes.count),
                sha256: RemoteCommandCodec.hash(bytes), publishedAt: "")
            var prepared = try store.prepare(scope: owner, sessionId: "session", artifact: manifest,
                                             version: version, representation: .htmlBundle)
            try store.append(bytes, etag: version.sha256, metadata: &prepared.metadata, partURL: prepared.partURL, scope: owner)
            let zip = try store.finish(metadata: &prepared.metadata, partURL: prepared.partURL, finalURL: prepared.finalURL)
            let entry = try RemoteHTMLPreview.unpack(zip, entryName: "报告.html", size: Int64(html.count),
                                                     sha256: RemoteCommandCodec.hash(html))
            return entry.deletingLastPathComponent().appendingPathComponent("a.css")
        }
        let first = try publish("1", css: "body{color:red}", owner: scope)
        let latest = try publish("2", css: "body{color:blue}", owner: scope)
        let secondOwner = try publish("1", css: "body{color:black}", owner: other)
        XCTAssertEqual(try String(contentsOf: first), "body{color:red}")
        XCTAssertEqual(try String(contentsOf: latest), "body{color:blue}")
        store.clear(scope: scope, sessionId: "session")
        XCTAssertFalse(FileManager.default.fileExists(atPath: first.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: latest.path))
        XCTAssertEqual(try String(contentsOf: secondOwner), "body{color:black}")
    }

    func testReopeningHTMLPreviewRepairsAnIncompleteExtractedCache() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("<h1>Original</h1>".utf8)
        let css = Data("h1{color:green}".utf8)
        let zip = try makePreviewZip(in: root, files: [("report.html", html), ("assets/style.css", css)])
        func reopen() throws -> URL {
            try RemoteHTMLPreview.unpack(zip, entryName: "report.html", size: Int64(html.count),
                                         sha256: RemoteCommandCodec.hash(html))
        }
        let entry = try reopen()
        let stylesheet = entry.deletingLastPathComponent().appendingPathComponent("assets/style.css")
        try FileManager.default.removeItem(at: stylesheet)
        XCTAssertEqual(try reopen(), entry)
        XCTAssertEqual(try Data(contentsOf: stylesheet), css)
        try Data(repeating: 65, count: html.count).write(to: entry)
        XCTAssertEqual(try Data(contentsOf: reopen()), html)
        try FileManager.default.removeItem(at: entry)
        XCTAssertEqual(try Data(contentsOf: reopen()), html)
    }

    func testHTMLBundleRejectsInvalidEntryWithoutPublishingPartialFiles() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("<h1>hello</h1>".utf8)
        let hash = RemoteCommandCodec.hash(html)
        for (resource, digest) in [("../outside.css", hash), ("script.zip", hash), ("a.css", String(repeating: "0", count: 64))] {
            let zip = try makePreviewZip(in: root, files: [("report.html", html), (resource, Data("css".utf8))])
            XCTAssertThrowsError(try RemoteHTMLPreview.unpack(zip, entryName: "report.html", size: Int64(html.count), sha256: digest))
            XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: root.path).allSatisfy { $0.hasSuffix(".zip") })
        }
    }

    @MainActor
    func testOfficePDFDownloadPreviewAndExportOriginal() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let original = Data("original document".utf8)
        let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 300, height: 420)).pdfData { context in
            context.beginPage()
            ("Report" as NSString).draw(at: CGPoint(x: 30, y: 50), withAttributes: nil)
            context.beginPage()
        }
        let mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        let version = RemoteArtifactVersion(artifactVersion: "2", assetId: "asset", assetVersion: "1",
            fileName: "年度报告.docx", mimeType: mime, sizeBytes: String(original.count),
            sha256: RemoteCommandCodec.hash(original), publishedAt: "", previewKind: "document",
            compatiblePreview: .init(mimeType: "application/pdf", sizeBytes: String(pdf.count), sha256: RemoteCommandCodec.hash(pdf)))
        let manifest = Self.artifactFixture(content: original).artifact
        var paths = [String]()
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            paths.append(path)
            let isCopy = path.hasSuffix("/compatible-preview")
            let bytes = isCopy ? pdf : original
            var response = Self.artifactContentStub(bytes, total: bytes.count, hash: RemoteCommandCodec.hash(bytes))
            response.headers["Content-Type"] = isCopy ? "application/pdf" : mime
            return response
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: RemoteArtifactFileStore(rootURL: root))
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        func download(_ purpose: RemoteArtifactPurpose, _ completion: @escaping (Result<URL, Error>) -> Void) {
            service.downloadArtifact(sessionId: "session", artifact: manifest, version: version, purpose: purpose,
                scope: scope, user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                progress: { _, _ in }, completion: completion)
        }
        let ready = expectation(description: "PDF downloaded")
        var downloaded: Result<URL, Error>?
        download(.preview) { downloaded = $0; ready.fulfill() }
        wait(for: [ready], timeout: 10)
        let url = try XCTUnwrap(downloaded).get()
        var file = RemoteDownloadedArtifact(url: url, version: version, artifactName: "report.docx")
        file.loadOriginal = { download(.content, $0) }
        let item = ConversationArtifactPreviewItem(file: file)
        XCTAssertEqual(item.descriptor.iconStyle, .pdf)
        XCTAssertEqual(item.name, "年度报告.docx")
        let window = Self.showReader(ArtifactPDFPreview(url: item.url) { XCTFail("Invalid PDF") })
        defer { window.isHidden = true }
        let view = try XCTUnwrap(Self.findReader(PDFView.self, in: window))
        XCTAssertEqual(view.document?.pageCount, 2)
        XCTAssertTrue(view.autoScales)
        let exported = expectation(description: "Original exported")
        item.prepareExport { result in
            defer { exported.fulfill() }
            guard case .success(let output) = result else { return XCTFail("Export failed") }
            defer { try? FileManager.default.removeItem(at: output.directory) }
            XCTAssertEqual(output.url.lastPathComponent, "年度报告.docx")
            XCTAssertEqual(try? Data(contentsOf: output.url), original)
        }
        wait(for: [exported], timeout: 10)
        XCTAssertEqual(paths, ["compatible-preview", "content"].map { "/api/remote/v1/sessions/session/artifacts/artifact/versions/2/" + $0 })
    }

    @MainActor
    private static func showReader<Content: View>(_ content: Content) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        window.rootViewController = UIHostingController(rootView: content)
        window.isHidden = false
        window.layoutIfNeeded()
        window.rootViewController?.view.layoutIfNeeded()
        return window
    }

    @MainActor
    private static func findReader<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        for child in view.subviews {
            if let match = findReader(type, in: child) { return match }
        }
        return nil
    }

    @MainActor
    func testOfficeWebReadersRenderLocalFilesAndRejectBrokenContent() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let sheets = """
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="销售" sheetId="1" r:id="rId1"/><sheet name="明细" sheetId="2" r:id="rId2"/></sheets></workbook>
        """
        let links = """
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
        </Relationships>
        """
        let sheet = """
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="2" width="42" customWidth="1"/></cols>
        <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>季度汇总</t></is></c></row>
        <row r="2"><c r="A2"><f>1-1</f><v>0</v></c><c r="B2"><v>12345</v></c></row></sheetData>
        <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>
        """
        let document = """
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:r><w:t>年度总结</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p>
        <w:p><w:r><w:t>第二页</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>
        """
        let documentLinks = """
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
        </Relationships>
        """
        let workbook = [("xl/workbook.xml", Data(sheets.utf8)), ("xl/_rels/workbook.xml.rels", Data(links.utf8)),
                        ("xl/worksheets/sheet1.xml", Data(sheet.utf8)),
                        ("xl/worksheets/sheet2.xml", Data(sheet.replacingOccurrences(of: "季度汇总", with: "成本").utf8))]
        let cases: [(OfficePreview.Format, [(String, Data)], String?)] = [
            (.xlsx, workbook, """
                const buttons = document.querySelectorAll('button');
                const table = document.querySelector('table');
                if (!table || buttons.length !== 2) return false;
                const valid = table.rows[0].cells[0].colSpan === 2 && table.rows[1].cells[0].textContent === '0'
                    && table.offsetWidth > document.querySelector('main').clientWidth;
                buttons[1].click();
                return valid && document.querySelector('table').textContent.includes('成本');
                """),
            (.docx, [("_rels/.rels", Data(documentLinks.utf8)), ("word/document.xml", Data(document.utf8))], """
                const pages = document.querySelectorAll('.page');
                return pages.length === 2 && pages[1].textContent.includes('第二页')
                    && pages[0].getBoundingClientRect().width <= document.documentElement.clientWidth;
                """),
            (.xlsx, workbook + [("xl/charts/chart1.xml", Data())], nil),
            (.xlsx, [("xl/worksheets/sheet1.xml", Data("<worksheet><mergeCell ref=\"A1:XFD1048576\"/></worksheet>".utf8))], nil),
            (.docx, [], nil)
        ]
        for (format, files, check) in cases {
            let url = root.appendingPathComponent(UUID().uuidString + "." + format.rawValue)
            if files.isEmpty { try Data("broken".utf8).write(to: url) }
            else { try FileManager.default.moveItem(at: makePreviewZip(in: root, files: files), to: url) }
            var failed = false
            let window = Self.showReader(OfficePreview(url: url, format: format) { failed = true })
            defer { window.isHidden = true }
            let view = try XCTUnwrap(Self.findReader(WKWebView.self, in: window))
            var rendered = false
            let probe = check ?? "return !!document.querySelector('main table, main .page');"
            // Cold simulators may need to launch a new WebContent process for each isolated reader.
            let deadline = Date().addingTimeInterval(60)
            while Date() < deadline {
                try await Task.sleep(nanoseconds: 100_000_000)
                if failed { break }
                if let value = try? await view.evaluateJavaScript("(() => { \(probe) })()") as? Bool, value {
                    rendered = true
                    break
                }
            }
            XCTAssertEqual(failed, check == nil, "\(format) fallback")
            XCTAssertEqual(rendered, check != nil, "\(format) render")
        }
    }

    func testCompatiblePreviewUsesItsOwnBytesAndKeepsOriginalForExport() throws {
        let original = Data("AVIF fixture".utf8), copy = Data("PNG fixture".utf8)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let manifest = Self.artifactFixture(content: original).artifact
        let version = RemoteArtifactVersion(artifactVersion: "2", assetId: "asset", assetVersion: "1",
            fileName: "drawing.avif", mimeType: "image/avif", sizeBytes: String(original.count),
            sha256: RemoteCommandCodec.hash(original), publishedAt: "", previewKind: "image",
            compatiblePreview: .init(mimeType: "image/png", sizeBytes: String(copy.count), sha256: RemoteCommandCodec.hash(copy)))
        var paths = [String]()
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            paths.append(path)
            let isCopy = path.hasSuffix("/compatible-preview")
            let bytes = isCopy ? copy : original
            var response = Self.artifactContentStub(bytes, total: bytes.count, hash: RemoteCommandCodec.hash(bytes))
            response.headers["Content-Type"] = isCopy ? "image/png" : "image/avif"
            return response
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: RemoteArtifactFileStore(rootURL: root))
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        for purpose in [RemoteArtifactPurpose.preview, .export, .preview] {
            let done = expectation(description: "download selected representation")
            var result: Result<URL, Error>?
            service.downloadArtifact(sessionId: "session", artifact: manifest, version: version, purpose: purpose,
                scope: scope, user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                progress: { _, _ in }) { result = $0; done.fulfill() }
            wait(for: [done], timeout: 5)
            let url = try XCTUnwrap(result).get()
            XCTAssertEqual(url.pathExtension, purpose == .preview ? "png" : "avif")
            XCTAssertEqual(try Data(contentsOf: url), purpose == .preview ? copy : original)
        }
        XCTAssertEqual(paths, ["compatible-preview", "content"].map { "/api/remote/v1/sessions/session/artifacts/artifact/versions/2/" + $0 })
    }

    func testHTMLBundleExpandedLimitAndNewResourceTypes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let html = Data("<h1>Report</h1>".utf8)
        let small = [("index.html", html), ("assets/chart.svg", Data("<svg/>".utf8)), ("assets/module.mjs", Data("export {}".utf8))]
        let remaining = 100 * 1024 * 1024 - small.reduce(0) { $0 + $1.1.count }
        for excess in [0, 1] {
            let zip = try makePreviewZip(in: root, files: small + [("assets/test.woff2", Data(repeating: 0, count: remaining + excess))])
            let unpack = { try RemoteHTMLPreview.unpack(zip, entryName: "index.html", size: Int64(html.count), sha256: RemoteCommandCodec.hash(html)) }
            if excess == 0 {
                let entry = try unpack()
                XCTAssertEqual(try entry.deletingLastPathComponent().appendingPathComponent("assets/test.woff2")
                    .resourceValues(forKeys: [.fileSizeKey]).fileSize, remaining)
            } else {
                XCTAssertThrowsError(try unpack())
            }
        }
    }

    func testCancellingFileReadsStopsBothTransportsButKeepsDeviceRecheckAndAllowsNewReads() {
        let session = RemoteURLProtocolStub.session()
        let client = RemoteAPIClient(baseURL: URL(string: "https://remote.test")!, session: session)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let files = RemoteArtifactFileStore(rootURL: root)
        let service = RemoteSessionService(api: client, auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        let user = RemoteTestFixture.user
        let device = RemoteTestFixture.localDevice
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        defer { service.invalidate(); files.clear(scope: scope); session.invalidateAndCancel() }
        let fixture = Self.artifactFixture(content: Data("held".utf8))
        let started = expectation(description: "both file requests in flight")
        started.expectedFulfillmentCount = 2
        let devices = expectation(description: "device recheck still completes")
        let renewed = expectation(description: "new file request succeeds")
        let stale = expectation(description: "cancelled progress and completion stay silent")
        stale.isInverted = true
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            if request.url?.lastPathComponent == "devices" {
                return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: []), delay: 0.1)
            }
            if request.url?.path.contains("/renewed/") == true {
                return .init(statusCode: 200, data: Data("new".utf8))
            }
            started.fulfill()
            return .init(statusCode: 200, data: Data("held".utf8), delay: 10)
        }
        service.fetchInputAttachmentPreview(assetId: "held", sessionId: "session", messageId: "message",
            user: user, localDevice: device) { _ in stale.fulfill() }
        service.downloadArtifact(sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: user, localDevice: device, progress: { _, _ in stale.fulfill() }) { _ in stale.fulfill() }
        wait(for: [started], timeout: 3)
        service.fetchDevices(user: user, localDevice: device) { result in
            XCTAssertEqual(try? result.get().items.count, 0)
            devices.fulfill()
        }
        service.cancelFileReads()
        let checked = expectation(description: "no active binary tasks")
        session.getAllTasks { tasks in
            XCTAssertFalse(tasks.contains { $0.currentRequest?.url?.lastPathComponent == "content" && $0.state == .running })
            checked.fulfill()
        }
        wait(for: [checked], timeout: 2)
        service.fetchInputAttachmentPreview(assetId: "renewed", sessionId: "session", messageId: "message",
            user: user, localDevice: device) { result in
            XCTAssertEqual(try? result.get(), Data("new".utf8))
            renewed.fulfill()
        }
        wait(for: [devices, renewed], timeout: 3)
        wait(for: [stale], timeout: 0.1)
    }

    func testArtifactDownloadAccepts200AndVerifiesDigest() throws {
        let completed = expectation(description: "artifact downloaded")
        let content = Data("hello artifact".utf8)
        let fixture = Self.artifactFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteArtifactFileStore(rootURL: root)
        RemoteURLProtocolStub.install { request in
            XCTAssertNil(request.value(forHTTPHeaderField: "Range"))
            return Self.artifactContentStub(content, total: content.count, hash: fixture.version.sha256)
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        service.downloadArtifact(
            sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            let url = try? result.get()
            XCTAssertEqual(url.flatMap { try? Data(contentsOf: $0) }, content)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testTwoDeliveredPDFFilesDownloadAsIndependentFixedVersions() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let files = RemoteArtifactFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v5)
        var downloadedURLs: [URL] = []
        for index in 1...2 {
            // Deliberately non-UTF8 bytes detect accidental text transcoding.
            let content = Data("%PDF-1.7\n".utf8) + Data([0xff, 0x00, 0x80, UInt8(index)])
            let hash = RemoteCommandCodec.hash(content)
            let version = RemoteArtifactVersion(
                artifactVersion: "3", assetId: "asset-\(index)", assetVersion: "1",
                fileName: "worksheet-\(index).pdf", mimeType: "application/pdf",
                sizeBytes: String(content.count), sha256: hash, publishedAt: "2026-10-10T00:00:00Z"
            )
            let artifact = RemoteArtifact(
                artifactId: "pdf-\(index)", sessionId: "session", name: "worksheet-\(index).pdf",
                revision: "12", latestVersion: "3", lastCaptureSequence: "4",
                availability: "ready", syncState: "idle", reason: nil,
                latest: version, pendingArtifactVersion: nil, selectedVersion: nil,
                updatedAt: "2026-10-10T00:00:00Z"
            )
            let completed = expectation(description: "PDF \(index)")
            RemoteURLProtocolStub.install { request in
                XCTAssertTrue(request.url?.path.contains("pdf-\(index)") == true)
                XCTAssertTrue(request.url?.path.contains("/versions/3/") == true)
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "5")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
                return .init(statusCode: 200, data: content, headers: [
                    "Content-Type": "application/pdf", "Content-Length": String(content.count),
                    "Content-Disposition": "attachment; filename=worksheet-\(index).pdf",
                    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
                    "ETag": "\"\(hash)\""
                ])
            }
            service.downloadArtifact(
                sessionId: "session", artifact: artifact, version: version,
                scope: scope, user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice,
                progress: { _, _ in }
            ) { result in
                if let url = try? result.get() {
                    XCTAssertEqual(try? Data(contentsOf: url), content)
                    XCTAssertEqual(url.pathExtension, "pdf")
                    downloadedURLs.append(url)
                } else { XCTFail("PDF download failed: \(result)") }
                completed.fulfill()
            }
            wait(for: [completed], timeout: 3)
        }
        XCTAssertEqual(Set(downloadedURLs).count, 2)
    }

    func testArtifactDownloadResumesPersistedPartWithValidatedRange() throws {
        let completed = expectation(description: "artifact resumed")
        let content = Data("abcde".utf8)
        let fixture = Self.artifactFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteArtifactFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var prepared = try files.prepare(
            scope: scope, sessionId: "session", artifact: fixture.artifact,
            version: fixture.version
        )
        try files.append(
            Data("abc".utf8), etag: fixture.version.sha256,
            metadata: &prepared.metadata, partURL: prepared.partURL, scope: scope
        )
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=3-4")
            return Self.artifactContentStub(
                Data("de".utf8), status: 206, start: 3,
                total: content.count, hash: fixture.version.sha256
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        service.downloadArtifact(
            sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            let url = try? result.get()
            XCTAssertEqual(url.flatMap { try? Data(contentsOf: $0) }, content)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testArtifactDownloadRejectsBadDigestAndRemovesPartial() throws {
        let completed = expectation(description: "bad digest rejected")
        let expected = Data("abcde".utf8)
        let fixture = Self.artifactFixture(content: expected)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteArtifactFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        RemoteURLProtocolStub.install { _ in
            Self.artifactContentStub(
                Data("xxxxx".utf8), total: expected.count, hash: fixture.version.sha256
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        service.downloadArtifact(
            sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            guard case .failure(let error) = result else {
                XCTFail("Expected checksum failure"); completed.fulfill(); return
            }
            XCTAssertEqual(error as? RemoteArtifactFileError, .checksumMismatch)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testArtifactDownloadRestartsWhenPersistedETagChanges() throws {
        let completed = expectation(description: "artifact restarted")
        let content = Data("abcde".utf8)
        let fixture = Self.artifactFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteArtifactFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var prepared = try files.prepare(
            scope: scope, sessionId: "session", artifact: fixture.artifact,
            version: fixture.version
        )
        try files.append(
            Data("abc".utf8), etag: "stale-etag",
            metadata: &prepared.metadata, partURL: prepared.partURL, scope: scope
        )
        var requestCount = 0
        RemoteURLProtocolStub.install { request in
            requestCount += 1
            if requestCount == 1 {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=3-4")
                return Self.artifactContentStub(
                    Data("de".utf8), status: 206, start: 3,
                    total: content.count, hash: fixture.version.sha256
                )
            }
            XCTAssertNil(request.value(forHTTPHeaderField: "Range"))
            return Self.artifactContentStub(
                content, total: content.count, hash: fixture.version.sha256
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        service.downloadArtifact(
            sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            let url = try? result.get()
            XCTAssertEqual(url.flatMap { try? Data(contentsOf: $0) }, content)
            XCTAssertEqual(requestCount, 2)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testArtifactDownloadRejectsInvalidContentRange() throws {
        let completed = expectation(description: "bad range rejected")
        let content = Data("abcde".utf8)
        let fixture = Self.artifactFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteArtifactFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var prepared = try files.prepare(
            scope: scope, sessionId: "session", artifact: fixture.artifact,
            version: fixture.version
        )
        try files.append(
            Data("abc".utf8), etag: fixture.version.sha256,
            metadata: &prepared.metadata, partURL: prepared.partURL, scope: scope
        )
        RemoteURLProtocolStub.install { _ in
            Self.artifactContentStub(
                Data("de".utf8), status: 206, start: 2,
                total: content.count, hash: fixture.version.sha256
            )
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub(), artifactFiles: files)
        service.configureProjection(.v4)
        service.downloadArtifact(
            sessionId: "session", artifact: fixture.artifact, version: fixture.version,
            scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            guard case .failure(let error) = result else {
                XCTFail("Expected invalid range failure"); completed.fulfill(); return
            }
            XCTAssertEqual(error as? RemoteArtifactFileError, .invalidResponse)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testArtifactFileStoreRejectsInsufficientDiskAndIsolatesOwners() throws {
        let content = Data("abcde".utf8)
        let fixture = Self.artifactFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let fullStore = RemoteArtifactFileStore(rootURL: root, availableCapacity: { _ in 0 })
        let first = RemoteOwnerScope(userId: "first", scopeKey: "personal", mobileDeviceId: "phone")
        var prepared = try fullStore.prepare(
            scope: first, sessionId: "session", artifact: fixture.artifact,
            version: fixture.version
        )
        XCTAssertThrowsError(try fullStore.append(
            content, etag: fixture.version.sha256,
            metadata: &prepared.metadata, partURL: prepared.partURL, scope: first
        )) { error in
            XCTAssertEqual(error as? RemoteArtifactFileError, .insufficientDisk)
        }

        let store = RemoteArtifactFileStore(rootURL: root)
        let second = RemoteOwnerScope(userId: "second", scopeKey: "personal", mobileDeviceId: "phone")
        let secondPrepared = try store.prepare(
            scope: second, sessionId: "session", artifact: fixture.artifact,
            version: fixture.version
        )
        XCTAssertTrue(FileManager.default.fileExists(atPath: secondPrepared.partURL.path))
        store.clear(scope: first)
        XCTAssertTrue(FileManager.default.fileExists(atPath: secondPrepared.partURL.path))
        store.clear(scope: second)
    }

    func testHistoricalAttachmentMetadataRequiresMessageContext() {
        let completed = expectation(description: "attachment metadata")
        let content = Data("hello attachment".utf8)
        let fixture = Self.inputAttachmentFixture(content: content)
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v1/input-assets/input-asset")
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems
            XCTAssertEqual(items?.first(where: { $0.name == "sessionId" })?.value, "session")
            XCTAssertEqual(items?.first(where: { $0.name == "messageId" })?.value, "message")
            return .init(statusCode: 200, data: Self.inputAttachmentEnvelope(fixture.asset))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.configureProjection(.v4)
        service.fetchInputAttachmentMetadata(
            assetId: "input-asset", sessionId: "session", messageId: "message",
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            XCTAssertEqual(try? result.get(), fixture.asset)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testHistoricalAttachmentDownloadValidatesAndCachesContent() throws {
        let completed = expectation(description: "attachment downloaded")
        let content = Data("hello attachment".utf8)
        let fixture = Self.inputAttachmentFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteInputAttachmentFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v1/input-assets/input-asset/content")
            XCTAssertNil(request.value(forHTTPHeaderField: "Range"))
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems
            XCTAssertEqual(items?.first(where: { $0.name == "sessionId" })?.value, "session")
            XCTAssertEqual(items?.first(where: { $0.name == "messageId" })?.value, "message")
            return Self.inputAttachmentContentStub(content, total: content.count, hash: fixture.asset.sha256)
        }
        let service = RemoteSessionService(
            api: makeClient(), auth: RemoteAuthStub(), attachmentFiles: files
        )
        service.configureProjection(.v4)
        service.downloadInputAttachment(
            block: fixture.block, asset: fixture.asset, sessionId: "session",
            messageId: "message", scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            let url = try? result.get()
            XCTAssertEqual(url.flatMap { try? Data(contentsOf: $0) }, content)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testHistoricalAttachmentDownloadResumesRangeAndRejectsChangedProjectionMetadata() throws {
        let completed = expectation(description: "attachment resumed")
        let content = Data("abcde".utf8)
        let fixture = Self.inputAttachmentFixture(content: content)
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        let files = RemoteInputAttachmentFileStore(rootURL: root)
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var prepared = try files.prepare(
            scope: scope, sessionId: "session", messageId: "message",
            block: fixture.block, asset: fixture.asset
        )
        try files.append(
            Data("abc".utf8), etag: fixture.asset.sha256,
            metadata: &prepared.metadata, partURL: prepared.partURL, scope: scope
        )
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=3-4")
            return Self.inputAttachmentContentStub(
                Data("de".utf8), status: 206, start: 3,
                total: content.count, hash: fixture.asset.sha256
            )
        }
        let service = RemoteSessionService(
            api: makeClient(), auth: RemoteAuthStub(), attachmentFiles: files
        )
        service.configureProjection(.v4)
        service.downloadInputAttachment(
            block: fixture.block, asset: fixture.asset, sessionId: "session",
            messageId: "message", scope: scope, user: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice, progress: { _, _ in }
        ) { result in
            let url = try? result.get()
            XCTAssertEqual(url.flatMap { try? Data(contentsOf: $0) }, content)
            files.clear(scope: scope)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)

        let changedBlock = try JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"type":"attachment","assetId":"input-asset","version":"1","name":"other.txt",
         "mimeType":"text/plain","sizeBytes":"5","availability":"ready"}
        """.utf8))
        XCTAssertThrowsError(try files.prepare(
            scope: scope, sessionId: "session", messageId: "message",
            block: changedBlock, asset: fixture.asset
        )) { error in
            XCTAssertEqual(error as? RemoteArtifactFileError, .invalidMetadata)
        }
    }

    func testCapabilitiesWithoutProjectionFieldsDoesNotNegotiateCurrentBaseline() throws {
        let data = Data("""
        {
          "enabled":true,"protocolVersions":[1],"sessionSyncPolicy":"owned_only",
          "capabilities":[],
          "features":{"sessionRead":true,"sessionControl":true,"remoteApproval":false,"textInput":true,"fileUpload":false,"artifactDownload":false,"cloudExecution":false},
          "limits":{"desktopLimitScope":"owner","maxRegisteredDesktops":10,"maxOnlineDesktops":5,"reconnectSlotRetentionSeconds":30,"maxSessionSubscriptions":5,"maxTextBytes":1000,"maxWsFrameBytes":65536,"maxRemoteMessageBytes":524288,"maxHttpResponseBytes":1048576,"maxPageSize":100,"heartbeatIntervalSeconds":25,"heartbeatTimeoutSeconds":75,"reconcileIntervalSeconds":45,"eventRetentionDays":7},
          "serverTime":"2026-09-15T00:00:00Z"
        }
        """.utf8)
        let capabilities = try JSONDecoder().decode(RemoteCapabilities.self, from: data)

        XCTAssertNil(capabilities.projectionVersions)
        XCTAssertNil(capabilities.features.modelSelection)
        XCTAssertNil(capabilities.negotiatedProjectionVersion)
    }

    func testExplicitLegacyClientSetUsesHighestCommonKnownVersion() {
        XCTAssertEqual(
            RemoteProjectionPolicy.negotiate(
                serverVersions: [3, 99, 1, 2],
                clientVersions: [.v1, .v2]
            ),
            .v2
        )
        XCTAssertNil(
            RemoteProjectionPolicy.negotiate(
                serverVersions: [2, 3],
                clientVersions: [.v1]
            )
        )
    }

    func testProjectionFourRequiresReplyContentCapability() {
        XCTAssertEqual(
            RemoteProjectionPolicy.negotiate(
                serverVersions: [1, 2, 4], serverCapabilities: ["reply_content_v1"]
            ),
            .v4
        )
        XCTAssertNil(
            RemoteProjectionPolicy.negotiate(serverVersions: [1, 2, 4])
        )
    }

    func testBusinessErrorPreservesStatusCodeAndDetails() {
        let completed = expectation(description: "error decoded")
        RemoteURLProtocolStub.install { _ in
            .init(
                statusCode: 403,
                data: Data("{\"code\":47023,\"message\":\"retired\",\"data\":{\"reason\":\"DEVICE_RETIRED\",\"retryable\":false}}".utf8)
            )
        }

        makeClient().get(path: "/api/remote/v1/devices", accessToken: "token") {
            (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .failure(.server(let status, let code, let message, let details)) = result else {
                XCTFail("Expected server error")
                completed.fulfill()
                return
            }
            XCTAssertEqual(status, 403)
            XCTAssertEqual(code, 47023)
            XCTAssertEqual(message, "retired")
            XCTAssertEqual(details?.reason, "DEVICE_RETIRED")
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testNonJSONGatewayErrorUsesSafeServerFailure() {
        let completed = expectation(description: "fallback error")
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 502, data: Data("bad gateway".utf8))
        }

        makeClient().get(path: "/api/remote/v1/devices", accessToken: "token") {
            (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .failure(.server(let status, let code, _, nil)) = result else {
                XCTFail("Expected safe server failure")
                completed.fulfill()
                return
            }
            XCTAssertEqual(status, 502)
            XCTAssertEqual(code, -1)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testOversizedResponseIsRejectedBeforeDecoding() {
        let completed = expectation(description: "oversized response rejected")
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 200, data: Data(repeating: 0x20, count: 1_048_577))
        }

        makeClient().get(path: "/api/remote/v1/devices", accessToken: "token") {
            (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard case .failure(.responseTooLarge) = result else {
                XCTFail("Expected responseTooLarge")
                completed.fulfill()
                return
            }
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testSettingsReadUsesAuthenticatedTargetAndNeverSendsUpdate() throws {
        let completed = expectation(description: "settings wire")
        let request = RemoteAgentSettingsRead(operationId: UUID().uuidString.lowercased(), section: .identity,
            bindingId: "binding", bindingVersion: "2", accountEpoch: "3",
            issuedAt: "2026-11-06T09:00:00Z", expiresAt: "2026-11-06T09:01:00Z")
        RemoteURLProtocolStub.install { wire in
            XCTAssertEqual(wire.httpMethod, "POST")
            XCTAssertEqual(wire.url?.path, "/api/remote/v1/devices/desktop/agents/main/settings-operations")
            XCTAssertNotNil(wire.value(forHTTPHeaderField: "Authorization"))
            XCTAssertEqual(wire.value(forHTTPHeaderField: "X-Remote-Device-Credential"), RemoteTestFixture.localDevice.credentialHeader)
            let body = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: wire)) as! [String: Any]
            XCTAssertEqual(body["type"] as? String, "read")
            XCTAssertNil(body["value"])
            let data = "{\"code\":0,\"data\":{\"operationId\":\"\(request.operationId)\",\"type\":\"read\",\"section\":\"identity\",\"status\":\"accepted\"}}"
            return .init(statusCode: 200, data: Data(data.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.submitAgentSettings(deviceId: "desktop", agentId: "main", request: request,
            user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
            if case .failure(let error) = result { XCTFail("\(error)") }
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testConversationSettingsQueryUsesMobileCredentialsAndEncodesCursor() {
        let done = expectation(description: "conversation changes")
        RemoteURLProtocolStub.install { wire in
            XCTAssertEqual(wire.httpMethod, "GET")
            XCTAssertEqual(wire.url?.path, "/api/remote/v1/devices/desktop/agents/main/conversation-changes")
            let query = URLComponents(url: wire.url!, resolvingAgainstBaseURL: false)!.queryItems!
            XCTAssertEqual(query.first { $0.name == "commandId" }?.value, "command")
            XCTAssertEqual(query.first { $0.name == "cursor" }?.value, "opaque+/=&")
            XCTAssertEqual(wire.value(forHTTPHeaderField: "X-Remote-Device-Credential"), RemoteTestFixture.localDevice.credentialHeader)
            XCTAssertNotNil(wire.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(wire.httpBody)
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[],"nextCursor":null}}"#.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        service.fetchConversationSettingsChanges(deviceId: "desktop", agentId: "main", commandId: "command",
            cursor: "opaque+/=&", user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
            if case .failure(let error) = result { XCTFail("\(error)") }
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
    }

    func testSettingsDiscoveryPreservesRetryAfterOnTransientServerFailure() {
        for (status, body, expected) in [(500, "Unavailable", 7_000),
                (503, #"{"code":47200,"data":{"retryAfterMs":12000}}"#, 12_000)] {
            let done = expectation(description: "cooldown")
            RemoteURLProtocolStub.install { _ in
                .init(statusCode: status, data: Data(body.utf8), headers: ["Retry-After": "7"])
            }
            makeClient().get(path: "/api/remote/v1/capabilities", accessToken: "token") {
                (result: Result<RemoteCapabilities, RemoteAPIError>) in
                defer { done.fulfill() }
                guard case .failure(let error) = result else { return XCTFail("Expected an error") }
                XCTAssertEqual(error.retryAfterMs, expected)
            }
            wait(for: [done], timeout: 2)
        }
    }

    func testSettingsRefreshRechecksServerCapabilityAfterRollout() throws {
        var checks = 0
        var settingsCalls = 0
        let target = RemoteTestFixture.syncTarget
        var generation: String?
        var names = "[]"
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            if request.url?.path == "/api/remote/v1/capabilities" {
                checks += 1
                let targetJSON = generation.map {
                    #"{"version":1,"dataSpaceId":"\#(target.dataSpaceId)","dataGeneration":"\#($0)"}"#
                } ?? "null"
                let json = """
                {"code":0,"data":{"enabled":true,"protocolVersions":[1],"capabilities":\(names),
                "features":{"sessionRead":true,"sessionControl":true,"remoteApproval":false,"textInput":true,"fileUpload":false,"artifactDownload":false,"cloudExecution":false},
                "limits":{"desktopLimitScope":"owner","maxRegisteredDesktops":10,"maxOnlineDesktops":5,"reconnectSlotRetentionSeconds":30,"maxSessionSubscriptions":5,"maxTextBytes":1000,"maxWsFrameBytes":65536,"maxRemoteMessageBytes":524288,"maxHttpResponseBytes":1048576,"maxPageSize":100,"heartbeatIntervalSeconds":25,"heartbeatTimeoutSeconds":75,"reconcileIntervalSeconds":45,"eventRetentionDays":7},
                "syncTarget":\(targetJSON),"serverTime":"2026-11-06T09:00:00Z"}}
                """
                return .init(statusCode: 200, data: Data(json.utf8))
            }
            settingsCalls += 1
            XCTAssertEqual(request.url?.path, "/api/remote/v1/devices/desktop/agents/main/settings-capabilities")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"deviceId":"desktop","agentId":"main","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":true,"binding":null,"sections":{},"serverTime":"2026-11-06T09:00:00Z"}}"#.utf8))
        }
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        func verify(_ description: String, device: RemoteLocalDeviceIdentity = RemoteTestFixture.localDevice,
                    stale: Bool = false, failure: String? = nil) {
            let finished = expectation(description: description)
            let expectedChecks = checks + 1
            let expectedSettings = settingsCalls + (failure == nil ? 1 : 0)
            var current = true
            service.fetchAgentSettingsCapabilities(deviceId: "desktop", agentId: "main", user: RemoteTestFixture.user,
                localDevice: device, isCurrent: { current }) { result in
                defer { finished.fulfill() }
                if let failure {
                    guard case .failure(let error) = result else { return XCTFail(description) }
                    XCTAssertEqual((error as? RemoteAgentSettingsFailure)?.reason, failure, description)
                } else if case .failure(let error) = result {
                    XCTFail("\(description): \(error)")
                }
                XCTAssertEqual(checks, expectedChecks, description)
                XCTAssertEqual(settingsCalls, expectedSettings, description)
            }
            if stale { current = false }
            wait(for: [finished], timeout: 2)
        }

        generation = "2"
        verify("Target mismatch takes priority over missing capability", failure: "CONNECTION_NOT_READY")
        generation = target.dataGeneration
        verify("Server not yet available", failure: "SERVER_SETTINGS_UNAVAILABLE")
        names = #"["agent_settings_v1"]"#
        verify("Fresh capability")
        verify("Account changed during discovery", stale: true, failure: "CONNECTION_NOT_READY")
        generation = nil
        verify("A bound device cannot lose its target", failure: "CONNECTION_NOT_READY")

        var legacy = RemoteTestFixture.localDevice
        let registration = try XCTUnwrap(legacy.registration)
        legacy.registration = RemoteDeviceRegistration(
            deviceId: registration.deviceId, userId: registration.userId, scopeKey: registration.scopeKey,
            metadataVersion: registration.metadataVersion, registeredAt: registration.registeredAt, syncTarget: nil
        )
        verify("Legacy peers without target negotiation", device: legacy)
        names = #"["agent_settings_v1","sync_target_v1"]"#
        verify("Advertised target is missing", device: legacy, failure: "CONNECTION_NOT_READY")
        generation = target.dataGeneration
        verify("Legacy registration cannot adopt a target", device: legacy, failure: "CONNECTION_NOT_READY")
    }

    private func allowCloudSharing(_ cloud: CloudWorkspace, file: StaticString = #filePath, line: UInt = #line) throws {
        cloud.authorizeSharing {}
        if let prompt = cloud.sharingRequest { cloud.resolveSharing(prompt, allow: true) }
        XCTAssertTrue(cloud.permitsAISharing, file: file, line: line)
    }

    func testCloudSharingIgnoresStaleConfirmationsAfterNavigationAndAccountChange() throws {
        let auth = RemoteAuthStub()
        func useNewAccount() throws {
            let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
            auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        }
        try useNewAccount()
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        RemoteURLProtocolStub.install { request in
            let data: String
            switch request.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"fixture","protocolVersions":[1],"features":{"mainAgent":true},"admission":{"available":true}}"#
            case "/api/cloud/v1/main-agent":
                data = #"{"catalogVersion":"1","executionModes":[{"executionMode":"standard","models":[{"modelRef":"m","version":"1","displayName":"M"}]}]}"#
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func configure() {
            cloud.configure(RemoteTestFixture.user)
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.catalog != nil }, object: nil)], timeout: 4)
        }
        var sends = 0
        func pendingSend() throws -> CloudSharingRequest {
            cloud.authorizeSharing { sends += 1 }
            return try XCTUnwrap(cloud.sharingRequest)
        }
        configure()
        let previousTask = try pendingSend()
        cloud.openedTask = try JSONDecoder().decode(CloudTaskSummary.self, from: Data(#"{"id":"another","version":"1","title":"Task","canContinue":false}"#.utf8))
        cloud.resolveSharing(previousTask, allow: true)
        XCTAssertFalse(cloud.permitsAISharing)
        let previousLocation = try pendingSend()
        cloud.selectCloud(false)
        cloud.resolveSharing(previousLocation, allow: true)
        XCTAssertFalse(cloud.permitsAISharing)
        cloud.configure(nil)
        configure()
        let previousAccount = try pendingSend()
        cloud.configure(nil)
        try useNewAccount()
        configure()
        let current = try pendingSend()
        XCTAssertNotEqual(current.scope, previousAccount.scope)
        cloud.resolveSharing(previousAccount, allow: true)
        XCTAssertFalse(cloud.permitsAISharing)
        XCTAssertEqual(sends, 0)
        cloud.resolveSharing(current, allow: true)
        cloud.resolveSharing(current, allow: true)
        XCTAssertTrue(cloud.permitsAISharing)
        XCTAssertEqual(sends, 1)
    }

    func testCloudDiscoveryRefreshesOnceAndIsolatesCatalogFromDesktop() {
        let auth = RemoteAuthStub()
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        RemoteURLProtocolStub.install { request in
            XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"))
            XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"))
            let header = request.value(forHTTPHeaderField: "X-Cloud-Environment-Id")
            if request.url?.path == "/api/cloud/v1/capabilities" {
                XCTAssertNil(header)
                if request.value(forHTTPHeaderField: "Authorization") == "Bearer access-token" {
                    return .init(statusCode: 401, data: Data())
                }
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"protocolVersions":[1],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true}}}"#.utf8))
            }
            XCTAssertEqual(request.url?.path, "/api/cloud/v1/main-agent")
            XCTAssertEqual(header, "test")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"catalogVersion":"7","executionModes":[{"executionMode":"standard","models":[{"modelRef":"cloud-kimi","displayName":"Kimi","version":"2"}]}]}}"#.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        let available = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.model != nil }, object: nil)
        wait(for: [available], timeout: 3)
        XCTAssertEqual(auth.refreshCallCount, 1)
        XCTAssertTrue(cloud.isCloud)
        XCTAssertEqual(cloud.model?.modelRef, "cloud-kimi")
        cloud.selectModel(.init(modelRef: "desktop-custom", version: "2", displayName: "Kimi"))
        XCTAssertNil(cloud.model)
        cloud.configure(nil)
        XCTAssertFalse(cloud.isCloud)
        XCTAssertNil(cloud.catalog)
    }

    func testCloudModelPickerRecoversWithoutSwitchingTargetOrSending() throws {
        let cloud = CloudWorkspace(auth: RemoteAuthStub(), client: makeClient())
        var cycle = 0
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            let data: String
            switch request.url?.path {
            case "/api/cloud/v1/capabilities":
                let admitted = cycle != 2
                data = #"{"protocolVersions":[1],"environmentId":"test","admission":{"available":\#(admitted)},"features":{"mainAgent":true}}"#
            case "/api/cloud/v1/main-agent":
                if cycle == 1 { throw URLError(.notConnectedToInternet) }
                if cycle == 408 || cycle == 429 {
                    return .init(statusCode: cycle, data: Data(#"{"code":48019,"data":{}}"#.utf8))
                }
                if cycle == 6 {
                    return .init(statusCode: 403, data: Data(#"{"code":48011,"data":{"reason":"FORBIDDEN"}}"#.utf8))
                }
                if cycle == 2 {
                    return .init(statusCode: 503, data: Data(#"{"code":48010,"message":"internal deployment detail","data":{"reason":"RELEASE_NOT_READY"}}"#.utf8))
                }
                let version = cycle == 4 ? "2" : "1"
                let modelRef = cycle == 5 ? "replacement" : "b"
                let defaultRef = cycle == 5 ? #""defaultModelRef":"replacement","# : ""
                data = #"{"catalogVersion":"7","executionModes":[{"executionMode":"standard",\#(defaultRef)"models":[{"modelRef":"a","displayName":"A","version":"1"},{"modelRef":"\#(modelRef)","displayName":"B","version":"\#(version)"}]}]}"#
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func waitFor(_ state: CloudWorkspace.Discovery) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == state }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        waitFor(.ready)
        XCTAssertNil(cloud.model)
        let b = try XCTUnwrap(cloud.creationOptions?.models.last)
        cloud.selectModel(.init(modelRef: b.modelRef, version: "old", displayName: b.displayName))
        XCTAssertFalse(cloud.canCreate)
        cloud.selectModel(.init(modelRef: b.modelRef, version: b.version, displayName: "Previous name"))
        XCTAssertEqual(cloud.model, b)
        XCTAssertTrue(cloud.canCreate)
        for transientStatus in [408, 429] {
            cycle = transientStatus
            cloud.refresh()
            waitFor(.unavailable)
            XCTAssertEqual(cloud.model, b)
            XCTAssertEqual(cloud.catalogPresentation, .ready)
            XCTAssertFalse(cloud.canCreate)
            cycle = 0
            cloud.refresh()
            waitFor(.ready)
            XCTAssertEqual(cloud.model, b)
            XCTAssertTrue(cloud.canCreate)
        }
        for expected in [CloudWorkspace.Discovery.offline, .unavailable, .ready, .ready] {
            cycle += 1
            cloud.refresh()
            XCTAssertEqual(cloud.discovery, .loading)
            XCTAssertEqual(cloud.catalogPresentation, .ready)
            XCTAssertEqual(cloud.creationOptions?.executionMode, "standard")
            XCTAssertEqual(cloud.model, b)
            XCTAssertFalse(cloud.canCreate)
            waitFor(expected)
            XCTAssertEqual(cloud.catalogPresentation, .ready)
            XCTAssertTrue(cloud.isCloud)
            if cycle == 3 { XCTAssertEqual(cloud.model, b); XCTAssertTrue(cloud.canCreate) }
        }
        XCTAssertNil(cloud.model)
        XCTAssertFalse(cloud.canCreate)
        cloud.selectModel(try XCTUnwrap(cloud.creationOptions?.models.last))
        XCTAssertTrue(cloud.canCreate)
        cycle = 5
        cloud.refresh()
        waitFor(.ready)
        XCTAssertEqual(cloud.creationOptions?.models.last?.modelRef, "replacement")
        XCTAssertNil(cloud.model)
        XCTAssertTrue(cloud.hasModelsToChoose)
        XCTAssertFalse(cloud.canCreate)
        cloud.refresh()
        waitFor(.ready)
        XCTAssertNil(cloud.model, "Revalidating a revoked selection requires the user to choose again")
        cycle = 6
        cloud.refresh()
        waitFor(.unavailable)
        XCTAssertNil(cloud.catalog)
        XCTAssertNotEqual(cloud.catalogPresentation, .ready)
        XCTAssertFalse(cloud.canCreate)
        cloud.configure(nil)
        XCTAssertNil(cloud.creationOptions)
        XCTAssertNil(cloud.model)
    }

    func testCloudRefreshDropsPreviousAccountsHistoryAndCatalogWhenNewAccountIsOffline() throws {
        let auth = RemoteAuthStub()
        func token(for subject: String) -> String {
            let claims = Data(#"{"sub":"\#(subject)"}"#.utf8).base64EncodedString()
            return "fixture." + claims + ".fixture"
        }
        auth.accessTokens = [.success(token(for: "first"))]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        RemoteURLProtocolStub.install { request in
            if request.value(forHTTPHeaderField: "Authorization") == "Bearer " + token(for: "second") {
                throw URLError(.notConnectedToInternet)
            }
            if request.url?.path == "/api/cloud/v1/tasks" {
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[{"id":"first_task","title":"First","version":"1","canContinue":true}],"nextCursor":"first-page"}}"#.utf8))
            }
            let data = request.url?.path == "/api/cloud/v1/capabilities"
                ? #"{"protocolVersions":[1],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true}}"#
                : #"{"catalogVersion":"1","executionModes":[{"executionMode":"standard","models":[{"modelRef":"a","version":"1","displayName":"A"}]}]}"#
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .ready }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.creationOptions?.models.first?.modelRef, "a")
        cloud.loadTasks()
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.hasLoadedTasks }, object: nil)], timeout: 5)
        cloud.openedTask = try XCTUnwrap(cloud.tasks.first)
        cloud.showsTaskDetail = true
        let oldIdentity = cloud.identityGeneration
        auth.accessTokens = [.success(token(for: "second"))]
        cloud.refresh()
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .offline }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.catalogPresentation, .offline)
        XCTAssertNil(cloud.catalog)
        XCTAssertNil(cloud.creationOptions)
        XCTAssertNil(cloud.model)
        XCTAssertFalse(cloud.canCreate)
        XCTAssertNotEqual(oldIdentity, cloud.identityGeneration)
        XCTAssertTrue(cloud.tasks.isEmpty)
        XCTAssertNil(cloud.listCursor)
        XCTAssertNil(cloud.openedTask)
        XCTAssertFalse(cloud.showsTaskDetail)
        XCTAssertNil(cloud.capabilities)
    }

    func testCloudCreateRequiresAdvertisedMainAgent() {
        let cloud = CloudWorkspace(auth: RemoteAuthStub(), client: makeClient())
        var features = "{}"
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/cloud/v1/capabilities")
            let data = #"{"code":0,"data":{"environmentId":"test","protocolVersions":[1],"features":\#(features),"admission":{"available":true}}}"#
            return .init(statusCode: 200, data: Data(data.utf8))
        }
        for value in ["{}", #"{"mainAgent":false}"#] {
            features = value
            cloud.configure(RemoteTestFixture.user)
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .unavailable }, object: nil)], timeout: 4)
            XCTAssertTrue(cloud.isCloud)
            XCTAssertFalse(cloud.create(text: "hello"))
        }
    }

    func testCloudStorageFailureIsDecidedByCreateResponse() throws {
        let auth = RemoteAuthStub()
        let claims = Data(#"{"sub":"\#(UUID().uuidString)"}"#.utf8).base64EncodedString()
        auth.accessTokens = [.success("fixture." + claims + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        var reason = "STORAGE_NOT_READY"
        RemoteURLProtocolStub.install { request in
            if request.url?.path == "/api/cloud/v1/tasks" && request.httpMethod == "POST" {
                return .init(statusCode: 503, data: Data(#"{"code":48010,"data":{"reason":"STORAGE_NOT_READY"}}"#.utf8))
            }
            if request.url?.path == "/api/cloud/v1/tasks" {
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[]}}"#.utf8))
            }
            XCTAssertEqual(request.httpMethod, "GET")
            let availability = reason.isEmpty ? #"{"available":true}"# : #"{"available":false,"reason":"\#(reason)"}"#
            let data: String
            if request.url?.path == "/api/cloud/v1/capabilities" {
                data = #"{"protocolVersions":[1],"environmentId":"test","admission":\#(availability),"features":{"mainAgent":true}}"#
            } else {
                XCTAssertEqual(request.url?.path, "/api/cloud/v1/main-agent")
                data = #"{"catalogVersion":"1","executionModes":[{"executionMode":"file_processing","availability":{"available":false,"reason":"MODEL_NOT_READY"},"models":[{"modelRef":"other","version":"1","displayName":"Other"}]},{"executionMode":"standard","availability":\#(availability),"defaultModelRef":"a","models":[{"modelRef":"a","version":"1","displayName":"A"},{"modelRef":"b","version":"1","displayName":"B"}]}]}"#
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func waitForCatalog() {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .ready }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        waitForCatalog()
        XCTAssertTrue(cloud.isCloud, "Fresh installs may attempt creation when only storage readiness is pending")
        XCTAssertEqual(cloud.creationOptions?.executionMode, "standard")
        XCTAssertEqual(cloud.model?.modelRef, "a")
        cloud.selectModel(try XCTUnwrap(cloud.creationOptions?.models.last))
        XCTAssertEqual(cloud.model?.modelRef, "b")
        XCTAssertFalse(cloud.creationPaused)
        XCTAssertFalse(cloud.permitsAISharing)
        cloud.offerSharingOnEntry()
        let entry = try XCTUnwrap(cloud.sharingRequest)
        XCTAssertNil(entry.onAllow)
        cloud.resolveSharing(entry, allow: false)
        cloud.offerSharingOnEntry()
        XCTAssertNil(cloud.sharingRequest)
        XCTAssertFalse(cloud.create(text: "must not leave the device"))
        XCTAssertFalse(cloud.hasPendingTurn)
        var sendCount = 0
        cloud.authorizeSharing { sendCount += 1 }
        let retry = try XCTUnwrap(cloud.sharingRequest)
        cloud.resolveSharing(retry, allow: false)
        XCTAssertEqual(sendCount, 0)
        cloud.authorizeSharing { sendCount += 1 }
        let accepted = try XCTUnwrap(cloud.sharingRequest)
        cloud.resolveSharing(accepted, allow: true)
        cloud.resolveSharing(accepted, allow: true)
        XCTAssertEqual(sendCount, 1)
        cloud.authorizeSharing { sendCount += 1 }
        XCTAssertEqual(sendCount, 2)
        XCTAssertNil(cloud.sharingRequest)
        XCTAssertTrue(cloud.create(text: "test"))
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.writeError != nil }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.writeError, L10n.text("cloud.admission.unavailable"))
        XCTAssertFalse(cloud.hasPendingTurn)
        XCTAssertNil(cloud.acceptedText)
        reason = "ADMISSION_CLOSED"
        cloud.refresh()
        waitForCatalog()
        XCTAssertTrue(cloud.creationPaused)
        XCTAssertFalse(cloud.create(text: "test"))
        reason = ""
        cloud.refresh()
        waitForCatalog()
        XCTAssertEqual(cloud.model?.modelRef, "b")
        XCTAssertFalse(cloud.creationPaused)
        XCTAssertTrue(cloud.canCreate)
    }

    func testCloudLocationDistinguishesUnsupportedEnvironmentFromPausedCreation() {
        let cloud = CloudWorkspace(auth: RemoteAuthStub(), client: makeClient())
        var deployed = false
        RemoteURLProtocolStub.install { req in
            if req.url?.path == "/api/cloud/v1/capabilities" {
                if !deployed { return .init(statusCode: 404, data: Data()) }
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"protocolVersions":[1],"environmentId":"test","admission":{"available":false},"features":{"mainAgent":true}}}"#.utf8))
            }
            XCTAssertEqual(req.url?.path, "/api/cloud/v1/main-agent")
            return .init(statusCode: 503, data: Data(#"{"code":48010,"data":{"reason":"RELEASE_NOT_READY"}}"#.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        XCTAssertEqual(cloud.locationSubtitle, L10n.text("cloud.location.connecting"))
        func waitFor(_ state: CloudWorkspace.Discovery) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == state }, object: nil)], timeout: 5)
        }
        waitFor(.unsupported)
        XCTAssertNil(cloud.capabilities)
        XCTAssertEqual(cloud.locationSubtitle, L10n.text("cloud.location.unsupported"))
        cloud.selectCloud(true)
        XCTAssertFalse(cloud.isCloud)
        deployed = true
        cloud.refresh()
        waitFor(.unavailable)
        XCTAssertNotNil(cloud.capabilities)
        XCTAssertEqual(cloud.locationSubtitle, L10n.text("cloud.picker.historyAvailable"))
        XCTAssertFalse(cloud.canCreate)
    }

    func testCloudLostCreateReceiptRecoversOriginalInCloudWithoutRedirecting() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString, "accountMode": "personal"])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let api = makeClient()
        let first = CloudWorkspace(auth: auth, client: api)
        var bodies: [[String: Any]] = []
        let task = #"{"id":"task_a","version":"1","title":"A","canContinue":false}"#
        let page = #"{"items":[],"snapshotId":"snap_a","snapshotSeq":"1"}"#
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-LobsterAI-Client-Capabilities"), "cloud-model-presets-v1,cloud-image-generation-v1")
            let path = request.url!.path
            if !path.hasSuffix("capabilities") { XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "cn-test") }
            XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"))
            let data: String
            switch (request.httpMethod, path) {
            case (_, "/api/cloud/v1/capabilities"):
                let available = bodies.isEmpty
                data = #"{"environmentId":"cn-test","protocolVersions":[1],"features":{"mainAgent":true,"turnSelection":true,"imageGeneration":true},"admission":{"available":\#(available)}}"#
            case (_, "/api/cloud/v1/main-agent"):
                data = """
                {"catalogVersion":"3","executionModes":[
                  {"executionMode":"file_processing","availability":{"available":false},
                   "models":[{"modelRef":"other","version":"1","displayName":"Other"}]},
                  {"executionMode":"standard","imageGeneration":{"available":true},"defaultModelRef":"m","selectableSkills":[{"id":"pdf","version":"v1"},{"id":"docx","version":"v2"}],"models":[
                    {"modelRef":"yd-fast","version":"p1","displayName":"快速","presetId":"balanced"},
                    {"modelRef":"m","version":"2","displayName":"M"}]}
                ]}
                """
            case ("POST", "/api/cloud/v1/tasks"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any])
                XCTAssertEqual(body["catalogVersion"] as? String, "3")
                XCTAssertNil(body["expert"])
                XCTAssertNil(body["executionMode"])
                XCTAssertEqual(body["model"] as? [String: String], ["modelRef": "yd-fast", "version": "p1"])
                let input = try XCTUnwrap(body["input"] as? [String: Any])
                XCTAssertEqual(input["preferredSkills"] as? [[String: String]],
                               [["id": "docx", "version": "v2"], ["id": "pdf", "version": "v1"]])
                bodies.append(body)
                if bodies.count == 1 { throw URLError(.networkConnectionLost) }
                let id = try XCTUnwrap(body["requestId"] as? String)
                XCTAssertEqual(UUID(uuidString: id)?.uuidString.lowercased(), id)
                data = #"{"requestId":"\#(id)","task":\#(task),"inputMessageId":"msg_a","run":{"id":"r","version":"1","status":"queued"}}"#
            case ("GET", "/api/cloud/v1/tasks"):
                data = #"{"items":[\#(task)]}"#
            case ("GET", "/api/cloud/v1/tasks/task_a/snapshot"):
                data = #"{"snapshotId":"snap_a","snapshotSeq":"1","task":\#(task),"messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            default: XCTFail("Unexpected cloud path"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ check: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check() }, object: nil)], timeout: 4)
        }
        first.configure(RemoteTestFixture.user)
        until { first.canCreate }
        let skills = try XCTUnwrap(first.creationOptions?.selectableSkills)
        first.selectModel(try XCTUnwrap(first.creationOptions?.models.first))
        first.skills = skills
        first.offerSharingOnEntry()
        let entry = try XCTUnwrap(first.sharingRequest)
        first.resolveSharing(entry, allow: false)
        XCTAssertFalse(first.create(text: "declined"))
        XCTAssertFalse(first.hasPendingTurn)
        try allowCloudSharing(first)
        XCTAssertTrue(first.create(text: "original input"))
        until { first.hasPendingTurn && first.writeError != nil }
        XCTAssertEqual(first.skills, skills)
        XCTAssertFalse(first.create(text: "duplicate"))
        first.configure(nil)
        // An existing installation can have a journal from before the disclosure.
        UserDefaults.standard.removeObject(forKey: entry.scope)
        let reopened = CloudWorkspace(auth: auth, client: api)
        reopened.configure(RemoteTestFixture.user)
        until { reopened.hasPendingTurn && reopened.catalog != nil }
        XCTAssertTrue(reopened.isCloud, "A pending turn must remain recoverable even when admission closes")
        reopened.selectCloud(false)
        XCTAssertFalse(reopened.isCloud)
        reopened.recoverPendingOperation()
        XCTAssertTrue(reopened.hasPendingTurn)
        XCTAssertEqual(bodies.count, 1)
        reopened.selectCloud(true)
        reopened.recoverPendingOperation()
        XCTAssertFalse(reopened.sending)
        XCTAssertTrue(reopened.hasPendingTurn)
        XCTAssertEqual(bodies.count, 1)
        try allowCloudSharing(reopened)
        reopened.recoverPendingOperation()
        reopened.recoverPendingOperation()
        until { !reopened.hasPendingTurn && reopened.tasks.count == 1 }
        XCTAssertEqual(reopened.tasks.first?.id, "task_a")
        XCTAssertFalse(reopened.showsTaskDetail)
        XCTAssertFalse(reopened.hasPendingTurn)
        XCTAssertEqual(bodies.count, 2)
        if bodies.count == 2 { XCTAssertTrue(NSDictionary(dictionary: bodies[0]).isEqual(to: bodies[1])) }
    }

    func testCloudFollowupReceiptMustBelongToRequestedTask() throws {
        let request = CloudTurnRequest(requestId: "req", catalogVersion: nil, expert: nil, model: nil,
                                      expectedVersion: "1", input: .init(text: "hello", assets: [], preferredSkills: nil))
        let turn = CloudPendingTurn(taskID: "original", request: request)
        func accepted(task: String, runTask: String) throws -> Bool {
            let document = #"{"requestId":"req","task":{"id":"\#(task)","version":"2","title":"Task","canContinue":false},"run":{"id":"run","taskId":"\#(runTask)","status":"queued","version":"1"},"inputMessageId":"msg"}"#
            return try JSONDecoder().decode(CloudPendingTurn.Receipt.self, from: Data(document.utf8)).matches(turn)
        }
        XCTAssertTrue(try accepted(task: "original", runTask: "original"))
        XCTAssertFalse(try accepted(task: "other", runTask: "other"))
        XCTAssertFalse(try accepted(task: "original", runTask: "other"))
    }

    func testCloudFileUploadAndControlRecoveryUseScopedVersionedEndpoints() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let bytes = Data("file".utf8)
        let sha = CloudWorkspace.digest(bytes)
        let task = #"{"id":"task_a","version":"6","title":"test","canContinue":false}"#
        let empty = #"{"items":[],"snapshotId":"snap","snapshotSeq":"3"}"#
        let draft = UUID()
        let aborted = expectation(description: "explicitly abandoned upload")
        var rejectedUploadID: String?
        var finishedUpload = false
        var controlID: String?
        RemoteURLProtocolStub.install { request in
            let path = request.url!.path
            let method = request.httpMethod
            if !path.hasSuffix("/capabilities") {
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "fixture")
                XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"))
            }
            let data: String
            switch (method, path) {
            case (_, "/api/cloud/v1/capabilities"):
                data = #"{"environmentId":"fixture","protocolVersions":[1],"features":{"mainAgent":true,"fileUpload":true},"admission":{"available":true}}"#
            case (_, "/api/cloud/v1/main-agent"):
                data = #"{"catalogVersion":"1","executionModes":[{"executionMode":"standard","models":[{"modelRef":"m","version":"1","displayName":"M"}]}]}"#
            case ("POST", "/api/cloud/v1/assets/uploads"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String])
                for key in ["requestId", "draftId"] {
                    let id = try XCTUnwrap(body[key])
                    XCTAssertEqual(UUID(uuidString: id)?.uuidString.lowercased(), id)
                }
                if rejectedUploadID == nil {
                    rejectedUploadID = body["requestId"]
                    return .init(statusCode: 422, data: Data(#"{"code":48023,"message":"invalid","data":{"reason":"ASSET_INVALID"}}"#.utf8))
                }
                XCTAssertNotEqual(body["requestId"], rejectedUploadID)
                XCTAssertEqual(body["sizeBytes"], "4")
                XCTAssertEqual(body["sha256"], sha)
                data = #"{"uploadId":"u","uploadStatus":"uploading","partBytes":4,"partCount":1}"#
            case ("GET", "/api/cloud/v1/assets/uploads/u"):
                data = finishedUpload ? #"{"uploadId":"u","uploadStatus":"ready","asset":{"assetId":"asset","version":"7","sha256":"\#(sha)"}}"#
                    : #"{"uploadId":"u","uploadStatus":"uploading","partBytes":4,"partCount":1,"missingParts":[1]}"#
            case ("PUT", "/api/cloud/v1/assets/uploads/u/parts/1"):
                XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: request), bytes)
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Content-SHA256"), sha)
                data = #"{"uploadId":"u","sha256":"\#(sha)","partNo":1,"received":true}"#
            case ("POST", "/api/cloud/v1/assets/uploads/u/complete"):
                finishedUpload = true
                data = #"{"uploadId":"u","uploadStatus":"verifying"}"#
            case ("POST", "/api/cloud/v1/assets/uploads/u/abort"):
                aborted.fulfill()
                data = #"{"uploadId":"u","uploadStatus":"aborted"}"#
            case ("GET", "/api/cloud/v1/tasks/task_a/snapshot"):
                data = #"{"snapshotId":"snap","snapshotSeq":"3","task":\#(task),"run":{"id":"run_a","version":"9","status":"running"},"messages":\#(empty),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(empty)}"#
            case ("GET", "/api/cloud/v1/tasks/task_a/artifacts/delivery/versions/7/content"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=0-3")
                return .init(statusCode: 200, data: bytes, headers: ["Content-Type":"application/octet-stream", "ETag":"\""+sha+"\""])
            case ("POST", "/api/cloud/v1/runs/run_a/cancel"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String])
                XCTAssertEqual(body["expectedVersion"], "9")
                let id = try XCTUnwrap(body["commandId"])
                XCTAssertEqual(UUID(uuidString: id)?.uuidString.lowercased(), id)
                controlID = id
                throw URLError(.networkConnectionLost)
            case ("GET", _) where path == "/api/cloud/v1/commands/" + (controlID ?? ""):
                data = #"{"commandId":"\#(controlID!)","taskId":"task_a","kind":"cancel","status":"accepted"}"#
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.canCreate }
        let blocked = expectation(description: "upload requires cloud sharing permission")
        cloud.upload([.init(fileName: "sample.txt", mimeType: "text/plain", data: bytes, intent: .file)],
                     draftID: draft, policy: .init(maxInputFiles: 2, maxFileBytes: "10", maxInputBytes: "20")) { result in
            if case .failure(CloudFileError.sharingPermissionRequired) = result { blocked.fulfill() }
            else { XCTFail("Expected a permission error before starting the upload") }
        }
        wait(for: [blocked], timeout: 2)
        XCTAssertNil(rejectedUploadID)
        try allowCloudSharing(cloud)
        let rejected = expectation(description: "expired upload")
        cloud.upload([.init(fileName: "sample.txt", mimeType: "text/plain", data: bytes, intent: .file)],
                     draftID: draft, policy: .init(maxInputFiles: 2, maxFileBytes: "10", maxInputBytes: "20")) { result in
            if case .failure(let error) = result { XCTAssertEqual(cloudUserMessage(error), L10n.text("cloud.files.unusable")) }
            else { XCTFail("Expected rejection") }
            rejected.fulfill()
        }
        wait(for: [rejected], timeout: 4)
        let done = expectation(description: "ready upload")
        cloud.upload([.init(fileName: "sample.txt", mimeType: "text/plain", data: bytes, intent: .file)],
                     draftID: draft, policy: .init(maxInputFiles: 2, maxFileBytes: "10", maxInputBytes: "20")) { result in
            switch result {
            case .success(let assets): XCTAssertEqual(assets.first?.version, "7")
            case .failure(let error): XCTFail(error.localizedDescription)
            }
            done.fulfill()
        }
        wait(for: [done], timeout: 5)
        cloud.abandonUploads(draft)
        cloud.abandonUploads(draft)
        wait(for: [aborted], timeout: 4)
        cloud.open(try JSONDecoder().decode(CloudTaskSummary.self, from: Data(task.utf8)))
        until { cloud.snapshot?.run?.id == "run_a" }
        let artifact = #"{"artifactId":"delivery","assetId":"asset","version":"7","sha256":"\#(sha)","sizeBytes":"4","fileName":"out.txt"}"#
        cloud.download(try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(artifact.utf8)))
        until { cloud.previewFile != nil }
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(cloud.previewFile)), bytes)
        cloud.clearPreview()
        cloud.control(.cancel)
        until { cloud.writeError != nil && cloud.pendingControl != nil }
        cloud.recoverPendingOperation()
        until { cloud.pendingControl == nil && !cloud.sending }
        XCTAssertTrue(cloud.canCreate, "Acknowledged cancellation must release the home composer")
        XCTAssertNotNil(controlID)
    }

    func testCloudImageStatusCardEndsAfterDelivery() throws {
        func shows(_ state: String, _ delivery: String, claim: Bool = false) throws -> Bool {
            let json = #"{"operationId":"img","version":"4","state":"\#(state)","deliveryStatus":"\#(delivery)","canClaim":\#(claim),"canCancel":false}"#
            return try JSONDecoder().decode(CloudImageOperation.self, from: Data(json.utf8)).showsStatusCard(at: Date())
        }
        XCTAssertFalse(try shows("expired", "pending"))
        XCTAssertFalse(try shows("succeeded", "ready"))
        XCTAssertTrue(try shows("awaiting_confirmation", "pending"))
        XCTAssertTrue(try shows("succeeded", "pending"))
        XCTAssertTrue(try shows("succeeded", "failed", claim: true))
    }

    func testCloudImageQuoteActionsAndVersionedCommands() throws {
        let json = #"{"operationId":"img","version":"3","state":"awaiting_confirmation","deliveryStatus":"pending","canClaim":false,"canCancel":false,"quote":{"prompt":"a boat","params":{"size":"2K","n":1,"output_format":"png"},"maxCredits":"10.00","expiresAt":"2026-12-07T14:02:00Z"}}"#
        let item = try JSONDecoder().decode(CloudImageOperation.self, from: Data(json.utf8))
        let expiry = try XCTUnwrap(RemoteISO8601.date(from: item.quote!.expiresAt))
        XCTAssertTrue(item.showsStatusCard(at: expiry.addingTimeInterval(-1)))
        XCTAssertFalse(item.showsStatusCard(at: expiry))
        XCTAssertTrue(item.permits("approve", now: expiry.addingTimeInterval(-1)))
        XCTAssertFalse(item.permits("approve", now: expiry))
        XCTAssertTrue(item.permits("decline", now: expiry.addingTimeInterval(-1)))
        XCTAssertFalse(item.permits("decline", now: expiry))
        let queued = try JSONDecoder().decode(CloudImageOperation.self, from: Data(#"{"operationId":"img","version":"4","state":"queued","deliveryStatus":"pending","canClaim":false,"canCancel":true}"#.utf8))
        XCTAssertTrue(queued.permits("cancel"))
        XCTAssertFalse(queued.permits("approve"))
        XCTAssertFalse(item.permits("cancel"))
        XCTAssertFalse(item.permits("claim"))
        let claim = CloudImageOperation.Command(expectedVersion: item.version, decision: nil)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(claim)) as? [String: String])
        XCTAssertEqual(body, ["commandId": claim.commandId, "expectedVersion": "3"])
        XCTAssertNotNil(UUID(uuidString: claim.commandId))
    }

    func testCloudImageOperationDecisionAndClaimRequests() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        var approved = false
        RemoteURLProtocolStub.install { request in
            let data: String
            switch request.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[]}"#
            case "/api/cloud/v1/runs/r/media-operations":
                XCTAssertEqual(request.httpMethod, "GET")
                data = approved
                    ? #"{"items":[{"operationId":"img","version":"2","state":"succeeded","deliveryStatus":"claimable","canClaim":true,"canCancel":false}]}"#
                    : #"{"items":[{"operationId":"img","version":"1","state":"awaiting_confirmation","deliveryStatus":"pending","canClaim":false,"canCancel":false,"quote":{"prompt":"boat","maxCredits":"10","expiresAt":"2099-12-07T00:00:00Z","params":{"size":"2K","n":1,"output_format":"png"}}}]}"#
            case "/api/cloud/v1/runs/r/media-operations/img/decisions", "/api/cloud/v1/runs/r/media-operations/img/deliveries":
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "test")
                XCTAssertEqual(request.httpMethod, "POST")
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String])
                let key = try XCTUnwrap(body["commandId"])
                XCTAssertEqual(UUID(uuidString: key)?.uuidString.lowercased(), key)
                XCTAssertEqual(body["expectedVersion"], approved ? "2" : "1")
                XCTAssertEqual(body["decision"], approved ? nil : "approve")
                XCTAssertEqual(request.url?.lastPathComponent, approved ? "deliveries" : "decisions")
                approved = true
                data = #"{"commandId":"\#(key)","operationId":"img"}"#
                return .init(statusCode: 202, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
            default: XCTFail("Unexpected image request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.catalog != nil }, object: nil)], timeout: 5)
        try allowCloudSharing(cloud)
        for action in ["approve", "claim"] {
            let done = expectation(description: action)
            cloud.imageOperations(run: "r") { result in
                guard case .success(let page) = result, let op = page.items.first else {
                    XCTFail("Image operation missing"); done.fulfill(); return
                }
                var submission = CloudImageOperation.Submission()
                guard let command = submission.begin(op, action: action) else {
                    XCTFail("Expected an actionable operation"); done.fulfill(); return
                }
                XCTAssertNil(submission.begin(op, action: action))
                submission.finish()
                XCTAssertEqual(submission.begin(op, action: action)?.commandId, command.commandId)
                cloud.submitImageCommand(run: "r", operation: op, command: command) { receipt in
                    XCTAssertEqual((try? receipt.get())?.operationId, "img")
                    done.fulfill()
                }
            }
            wait(for: [done], timeout: 4)
        }
    }

    func testCloudReplyUsesEachRunsResolvedModel() throws {
        func label(_ ref: String, preset: String?, resolved: String?) -> String {
            var model = CloudCatalog.Model(modelRef: ref, version: "1", displayName: "Fast")
            model.presetId = preset
            model.resolvedModelLabel = resolved
            return model.replyLabel(legacy: "Legacy")
        }
        XCTAssertEqual(label("yd-fast", preset: "balanced", resolved: "A"), "Fast（A）")
        XCTAssertEqual(label("yd-fast", preset: "balanced", resolved: "B"), "Fast（B）")
        XCTAssertEqual(label("yd-fast", preset: "balanced", resolved: nil), "Fast")
        XCTAssertEqual(label("a", preset: nil, resolved: "A"), "A")
        XCTAssertEqual(label("a", preset: nil, resolved: nil), "Legacy")
    }

    func testCloudModelPickersSeparateUnavailablePresets() throws {
        let fields = #""models":[{"modelRef":"yd-ultra","version":"v2","displayName":"旗舰","presetId":"ultimate","costMultiplier":0},{"modelRef":"other","version":"1","displayName":"Other"}],"unavailablePresets":[{"presetId":"balanced","displayName":"快速","reason":"当前档位维护中"}]"#
        let mode = try JSONDecoder().decode(CloudCatalog.Mode.self, from: Data("{\"executionMode\":\"standard\",\(fields)}".utf8))
        let next = try JSONDecoder().decode(CloudNextOptions.self, from: Data("{\"selectableSkills\":[],\(fields)}".utf8))
        for presets in [mode.unavailablePresets, next.unavailablePresets] {
            XCTAssertEqual(presets?.first?.reason, "当前档位维护中")
            XCTAssertEqual(presets?.first?.displayName, "快速")
        }
        for models in [mode.models, next.models] {
            XCTAssertEqual(models.map(\.displayName), ["旗舰", "Other"])
        }
        XCTAssertEqual(CloudCatalog.PickerEntry.ordered(mode.models, unavailable: mode.unavailablePresets ?? []).map(\.id), ["unavailable/balanced", "yd-ultra", "other"])
        XCTAssertEqual(mode.initialModel?.modelRef, "yd-ultra")
        XCTAssertEqual(mode.initialModel?.costMultiplier, 0)
        XCTAssertEqual(next.models.map(\.modelRef), ["yd-ultra", "other"])
    }

    func testCloudExplicitModelRequiresReselectionAfterVersionChange() {
        let chosen = CloudCatalog.Model(modelRef: "a", version: "1", displayName: "A")
        let renamed = CloudCatalog.Model(modelRef: "a", version: "1", displayName: "Renamed")
        let replaced = CloudCatalog.Model(modelRef: "a", version: "2", displayName: "A")
        XCTAssertEqual(chosen.matchingSelection(in: [renamed]), renamed)
        XCTAssertNil(chosen.matchingSelection(in: [replaced]))
        XCTAssertNil(chosen.matchingSelection(in: []))
    }

    func testCloudArtifactSheetPaginatesAndDownloadsSelectedVersion() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let bytes = Data("second version".utf8)
        let hash = CloudWorkspace.digest(bytes)
        let task = #"{"id":"t","version":"1","title":"Task","canContinue":false}"#
        let v1 = #"{"artifactId":"report","version":"1","fileName":"report.txt","sizeBytes":"0"}"#
        let v2 = #"{"artifactId":"report","version":"2","fileName":"report.txt","sha256":"\#(hash)","sizeBytes":"\#(bytes.count)"}"#
        let empty = #"{"items":[],"snapshotSeq":"5","snapshotId":"s"}"#
        var pages = 0
        var downloads = 0
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let data: String
            switch url.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[]}"#
            case "/api/cloud/v1/tasks/t/snapshot":
                let artifacts = #"{"items":[\#(v1)],"nextCursor":"page/2","snapshotSeq":"5","snapshotId":"s"}"#
                data = #"{"task":\#(task),"run":{"id":"r","version":"1","status":"succeeded","reason":"CHECKPOINT_LIMIT_EXCEEDED"},"snapshotSeq":"5","snapshotId":"s","messages":\#(empty),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(artifacts)}"#
            case "/api/cloud/v1/tasks/t/artifacts":
                XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                               [URLQueryItem(name: "cursor", value: "page/2")])
                pages += 1
                if pages == 1 { throw URLError(.timedOut) }
                data = #"{"items":[\#(v1),\#(v2)],"snapshotSeq":"5","snapshotId":"s"}"#
            case "/api/cloud/v1/tasks/t/artifacts/report/versions/2/content":
                downloads += 1
                XCTAssertNotEqual(request.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=0-13")
                return .init(statusCode: 206, data: bytes, headers: ["Content-Type":"application/octet-stream",
                    "ETag":"\"" + hash + "\"", "Content-Range":"bytes 0-13/14"])
            default: XCTFail("Unexpected request: " + url.path); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.open(try JSONDecoder().decode(CloudTaskSummary.self, from: Data(task.utf8)))
        until { cloud.snapshot != nil }
        XCTAssertEqual(cloud.snapshot?.historyOnlyMessage, L10n.text("cloud.turn.historyLimit"))
        XCTAssertEqual(cloud.snapshot?.allowsComposing, false)
        XCTAssertEqual(pages, 0)
        let retry = expectation(description: "retry in artifact sheet")
        XCTAssertTrue(cloud.more("artifacts", \.artifacts) { retry.fulfill() })
        wait(for: [retry], timeout: 5)
        XCTAssertNil(cloud.detailError)
        XCTAssertEqual(cloud.snapshot?.artifacts.items.map(\.artifactVersionID), ["report/1"])
        XCTAssertTrue(cloud.more("artifacts", \.artifacts))
        until { cloud.snapshot?.artifacts.cursor == nil }
        let items = try XCTUnwrap(cloud.snapshot?.artifacts.items)
        XCTAssertEqual(items.map(\.artifactVersionID), ["report/1", "report/2"])
        XCTAssertNil(items[0].downloadSize)
        let opened = expectation(description: "downloaded file available for share or preview")
        cloud.fetchFile(items[1]) { result in
            do { let url = try result.get(); XCTAssertEqual(try Data(contentsOf: url), bytes) }
            catch { XCTFail(error.localizedDescription) }
            opened.fulfill()
        }
        wait(for: [opened], timeout: 5)
        XCTAssertNil(cloud.previewFile)
        XCTAssertEqual(downloads, 1)
        cloud.clearPreview()
        cloud.configure(nil)
    }

    func testCloudDownloadOnlyZIPUsesOriginalNameAndExportsArchiveBytes() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let zip = try makePreviewZip(in: root, files: [("index.html", Data("<p>Hello</p>".utf8))])
        let bytes = try Data(contentsOf: zip)
        let json = #"""
        {"artifactId":"site","version":"1","fileName":"static-website.zip.download.txt",
         "originalFileName":"static-website.zip","previewMode":"downloadOnly","mimeType":"text/plain",
         "sizeBytes":"\#(bytes.count)","sha256":"\#(CloudWorkspace.digest(bytes))"}
        """#
        let file = try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(json.utf8))
        XCTAssertEqual(file.downloadSize, bytes.count)
        XCTAssertEqual(file.resolvedFileName, "static-website.zip")
        XCTAssertEqual(file.artifactLinkNames, ["static-website.zip", "static-website.zip.download.txt"])
        let preview = file.previewItem(url: zip, namespace: nil)
        XCTAssertEqual(preview.descriptor.iconStyle, .archive)
        XCTAssertEqual(preview.descriptor.previewMode, .exportOnly)
        let done = expectation(description: "export original cloud ZIP")
        preview.prepareExport { result in
            defer { done.fulfill() }
            do {
                let export = try result.get()
                defer { try? FileManager.default.removeItem(at: export.directory) }
                XCTAssertEqual(export.url.lastPathComponent, "static-website.zip")
                XCTAssertEqual(try Data(contentsOf: export.url), bytes)
            } catch { XCTFail(error.localizedDescription) }
        }
        wait(for: [done], timeout: 5)
    }

    func testCloudDownloadOnlyOverridesReadersAndPreservesOrdinaryText() throws {
        func preview(_ fields: [String: String]) throws -> ConversationArtifactPreviewItem {
            let json = try JSONSerialization.data(withJSONObject: fields)
            let file = try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: json)
            return file.previewItem(url: URL(fileURLWithPath: "/content.txt"), namespace: nil)
        }
        let blocked = try preview(["fileName": "content.txt", "originalFileName": "report.html",
                                   "previewMode": "downloadOnly"])
        XCTAssertEqual(blocked.name, "report.html")
        XCTAssertEqual(blocked.descriptor.previewMode, .exportOnly)
        let noOriginal = try preview(["fileName": "payload.txt", "previewMode": "downloadOnly"])
        XCTAssertEqual(noOriginal.descriptor.previewMode, .exportOnly)
        let legacy = try preview(["artifactId": "site", "fileName": "site.ZIP.download.txt"])
        XCTAssertEqual(legacy.name, "site.ZIP")
        XCTAssertEqual(legacy.descriptor.previewMode, .exportOnly)
        let explicitText = try preview(["artifactId": "note", "fileName": "site.zip.download.txt", "previewMode": "text"])
        XCTAssertEqual(explicitText.name, "site.zip.download.txt")
        XCTAssertEqual(explicitText.descriptor.previewMode, .code(language: "text"))
        let text = try preview(["fileName": "notes.txt", "originalFileName": "../unsafe.zip"])
        XCTAssertEqual(text.name, "notes.txt")
        XCTAssertEqual(text.descriptor.previewMode, .code(language: "text"))
    }

    func testCloudInputThumbnail() throws {
        func input(_ name: String, size: Int = 1024, mode: String = "preview") throws -> CloudTaskSnapshot.Item {
            let data = try JSONSerialization.data(withJSONObject: [
                "assetId": "photo", "fileName": name, "version": "1", "previewMode": mode,
                "sizeBytes": String(size), "sha256": String(repeating: "a", count: 64)
            ])
            return try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: data)
        }
        XCTAssertTrue(try input("cat.JPG").canShowInputThumbnail)
        XCTAssertFalse(try input("table.xlsx").canShowInputThumbnail)
        XCTAssertFalse(try input("table.csv").canShowInputThumbnail)
        XCTAssertFalse(try input("empty.png", size: 0).canShowInputThumbnail)
        XCTAssertFalse(try input("large.png", size: 10_485_761).canShowInputThumbnail)
        XCTAssertFalse(try input("image.jpg", mode: "downloadOnly").canShowInputThumbnail)
        let files = try [input("a.jpg"), input("b.jpg"), input("c.png", mode: "downloadOnly"),
                         input("d.jpg"), input("e.png")]
        let groups = ConversationAttachmentLayout.groups(files, isImage: \.canShowInputThumbnail)
        XCTAssertEqual(groups.map(\.count), [2, 1, 2])
    }

    func testCloudInputThumbnailSharesDownloadAcrossRecreatedCells() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let bytes = Data("input image bytes".utf8)
        let hash = CloudWorkspace.digest(bytes)
        let task = #"{"id":"task-photo","version":"1","title":"Photo","canContinue":false}"#
        let photo = #"{"assetId":"photo","version":"1","fileName":"cat.jpg","sha256":"\#(hash)","sizeBytes":"\#(bytes.count)"}"#
        let empty = #"{"items":[],"snapshotSeq":"2","snapshotId":"s"}"#
        var downloads = 0
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let data: String
            switch url.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true,"inputAttachmentHistory":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[]}"#
            case "/api/cloud/v1/tasks/task-photo/snapshot":
                data = #"{"task":\#(task),"run":{"id":"r","version":"1","status":"completed"},"snapshotSeq":"2","snapshotId":"s","messages":\#(empty),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(empty)}"#
            case "/api/cloud/v1/tasks/task-photo/messages/m1/attachments/photo/versions/1/content":
                downloads += 1
                return .init(statusCode: 206, data: bytes, headers: [
                    "Content-Type": "image/jpeg", "ETag": "\"" + hash + "\"",
                    "Content-Range": "bytes 0-\(bytes.count - 1)/\(bytes.count)"
                ])
            default: XCTFail("Unexpected request: " + url.path); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.open(try JSONDecoder().decode(CloudTaskSummary.self, from: Data(task.utf8)))
        until { cloud.snapshot != nil }
        let file = try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(photo.utf8))
        let received = expectation(description: "Both cells receive the verified image")
        received.expectedFulfillmentCount = 2
        for _ in 0..<2 {
            cloud.fetchInlineImageData(for: file, messageID: "m1") { data in
                XCTAssertEqual(data, bytes)
                received.fulfill()
            }
        }
        wait(for: [received], timeout: 6)
        XCTAssertEqual(downloads, 1)
        XCTAssertTrue(cloud.activeThumbnailDownloads.isEmpty)
        XCTAssertFalse(cloud.transferring)
        XCTAssertNil(cloud.previewTarget)
    }

    func testCloudArtifactDownloadPersistsInArtifactCacheAcrossClearPreview() throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("cloud-artifact-cache-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }
        let store = RemoteArtifactFileStore(rootURL: tempRoot)

        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient(), artifactStore: store)
        let bytes = Data("cached excel content".utf8)
        let hash = CloudWorkspace.digest(bytes)
        let task = #"{"id":"task-cache","version":"1","title":"Cache Task","canContinue":false}"#
        let artifact = #"{"artifactId":"sheet","version":"3","fileName":"report.xlsx","mimeType":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","sha256":"\#(hash)","sizeBytes":"\#(bytes.count)"}"#
        let empty = #"{"items":[],"snapshotSeq":"2","snapshotId":"s"}"#
        var downloads = 0
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let data: String
            switch url.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[]}"#
            case "/api/cloud/v1/tasks/task-cache/snapshot":
                let artifacts = #"{"items":[\#(artifact)],"snapshotSeq":"2","snapshotId":"s"}"#
                data = #"{"task":\#(task),"run":{"id":"r","version":"1","status":"completed"},"snapshotSeq":"2","snapshotId":"s","messages":\#(empty),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(artifacts)}"#
            case "/api/cloud/v1/tasks/task-cache/artifacts/sheet/versions/3/content":
                downloads += 1
                return .init(statusCode: 206, data: bytes, headers: [
                    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "ETag": "\"" + hash + "\"",
                    "Content-Range": "bytes 0-\(bytes.count - 1)/\(bytes.count)"
                ])
            default: XCTFail("Unexpected request: " + url.path); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.open(try JSONDecoder().decode(CloudTaskSummary.self, from: Data(task.utf8)))
        until { cloud.snapshot != nil }

        let file = try XCTUnwrap(cloud.snapshot?.artifacts.items.first)
        cloud.download(file)
        until { cloud.previewTarget != nil }
        let firstURL = try XCTUnwrap(cloud.previewTarget?.url)
        XCTAssertEqual(cloud.previewTarget?.name, "report.xlsx")
        XCTAssertEqual(try Data(contentsOf: firstURL), bytes)
        XCTAssertEqual(downloads, 1)

        // Closing preview must retain persistent ArtifactCache file.
        cloud.clearPreview()
        XCTAssertNil(cloud.previewTarget)
        XCTAssertNil(cloud.previewFile)
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstURL.path))

        // Re-opening the same artifact must hit cache with zero extra network downloads.
        let reopen = expectation(description: "reopen cached artifact")
        cloud.fetchFile(file) { result in
            do {
                let secondURL = try result.get()
                XCTAssertEqual(secondURL, firstURL)
                XCTAssertEqual(try Data(contentsOf: secondURL), bytes)
            } catch {
                XCTFail(error.localizedDescription)
            }
            reopen.fulfill()
        }
        wait(for: [reopen], timeout: 5)
        XCTAssertEqual(downloads, 1)
        cloud.configure(nil)
    }

    func testCloudFollowupUploadsBeforeSendingAndKeepsRetriesBoundToOriginalTask() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let taskJSON = #"{"id":"task_a","version":"7","title":"A","canContinue":true,"recoveryState":"ready"}"#
        let task = try JSONDecoder().decode(CloudTaskSummary.self, from: Data(taskJSON.utf8))
        let page = #"{"items":[],"snapshotId":"snap","snapshotSeq":"3"}"#
        let bytes = Data("file".utf8), sha = CloudWorkspace.digest(bytes)
        let file = RemoteUploadAttachment(fileName: "sample.txt", mimeType: "text/plain", data: bytes, intent: .file)
        let draft = UUID(), requestID = UUID(), retryID = UUID()
        let followupSkill = CloudCatalog.Skill(id: "docx", version: "v2")
        let nextModel = CloudCatalog.Model(modelRef: "yd-ultra", version: "2", displayName: "旗舰", presetId: "ultimate")
        var uploads: [String] = [], postedRuns = 0, complete = false
        let interruptedRefresh = expectation(description: "new task version options temporarily unavailable")
        var interruptRefresh = true
        RemoteURLProtocolStub.install { req in
            XCTAssertEqual(req.value(forHTTPHeaderField: "X-LobsterAI-Client-Capabilities"), req.httpMethod == "POST" && req.url?.path.hasSuffix("/runs") == true ? "cloud-model-presets-v1" : "cloud-model-presets-v1,cloud-image-generation-v1")
            let path = req.url!.path
            let data: String
            switch (req.httpMethod, path) {
            case ("GET", "/api/cloud/v1/capabilities"):
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true,"fileUpload":true,"turnSelection":true,"uploadTargetPolicy":true},"limits":{"maxInputFiles":1,"maxFileBytes":"4","maxInputBytes":"4"}}"#
            case ("GET", "/api/cloud/v1/main-agent"):
                data = #"{"catalogVersion":"3","executionModes":[]}"#
            case ("GET", "/api/cloud/v1/tasks/task_a"):
                let version = postedRuns == 0 ? "7" : "8"
                if version == "8", interruptRefresh {
                    interruptRefresh = false
                    interruptedRefresh.fulfill()
                    throw URLError(.networkConnectionLost)
                }
                data = #"{"version":"\#(version)","nextRunOptions":{"inputPolicy":{"maxInputFiles":1,"maxFileBytes":"4","maxInputBytes":"4"},"models":[{"modelRef":"yd-ultra","version":"2","displayName":"旗舰","presetId":"ultimate","costMultiplier":0.05}],"selectableSkills":[{"id":"docx","version":"v2"}]}}"#
            case ("GET", "/api/cloud/v1/tasks/task_a/snapshot"):
                let snapshotTask = postedRuns == 0 ? taskJSON : taskJSON.replacingOccurrences(of: "\"7\"", with: "\"8\"")
                data = #"{"snapshotId":"snap","snapshotSeq":"3","task":\#(snapshotTask),"run":{"id":"r1","version":"4","status":"failed"},"messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            case ("POST", "/api/cloud/v1/assets/uploads"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: req)) as? [String: Any])
                XCTAssertEqual(body["target"] as? [String: String], ["taskId":"task_a"])
                XCTAssertEqual(body["draftId"] as? String, draft.uuidString.lowercased())
                uploads.append(try XCTUnwrap(body["requestId"] as? String))
                if uploads.count == 1 { throw URLError(.networkConnectionLost) }
                data = #"{"uploadId":"u","uploadStatus":"uploading","partCount":1,"partBytes":4}"#
            case ("GET", "/api/cloud/v1/assets/uploads/u"):
                data = complete ? #"{"uploadId":"u","uploadStatus":"ready","asset":{"assetId":"a","version":"2","sha256":"\#(sha)"}}"#
                    : #"{"uploadId":"u","uploadStatus":"uploading","partCount":1,"partBytes":4,"missingParts":[1]}"#
            case ("PUT", "/api/cloud/v1/assets/uploads/u/parts/1"):
                XCTAssertEqual(try RemoteURLProtocolStub.bodyData(for: req), bytes)
                data = #"{"uploadId":"u","sha256":"\#(sha)","partNo":1,"received":true}"#
            case ("POST", "/api/cloud/v1/assets/uploads/u/complete"):
                complete = true
                data = #"{"uploadId":"u","uploadStatus":"verifying"}"#
            case ("POST", "/api/cloud/v1/tasks/task_a/runs"):
                postedRuns += 1
                let body = try JSONDecoder().decode(CloudTurnRequest.self, from: RemoteURLProtocolStub.bodyData(for: req))
                XCTAssertTrue(complete)
                XCTAssertEqual(body.expectedVersion, postedRuns == 1 ? "7" : "8")
                XCTAssertEqual(body.requestId, (postedRuns == 1 ? requestID : retryID).uuidString.lowercased())
                XCTAssertEqual(body.input.text, postedRuns == 1 ? "" : "Read the attached file")
                XCTAssertEqual(body.input.assets.map(\.assetId), ["a"])
                XCTAssertEqual(body.input.assets.first?.version, "2")
                XCTAssertEqual(body.input.assets.first?.sha256, sha)
                XCTAssertNil(body.executionMode)
                XCTAssertEqual(body.model?.modelRef, postedRuns == 1 ? nil : nextModel.modelRef)
                XCTAssertEqual(body.model?.version, postedRuns == 1 ? nil : nextModel.version)
                XCTAssertEqual(body.input.preferredSkills, postedRuns == 1 ? nil : [followupSkill])
                if postedRuns == 1 {
                    return .init(statusCode: 409, data: Data(#"{"code":48014,"message":"conflict","data":{"reason":"VERSION_CONFLICT"}}"#.utf8))
                }
                data = #"{"requestId":"\#(body.requestId)","task":\#(taskJSON),"inputMessageId":"msg","run":{"id":"r2","version":"1","status":"queued"}}"#
            case ("GET", "/api/cloud/v1/tasks"):
                data = #"{"items":[]}"#
            default: XCTFail("Unexpected request \(path)"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ check: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        try allowCloudSharing(cloud)
        let homeDraftSkills: [CloudCatalog.Skill] = [.init(id: "pdf", version: "v1")]
        cloud.skills = homeDraftSkills
        cloud.open(task)
        until { cloud.optionsVersion == "7" && cloud.nextOptions?.selectableSkills == [followupSkill] }
        func send(_ files: [RemoteUploadAttachment], leaveDuringUpload: Bool = false, text: String = "") -> Bool {
            let done = expectation(description: "follow-up completion")
            var success = false, current = true
            cloud.sendFollowup(for: cloud.snapshot?.task ?? task, text: text, model: text.isEmpty ? nil : nextModel, skills: text.isEmpty ? [] : [followupSkill], files: files, draftID: draft,
                requestID: text.isEmpty ? requestID : retryID, isCurrent: { current }, progress: { _, _ in if leaveDuringUpload { current = false } }) {
                    if case .success = $0 { success = true }
                    done.fulfill()
                }
            wait(for: [done], timeout: 5)
            return success
        }
        XCTAssertFalse(send([file, file]))
        XCTAssertFalse(send([.init(fileName: "large.txt", mimeType: "text/plain", data: Data("large".utf8), intent: .file)]))
        XCTAssertTrue(uploads.isEmpty)
        XCTAssertFalse(send([file]))
        XCTAssertFalse(send([file], leaveDuringUpload: true))
        XCTAssertEqual(postedRuns, 0)
        XCTAssertTrue(send([file]))
        wait(for: [interruptedRefresh], timeout: 5)
        XCTAssertEqual(cloud.snapshot?.task.version, "8")
        XCTAssertEqual(cloud.nextOptions?.selectableSkills, [followupSkill])
        XCTAssertNotNil(cloud.writeError)
        let uploadsBeforeRetry = uploads.count
        XCTAssertFalse(send([file], text: "Read the attached file"))
        XCTAssertEqual(uploads.count, uploadsBeforeRetry)
        XCTAssertEqual(postedRuns, 1)
        until { cloud.optionsVersion == "8" }
        XCTAssertTrue(send([file], text: "Read the attached file"))
        until { cloud.acceptedFollowup == retryID.uuidString.lowercased() }
        XCTAssertEqual(cloud.skills, homeDraftSkills)
        XCTAssertEqual(postedRuns, 2)
        XCTAssertEqual(uploads.count, 4)
        XCTAssertEqual(Set(uploads).count, 1)
    }

    func testCloudDeleteReceiptOutlivesTaskAndVersionConflictReloadsIt() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let api = makeClient()
        let cloud = CloudWorkspace(auth: auth, client: api)
        let task = #"{"id":"task_a","version":"1","title":"A","canContinue":false}"#
        var removed = false
        var deleteID = ""
        var snapshots = 0
        var applied = false
        RemoteURLProtocolStub.install { request in
            let data: String
            switch (request.httpMethod, request.url!.path) {
            case (_, "/api/cloud/v1/capabilities"): data = #"{"environmentId":"fixture","protocolVersions":[1],"features":{"mainAgent":true},"admission":{"available":true}}"#
            case (_, "/api/cloud/v1/main-agent"): data = #"{"catalogVersion":"1","executionModes":[]}"#
            case ("GET", "/api/cloud/v1/tasks"): data = removed ? #"{"items":[]}"# : #"{"items":[\#(task)]}"#
            case ("GET", "/api/cloud/v1/tasks/task_a/snapshot"):
                XCTAssertFalse(removed)
                snapshots += 1
                let status = snapshots == 1 ? "running" : "succeeded"
                let page = #"{"snapshotId":"s","snapshotSeq":"1","items":[]}"#
                data = #"{"snapshotId":"s","snapshotSeq":"1","task":\#(task),"run":{"id":"r","status":"\#(status)","version":"1"},"messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            case ("POST", "/api/cloud/v1/runs/r/cancel"):
                return .init(statusCode: 409, data: Data(#"{"code":48014,"message":"conflict","data":{"reason":"VERSION_CONFLICT"}}"#.utf8))
            case ("POST", "/api/cloud/v1/tasks/task_a/delete"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String])
                deleteID = try XCTUnwrap(body["commandId"])
                removed = true
                data = #"{"commandId":"\#(deleteID)","kind":"delete","taskId":"task_a","status":"accepted"}"#
            case ("GET", "/api/cloud/v1/commands/" + deleteID):
                applied = true
                data = #"{"commandId":"\#(deleteID)","kind":"delete","taskId":"task_a","status":"applied"}"#
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.loadTasks()
        until { cloud.tasks.count == 1 }
        cloud.open(try XCTUnwrap(cloud.tasks.first))
        until { cloud.snapshot?.run?.status == "running" }
        cloud.control(.cancel)
        until { cloud.snapshot?.run?.isTerminal == true }
        XCTAssertNil(cloud.pendingControl)
        XCTAssertEqual(cloud.writeError, L10n.text("cloud.turn.changed"))
        cloud.control(.delete)
        until { cloud.openedTask == nil && cloud.tasks.isEmpty && !cloud.listLoading }
        XCTAssertNil(cloud.pendingControl)
        XCTAssertNil(cloud.snapshot)
        let journal = try cloud.journalURL().appendingPathExtension("delete-" + deleteID)
        cloud.configure(nil)
        let reopened = CloudWorkspace(auth: auth, client: api)
        reopened.configure(RemoteTestFixture.user)
        until { applied && !FileManager.default.fileExists(atPath: journal.path) }
        XCTAssertEqual(snapshots, 2)
    }

    func testCloudRunFailureDistinguishesPersonalTeamAndProviderBalances() throws {
        for (code, number, personal) in [
            ("FREE_QUOTA_EXCEEDED", 40201, true), ("MONTHLY_QUOTA_EXCEEDED", 40202, true),
            ("ENTERPRISE_MEMBER_QUOTA_EXCEEDED", 41606, false), ("ENTERPRISE_POOL_EXCEEDED", 41607, false),
            ("ENTERPRISE_CREDITS_EXPIRED", 41608, false), ("UPSTREAM_BALANCE_INSUFFICIENT", 50203, false)
        ] {
            let body = #"{"id":"r","version":"2","status":"failed","error":{"code":"\#(code)","businessCode":\#(number),"message":"reason"}}"#
            let run = try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: Data(body.utf8))
            XCTAssertEqual(run.error?.message, "reason")
            XCTAssertEqual(run.error?.isPersonalCreditLimit, personal)
        }
    }

    func testCloudFileModeAndCreditRejectionPreserveDraftIntent() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let submitted = expectation(description: "file mode create")
        var advertisesFileMode = true
        RemoteURLProtocolStub.install { request in
            let json: String
            switch request.url?.lastPathComponent {
            case "capabilities":
                json = #"{"code":0,"data":{"protocolVersions":[1],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true}}}"#
            case "main-agent":
                let files = advertisesFileMode ? #",{"executionMode":"file_processing","models":[{"modelRef":"b","displayName":"B","version":"2"}]}"# : ""
                json = #"{"code":0,"data":{"catalogVersion":"7","executionModes":[{"executionMode":"standard","models":[{"modelRef":"a","displayName":"A","version":"1"}]}\#(files)]}}"#
            default:
                if request.httpMethod == "POST" {
                    submitted.fulfill()
                    return .init(statusCode: 503, data: Data(#"{"code":48010,"data":{"reason":"CLOUD_UNAVAILABLE","diagnosticId":"diag","error":{"code":"MONTHLY_QUOTA_EXCEEDED","businessCode":40202,"message":"credit limit"}}}"#.utf8))
                }
                json = #"{"code":0,"data":{"items":[]}}"#
            }
            return .init(statusCode: 200, data: Data(json.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.canCreate }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.model?.modelRef, "a")
        cloud.selectCreationMode("file_processing")
        XCTAssertEqual(cloud.model?.modelRef, "b")
        try allowCloudSharing(cloud)
        XCTAssertTrue(cloud.create(text: String(repeating: "a", count: 512 * 1024)))
        let journal = try JSONDecoder().decode(CloudPendingTurn.self, from: Data(contentsOf: cloud.journalURL()))
        XCTAssertEqual(journal.request.executionMode, "file_processing")
        XCTAssertEqual(journal.request.model?.modelRef, "b")
        let input = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(journal.request.input)) as? [String: Any])
        XCTAssertNil(input["sourceGrants"])
        XCTAssertEqual(journal.request.input.text.utf8.count, 512 * 1024)
        wait(for: [submitted, XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.rejectedTurn != nil }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.rejectedTurn?.diagnosticID, "diag")
        XCTAssertEqual(cloud.rejectedTurn?.failure.isPersonalCreditLimit, true)
        XCTAssertFalse(cloud.hasPendingTurn)
        XCTAssertNil(cloud.acceptedText)
        advertisesFileMode = false
        cloud.refresh()
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .ready }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.creationMode, "file_processing")
        XCTAssertFalse(cloud.canCreate)
        cloud.selectCreationMode("standard")
        XCTAssertTrue(cloud.canCreate)
    }

    func testCloudNewFileLimitsUseAdvertisedPolicy() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let mib = 1024 * 1024
        let policy = CloudCatalog.InputPolicy(maxInputFiles: 20, maxFileBytes: String(200 * mib), maxInputBytes: String(1024 * mib))
        let uploadReachedServer = expectation(description: "twenty files exceeding legacy limits reach the upload service")
        uploadReachedServer.expectedFulfillmentCount = 20
        RemoteURLProtocolStub.install { req in
            switch req.url?.lastPathComponent {
            case "uploads":
                uploadReachedServer.fulfill()
                let raw = try RemoteURLProtocolStub.bodyData(for: req)
                let request = try XCTUnwrap(JSONSerialization.jsonObject(with: raw) as? [String: Any])
                XCTAssertEqual(request["target"] as? [String: String], ["catalogVersion":"1", "executionMode":"standard"])
                let sha = try XCTUnwrap(request["sha256"] as? String)
                let id = try XCTUnwrap(request["requestId"] as? String)
                let body = #"{"code":0,"data":{"uploadId":"\#(id)","uploadStatus":"ready","asset":{"assetId":"\#(id)","version":"1","sha256":"\#(sha)"}}}"#
                return .init(statusCode: 200, data: Data(body.utf8))
            case "capabilities":
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"protocolVersions":[1],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true,"uploadTargetPolicy":true}}}"#.utf8))
            case "main-agent":
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"catalogVersion":"1","executionModes":[]}}"#.utf8))
            default:
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[]}}"#.utf8))
            }
        }
        cloud.configure(RemoteTestFixture.user)
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.discovery == .ready }, object: nil)], timeout: 5)
        func file(named name: String, size: Int) -> RemoteUploadAttachment {
            RemoteUploadAttachment(fileName: name, mimeType: "application/octet-stream",
                                   data: Data(repeating: 1, count: size), intent: .file)
        }
        try allowCloudSharing(cloud)
        let oversized = file(named: "oversized.dat", size: 200 * mib + 1)
        cloud.upload([oversized], draftID: UUID(), policy: policy) { result in
            guard case .failure(CloudFileError.fileTooLarge(let name, let limit)) = result else {
                return XCTFail("Expected single file limit")
            }
            XCTAssertEqual(name, "oversized.dat")
            XCTAssertEqual(limit, Int64(200 * mib))
        }
        let large = file(named: "large.dat", size: 200 * mib)
        let small = file(named: "small.dat", size: 14 * mib)
        let full = Array(repeating: large, count: 4) + Array(repeating: small, count: 16)
        cloud.upload(full + [small], draftID: UUID(), policy: policy) { result in
            guard case .failure(CloudFileError.limitExceeded) = result else { return XCTFail("Expected count limit") }
        }
        let oneByteOver = file(named: "last.dat", size: 14 * mib + 1)
        cloud.upload(Array(full.dropLast()) + [oneByteOver], draftID: UUID(), policy: policy) { result in
            guard case .failure(CloudFileError.totalTooLarge(let limit)) = result else {
                return XCTFail("Expected total size limit")
            }
            XCTAssertEqual(limit, Int64(1024 * mib))
        }
        let finished = expectation(description: "all server asset references returned")
        cloud.upload(full, draftID: UUID(), policy: policy) { result in
            XCTAssertEqual(try? result.get().count, 20)
            finished.fulfill()
        }
        wait(for: [uploadReachedServer, finished], timeout: 5)
    }

    func testCloudQueueHintsAreOptionalAndToleratePartialResponses() throws {
        func run(_ hint: Any?) throws -> CloudTaskSnapshot.Run {
            var payload: [String: Any] = ["id": "r1", "status": "queued", "version": "1"]
            payload["queueInfo"] = hint
            return try JSONDecoder().decode(CloudTaskSnapshot.Run.self, from: JSONSerialization.data(withJSONObject: payload))
        }
        XCTAssertNil(try run(nil).queueInfo)
        XCTAssertNil(try run(NSNull()).queueInfo)
        XCTAssertEqual(try run("unexpected").queueInfo?.label, L10n.text("cloud.run.queued"))
        XCTAssertEqual(try run(["reason": "NEW_REASON", "aheadInScope": -1]).queueInfo?.label, L10n.text("cloud.run.queued"))
        XCTAssertEqual(try run(["reason": "SANDBOX_STARTING", "aheadInScope": "unknown"]).queueInfo?.label, L10n.text("cloud.queue.starting"))
        XCTAssertEqual(try run(["reason": "SANDBOX_IN_USE"]).queueInfo?.label, L10n.text("cloud.queue.otherTasks"))
        XCTAssertEqual(try run(["aheadInScope": 1]).queueInfo?.label, L10n.text("cloud.queue.oneAhead"))
        XCTAssertEqual(try run(["aheadInScope": 3]).queueInfo?.label, L10n.text("cloud.queue.ahead", 3))
    }

    func testCloudContinuationUsesRecoveryAcrossTerminalOutcomes() throws {
        let page = #"{"items":[],"snapshotSeq":"1","snapshotId":"s"}"#
        func snapshot(_ status: String, _ allowed: Bool, _ state: String?) throws -> CloudTaskSnapshot {
            let recovery = state.map { #","recoveryState":"\#($0)""# } ?? ""
            let task = #"{"id":"t","title":"T","version":"1","canContinue":\#(allowed)\#(recovery)}"#
            let run = #"{"id":"r","status":"\#(status)","version":"1"}"#
            let body = #"{"task":\#(task),"run":\#(run),"snapshotId":"s","snapshotSeq":"1","messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            return try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(body.utf8))
        }

        for status in ["failed", "cancelled", "succeeded"] {
            let recoverable = try snapshot(status, true, "ready")
            XCTAssertTrue(recoverable.allowsComposing)
            XCTAssertTrue(recoverable.canSendFollowup)
            XCTAssertFalse(try snapshot(status, false, "unavailable").allowsComposing)
            XCTAssertFalse(try snapshot(status, true, "pending").canSendFollowup)
            XCTAssertTrue(try snapshot(status, true, nil).canSendFollowup)
        }
        let history = #"{"id":"t","title":"T","version":"1","canContinue":false,"recoveryState":"unavailable"}"#
        let archived = #"{"task":\#(history),"snapshotId":"s","snapshotSeq":"1","messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
        let withoutRun = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(archived.utf8))
        XCTAssertEqual(withoutRun.historyOnlyMessage, L10n.text("cloud.turn.historyOnly"))
        XCTAssertFalse(withoutRun.allowsComposing)
        let running = try snapshot("running", false, "pending")
        XCTAssertTrue(running.allowsComposing)
        XCTAssertFalse(running.canSendFollowup)
    }

    func testCloudFollowupRecoveryRejectionReloadsTaskWithoutResending() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let ready = #"{"id":"t","version":"1","title":"Task","canContinue":true,"recoveryState":"ready"}"#
        let unavailable = #"{"id":"t","version":"2","title":"Task","canContinue":false,"recoveryState":"unavailable"}"#
        let page = #"{"items":[],"snapshotSeq":"1","snapshotId":"s"}"#
        var attempts = 0
        RemoteURLProtocolStub.install { request in
            let data: String
            switch request.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"admission":{"available":true},"features":{"mainAgent":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[]}"#
            case "/api/cloud/v1/tasks/t/snapshot":
                let task = attempts == 0 ? ready : unavailable
                data = #"{"task":\#(task),"run":{"id":"r","version":"1","status":"failed","reason":"QUEUE_TIMEOUT"},"snapshotSeq":"1","snapshotId":"s","messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            case "/api/cloud/v1/tasks/t/runs":
                attempts += 1
                return .init(statusCode: 409, data: Data(#"{"code":48021,"message":"RECOVERY_UNAVAILABLE","data":{"reason":"RECOVERY_UNAVAILABLE","diagnosticId":"fixture","error":{"code":"RECOVERY_UNAVAILABLE","message":"Recovery unavailable"}}}"#.utf8))
            default: throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ check: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        let task = try JSONDecoder().decode(CloudTaskSummary.self, from: Data(ready.utf8))
        cloud.open(task)
        until { cloud.snapshot?.canSendFollowup == true }
        try allowCloudSharing(cloud)
        cloud.sendFollowup(for: task, text: "Next", model: nil, skills: [], files: [], draftID: UUID(), requestID: UUID(),
                           isCurrent: { true }, progress: { _, _ in }, completion: { _ in })
        until { cloud.snapshot?.task.version == "2" }
        XCTAssertEqual(cloud.snapshot?.historyOnlyMessage, L10n.text("cloud.turn.queueTimeout"))
        XCTAssertEqual(cloud.snapshot?.allowsComposing, false)
        XCTAssertFalse(cloud.hasPendingTurn)
        XCTAssertEqual(cloud.rejectedTurn?.taskID, task.id)
        XCTAssertEqual(cloud.rejectedTurn?.failure.message, "Recovery unavailable")
        XCTAssertEqual(cloud.rejectedTurn?.diagnosticID, "fixture")
        XCTAssertNil(cloud.acceptedFollowup)
        XCTAssertEqual(attempts, 1)
        cloud.configure(nil)
    }

    func testCloudDrawerReconcilesCompletedTasksWithListAndNextRun() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        var nextRun = false
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            let data: String
            switch path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"test","protocolVersions":[1],"features":{"mainAgent":true,"activityTaskList":true},"admission":{"available":true}}"#
            case "/api/cloud/v1/main-agent":
                data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/task-activity":
                let rows = ["a", "b"].map { id in
                    let next = id == "a" && nextRun
                    return #"{"id":"\#(id)","title":"Task","version":"\#(next ? "2" : "1")","canContinue":false,"preview":"List preview","run":{"runId":"\#(next ? "next" : id)","status":"running"}}"#
                }
                data = #"{"items":[\#(rows.joined(separator: ","))]}"#
            case "/api/cloud/v1/tasks/a/snapshot", "/api/cloud/v1/tasks/b/snapshot":
                let id = path.split(separator: "/").dropLast().last!
                let page = #"{"snapshotId":"s","snapshotSeq":"1","items":[]}"#
                data = #"{"snapshotId":"s","snapshotSeq":"1","task":{"id":"\#(id)","title":"Task","version":"1","canContinue":false},"run":{"id":"\#(id)","version":"2","status":"succeeded"},"messages":\#(page),"tools":\#(page),"questions":\#(page),"artifacts":\#(page)}"#
            default: XCTFail("Unexpected path " + path); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        defer { cloud.configure(nil) }
        until { cloud.catalog != nil }
        cloud.loadTasks()
        until { !cloud.listLoading }
        XCTAssertEqual(cloud.tasks.map { $0.run?.status }, ["running", "running"])
        for task in cloud.tasks {
            cloud.open(task)
            until { cloud.snapshot?.task.id == task.id && !cloud.detailLoading }
        }
        XCTAssertEqual(cloud.tasks.map { $0.run?.status }, ["succeeded", "succeeded"])
        cloud.loadTasks()
        until { !cloud.listLoading }
        XCTAssertEqual(cloud.tasks.map { $0.run?.status }, ["succeeded", "succeeded"])
        XCTAssertEqual(cloud.tasks.map(\.historyPreview), ["List preview", "List preview"])
        nextRun = true
        cloud.loadTasks()
        until { !cloud.listLoading }
        cloud.open(try XCTUnwrap(cloud.tasks.first))
        until { !cloud.detailLoading }
        XCTAssertEqual(cloud.tasks.map { $0.run?.status }, ["running", "succeeded"])
        XCTAssertEqual(cloud.tasks.first?.run?.runId, "next")
    }

    func testCloudDrawerIdentifiesScheduleLaunchesByRunAndKeepsOriginAcrossFollowups() throws {
        func row(_ fields: String, id: String = "a", version: String = "1") throws -> CloudTaskSummary {
            let json = #"{"id":"\#(id)","title":"Weather · 12/16 09:00 手动","version":"\#(version)","canContinue":true,\#(fields)}"#
            return try JSONDecoder().decode(CloudTaskSummary.self, from: Data(json.utf8))
        }
        let automatic = try row(#""latestRunId":"run_sch_auto""#)
        let manual = try row(#""run":{"runId":"run_sch_manual","status":"running"}"#)
        let followup = try row(#""latestRunId":"run_next""#, version: "2")
        XCTAssertTrue(automatic.isScheduledTask)
        XCTAssertTrue(manual.isScheduledTask)
        XCTAssertFalse(followup.isScheduledTask)
        XCTAssertFalse(try row(#""run":null"#, id: "b").reconciled(with: automatic).isScheduledTask)
        let merged = followup.reconciled(with: automatic)
        XCTAssertTrue(merged.isScheduledTask)
        XCTAssertEqual(merged.latestRunId, "run_next")
        XCTAssertTrue(automatic.reconciled(with: followup).isScheduledTask)
        let data = try JSONEncoder().encode(merged)
        XCTAssertTrue(try JSONDecoder().decode(CloudTaskSummary.self, from: data).isScheduledTask)
    }

    func testCloudDrawerRecoversScheduleOriginFromLoadedMessages() throws {
        let task = #"{"id":"a","title":"Renamed","version":"3","canContinue":true,"latestRunId":"run_next"}"#
        let empty = #"{"snapshotId":"s","snapshotSeq":"3","items":[]}"#
        let messages = #"{"snapshotId":"s","snapshotSeq":"3","items":[{"runId":"run_sch_first"},{"runId":"run_next"}]}"#
        let json = #"{"task":\#(task),"snapshotId":"s","snapshotSeq":"3","messages":\#(messages),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(empty)}"#
        var snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        let known = snapshot.listSummary(keeping: nil)
        XCTAssertTrue(known.isScheduledTask)
        snapshot.messages.items.removeFirst()
        XCTAssertFalse(snapshot.listSummary(keeping: nil).isScheduledTask)
        XCTAssertTrue(snapshot.listSummary(keeping: known).isScheduledTask)
    }

    func testCloudDrawerHonorsListOriginWithoutHavingSeenFirstRun() throws {
        let items = #"[{"id":"a","title":"Report","version":"4","canContinue":true,"isScheduledTask":true,"latestRunId":"run_followup"},{"id":"b","title":"Report","version":"2","canContinue":true,"isScheduledTask":false}]"#
        let page = try JSONDecoder().decode(CloudTaskList.self, from: Data(#"{"items":\#(items)}"#.utf8))
        XCTAssertEqual(page.items.map(\.isScheduledTask), [true, false])
        let update = CloudTaskSummary(id: "a", title: "Renamed", version: "5", canContinue: true, latestRunId: "run_next")
        XCTAssertTrue(update.reconciled(with: page.items[0]).isScheduledTask)
        XCTAssertTrue(page.items[0].reconciled(with: update).isScheduledTask)
    }

    func testCloudLegacyListDistinguishesMissingRunFromExplicitNull() throws {
        func row(_ run: String) throws -> CloudTaskSummary {
            let json = #"{"id":"t","title":"Task","version":"2","canContinue":false,"latestRunId":"r"\#(run)}"#
            return try JSONDecoder().decode(CloudTaskSummary.self, from: Data(json.utf8))
        }
        let missing = try row("")
        let cleared = try row(#","run":null"#)
        let active = try row(#","run":{"runId":"r","status":"running"}"#)
        // Pending controls persist the whole task summary and decode it on recovery.
        func restored(_ task: CloudTaskSummary) throws -> CloudTaskSummary {
            try JSONDecoder().decode(CloudTaskSummary.self, from: JSONEncoder().encode(task))
        }
        XCTAssertTrue(try restored(missing).runWasOmitted)
        XCTAssertFalse(try restored(cleared).runWasOmitted)
        XCTAssertEqual(try restored(active).run?.runId, "r")
        XCTAssertNil(missing.reconciled(with: active).run)
        for status in ["succeeded", "failed", "cancelled"] {
            let finished = try row(#","run":{"runId":"r","status":"\#(status)"}"#)
            XCTAssertEqual(active.reconciled(with: finished).run?.status, status)
            XCTAssertEqual(missing.reconciled(with: finished).run?.status, status)
            XCTAssertNil(cleared.reconciled(with: finished).run)
        }
    }

    func testCloudTaskListRetriesTheFailedPageAndKeepsServerOrderWithoutAnExpertCatalog() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        var pageAttempts = 0
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let data: String
            switch url.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"protocolVersions":[1],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true,"activityTaskList":true}}"#
            case "/api/cloud/v1/main-agent":
                data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/task-activity":
                let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "cursor" }?.value
                let first = #"{"id":"new","title":"Same","preview":"Latest input","version":"1","canContinue":true,"run":{"status":"running"},"agentProfile":{"expertId":"old"}}"#
                let second = #"{"id":"older","title":"Same","preview":" Same ","version":"2","canContinue":false,"run":{"status":"succeeded"}}"#
                if cursor == nil {
                    data = #"{"items":[\#(first)],"nextCursor":"next"}"#
                } else {
                    XCTAssertEqual(cursor, "next")
                    pageAttempts += 1
                    if pageAttempts == 1 { throw URLError(.notConnectedToInternet) }
                    data = #"{"items":[\#(first),\#(second)]}"#
                }
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.loadTasks()
        until { cloud.listCursor == "next" }
        cloud.loadTasks(more: true)
        until { cloud.listError != nil }
        XCTAssertEqual(cloud.tasks.map(\.id), ["new"])
        cloud.retryTaskList()
        until { cloud.tasks.count == 2 }
        XCTAssertEqual(cloud.tasks.map(\.id), ["new", "older"])
        XCTAssertEqual(cloud.tasks.compactMap { $0.run?.status }, ["running", "succeeded"])
        XCTAssertEqual(cloud.tasks.map(\.historyPreview), ["Latest input", ""])
        XCTAssertNil(cloud.listCursor)
        XCTAssertNil(cloud.listError)
        cloud.loadTasks()
        until { !cloud.listLoading }
        XCTAssertNil(cloud.listCursor)
        XCTAssertEqual(cloud.tasks.map(\.id), ["new", "older"])
        cloud.configure(nil)
    }

    func testCloudExpiredListAndSnapshotRefreshPreserveLoadedHistory() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        let task = #"{"id":"t","title":"T","version":"1","canContinue":false,"recoveryState":"unavailable","agentProfile":{"name":"Report"}}"#
        var snapshots = 0, lists = 0
        var replayed = false
        RemoteURLProtocolStub.install { request in
            let url = try XCTUnwrap(request.url)
            let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "cursor" }?.value
            let data: String
            switch (request.httpMethod, url.path) {
            case (_, "/api/cloud/v1/capabilities"): data = #"{"environmentId":"fixture","protocolVersions":[1],"features":{"mainAgent":true},"admission":{"available":true}}"#
            case (_, "/api/cloud/v1/main-agent"): data = #"{"catalogVersion":"1","executionModes":[]}"#
            case ("GET", "/api/cloud/v1/tasks"):
                if cursor == "old" { return .init(statusCode: 410, data: Data(#"{"code":48017,"message":"expired","data":{"reason":"CURSOR_EXPIRED"}}"#.utf8)) }
                lists += 1
                data = lists == 1 ? #"{"items":[\#(task)],"nextCursor":"old"}"# : #"{"items":[\#(task)]}"#
            case ("GET", "/api/cloud/v1/tasks/t/snapshot"):
                snapshots += 1
                let empty = #"{"snapshotId":"s\#(snapshots)","snapshotSeq":"\#(snapshots)","items":[]}"#
                let messages = #"{"snapshotId":"s\#(snapshots)","snapshotSeq":"\#(snapshots)","beforeCursor":"page\#(snapshots)","items":[{"messageId":"recent","role":"assistant","text":"reply"}]}"#
                data = #"{"snapshotId":"s\#(snapshots)","snapshotSeq":"\#(snapshots)","task":\#(task),"run":{"id":"r","version":"1","status":"succeeded"},"messages":\#(messages),"tools":\#(empty),"questions":\#(empty),"artifacts":\#(empty)}"#
            case ("GET", "/api/cloud/v1/tasks/t/messages"):
                XCTAssertEqual(cursor, "page" + String(snapshots))
                data = #"{"snapshotId":"s\#(snapshots)","snapshotSeq":"\#(snapshots)","items":[{"messageId":"older","runId":"previous","role":"user","text":"earlier"}]}"#
            case ("GET", "/api/cloud/v1/tasks/t/runs"):
                data = #"{"items":[{"id":"previous","taskId":"t","version":"2","status":"succeeded","selection":{"model":{"modelRef":"m","displayName":"Old model","version":"1"}}}]}"#
            case ("GET", "/api/cloud/v1/tasks/t/events"):
                replayed = true
                data = #"{"latestSeq":"2","items":[{"type":"run.updated","seq":"2"}]}"#
            case ("POST", "/api/cloud/v1/tasks"):
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any])
                let id = try XCTUnwrap(body["requestId"] as? String)
                data = #"{"requestId":"\#(id)","taskId":"other","runId":"oldrun","resourceState":"deleted"}"#
            default: XCTFail("Unexpected request"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 6)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.loadTasks()
        until { cloud.listCursor != nil }
        cloud.loadTasks(more: true)
        until { cloud.listCursor == nil && !cloud.listLoading }
        XCTAssertEqual(lists, 2)
        cloud.open(try XCTUnwrap(cloud.tasks.first))
        until { cloud.snapshot != nil }
        cloud.more("messages", \.messages)
        until { cloud.previousRuns["previous"] != nil }
        XCTAssertEqual(cloud.previousRuns["previous"]?.selection?.model?.displayName, "Old model")
        cloud.refreshRunningTask()
        until { cloud.snapshot?.snapshotId == "s2" && !cloud.detailLoading }
        XCTAssertTrue(replayed)
        XCTAssertEqual(cloud.snapshot?.messages.items.compactMap(\.messageId), ["older", "recent"])
        XCTAssertEqual(cloud.snapshot?.task.agentProfile?.name, "Report")
        let turn = CloudTurnRequest(requestId: UUID().uuidString.lowercased(), catalogVersion: nil, expert: nil, model: nil,
            expectedVersion: nil, input: .init(text: "old draft", assets: [], preferredSkills: nil))
        try allowCloudSharing(cloud)
        XCTAssertTrue(cloud.submit(.init(taskID: nil, request: turn)))
        until { !cloud.hasPendingTurn }
        XCTAssertNil(cloud.acceptedText)
        XCTAssertEqual(cloud.openedTask?.id, "t")
        XCTAssertEqual(cloud.writeError, L10n.text("cloud.detail.missing"))
    }

    func testSessionDeviceCatalogNeverPublishesPartialPagesOrDuplicateIdentities() {
        let service = RemoteSessionService(api: makeClient(), auth: RemoteAuthStub())
        for mode in ["complete", "duplicate", "cycle"] {
            var seen: [String] = []
            RemoteURLProtocolStub.install { request in
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertEqual(request.url?.path, "/api/remote/v1/devices")
                let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems
                let cursor = query?.first { $0.name == "cursor" }?.value
                seen.append(cursor ?? "first")
                let id = cursor == nil || mode == "duplicate" ? "first" : "selected"
                let next = cursor == nil || mode == "cycle" ? "opaque_2" : nil
                return .init(statusCode: 200, data: RemoteTestFixture.listJSON(
                    items: [RemoteTestFixture.deviceJSON(id: id)], nextCursor: next))
            }
            let done = expectation(description: mode)
            service.fetchDevices(user: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice) { result in
                if mode == "complete" {
                    XCTAssertEqual(try? result.get().items.map(\.deviceId), ["first", "selected"])
                } else {
                    XCTAssertNil(try? result.get())
                }
                done.fulfill()
            }
            wait(for: [done], timeout: 4)
            XCTAssertEqual(seen, ["first", "opaque_2"])
        }
    }

    private func makeClient() -> RemoteAPIClient {
        RemoteAPIClient(baseURL: URL(string: "https://remote.test")!, session: RemoteURLProtocolStub.session())
    }

    private static func assetEnvelope(hash: String, status: String, completedParts: [Int], assetId: String = "asset") -> Data {
        let parts = completedParts.map(String.init).joined(separator: ",")
        return Data("""
        {"code":0,"message":"success","data":{"assetId":"\(assetId)","version":"1","fileName":"notes.txt","mimeType":"text/plain","sizeBytes":"5","sha256":"\(hash)","status":"\(status)","statusVersion":"1","expiresAt":"2026-09-16T00:00:00Z","serverTime":"2026-09-15T08:00:00Z","partBytes":"3","partCount":2,"completedParts":[\(parts)]}}
        """.utf8)
    }

    private static func deletionOperationJSON(
        state: String, stateVersion: String, confirmation: Bool
    ) -> String {
        let confirmationJSON = confirmation ? """
        {"token":"opaque-token","observedGuard":{"version":"13","runId":"run-2"},"requiredAction":"stop_and_delete","expiresAt":"2026-09-21T03:10:00.000Z"}
        """ : "null"
        return """
        {"operationId":"operation/1","sessionId":"session-1","deviceId":"desktop-1","deletionVersion":"1","stateVersion":"\(stateVersion)","state":"\(state)","reason":null,"action":"stop_and_delete","canWithdraw":true,"canConfirm":\(confirmation),"confirmation":\(confirmationJSON),"createdAt":"2026-09-21T03:00:00.000Z","updatedAt":"2026-09-21T03:00:01.000Z","completedAt":null,"retryAfterMs":5000}
        """
    }

    private static func replyContentVersionEnvelope(
        version: String, sizeBytes: Int, hash: String, chunkCount: Int
    ) -> Data {
        Data("""
        {"code":0,"message":"success","data":{"contentId":"content_1",
        "version":"\(version)","messageId":"message_1","blockId":"block_1",
        "sizeBytes":"\(sizeBytes)","sha256":"\(hash)","format":"markdown",
        "chunkCount":\(chunkCount)}}
        """.utf8)
    }

    private static func replyContentChunkEnvelope(
        version: String, fullHash: String, index: Int, text: String, nextCursor: String?
    ) -> Data {
        let escaped = text.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let itemHash = RemoteCommandCodec.hash(Data(text.utf8))
        let cursor = nextCursor.map { "\"\($0)\"" } ?? "null"
        return Data("""
        {"code":0,"message":"success","data":{"contentId":"content_1",
        "version":"\(version)","sha256":"\(fullHash)","items":[{"index":\(index),
        "text":"\(escaped)","sha256":"\(itemHash)","sizeBytes":"\(text.utf8.count)"}],
        "nextCursor":\(cursor)}}
        """.utf8)
    }

    private static func partEnvelope(number: Int, bytes: Int, hash: String = "part") -> Data {
        Data("""
        {"code":0,"message":"success","data":{"assetId":"asset","partNo":\(number),"status":"ready","sha256":"\(hash)","sizeBytes":"\(bytes)"}}
        """.utf8)
    }

    private static func artifactFixture(
        content: Data
    ) -> (artifact: RemoteArtifact, version: RemoteArtifactVersion) {
        let hash = RemoteCommandCodec.hash(content)
        let version = RemoteArtifactVersion(
            artifactVersion: "3", assetId: "asset", assetVersion: "1",
            fileName: "report.txt", mimeType: "text/plain",
            sizeBytes: String(content.count), sha256: hash,
            publishedAt: "2026-09-17T00:00:00Z"
        )
        return (RemoteArtifact(
            artifactId: "artifact", sessionId: "session", name: "report.txt",
            revision: "12", latestVersion: "3", lastCaptureSequence: "4",
            availability: "ready", syncState: "idle", reason: nil,
            latest: version, pendingArtifactVersion: nil, selectedVersion: nil,
            updatedAt: "2026-09-17T00:00:00Z"
        ), version)
    }

    private static func artifactContentStub(
        _ data: Data, status: Int = 200, start: Int = 0, total: Int, hash: String
    ) -> RemoteURLProtocolStub.Stub {
        var headers = [
            "Content-Type": "text/plain",
            "Content-Length": String(data.count),
            "Content-Disposition": "attachment; filename=report.txt",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "ETag": "\"\(hash)\""
        ]
        if status == 206 {
            headers["Content-Range"] = "bytes \(start)-\(start + data.count - 1)/\(total)"
        }
        return .init(statusCode: status, data: data, headers: headers)
    }

    private static func inputAttachmentFixture(
        content: Data
    ) -> (block: RemoteContentBlock, asset: RemoteInputAssetMetadata) {
        let hash = RemoteCommandCodec.hash(content)
        let block = try! JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
        {"type":"attachment","assetId":"input-asset","version":"1","name":"notes.txt",
         "mimeType":"text/plain","sizeBytes":"\(content.count)","availability":"ready"}
        """.utf8))
        let asset = RemoteInputAssetMetadata(
            assetId: "input-asset", version: "1", fileName: "notes.txt",
            mimeType: "text/plain", sizeBytes: String(content.count), sha256: hash,
            status: "ready", statusVersion: "2",
            expiresAt: "2026-09-20T00:00:00Z", serverTime: "2026-09-17T00:00:00Z"
        )
        return (block, asset)
    }

    private static func inputAttachmentEnvelope(_ asset: RemoteInputAssetMetadata) -> Data {
        Data("""
        {"code":0,"message":"success","data":{"assetId":"\(asset.assetId)",
        "version":"\(asset.version)","fileName":"\(asset.fileName)",
        "mimeType":"\(asset.mimeType)","sizeBytes":"\(asset.sizeBytes)",
        "sha256":"\(asset.sha256)","status":"\(asset.status)",
        "statusVersion":"\(asset.statusVersion)","expiresAt":"\(asset.expiresAt)",
        "serverTime":"\(asset.serverTime)"}}
        """.utf8)
    }

    private static func inputAttachmentContentStub(
        _ data: Data, status: Int = 200, start: Int = 0, total: Int, hash: String
    ) -> RemoteURLProtocolStub.Stub {
        var headers = [
            "Content-Type": "text/plain",
            "Content-Length": String(data.count),
            "Content-Disposition": "attachment; filename=notes.txt",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "ETag": "\"\(hash)\""
        ]
        if status == 206 {
            headers["Content-Range"] = "bytes \(start)-\(start + data.count - 1)/\(total)"
        }
        return .init(statusCode: status, data: data, headers: headers)
    }
}

final class RemoteAgentSettingsReadTests: XCTestCase {
    func testSettingsAvailabilityKeepsServerDeviceAndLocalPermissionDistinct() {
        let server = RemoteAgentSettingsFailure(status: 503, code: 47200, reason: nil)
        let desktop = RemoteAgentSettingsFailure(status: 400, code: 47017, reason: "CAPABILITY_UNSUPPORTED")
        let local = RemoteAgentSettingsFailure(status: 403, code: 47201, reason: nil)
        let revoked = RemoteAgentSettingsFailure(status: 403, code: 47202, reason: nil)
        let unpublished = RemoteAgentSettingsFailure(reason: "SERVER_SETTINGS_UNAVAILABLE")
        XCTAssertEqual(server.reason, "SETTINGS_UNAVAILABLE")
        XCTAssertEqual(server.title, RemoteAgentSettingsFailure(status: 503, code: 47200, reason: "SETTINGS_UNAVAILABLE").title)
        XCTAssertNotEqual(server.title, unpublished.title)
        XCTAssertNotEqual(server.errorDescription, unpublished.errorDescription)
        XCTAssertEqual(desktop.reason, "DESKTOP_SETTINGS_UNSUPPORTED")
        XCTAssertEqual(local.reason, "LOCAL_AUTHORIZATION_REQUIRED")
        XCTAssertEqual(revoked.reason, "SETTINGS_ACCESS_REVOKED")
        XCTAssertEqual(Set([server.title, desktop.title, local.title, revoked.title]).count, 4)
        XCTAssertEqual(RemoteAgentSettingsFailure(status: 504, code: 47200, reason: nil).reason, "TIMEOUT")
        XCTAssertEqual(RemoteAgentSettingsFailure(status: 409, code: 47001, reason: nil).reason, "DEVICE_OFFLINE")
    }

    func testSettingsRefreshRecoversAfterTemporaryUnavailabilityAndUnsupportedDesktopWithoutWrites() throws {
        let unsupported = try capabilities(supported: false)
        let offline = try capabilities(online: false)
        let ready = try capabilities()
        var attempts = 0
        let read = expectation(description: "one fresh read after recovery")
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            attempts += 1
            switch attempts {
            case 1: reply(.failure(RemoteAgentSettingsFailure(status: 503, code: 47200, reason: "SETTINGS_UNAVAILABLE")))
            case 2: reply(.success(unsupported))
            case 3: reply(.success(offline))
            case 4: reply(.success(ready))
            default: XCTFail("Unexpected capability retry")
            }
        }, read: { _, _ in
            XCTAssertEqual(attempts, 4)
            read.fulfill()
        }, operation: { _, _ in XCTFail("No accepted operation to poll") },
           update: { _, _ in XCTFail("Refresh must never submit an update") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }
        for (index, reason) in ["SETTINGS_UNAVAILABLE", "DESKTOP_SETTINGS_UNSUPPORTED", "DEVICE_OFFLINE"].enumerated() {
            store.load(.identity, bypassCache: true)
            let finished = expectation(description: "capability failure classified")
            DispatchQueue.main.async {
                let expected = RemoteAgentSettingsFailure(reason: reason)
                XCTAssertEqual(store.statusTitle, expected.title)
                XCTAssertEqual(store.message, expected.errorDescription)
                XCTAssertFalse(store.isLoading)
                XCTAssertFalse(store.isWaitingForAccess)
                XCTAssertEqual(attempts, index + 1)
                finished.fulfill()
            }
            wait(for: [finished], timeout: 2)
        }
        store.load(.identity, bypassCache: true)
        wait(for: [read], timeout: 2)
        XCTAssertNil(store.message)
    }

    private func capabilities(readable: Bool = true, supported: Bool = true, online: Bool = true) throws -> RemoteAgentSettingsCapabilities {
        let data = Data("""
        {"deviceId":"desktop","agentId":"main","schemaVersion":1,"supported":\(supported),"online":\(online),"sharedOnDevice":true,
        "binding":{"id":"binding","version":"9223372036854775806","accountEpoch":"8"},
        "sections":{"identity":{"readable":\(readable),"readReason":"LOCAL_AUTHORIZATION_REQUIRED"}},
        "serverTime":"2026-11-06T09:00:00.000Z"}
        """.utf8)
        return try JSONDecoder().decode(RemoteAgentSettingsCapabilities.self, from: data)
    }

    func testReadRequestCannotEncodeWriteFieldsAndUsesServerClock() throws {
        let completed = expectation(description: "read")
        let caps = try capabilities()
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            let object = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as! [String: Any]
            XCTAssertEqual(object["type"] as? String, "read")
            XCTAssertEqual(object["bindingVersion"] as? String, "9223372036854775806")
            XCTAssertEqual(object["issuedAt"] as? String, "2026-11-06T09:00:00Z")
            XCTAssertEqual(object["expiresAt"] as? String, "2026-11-06T09:01:00Z")
            XCTAssertNil(object["value"]); XCTAssertNil(object["expectedRevision"])
            completed.fulfill()
        }, operation: { _, _ in XCTFail("No polling before acceptance") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.load(.identity)
        wait(for: [completed], timeout: 2)
        store.clear()
    }

    func testDeniedReadNeverSubmitsOperation() throws {
        let caps = try capabilities(readable: false)
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { _, _ in XCTFail("Denied read") }, operation: { _, _ in XCTFail("Denied poll") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader, accessRetryDelays: [])
        store.load(.identity)
        let completed = expectation(description: "permission")
        DispatchQueue.main.async {
            XCTAssertFalse(store.isLoading); XCTAssertNotNil(store.message); XCTAssertNil(store.content)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
        store.clear()
    }

    func testAutomaticBindingRetriesThenReadsWithoutManualAuthorization() throws {
        let waiting = try capabilities(readable: false), ready = try capabilities()
        var calls = 0
        let read = expectation(description: "automatic access")
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            calls += 1; reply(.success(calls < 3 ? waiting : ready))
        }, read: { _, _ in read.fulfill() }, operation: { _, _ in XCTFail("No polling before read") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader, accessRetryDelays: [0.01, 0.01])
        store.load(.identity)
        wait(for: [read], timeout: 2)
        XCTAssertEqual(calls, 3)
        XCTAssertFalse(store.isWaitingForAccess)
        store.clear()
    }

    func testAutomaticBindingRetriesAreBoundedAndCanBeRestarted() throws {
        let caps = try capabilities(readable: false)
        var calls = 0
        let reader = RemoteAgentSettingsReader(capabilities: { calls += 1; $0(.success(caps)) },
            read: { _, _ in XCTFail("No access") }, operation: { _, _ in XCTFail("No access") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader, accessRetryDelays: [0.01])
        store.load(.identity)
        let done = expectation(description: "bounded retry")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            XCTAssertEqual(calls, 2)
            XCTAssertFalse(store.isLoading)
            XCTAssertNotNil(store.message)
            XCTAssertFalse(store.statusTitle.contains("需要电脑授权"))
            store.load(.identity)
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
        store.clear()
    }

    func testLeavingPageCancelsPendingAutomaticBindingRetry() throws {
        let caps = try capabilities(readable: false)
        var calls = 0
        let reader = RemoteAgentSettingsReader(capabilities: { calls += 1; $0(.success(caps)) },
            read: { _, _ in XCTFail("No access") }, operation: { _, _ in XCTFail("No access") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader, accessRetryDelays: [0.05])
        store.load(.identity)
        DispatchQueue.main.async { store.clear() }
        let done = expectation(description: "no retry")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { XCTAssertEqual(calls, 1); done.fulfill() }
        wait(for: [done], timeout: 2)
    }

    func testLeavingPageRejectsLateCapabilityAndNeverStartsRead() throws {
        let caps = try capabilities()
        var reply: ((Result<RemoteAgentSettingsCapabilities, Error>) -> Void)?
        let reader = RemoteAgentSettingsReader(capabilities: { reply = $0 }, read: { _, _ in XCTFail("Stale read") }, operation: { _, _ in XCTFail("Stale poll") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.load(.identity); store.clear(); reply?(.success(caps))
        let completed = expectation(description: "late callback")
        DispatchQueue.main.async {
            XCTAssertNil(store.content); XCTAssertNil(store.message); XCTAssertFalse(store.isLoading)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testLateCapabilityTimeoutCannotCancelNewSettingsRead() throws {
        let caps = try capabilities()
        var replies: [(Result<RemoteAgentSettingsCapabilities, Error>) -> Void] = []
        let read = expectation(description: "read after fresh capability check")
        let reader = RemoteAgentSettingsReader(capabilities: { replies.append($0) }, read: { _, _ in
            read.fulfill()
        }, operation: { _, _ in XCTFail("No read was accepted for polling") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }

        store.load(.identity)
        store.load(.identity, bypassCache: true)
        guard replies.count == 2 else { return XCTFail("Expected two capability checks") }
        replies[0](.failure(RemoteAgentSettingsFailure(reason: "TIMEOUT")))
        replies[1](.success(caps))
        wait(for: [read], timeout: 2)
        XCTAssertNil(store.message)
    }

    func testAcceptedReadPollsSameOperationAndEmptyIsNotFailure() throws {
        let caps = try capabilities()
        var operationID = ""
        var submitted = 0
        let polled = expectation(description: "same operation polled")
        func decode(_ status: String, content: String = "null") -> RemoteAgentSettingsOperation {
            let json = "{\"operationId\":\"\(operationID)\",\"type\":\"read\",\"section\":\"identity\",\"status\":\"\(status)\",\"result\":\(content)}"
            return try! JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))
        }
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            submitted += 1; operationID = request.operationId
            reply(.success(decode("accepted")))
        }, operation: { id, reply in
            XCTAssertEqual(id, operationID)
            reply(.success(decode("succeeded", content: #"{"revision":"r1","value":{"text":""},"documentState":"empty","readAt":"2026-11-06T09:00:00Z"}"#)))
            DispatchQueue.main.async { polled.fulfill() }
        })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.load(.identity)
        wait(for: [polled], timeout: 4)
        XCTAssertEqual(submitted, 1)
        XCTAssertEqual(store.content?.documentState, "empty")
        XCTAssertNil(store.message)
        XCTAssertFalse(store.isLoading)
        store.clear()
        XCTAssertNil(store.content)
    }

    func testWrongOperationReceiptCannotDisplayPrivateContent() throws {
        let caps = try capabilities()
        let data = Data(#"{"operationId":"wrong","type":"read","section":"identity","status":"succeeded","result":{"revision":"r","value":{"text":"private"},"documentState":"present","readAt":"2026-11-06T09:00:00Z"}}"#.utf8)
        let operation = try JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: data)
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { _, reply in reply(.success(operation)) }, operation: { _, _ in })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.load(.identity)
        let completed = expectation(description: "wrong receipt")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            XCTAssertNil(store.content); XCTAssertNotNil(store.message); XCTAssertFalse(store.isLoading)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
        store.clear()
    }

    private func partialSettingsAccess(model: Bool = false) throws -> RemoteAgentSettingsCapabilities {
        let json = """
        {"deviceId":"desktop","agentId":"main","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":true,
         "binding":{"id":"binding","version":"1","accountEpoch":"1"},
         "sections":{"model":{"readable":\(model),"directEditable":\(model),"readReason":"SETTINGS_ACCESS_REVOKED"},
                     "collaboration":{"readable":true}},
         "serverTime":"2026-11-06T09:00:00Z"}
        """
        return try JSONDecoder().decode(RemoteAgentSettingsCapabilities.self, from: Data(json.utf8))
    }

    func testPrefetchUsesGrantedSectionWithoutRetryingDeniedQueueHead() throws {
        let caps = try partialSettingsAccess()
        var checks = 0
        var sections: [RemoteAgentSettingsSection] = []
        let idle = expectation(description: "queue inspected")
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            checks += 1
            reply(.success(caps))
        }, read: { request, _ in
            sections.append(request.section)
        }, operation: { _, _ in XCTFail("No polling") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader,
                                             accessRetryDelays: [0.01, 0.01])
        defer { store.clear() }
        store.prefetch()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { idle.fulfill() }
        wait(for: [idle], timeout: 2)
        XCTAssertEqual(checks, 1)
        XCTAssertEqual(sections, [.collaboration])
    }

    func testSettingsPrefetchStopsAfterRateLimitOrServerFailure() throws {
        let caps = try partialSettingsAccess(model: true)
        for (status, code, reason) in [(429, 47011, "SETTINGS_RATE_LIMITED"), (500, 500, "SETTINGS_UNAVAILABLE")] {
            let failure = RemoteAgentSettingsFailure(status: status, code: code, reason: nil)
            XCTAssertEqual(failure.reason, reason)
            var reads = 0
            let idle = expectation(description: "prefetch stopped")
            let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { _, reply in
                reads += 1
                reply(.failure(failure))
                if reads == 1 { DispatchQueue.main.async { idle.fulfill() } }
            }, operation: { _, _ in XCTFail("No polling") })
            let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
            defer { store.clear() }
            store.prefetch()
            wait(for: [idle], timeout: 2)
            XCTAssertEqual(reads, 1)
            XCTAssertFalse(store.isPrefetching)
        }
    }

    func testUnavailableAgentOnSettingsDiscoveryRequiresManualRefreshAndNeverWrites() throws {
        let caps = try capabilities()
        let unavailable = expectation(description: "unregistered agent")
        let recovered = expectation(description: "registered agent")
        var checks = 0
        var reads = 0
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            checks += 1
            if checks == 1 {
                reply(.failure(RemoteAgentSettingsFailure(status: 409, code: 47028, reason: nil)))
                DispatchQueue.main.async { unavailable.fulfill() }
            } else { reply(.success(caps)) }
        }, read: { request, reply in
            reads += 1
            reply(.success(self.identityResult(request, revision: "current")))
            DispatchQueue.main.async { recovered.fulfill() }
        }, operation: { _, _ in XCTFail("No operation") }, update: { _, _ in XCTFail("No write") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }
        store.prefetch()
        wait(for: [unavailable], timeout: 2)
        XCTAssertEqual(checks, 1)
        XCTAssertEqual(reads, 0)
        XCTAssertEqual(store.statusTitle, L10n.source("Agent 信息暂不可用"))
        XCTAssertEqual(store.message, RemoteInputPreparationFailure.message(for: "AGENT_UNAVAILABLE"))
        XCTAssertEqual(store.unavailableAgentMessage, store.message)
        XCTAssertFalse(store.isWaitingForAccess)
        XCTAssertFalse(store.isLoading)
        store.load(.identity, bypassCache: true)
        wait(for: [recovered], timeout: 2)
        XCTAssertEqual(checks, 2)
        XCTAssertEqual(reads, 1)
        XCTAssertEqual(store.content?.revision, "current")
        XCTAssertNil(store.message)
        XCTAssertNil(store.unavailableAgentMessage)
    }

    func testUnavailableAgentDuringSettingsPrefetchClearsPriorPreviewAndStopsQueue() throws {
        let json = """
        {"deviceId":"desktop","agentId":"main","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":true,
         "binding":{"id":"binding","version":"1","accountEpoch":"1"},
         "sections":{"identity":{"readable":true},"memory":{"readable":true},"userProfile":{"readable":true}},
         "serverTime":"2026-11-06T09:00:00Z"}
        """
        let caps = try JSONDecoder().decode(RemoteAgentSettingsCapabilities.self, from: Data(json.utf8))
        var sections = [RemoteAgentSettingsSection]()
        let cached = expectation(description: "cached identity")
        let failed = expectation(description: "agent removed during prefetch")
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            sections.append(request.section)
            if request.section == .identity {
                reply(.success(self.identityResult(request, revision: "prior")))
                DispatchQueue.main.async { cached.fulfill() }
            } else if request.section == .memory {
                reply(.failure(RemoteAgentSettingsFailure(status: 409, code: 47028, reason: "AGENT_UNAVAILABLE")))
                DispatchQueue.main.async { failed.fulfill() }
            }
        }, operation: { _, _ in XCTFail("No polling") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }
        store.load(.identity)
        wait(for: [cached], timeout: 2)
        XCTAssertNotNil(store.cachedContents[.identity])
        store.prefetch(order: [.memory, .userProfile])
        wait(for: [failed], timeout: 2)
        XCTAssertEqual(sections, [.identity, .memory])
        XCTAssertTrue(store.cachedContents.isEmpty)
        XCTAssertNil(store.content)
        XCTAssertNil(store.permission)
        XCTAssertFalse(store.isPrefetching)
        XCTAssertEqual(store.message, RemoteInputPreparationFailure.message(for: "AGENT_UNAVAILABLE"))
        XCTAssertEqual(store.unavailableAgentMessage, store.message)
    }

    func testSettingsRepeatedRefreshHonorsRateLimitAcrossSectionsAndRecovers() throws {
        let caps = try capabilities()
        let limited = expectation(description: "rate limit received")
        let recovered = expectation(description: "one fresh read")
        var attempts = 0
        var reads = 0
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            attempts += 1
            if attempts == 1 {
                reply(.failure(RemoteAgentSettingsFailure(status: 429, code: 47011, reason: nil, retryAfterMs: 300)))
                DispatchQueue.main.async { limited.fulfill() }
            } else {
                reply(.success(caps))
            }
        }, read: { request, reply in
            reads += 1
            reply(.success(self.identityResult(request, revision: "fresh")))
            DispatchQueue.main.async { recovered.fulfill() }
        }, operation: { _, _ in XCTFail("No polling") }, update: { _, _ in XCTFail("No save") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }
        store.load(.identity)
        wait(for: [limited], timeout: 2)
        for section in [RemoteAgentSettingsSection.identity, .memory, .identity] {
            store.load(section, bypassCache: true)
        }
        XCTAssertEqual(attempts, 1)
        let resumed = expectation(description: "manual retry after cooldown")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
            XCTAssertEqual(attempts, 1)
            XCTAssertEqual(reads, 0)
            XCTAssertEqual(store.message, RemoteAgentSettingsFailure.message("SETTINGS_RATE_LIMITED"))
            store.load(.identity, bypassCache: true)
            resumed.fulfill()
        }
        wait(for: [resumed, recovered], timeout: 2)
        XCTAssertEqual(attempts, 2)
        XCTAssertEqual(reads, 1)
        XCTAssertEqual(store.content?.revision, "fresh")
    }

    func testSettingsUnconfirmedUpdateRespectsPollCooldownWithoutResubmission() throws {
        let caps = try partialSettingsAccess(model: true)
        for delay in [900, 70_000, 120_000] {
            let waitAtSubmission = delay == 120_000
            let submitted = expectation(description: "one update")
            var updates = [String]()
            var polls = [String]()
            var firstPoll: TimeInterval = 0
            let loaded = expectation(description: "model loaded")
            let done = expectation(description: "reconciled or awaiting manual check")
            let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
                let json = """
                {"operationId":"\(request.operationId)","type":"read","section":"model","status":"succeeded",
                 "result":{"revision":"r","value":{"selectionState":"available"}}}
                """
                reply(.success(try! JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))))
                let wait = updates.isEmpty ? loaded : done
                DispatchQueue.main.async { wait.fulfill() }
            }, operation: { id, reply in
                polls.append(id)
                if polls.count == 1 {
                    firstPoll = ProcessInfo.processInfo.systemUptime
                    reply(.failure(RemoteAgentSettingsFailure(status: 429, code: 47011, reason: nil, retryAfterMs: delay)))
                    if delay > 65_000 { DispatchQueue.main.async { done.fulfill() } }
                } else {
                    XCTAssertGreaterThanOrEqual(ProcessInfo.processInfo.systemUptime - firstPoll, 0.89)
                    let json = """
                    {"operationId":"\(id)","type":"update","section":"model","status":"applied",
                     "result":{"revision":"next","effect":"future_safe_boundary"}}
                    """
                    reply(.success(try! JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))))
                }
            }, update: { request, reply in
                updates.append(request.operationId)
                reply(.failure(RemoteAgentSettingsFailure(status: 500, code: 500, reason: nil,
                                                          retryAfterMs: waitAtSubmission ? delay : nil)))
                DispatchQueue.main.async { submitted.fulfill() }
            })
            let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
            defer { store.clear() }
            store.load(.model)
            wait(for: [loaded], timeout: 2)
            store.save(.model(ref: "model", version: "1", thinkingLevel: nil))
            wait(for: [submitted], timeout: 2)
            store.load(.model, bypassCache: true)
            store.load(.model, bypassCache: true)
            XCTAssertTrue(polls.isEmpty, "A refresh must not start a second poll")
            if waitAtSubmission { DispatchQueue.main.async { done.fulfill() } }
            wait(for: [done], timeout: 4)
            XCTAssertEqual(updates.count, 1)
            XCTAssertTrue(polls.allSatisfy { $0 == updates.first })
            XCTAssertFalse(store.isSaving)
            if delay > 65_000 {
                XCTAssertTrue(store.saveNeedsCheck)
                store.load(.model, bypassCache: true)
                XCTAssertEqual(polls.count, waitAtSubmission ? 0 : 1)
                XCTAssertFalse(store.canSave(.model))
            } else {
                XCTAssertEqual(polls.count, 2)
                XCTAssertFalse(store.saveNeedsCheck)
                XCTAssertEqual(store.content?.revision, "r")
            }
        }
    }

    func testPrefetchServesCacheHitAndClearsOnExit() throws {
        let capsData = Data("""
        {"deviceId":"desktop","agentId":"main","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":true,
        "binding":{"id":"binding","version":"1","accountEpoch":"1"},
        "sections":{
          "model":{"readable":true,"directEditable":true,"conversationEditable":false},
          "identity":{"readable":true,"directEditable":false,"conversationEditable":true}
        },
        "serverTime":"2026-11-06T09:00:00.000Z"}
        """.utf8)
        let caps = try JSONDecoder().decode(RemoteAgentSettingsCapabilities.self, from: capsData)
        var capabilityCalls = 0
        var readSections: [RemoteAgentSettingsSection] = []
        let prefetched = expectation(description: "prefetched both sections")
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            capabilityCalls += 1
            reply(.success(caps))
        }, read: { request, reply in
            readSections.append(request.section)
            let valueJSON = request.section == .model
                ? #"{"selectionState":"unconfigured","inherited":true}"#
                : #"{"text":"Prefetched persona"}"#
            let json = """
            {"operationId":"\(request.operationId)","type":"read","section":"\(request.section.rawValue)","status":"succeeded",
             "result":{"revision":"r1","value":\(valueJSON),"documentState":"present","readAt":"2026-11-06T09:00:00Z"}}
            """
            let op = try! JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))
            reply(.success(op))
            if readSections.count == 2 {
                DispatchQueue.main.async { prefetched.fulfill() }
            }
        }, operation: { _, _ in XCTFail("Immediate succeeded should not poll") })

        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.prefetch(order: [.model, .identity])
        wait(for: [prefetched], timeout: 2)

        XCTAssertEqual(capabilityCalls, 1)
        XCTAssertEqual(readSections, [.model, .identity])
        XCTAssertEqual(store.cachedContents[.identity]?.value?.text, "Prefetched persona")

        store.load(.identity)
        XCTAssertFalse(store.isLoading)
        XCTAssertEqual(store.content?.value?.text, "Prefetched persona")
        XCTAssertEqual(readSections.count, 2, "Cache hit must not trigger another read")

        store.closeActiveSection()
        XCTAssertNil(store.content)
        XCTAssertNotNil(store.cachedContents[.identity], "Returning to overview keeps valid in-memory cache")

        store.clear()
        XCTAssertTrue(store.cachedContents.isEmpty, "Leaving settings wipes all prefetched snapshots")
    }

    private func identityResult(_ request: RemoteAgentSettingsRead, revision: String) -> RemoteAgentSettingsOperation {
        let json = """
        {"operationId":"\(request.operationId)","type":"read","section":"identity","status":"succeeded",
         "result":{"revision":"\(revision)","value":{"text":"sample"},"documentState":"present","readAt":"2026-11-06T09:00:00Z"}}
        """
        return try! JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))
    }

    func testExplicitSettingsRefreshDiscardsDelayedPrefetchSuccessAndFailure() throws {
        for success in [true, false] {
            let caps = try capabilities()
            let started = expectation(description: "prefetch in flight")
            let refreshed = expectation(description: "new foreground read")
            var old: (() -> Void)?
            var reads = 0
            let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
                reads += 1
                if reads == 1 {
                    old = {
                        if success { reply(.success(self.identityResult(request, revision: "old"))) }
                        else { reply(.failure(RemoteAgentSettingsFailure(reason: "TIMEOUT"))) }
                    }
                    started.fulfill()
                } else {
                    reply(.success(self.identityResult(request, revision: "fresh")))
                    DispatchQueue.main.async { refreshed.fulfill() }
                }
            }, operation: { _, _ in XCTFail("No poll expected") })
            let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
            defer { store.clear() }
            store.prefetch(order: [.identity])
            wait(for: [started], timeout: 2)
            store.load(.identity, bypassCache: true)
            if !success { old?() }
            wait(for: [refreshed], timeout: 2)
            if success {
                old?()
                let delivered = expectation(description: "old success arrived after refresh")
                DispatchQueue.main.async { delivered.fulfill() }
                wait(for: [delivered], timeout: 2)
            }
            XCTAssertEqual(reads, 2)
            XCTAssertEqual(store.content?.revision, "fresh")
            XCTAssertEqual(store.cachedContents[.identity]?.revision, "fresh")
            XCTAssertNil(store.message)
        }
    }

    func testForcedRefreshRetainsBoundedReadRetriesWhileRetiredPrefetchIsStillBusy() throws {
        let caps = try capabilities()
        let started = expectation(description: "prefetch still running on desktop")
        let refreshed = expectation(description: "foreground read after busy")
        var reads = 0
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            reads += 1
            switch reads {
            case 1: started.fulfill()
            case 2: reply(.failure(RemoteAgentSettingsFailure(reason: "AGENT_BUSY")))
            case 3: reply(.failure(RemoteAgentSettingsFailure(reason: "SETTINGS_OPERATION_PENDING")))
            default:
                reply(.success(self.identityResult(request, revision: "fresh")))
                DispatchQueue.main.async { refreshed.fulfill() }
            }
        }, operation: { _, _ in XCTFail("No poll expected") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        defer { store.clear() }
        store.prefetch(order: [.identity])
        wait(for: [started], timeout: 2)
        store.load(.identity, bypassCache: true)
        wait(for: [refreshed], timeout: 3)
        XCTAssertEqual(reads, 4)
        XCTAssertEqual(store.content?.revision, "fresh")
        XCTAssertNil(store.message)
    }

    func testDelayedAccessRecheckCannotClearManualRefresh() throws {
        let caps = try capabilities()
        var calls = 0
        var old: ((Result<RemoteAgentSettingsCapabilities, Error>) -> Void)?
        let checking = expectation(description: "access recheck in flight")
        let loaded = expectation(description: "fresh section")
        let reader = RemoteAgentSettingsReader(capabilities: { reply in
            calls += 1
            if calls == 2 { old = reply; checking.fulfill() }
            else { reply(.success(caps)) }
        }, read: { request, reply in
            reply(.success(self.identityResult(request, revision: "r\(calls)")))
            if calls == 3 { DispatchQueue.main.async { loaded.fulfill() } }
        }, operation: { _, _ in XCTFail("No polling expected") })
        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader,
                                             accessRecheckInterval: 0.1)
        defer { store.clear() }
        store.load(.identity)
        wait(for: [checking], timeout: 2)
        store.load(.identity, bypassCache: true)
        wait(for: [loaded], timeout: 2)
        old?(.failure(RemoteAgentSettingsFailure(reason: "TIMEOUT")))
        let delivered = expectation(description: "old check completed")
        DispatchQueue.main.async { delivered.fulfill() }
        wait(for: [delivered], timeout: 2)
        XCTAssertNil(store.message)
        XCTAssertEqual(store.content?.revision, "r3")
        XCTAssertEqual(store.cachedContents[.identity]?.revision, "r3")
    }

    func testAccessRecheckDistinguishesOfflineUnsupportedAndRevokedAndClearsContent() throws {
        let valid = try capabilities()
        let cases = [(try capabilities(online: false), "DEVICE_OFFLINE"),
                     (try capabilities(supported: false), "DESKTOP_SETTINGS_UNSUPPORTED"),
                     (try capabilities(readable: false), "SETTINGS_ACCESS_REVOKED")]
        for (changed, reason) in cases {
            let checked = expectation(description: "access recheck")
            var checks = 0
            let reader = RemoteAgentSettingsReader(capabilities: { reply in
                checks += 1
                reply(.success(checks == 1 ? valid : changed))
                if checks == 2 { DispatchQueue.main.async { checked.fulfill() } }
            }, read: { request, reply in
                reply(.success(self.identityResult(request, revision: "original")))
            }, operation: { _, _ in XCTFail("No poll expected") })
            let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader,
                                                 accessRecheckInterval: 0.1)
            defer { store.clear() }
            store.load(.identity)
            wait(for: [checked], timeout: 2)
            XCTAssertEqual(store.statusTitle, RemoteAgentSettingsFailure(reason: reason).title)
            XCTAssertNil(store.content)
            XCTAssertTrue(store.cachedContents.isEmpty)
            XCTAssertEqual(checks, 2)
        }
    }

    func testLoadJoinsInFlightPrefetchWithoutDuplicateRead() throws {
        let caps = try capabilities()
        var readCalls = 0
        var pendingReply: ((Result<RemoteAgentSettingsOperation, Error>) -> Void)?
        var pendingOpID = ""
        let readStarted = expectation(description: "prefetch started")
        let reader = RemoteAgentSettingsReader(capabilities: { $0(.success(caps)) }, read: { request, reply in
            readCalls += 1
            pendingOpID = request.operationId
            pendingReply = reply
            readStarted.fulfill()
        }, operation: { _, _ in XCTFail("No poll needed") })

        let store = RemoteAgentSettingsStore(deviceID: "desktop", agentID: "main", reader: reader)
        store.prefetch(order: [.identity])
        wait(for: [readStarted], timeout: 2)

        store.load(.identity)
        XCTAssertTrue(store.isLoading)
        XCTAssertEqual(readCalls, 1, "Foreground load must join the in-flight prefetch")

        let json = """
        {"operationId":"\(pendingOpID)","type":"read","section":"identity","status":"succeeded",
         "result":{"revision":"r1","value":{"text":"Joined result"},"documentState":"present","readAt":"2026-11-06T09:00:00Z"}}
        """
        let op = try JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: Data(json.utf8))
        pendingReply?(.success(op))

        let loaded = expectation(description: "joined load delivered")
        DispatchQueue.main.async {
            XCTAssertFalse(store.isLoading)
            XCTAssertEqual(store.content?.value?.text, "Joined result")
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 2)
        store.clear()
    }

    func testMarkdownParserHandlesBlocksAndNeutralizesLinksAndImages() {
        let source = """
        ---
        name: main
        ---
        # 主助手

        看这里 [官网](https://example.com) 和 ![封面图](https://evil.example/pixel.png) 以及 `SOUL.md`。

        - **要点一**
        - [x] 已完成事项

        > 保持简洁

        ```swift
        let ready = true
        ```

        | 维度 | 说明 |
        | --- | --- |
        | 风格 | 直接 |

        ---
        """
        let blocks = AgentSettingsMarkdownParser.parse(source)
        XCTAssertEqual(blocks.count, 7)
        XCTAssertEqual(blocks[0], .heading(level: 1, text: "主助手"))
        if case .unorderedList(let items) = blocks[2] {
            XCTAssertEqual(items.count, 2)
            XCTAssertNil(items[0].checked)
            XCTAssertEqual(items[1].checked, true)
        } else {
            XCTFail("Expected unordered list")
        }
        if case .codeBlock(let language, let code) = blocks[4] {
            XCTAssertEqual(language, "swift")
            XCTAssertEqual(code, "let ready = true")
        } else {
            XCTFail("Expected code block")
        }
        if case .table(let headers, let rows) = blocks[5] {
            XCTAssertEqual(headers, ["维度", "说明"])
            XCTAssertEqual(rows, [["风格", "直接"]])
        } else {
            XCTFail("Expected table")
        }
        XCTAssertEqual(blocks[6], .divider)

        let inline = AgentSettingsMarkdownParser.safeInlineAttributedString(
            "访问 [官网](https://example.com) ![头像](https://evil.example/a.png) `code`"
        )
        XCTAssertTrue(inline.runs.allSatisfy { $0.link == nil }, "Links must be neutralized")
        let rendered = String(inline.characters)
        XCTAssertTrue(rendered.contains("官网"))
        XCTAssertTrue(rendered.contains("头像"))
        XCTAssertFalse(rendered.contains("https://"))

        let excerpt = AgentSettingsMarkdownParser.plainExcerpt(from: source) ?? ""
        XCTAssertFalse(excerpt.contains("#"))
        XCTAssertFalse(excerpt.contains("**"))
        XCTAssertFalse(excerpt.contains("name: main"))
        XCTAssertTrue(excerpt.contains("主助手"))
    }
}

final class RemoteSettingsConversationTests: XCTestCase {
    private func drain(_ seconds: TimeInterval = 0.03) {
        let done = expectation(description: "callbacks")
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { done.fulfill() }
        wait(for: [done], timeout: 2)
    }
    private func page(command: String = "c1", status: String = "applied", section: String = "memory",
                      operation: String = "op1", cursor: String? = nil, empty: Bool = false,
                      session: String = "session", version: String = "4") -> RemoteSettingsConversationPage {
        let item: [String: Any] = ["operationId": operation, "source": "conversation", "type": "conversation_update",
            "commandId": command, "sessionId": session, "runId": command + "-run", "section": section,
            "status": status, "statusVersion": version, "updatedAt": "2026-11-17T12:00:00Z",
            "result": ["revision": "r2", "effect": "future_safe_boundary"]]
        return try! JSONDecoder().decode(RemoteSettingsConversationPage.self, from:
            JSONSerialization.data(withJSONObject: ["items": empty ? [] : [item], "nextCursor": cursor as Any? ?? NSNull()]))
    }
    private func start(_ store: RemoteSettingsConversation, fetch: @escaping RemoteSettingsConversation.Fetch) {
        store.begin(target: .init(deviceID: "desktop", agentID: "main", section: .memory), sessionID: "session", fetch: fetch)
        store.track(commandID: "c1", deviceID: "desktop", agentID: "main", sessionID: "session")
        store.observe(commandID: "c1", sessionID: "session", runID: "c1-run", rejected: false)
    }

    func testAppliedReceiptPublishesRevisionButWaitsForRunToFinish() {
        let store = RemoteSettingsConversation()
        start(store) { _, _, reply in reply(.success(self.page())) }
        drain()
        XCTAssertEqual(store.revision(for: .memory), "r2")
        XCTAssertEqual(store.phase, .working)
        store.observeRun(sessionID: "session", runID: "c1-run", terminal: true)
        drain()
        XCTAssertEqual(store.phase, .updated)
        XCTAssertFalse(store.hasUnfinishedConversation)
        store.clear()
    }

    func testEmptyTerminalRunDoesNotClaimSavedAndTracksClarificationCommand() {
        let store = RemoteSettingsConversation()
        var requested = Set<String>()
        start(store) { id, _, reply in
            requested.insert(id)
            reply(.success(self.page(command: id, empty: id == "c1")))
        }
        store.observeRun(sessionID: "session", runID: "c1-run", terminal: true)
        drain()
        XCTAssertEqual(store.phase, .noChange)
        XCTAssertNil(store.revision(for: .memory))
        store.track(commandID: "c2", deviceID: "desktop", agentID: "main", sessionID: "session")
        store.observe(commandID: "c2", sessionID: "session", runID: "c2-run", rejected: false)
        store.observeRun(sessionID: "session", runID: "c2-run", terminal: true)
        drain()
        XCTAssertEqual(requested, Set(["c1", "c2"]))
        XCTAssertEqual(store.phase, .updated)
        store.clear()
    }

    func testPaginationIncludesEmptyPageWithCursorAndPartialSectionResults() {
        let store = RemoteSettingsConversation()
        start(store) { _, cursor, reply in
            switch cursor {
            case nil: reply(.success(self.page(cursor: "next", empty: true)))
            case "next": reply(.success(self.page(cursor: "last")))
            default: reply(.success(self.page(status: "rejected", section: "identity", operation: "op2")))
            }
        }
        store.observeRun(sessionID: "session", runID: "c1-run", terminal: true)
        drain()
        XCTAssertEqual(store.receipts.count, 2)
        XCTAssertEqual(store.revision(for: .memory), "r2")
        XCTAssertNil(store.revision(for: .identity))
        XCTAssertEqual(store.phase, .updated)
        store.clear()
    }

    func testQueryFailureNeverBecomesEmptyOrSavedAndManualRetryRecovers() {
        let store = RemoteSettingsConversation()
        var failing = true
        start(store) { _, _, reply in
            if failing { reply(.failure(URLError(.notConnectedToInternet))) }
            else { reply(.success(self.page())) }
        }
        store.observeRun(sessionID: "session", runID: "c1-run", terminal: true)
        drain()
        XCTAssertTrue(store.checkFailed)
        XCTAssertEqual(store.phase, .unconfirmed)
        XCTAssertTrue(store.hasUnfinishedConversation)
        failing = false
        store.refresh(); drain()
        XCTAssertEqual(store.phase, .updated)
        store.clear()
    }

    func testBackgroundRetainsCommandAndRejectsLateResponseUntilForegroundRetry() {
        let store = RemoteSettingsConversation()
        var replies: [(Result<RemoteSettingsConversationPage, Error>) -> Void] = []
        start(store) { _, _, reply in replies.append(reply) }
        store.setForeground(false)
        replies.forEach { $0(.success(page())) }
        drain()
        XCTAssertTrue(store.receipts.isEmpty)
        XCTAssertTrue(store.hasUnfinishedConversation)
        store.setForeground(true)
        replies.last?(.success(page()))
        drain()
        XCTAssertEqual(store.revision(for: .memory), "r2")
        store.clear()
    }

    func testClearRejectsLateReceiptAndWrongTargetCommands() {
        let store = RemoteSettingsConversation()
        var reply: ((Result<RemoteSettingsConversationPage, Error>) -> Void)?
        start(store) { _, _, completion in reply = completion }
        store.clear()
        reply?(.success(page())); drain()
        XCTAssertNil(store.target)
        XCTAssertTrue(store.receipts.isEmpty)
        store.begin(target: .init(deviceID: "desktop", agentID: "main", section: .memory), sessionID: "session") { _, _, _ in XCTFail("Wrong target queried") }
        store.track(commandID: "other", deviceID: "desktop", agentID: "other", sessionID: "session")
        store.track(commandID: "other", deviceID: "desktop", agentID: "main", sessionID: "other")
        XCTAssertFalse(store.hasUnfinishedConversation)
        store.clear()
    }

    func testCrossSessionReceiptFailsClosed() {
        let store = RemoteSettingsConversation()
        start(store) { _, _, reply in reply(.success(self.page(session: "other"))) }
        drain()
        XCTAssertTrue(store.checkFailed)
        XCTAssertNil(store.revision(for: .memory))
        store.clear()
    }

    func testPollingIsBoundedAndKeepsPendingOperation() {
        let store = RemoteSettingsConversation(pollInterval: 0.01, pollLifetime: 0.04)
        var calls = 0
        start(store) { _, _, reply in calls += 1; reply(.success(self.page(status: "reconciling"))) }
        drain(0.15)
        XCTAssertEqual(store.phase, .unconfirmed)
        XCTAssertEqual(store.receipts.first?.operationId, "op1")
        let stopped = calls
        drain(0.08)
        XCTAssertEqual(calls, stopped)
        store.clear()
    }

    func testStaleReceiptVersionCannotReplaceAppliedEvidence() {
        let store = RemoteSettingsConversation()
        var stale = false
        start(store) { _, _, reply in
            reply(.success(self.page(status: stale ? "claimed" : "applied", version: stale ? "9" : "9223372036854775806")))
        }
        drain()
        stale = true; store.refresh(); drain()
        XCTAssertEqual(store.receipts.first?.status, "applied")
        store.clear()
    }

    func testViewingSettingsWaitsForAnActualSameAgentConversationCommand() {
        let store = RemoteSettingsConversation()
        var queried: [String] = []
        store.begin(target: .init(deviceID: "desktop", agentID: "main", section: .memory), sessionID: nil) { id, _, reply in
            queried.append(id); reply(.success(self.page()))
        }
        drain()
        XCTAssertTrue(queried.isEmpty)
        store.track(commandID: "other", deviceID: "desktop", agentID: "other", sessionID: "session")
        XCTAssertTrue(queried.isEmpty)
        store.track(commandID: "c1", deviceID: "desktop", agentID: "main", sessionID: "session")
        store.observe(commandID: "c1", sessionID: "session", runID: "c1-run", rejected: false)
        drain()
        XCTAssertEqual(Set(queried), ["c1"])
        XCTAssertEqual(store.sessionID, "session")
        XCTAssertEqual(store.revision(for: .memory), "r2")
        store.clear()
    }

    func testNewConversationBindsOnlyItsActualCommandReceipt() {
        let store = RemoteSettingsConversation()
        store.begin(target: .init(deviceID: "desktop", agentID: "main", section: .memory), sessionID: nil) { _, _, reply in reply(.success(self.page())) }
        store.track(commandID: "c1", deviceID: "desktop", agentID: "main", sessionID: nil)
        XCTAssertNil(store.sessionID)
        store.observe(commandID: "unrelated", sessionID: "other", runID: "other", rejected: false)
        XCTAssertNil(store.sessionID)
        store.observe(commandID: "c1", sessionID: "session", runID: "c1-run", rejected: false)
        drain()
        XCTAssertEqual(store.sessionID, "session")
        XCTAssertEqual(store.revision(for: .memory), "r2")
        store.clear()
    }
}

extension RemoteAPIClientTests {
    func testCloudQuestionKeepsOptionIDsAndChecksCurrentRunVersionAndExpiry() throws {
        func page(_ items: [[String: Any]]) -> [String: Any] {
            ["snapshotId": "s", "snapshotSeq": "4", "items": items]
        }
        let question: [String: Any] = ["questionId": "q", "runId": "r", "version": "2", "status": "pending",
            "expiresAt": "2099-01-01T00:00:00Z", "options": [["id":"a","label":"A"], ["id":"b","label":"A"]],
            "inputPolicy": ["allowText": true, "multiple": false]]
        func decode(_ overrides: [String: Any]) throws -> CloudTaskSnapshot.Item {
            let data = try JSONSerialization.data(withJSONObject: question.merging(overrides) { _, new in new })
            return try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: data)
        }
        let payload: [String: Any] = ["task":["id":"t","version":"1","title":"","canContinue":false],
            "snapshotId":"s","snapshotSeq":"4","run":["id":"r","version":"1","status":"waiting_user"],
            "messages":page([]),"questions":page([question]),"tools":page([]),"artifacts":page([])]
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: JSONSerialization.data(withJSONObject: payload))
        let item = try decode([:])
        XCTAssertTrue(snapshot.canAnswer(item))
        XCTAssertFalse(snapshot.canAnswer(try decode(["runId":"previous"])))
        XCTAssertFalse(snapshot.canAnswer(try decode(["version":"1"])))
        var expired = snapshot
        expired.questions.items = [try decode(["expiresAt":"2000-01-01T00:00:00Z"])]
        XCTAssertFalse(expired.canAnswer(item))
        let answer = try XCTUnwrap(item.makeAnswer(text: "  Details  ", selected: ["b"]))
        XCTAssertEqual(answer.text, "Details")
        XCTAssertEqual(answer.optionIds, ["b"])
        XCTAssertNil(item.makeAnswer(text: " ", selected: []))
        XCTAssertNil(item.makeAnswer(text: "", selected: ["a","b"]))
        XCTAssertNil(item.makeAnswer(text: "", selected: ["missing"]))
        let multi = try decode(["inputPolicy":["multiple":true,"allowText":false]])
        XCTAssertEqual(multi.makeAnswer(text: "", selected: ["b","a"])?.optionIds, ["a","b"])
        XCTAssertNil(multi.makeAnswer(text: "Details", selected: ["a"]))
    }

    func testCloudActivityGroupsAdjacentToolsWithoutHidingLiveCallsOrCrossingTurns() throws {
        func page(_ items: [[String: String]]) -> [String: Any] {
            ["snapshotId": "s", "snapshotSeq": "8", "items": items]
        }
        func tool(_ seq: Int, run: String = "r", status: String = "failed") -> [String: String] {
            ["firstSeq": String(seq), "toolCallId": String(seq), "runId": run, "name": "cloud_web_fetch", "status": status]
        }
        var unknown = tool(6, status: "running")
        unknown["outcome"] = "unknown"
        let payload: [String: Any] = [
            "task": ["id": "t", "version": "1", "title": "", "canContinue": false],
            "snapshotId": "s", "snapshotSeq": "8", "run": ["id": "r", "version": "1", "status": "running"],
            "messages": page([["firstSeq": "4", "messageId": "answer", "runId": "r", "role": "assistant"]]),
            "tools": page([tool(1, run: "old"), tool(2), tool(3), tool(5), unknown, tool(7, status: "running")]),
            "questions": page([]), "artifacts": page([])
        ]
        let snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: JSONSerialization.data(withJSONObject: payload))
        let entries = snapshot.timelineEntries
        XCTAssertEqual(entries.map(\.id), ["tool/1", "tool/2", "message/answer", "tool/5", "tool/7"])
        XCTAssertEqual(entries[1].followingTools.map(\.id), ["tool/3"])
        XCTAssertEqual(entries[3].followingTools.map(\.id), ["tool/6"])
        XCTAssertFalse(try XCTUnwrap(entries[3].followingTools.first).item.isExecutingTool)
        XCTAssertTrue(try XCTUnwrap(entries.last).first.item.isExecutingTool)
    }

    func testCloudTranscriptReplaysOnlyContinuousRevisionsAndKeepsFileOwnership() throws {
        let page = #"{"snapshotId":"s","snapshotSeq":"8","items":ITEMS}"#
        func items(_ value: String) -> String { page.replacingOccurrences(of: "ITEMS", with: value) }
        let messages = items(#"[{"messageId":"a","role":"assistant","revision":"1","runId":"r","firstSeq":"3","blocks":[{"id":"b","text":"one"}]}]"#)
        let files = items(#"[{"artifactId":"linked","messageId":"a","runId":"r"},{"artifactId":"unlinked","version":"2","runId":"r","firstSeq":"5"},{"artifactId":"legacy"}]"#)
        let json = #"{"task":{"id":"t","version":"1","title":"","canContinue":false},"snapshotId":"s","snapshotSeq":"8","messages":\#(messages),"tools":\#(items("[]")),"questions":\#(items("[]")),"artifacts":\#(files)}"#
        let decoder = JSONDecoder()
        var snapshot = try decoder.decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        XCTAssertEqual(snapshot.timeline.map(\.id), ["message/a", "artifact/unlinked/2"])
        XCTAssertEqual(snapshot.timeline.first?.files.first?.artifactId, "linked")
        XCTAssertEqual(snapshot.unassignedFiles.first?.artifactId, "legacy")
        let event = #"{"taskId":"t","seq":"9","eventType":"message.delta","payload":{"messageId":"a","blockId":"b","text":"\n ","baseRevision":"1","revision":"2"}}"#
        func batch(_ events: [String], latest: String) throws -> CloudChatEvents {
            try decoder.decode(CloudChatEvents.self, from: Data(#"{"latestSeq":"\#(latest)","items":[\#(events.joined(separator: ","))]}"#.utf8))
        }
        let gap = event.replacingOccurrences(of: "\"9\"", with: "\"11\"")
        XCTAssertNil(try batch([event,gap], latest: "11").applyMessages(to: &snapshot, after: "8"))
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "one")
        XCTAssertEqual(try batch([event,event], latest: "9").applyMessages(to: &snapshot, after: "8"), "9")
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "one\n ")
        XCTAssertEqual(snapshot.snapshotSeq, "8")
        let wrongRevision = event.replacingOccurrences(of: "\"9\"", with: "\"10\"")
        XCTAssertNil(try batch([wrongRevision], latest: "10").applyMessages(to: &snapshot, after: "9"))
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "one\n ")
        let upsert = #"{"taskId":"t","seq":"10","eventType":"message.upsert","payload":{"messageId":"new","revision":"1","role":"assistant","text":"Hi"}}"#
        XCTAssertEqual(try batch([upsert], latest: "10").applyMessages(to: &snapshot, after: "9"), "10")
        XCTAssertEqual(snapshot.timeline.last?.item.displayText, "Hi")
        let control = #"{"taskId":"t","seq":"11","eventType":"run.updated","payload":{"status":"succeeded"}}"#
        XCTAssertNil(try batch([control], latest: "11").applyMessages(to: &snapshot, after: "10"))
        let denied = RemoteAPIError.server(status: 503, code: 48010, message: "INTERNAL_PROBE_FAILURE", details: nil)
        XCTAssertEqual(cloudUserMessage(denied), L10n.text("cloud.action.failed"))
    }
}

extension RemoteAPIClientTests {
    func testCloudLiveReplyUsesCloudTicketAndStopsPollingAfterSubscription() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let socket = RemoteWebSocketConnectionStub()
        let stream = CloudTaskStream { _ in socket }
        let cloud = CloudWorkspace(auth: auth, client: makeClient(), taskStream: stream)
        let task = #"{"id":"live","title":"A","version":"1","canContinue":false}"#
        let page = #"{"items":[],"snapshotId":"snap","snapshotSeq":"1"}"#
        let origin = AppConfiguration.apiBaseURL
        let ticketURL = origin.absoluteString.replacingOccurrences(of: "https://", with: "wss://")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/cloud/v1/ws?ticket=test&protocolVersion=1"
        let toolText = String(repeating: "龙", count: 1024)
        let bytes = Data(toolText.utf8)
        var reads = 0
        let delayedRead = expectation(description: "Old visit started reading events")
        RemoteURLProtocolStub.install { req in
            let data: String
            switch req.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"messageProjectionVersions":[1,2],"environmentId":"cn-test","protocolVersions":[1],"features":{"mainAgent":true},"admission":{"available":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[\#(task)]}"#
            case "/api/cloud/v1/tasks/live/snapshot":
                XCTAssertTrue(req.url?.query?.contains("messageProjectionVersion=2") == true)
                data = #"{"snapshotId":"snap","snapshotSeq":"1","task":\#(task),"run":{"id":"r","status":"running","version":"1"},"messages":\#(page),"questions":\#(page),"tools":\#(page),"artifacts":\#(page)}"#
            case "/api/cloud/v1/connection-tickets":
                XCTAssertEqual(req.httpMethod, "POST")
                XCTAssertEqual(req.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "cn-test")
                XCTAssertNil(req.value(forHTTPHeaderField: "X-Remote-Device-Credential"))
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: req)) as? [String:Any])
                XCTAssertEqual(body["protocolVersion"] as? Int, 1)
                XCTAssertNotNil(UUID(uuidString: body["clientConnectionId"] as? String ?? ""))
                data = #"{"protocolVersion":1,"wsUrl":"\#(ticketURL)","expiresAt":"2099-01-01T00:00:00Z"}"#
            case "/api/cloud/v1/tasks/live/runs/r/tools/c/output/content":
                XCTAssertEqual(req.value(forHTTPHeaderField: "Accept"), "text/plain")
                XCTAssertEqual(req.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "cn-test")
                XCTAssertTrue(req.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
                XCTAssertEqual(req.url?.query, "revision=2")
                return .init(statusCode: 200, data: bytes)
            case "/api/cloud/v1/tasks/live/events":
                XCTAssertTrue(req.url?.query?.contains("messageProjectionVersion=2") == true)
                reads += 1
                if reads == 2 {
                    delayedRead.fulfill()
                    return .init(statusCode: 503, data: Data(), delay: 0.3)
                }
                data = reads == 1 ? #"{"items":[],"latestSeq":"1"}"# : #"{"items":[{"taskId":"live","runId":"r","seq":"3","eventType":"message.delta","payload":{"messageId":"msg","blockId":"answer","baseRevision":"1","revision":"2","text":"B"}},{"taskId":"live","runId":"r","seq":"4","eventType":"message.delta","payload":{"messageId":"msg","blockId":"answer","baseRevision":"2","revision":"3","text":"C"}}],"latestSeq":"4"}"#
            default: XCTFail("Unexpected route"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _,_ in condition() }, object: nil)], timeout: 4)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.selectCloud(false)
        cloud.browsingTaskHistory = true
        cloud.loadTasks()
        until { cloud.tasks.first != nil }
        cloud.showsTaskDetail = true
        cloud.open(try XCTUnwrap(cloud.tasks.first))
        until { cloud.snapshot != nil }
        cloud.maintainTaskStream()
        until { socket.didResume && reads == 1 }
        socket.deliver(#"{"type":"hello","protocolVersion":1}"#)
        until { !socket.decodedSentObjects().isEmpty }
        let subscription = try XCTUnwrap(socket.decodedSentObjects()[0]["tasks"] as? [[String: Any]])
        XCTAssertEqual(subscription.first?["messageProjectionVersion"] as? Int, 2)
        let id = try XCTUnwrap(socket.decodedSentObjects()[0]["requestId"] as? String)
        socket.deliver(#"{"type":"subscribed","requestId":"\#(id)","tasks":[{"taskId":"live","afterSeq":"1"}]}"#)
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","runId":"r","seq":"2","eventType":"message.upsert","payload":{"messageId":"msg","role":"assistant","revision":"1","blocks":[{"type":"markdown","blockId":"answer","text":"A"}]}}"#)
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","seq":"3","eventType":"message.delta","payload":{"messageId":"msg","blockId":"answer","baseRevision":"1","revision":"2","text":"B"}}"#)
        until { cloud.snapshot?.messages.items.first?.displayText == "AB" }
        XCTAssertFalse(cloud.isCloud, "Reading cloud history must preserve the computer target")
        cloud.maintainTaskStream()
        cloud.stopTaskStream()
        XCTAssertFalse(socket.cancellationCodes.isEmpty)
        XCTAssertEqual(reads, 1)

        // A late failure from the previous visit must neither stall the next
        // read nor put an error on the reopened conversation.
        cloud.refreshRunningTask()
        wait(for: [delayedRead], timeout: 2)
        cloud.stopTaskStream()
        cloud.refreshRunningTask()
        until { reads == 3 }
        let settled = expectation(description: "Late response delivered")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { settled.fulfill() }
        wait(for: [settled], timeout: 2)
        XCTAssertNil(cloud.detailError)
        XCTAssertEqual(cloud.snapshot?.messages.items.first?.displayText, "ABC")
        let itemJSON = #"{"runId":"r","toolCallId":"c","revision":"2","blocks":[{"type":"tool_output","toolCallId":"c","contentRef":{"url":"/api/cloud/v1/tasks/live/runs/r/tools/c/output/content?revision=2","sizeBytes":"\#(bytes.count)","sha256":"\#(CloudWorkspace.digest(bytes))","format":"text","version":"2"}}]}"#
        let item = try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(itemJSON.utf8))
        let loaded = expectation(description: "Authenticated and verified tool output")
        cloud.loadToolText(task: "live", item: item, part: "output") { result in
            XCTAssertEqual(try? result.get(), toolText)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 3)
    }

    func testCloudWebSocketBuffersEventsDuringSnapshotAndResumesLiveStreamWithoutStall() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString().replacingOccurrences(of: "=", with: "") + ".fixture")]
        let socket = RemoteWebSocketConnectionStub()
        let stream = CloudTaskStream { _ in socket }
        let cloud = CloudWorkspace(auth: auth, client: makeClient(), taskStream: stream)
        let task = #"{"id":"live","title":"A","version":"1","canContinue":false}"#
        let page1 = #"{"items":[],"snapshotId":"snap1","snapshotSeq":"1"}"#
        let page2 = #"{"items":[],"snapshotId":"snap2","snapshotSeq":"2"}"#
        let origin = AppConfiguration.apiBaseURL
        let ticketURL = origin.absoluteString.replacingOccurrences(of: "https://", with: "wss://")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/cloud/v1/ws?ticket=test&protocolVersion=1"
        var snapshotReads = 0
        var eventReads = 0
        let secondSnapshotStarted = expectation(description: "Control event directly requested second snapshot")
        RemoteURLProtocolStub.install { req in
            let data: String
            switch req.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"environmentId":"cn-test","protocolVersions":[1],"features":{"mainAgent":true},"admission":{"available":true}}"#
            case "/api/cloud/v1/main-agent": data = #"{"catalogVersion":"1","executionModes":[]}"#
            case "/api/cloud/v1/tasks": data = #"{"items":[\#(task)]}"#
            case "/api/cloud/v1/tasks/live/snapshot":
                snapshotReads += 1
                if snapshotReads == 1 {
                    data = #"{"snapshotId":"snap1","snapshotSeq":"1","task":\#(task),"run":{"id":"r","status":"queued","version":"1"},"messages":\#(page1),"questions":\#(page1),"tools":\#(page1),"artifacts":\#(page1)}"#
                } else {
                    secondSnapshotStarted.fulfill()
                    data = #"{"snapshotId":"snap2","snapshotSeq":"2","task":\#(task),"run":{"id":"r","status":"running","version":"2"},"messages":\#(page2),"questions":\#(page2),"tools":\#(page2),"artifacts":\#(page2)}"#
                    return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8), delay: 0.2)
                }
            case "/api/cloud/v1/connection-tickets":
                data = #"{"protocolVersion":1,"wsUrl":"\#(ticketURL)","expiresAt":"2099-01-01T00:00:00Z"}"#
            case "/api/cloud/v1/tasks/live/events":
                eventReads += 1
                data = #"{"items":[],"latestSeq":"1"}"#
            default: XCTFail("Unexpected route"); throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ condition: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)], timeout: 4)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.catalog != nil }
        cloud.selectCloud(false)
        cloud.browsingTaskHistory = true
        cloud.loadTasks()
        until { cloud.tasks.first != nil }
        cloud.showsTaskDetail = true
        cloud.open(try XCTUnwrap(cloud.tasks.first))
        until { cloud.snapshot?.snapshotSeq == "1" }
        cloud.maintainTaskStream()
        until { socket.didResume && eventReads == 1 }
        socket.deliver(#"{"type":"hello","protocolVersion":1}"#)
        until { !socket.decodedSentObjects().isEmpty }
        let id = try XCTUnwrap(socket.decodedSentObjects()[0]["requestId"] as? String)
        socket.deliver(#"{"type":"subscribed","requestId":"\#(id)","tasks":[{"taskId":"live","afterSeq":"1"}]}"#)
        until { cloud.isTaskStreamSubscribed }

        // A non-message control event must trigger snapshot directly (no extra /events read).
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","runId":"r","seq":"2","eventType":"run.updated","payload":{"status":"running"}}"#)
        wait(for: [secondSnapshotStarted], timeout: 2)
        // Deliver message events while snapshot #2 is still in flight; they must be buffered and drained immediately on completion.
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","runId":"r","seq":"3","eventType":"message.upsert","payload":{"messageId":"msg","role":"assistant","revision":"1","text":"Hel"}}"#)
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","seq":"4","eventType":"message.delta","payload":{"messageId":"msg","baseRevision":"1","revision":"2","text":"lo"}}"#)
        until { cloud.snapshot?.run?.status == "running" && cloud.snapshot?.messages.items.first?.text == "Hello" }
        XCTAssertEqual(eventReads, 1, "Control events must not trigger a redundant /events HTTP roundtrip")
        XCTAssertEqual(cloud.appliedEventSeq, "4")

        // Live WebSocket streaming must continue immediately without waiting for the next polling tick.
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"live","seq":"5","eventType":"message.delta","payload":{"messageId":"msg","baseRevision":"2","revision":"3","text":"!"}}"#)
        until { cloud.snapshot?.messages.items.first?.text == "Hello!" }
        XCTAssertEqual(cloud.appliedEventSeq, "5")
        XCTAssertEqual(eventReads, 1)
        cloud.stopTaskStream()
    }

    func testCloudEventsApplyContiguousMessagePrefixBeforeControlEvent() throws {
        let page = #"{"snapshotId":"s","snapshotSeq":"8","items":ITEMS}"#
        func items(_ value: String) -> String { page.replacingOccurrences(of: "ITEMS", with: value) }
        let messages = items(#"[{"messageId":"a","role":"assistant","revision":"1","runId":"r","firstSeq":"3","blocks":[{"id":"b","text":"Hello"}]}]"#)
        let json = #"{"task":{"id":"t","version":"1","title":"","canContinue":false},"snapshotId":"s","snapshotSeq":"8","messages":\#(messages),"tools":\#(items("[]")),"questions":\#(items("[]")),"artifacts":\#(items("[]"))}"#
        let decoder = JSONDecoder()
        var snapshot = try decoder.decode(CloudTaskSnapshot.self, from: Data(json.utf8))
        let delta = #"{"taskId":"t","seq":"9","eventType":"message.delta","payload":{"messageId":"a","blockId":"b","text":" world","baseRevision":"1","revision":"2"}}"#
        let control = #"{"taskId":"t","seq":"10","eventType":"run.updated","payload":{"status":"succeeded"}}"#
        let batch = try decoder.decode(CloudChatEvents.self, from: Data(#"{"latestSeq":"10","items":[\#(delta),\#(control)]}"#.utf8))

        let failed = #"{"taskId":"t","runId":"r","seq":"10","eventType":"run.updated","payload":{"id":"r","version":"2","status":"failed","error":{"code":"MONTHLY_QUOTA_EXCEEDED","businessCode":40202,"message":"credit limit"}}}"#
        let event = try decoder.decode(CloudChatEvents.Event.self, from: Data(failed.utf8))
        XCTAssertFalse(event.applyFailureNotice(to: &snapshot))
        snapshot.run = try decoder.decode(CloudTaskSnapshot.Run.self, from: Data(#"{"id":"r","version":"1","status":"running"}"#.utf8))
        XCTAssertTrue(event.applyFailureNotice(to: &snapshot))
        XCTAssertEqual(snapshot.run?.error?.isPersonalCreditLimit, true)
        XCTAssertFalse(snapshot.canSendFollowup)

        // Atomic applyMessages still rejects mixed message+control batches cleanly.
        XCTAssertNil(batch.applyMessages(to: &snapshot, after: "8"))
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "Hello")

        // Prefix extraction surfaces contiguous leading message deltas immediately before snapshot fallback.
        XCTAssertEqual(batch.applyContiguousMessagePrefix(to: &snapshot, after: "8"), "9")
        XCTAssertEqual(snapshot.messages.items.first?.displayText, "Hello world")
    }
}

extension RemoteAPIClientTests {
    func testCloudNegotiatedOwnerRejectionClearsPendingRequest() throws {
        try checkCloudRejection(code: "OWNER_UNAVAILABLE", retryable: false, retainsRequest: false)
    }

    func testCloudLegacyQuotaRejectionWithRetryable503ClearsPendingRequest() throws {
        try checkCloudRejection(code: "MONTHLY_QUOTA_EXCEEDED", retryable: true, retainsRequest: false)
    }

    func testCloudTemporaryBillingFailureRetainsRequest() throws {
        try checkCloudRejection(code: "APPLE_TEMPORARILY_UNAVAILABLE", retryable: true, retainsRequest: true)
    }

    private func checkCloudRejection(code: String, retryable: Bool, retainsRequest: Bool) throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: makeClient())
        var posts = 0
        RemoteURLProtocolStub.install { request in
            let data: String
            switch request.url?.lastPathComponent {
            case "capabilities":
                data = #"{"protocolVersions":[1],"errorContractVersions":[1,2],"environmentId":"test","admission":{"available":true},"features":{"mainAgent":true}}"#
            case "main-agent":
                data = #"{"catalogVersion":"1","executionModes":[{"executionMode":"standard","models":[{"modelRef":"a","displayName":"A","version":"1"}]}]}"#
            default:
                if request.httpMethod == "POST" {
                    posts += 1
                    XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cloud-Error-Contract"), "2")
                    return .init(statusCode: 503, data: Data(#"{"code":48010,"data":{"retryable":\#(retryable),"error":{"code":"\#(code)","message":"Server reason"}}}"#.utf8))
                }
                data = #"{"items":[]}"#
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        cloud.configure(RemoteTestFixture.user)
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.canCreate }, object: nil)], timeout: 5)
        try allowCloudSharing(cloud)
        XCTAssertTrue(cloud.create(text: "test"))
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in cloud.rejectedTurn != nil }, object: nil)], timeout: 5)
        XCTAssertEqual(cloud.rejectedTurn?.failure.message, "Server reason")
        XCTAssertEqual(cloud.hasPendingTurn, retainsRequest)
        let journal = try cloud.journalURL()
        XCTAssertEqual(FileManager.default.fileExists(atPath: journal.path), retainsRequest)
        if FileManager.default.fileExists(atPath: journal.path) { try FileManager.default.removeItem(at: journal) }
        XCTAssertEqual(posts, 1)
    }

    func testCloudAttachmentCategoryAndLatestPreview() throws {
        let json = #"{"maxInputFiles":3,"maxFileBytes":"8","maxInputBytes":"12","fileTypes":[{"category":"text","extensions":["txt"],"maxFileBytes":"4","inputAllowed":true,"artifactAutoSync":true},{"category":"html","extensions":["html"],"maxFileBytes":"8","inputAllowed":false,"artifactAutoSync":true}]}"#
        let policy = try JSONDecoder().decode(CloudCatalog.InputPolicy.self, from: Data(json.utf8))
        XCTAssertNoThrow(try policy.validate(name: "a.TXT", bytes: 4))
        XCTAssertThrowsError(try policy.validate(name: "large.txt", bytes: 5))
        XCTAssertThrowsError(try policy.validate(name: "a.html", bytes: 1))
        XCTAssertThrowsError(try policy.validate(name: "a.bin", bytes: 1))
        let task = #"{"id":"1","version":"1","title":"Title","canContinue":true,"preview":"Question","latestMessagePreview":" Answer "}"#
        var summary = try JSONDecoder().decode(CloudTaskSummary.self, from: Data(task.utf8))
        XCTAssertEqual(summary.historyPreview, "Answer")
        summary.latestMessagePreview = " "
        XCTAssertEqual(summary.historyPreview, "Question")
    }

    func testCloudActivitySocketAcknowledgmentAndInvalidation() throws {
        let socket = RemoteWebSocketConnectionStub()
        let stream = CloudTaskStream(activityList: true) { _ in socket }
        let subscribed = expectation(description: "Subscribed to the list")
        socket.onSend = { _ in subscribed.fulfill() }
        let refresh = expectation(description: "Refresh after subscribe and invalidation")
        refresh.expectedFulfillmentCount = 2
        stream.onActivityChange = { refresh.fulfill() }
        let origin = try XCTUnwrap(URL(string: "https://test.invalid"))
        stream.maintain(task: "", afterSeq: "", origin: origin) {
            $0(.success(.init(wsUrl: "wss://test.invalid/api/cloud/v1/ws?ticket=test&protocolVersion=1",
                              expiresAt: "2099-01-01T00:00:00Z", protocolVersion: 1)))
        }
        socket.deliver(#"{"type":"hello","protocolVersion":1}"#)
        wait(for: [subscribed], timeout: 2)
        let frame = try XCTUnwrap(socket.decodedSentObjects().first)
        XCTAssertEqual(frame["type"] as? String, "task-activity.subscribe")
        let id = try XCTUnwrap(frame["requestId"] as? String)
        socket.deliver(#"{"type":"task-activity.subscribed","requestId":"\#(id)"}"#)
        socket.deliver(#"{"type":"task-activity.invalidated"}"#)
        wait(for: [refresh], timeout: 2)
        stream.stop()
        XCTAssertFalse(stream.subscribed)
    }
}
