import XCTest

final class RemoteDeviceServiceTests: XCTestCase {
    override func tearDown() {
        RemoteURLProtocolStub.reset()
        super.tearDown()
    }

    func testFetchDevicesPaginatesAndKeepsLatestQuota() {
        let completed = expectation(description: "all pages fetched")
        var requestCount = 0
        RemoteURLProtocolStub.install { request in
            requestCount += 1
            let fields = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
            XCTAssertTrue(fields.contains(URLQueryItem(name: "historyCoverage", value: "1")))
            let cursor = fields.first(where: { $0.name == "cursor" })?.value
            if cursor == nil {
                return .init(statusCode: 200, data: RemoteTestFixture.listJSON(
                    items: [RemoteTestFixture.deviceJSON(id: "desktop-1")],
                    nextCursor: "next/page"
                ))
            }
            XCTAssertEqual(cursor, "next/page")
            return .init(statusCode: 200, data: RemoteTestFixture.listJSON(
                items: [RemoteTestFixture.deviceJSON(id: "desktop-2")]
            ))
        }

        let service = makeService()
        service.fetchDevices(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .success(let list) = result else {
                XCTFail("Expected paginated result")
                completed.fulfill()
                return
            }
            XCTAssertEqual(requestCount, 2)
            XCTAssertEqual(list.items.map(\.deviceId), ["desktop-1", "desktop-2"])
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testSuccessfulDeviceFetchStoresSnapshotInRegisteredOwnerScope() {
        let completed = expectation(description: "device fetch completed")
        let stored = expectation(description: "device snapshot stored")
        let store = RemoteDeviceSnapshotStoreStub()
        store.onReplace = { list, scope in
            XCTAssertEqual(list.items.map(\.deviceId), ["desktop-1"])
            XCTAssertEqual(
                scope,
                RemoteOwnerScope(
                    userId: "owner",
                    scopeKey: "personal",
                    mobileDeviceId: "mobile-device",
                    syncTarget: RemoteTestFixture.syncTarget
                )
            )
            stored.fulfill()
        }
        RemoteURLProtocolStub.install { _ in
            .init(
                statusCode: 200,
                data: RemoteTestFixture.listJSON(items: [RemoteTestFixture.deviceJSON(id: "desktop-1")])
            )
        }

        let service = makeService(store: store)
        service.fetchDevices(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .success = result else {
                XCTFail("Expected device fetch success")
                completed.fulfill()
                return
            }
            completed.fulfill()
        }
        wait(for: [stored, completed], timeout: 1)
    }

    func testRepeatedCursorStopsPagination() {
        let completed = expectation(description: "pagination rejected")
        var requestCount = 0
        RemoteURLProtocolStub.install { _ in
            requestCount += 1
            return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: [], nextCursor: "same"))
        }

        let service = makeService()
        service.fetchDevices(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure(let error as RemoteDeviceServiceError) = result else {
                XCTFail("Expected invalid pagination")
                completed.fulfill()
                return
            }
            guard case .invalidPagination = error else {
                XCTFail("Expected invalidPagination")
                completed.fulfill()
                return
            }
            XCTAssertEqual(requestCount, 2)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testUnauthorizedResponseRefreshesTokenOnlyOnce() {
        let completed = expectation(description: "retry stopped")
        let auth = RemoteAuthStub()
        var requestCount = 0
        RemoteURLProtocolStub.install { request in
            requestCount += 1
            if requestCount == 1 {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            } else {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            }
            return .init(statusCode: 401, data: Data("{\"code\":40100,\"message\":\"expired\",\"data\":null}".utf8))
        }

        let service = makeService(auth: auth)
        service.fetchDevices(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure = result else {
                XCTFail("Expected authentication failure")
                completed.fulfill()
                return
            }
            XCTAssertEqual(requestCount, 2)
            XCTAssertEqual(auth.refreshCallCount, 1)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
    }

    func testInvalidateDropsLateResponse() {
        let completionCalled = expectation(description: "stale completion ignored")
        completionCalled.isInverted = true
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: []), delay: 0.15)
        }
        let service = makeService()

        service.fetchDevices(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        ) { _ in
            completionCalled.fulfill()
        }
        service.invalidate()

        wait(for: [completionCalled], timeout: 0.35)
    }

    func testUncertainAccessRetryReusesRequestIDAndEscapesDevicePath() {
        let firstCompleted = expectation(description: "first request failed")
        let secondCompleted = expectation(description: "second request succeeded")
        var requestIDs: [String] = []
        var permissions: [[String]] = []
        var requestCount = 0
        RemoteURLProtocolStub.install { request in
            requestCount += 1
            let path = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.percentEncodedPath
            XCTAssertEqual(path, "/api/remote/v1/devices/desktop%2Funsafe/access-requests")
            let body = try RemoteURLProtocolStub.bodyData(for: request)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
            let requestID = try XCTUnwrap(object["requestId"] as? String)
            requestIDs.append(requestID)
            permissions.append(try XCTUnwrap(object["permissions"] as? [String]))
            if requestCount == 1 { throw URLError(.timedOut) }
            return .init(
                statusCode: 200,
                data: Data("{\"code\":0,\"message\":\"ok\",\"data\":{\"requestId\":\"\(requestID)\",\"deviceId\":\"desktop/unsafe\",\"status\":\"pending\",\"expiresAt\":\"2026-09-11T01:00:00Z\",\"grant\":null}}".utf8)
            )
        }
        let service = makeService()

        service.requestAccess(
            to: "desktop/unsafe",
            for: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice
        ) { firstResult in
            guard case .failure = firstResult else { XCTFail("Expected transport failure"); return }
            firstCompleted.fulfill()
            service.requestAccess(
                to: "desktop/unsafe",
                for: RemoteTestFixture.user,
                localDevice: RemoteTestFixture.localDevice
            ) { secondResult in
                guard case .success = secondResult else { XCTFail("Expected retry success"); return }
                XCTAssertEqual(requestIDs.count, 2)
                XCTAssertEqual(requestIDs[0], requestIDs[1])
                XCTAssertEqual(permissions[0], permissions[1])
                secondCompleted.fulfill()
            }
        }

        wait(for: [firstCompleted, secondCompleted], timeout: 1)
    }

    func testSuccessfulRevokeSuppressesAutomaticAccessRequest() {
        let revoked = expectation(description: "grant revoked")
        let fetched = expectation(description: "list fetched")
        var accessRequestCount = 0
        RemoteURLProtocolStub.install { request in
            switch request.url?.path {
            case "/api/remote/v1/grants/grant-1/revoke":
                return .init(statusCode: 200, data: Data("{\"code\":0,\"message\":\"ok\",\"data\":{\"grantId\":\"grant-1\",\"status\":\"revoked\"}}".utf8))
            case "/api/remote/v1/devices":
                let device = RemoteTestFixture.deviceJSON(id: "desktop-1")
                    .replacingOccurrences(of: "\"capabilities\":[]", with: "\"capabilities\":[\"same_account_access\"]")
                return .init(statusCode: 200, data: RemoteTestFixture.listJSON(items: [device]))
            default:
                accessRequestCount += 1
                return .init(statusCode: 500, data: Data("{\"code\":50000,\"message\":\"unexpected\",\"data\":null}".utf8))
            }
        }
        let service = makeService()

        service.revoke(
            grantId: "grant-1",
            deviceId: "desktop-1",
            for: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .success = result else { XCTFail("Expected revoke success"); return }
            revoked.fulfill()
            service.fetchDevices(
                for: RemoteTestFixture.user,
                capabilities: RemoteTestFixture.capabilities(),
                localDevice: RemoteTestFixture.localDevice
            ) { fetchResult in
                guard case .success = fetchResult else { XCTFail("Expected list success"); return }
                XCTAssertEqual(accessRequestCount, 0)
                fetched.fulfill()
            }
        }

        wait(for: [revoked, fetched], timeout: 1)
    }

    func testFetchDeviceConnectionsUsesV2ManagementEndpoint() {
        let completed = expectation(description: "connection snapshot")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v2/device-connections")
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"observedAt":"2026-09-18T06:00:00Z","presenceAvailable":true,"quota":{"maxOnlineDesktops":5,"onlineSlotsUsed":1,"scope":"account_scope"},"currentDevice":null,"connections":[]}}
            """.utf8))
        }
        let service = makeService()
        service.fetchConnections(
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .success(let value) = result else { return XCTFail("Expected v2 snapshot") }
            XCTAssertEqual(value.quota.onlineSlotsUsed, 1)
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testUncertainConnectionRemovalReusesOperationID() {
        let first = expectation(description: "first removal")
        let second = expectation(description: "second removal")
        var requestIDs: [String] = []
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v2/devices/desktop/connection/remove")
            let body = try RemoteURLProtocolStub.bodyData(for: request)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
            requestIDs.append(try XCTUnwrap(object["requestId"] as? String))
            XCTAssertEqual(object["expectedConnectionVersion"] as? String, "3")
            if requestIDs.count == 1 { throw URLError(.timedOut) }
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"requestId":"\(requestIDs[0])","deviceId":"desktop","connectionState":"removed","connectionVersion":"4","releaseState":"released","nextAction":"resume_on_target"}}
            """.utf8))
        }
        let service = makeService()
        let operationRequest = RemoteDeviceConnectionOperationRequest(
            requestId: UUID().uuidString.lowercased(), expectedConnectionVersion: "3"
        )
        service.removeConnection(
            deviceId: "desktop", request: operationRequest,
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure = result else { return XCTFail("Expected uncertain first result") }
            first.fulfill()
            service.removeConnection(
                deviceId: "desktop", request: operationRequest,
                for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
            ) { result in
                guard case .success = result else { return XCTFail("Expected idempotent retry") }
                XCTAssertEqual(requestIDs[0], requestIDs[1])
                second.fulfill()
            }
        }
        wait(for: [first, second], timeout: 1)
    }

    func testConnectionRemovalUsesNewOperationIDAfterVersionChanges() {
        let first = expectation(description: "first version removal")
        let second = expectation(description: "new version removal")
        var requestIDs: [String] = []
        RemoteURLProtocolStub.install { request in
            let body = try RemoteURLProtocolStub.bodyData(for: request)
            let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
            requestIDs.append(try XCTUnwrap(object["requestId"] as? String))
            if requestIDs.count == 1 { throw URLError(.timedOut) }
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"requestId":"\(requestIDs[1])","deviceId":"desktop","connectionState":"removed","connectionVersion":"5","releaseState":"released","nextAction":"resume_on_target"}}
            """.utf8))
        }
        let service = makeService()
        let firstRequest = RemoteDeviceConnectionOperationRequest(
            requestId: UUID().uuidString.lowercased(), expectedConnectionVersion: "3"
        )
        let secondRequest = RemoteDeviceConnectionOperationRequest(
            requestId: UUID().uuidString.lowercased(), expectedConnectionVersion: "4"
        )
        service.removeConnection(
            deviceId: "desktop", request: firstRequest,
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure = result else { return XCTFail("Expected uncertain first result") }
            first.fulfill()
            service.removeConnection(
                deviceId: "desktop", request: secondRequest,
                for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
            ) { result in
                guard case .success = result else { return XCTFail("Expected new-version success") }
                XCTAssertNotEqual(requestIDs[0], requestIDs[1])
                second.fulfill()
            }
        }
        wait(for: [first, second], timeout: 1)
    }

    func testFetchConnectionOperationPreservesOpaqueRequestID() {
        let completed = expectation(description: "connection receipt")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(
                URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.percentEncodedPath,
                "/api/remote/v2/device-connection-operations/request%2Fopaque"
            )
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"requestId":"request/opaque","deviceId":"desktop","connectionState":"removed","connectionVersion":"4","releaseState":"released","nextAction":"resume_on_target"}}
            """.utf8))
        }
        let service = makeService()
        service.fetchConnectionOperation(
            requestId: "request/opaque", for: RemoteTestFixture.user,
            localDevice: RemoteTestFixture.localDevice
        ) { result in
            XCTAssertEqual(try? result.get().requestId, "request/opaque")
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    func testMobileConnectionListLoadsAllOpaqueCursorPages() {
        let completed = expectation(description: "mobile connection pages")
        var cursors: [String?] = []
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/remote/v1/mobile-connections")
            let cursor = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "cursor" })?.value
            cursors.append(cursor)
            let item = cursor == nil
                ? Self.mobileConnectionJSON(id: "mobile-a", label: "AAAAAA")
                : Self.mobileConnectionJSON(id: "mobile-b", label: "BBBBBB")
            let next = cursor == nil ? "\"opaque-next\"" : "null"
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"limitScope":"account_scope","limit":3,"used":3,"counts":{"active":2,"pending":0,"recovering":1,"closing":0},"presenceAvailable":true,"managementAvailable":true,"serverTime":"2026-09-21T08:00:00Z","revision":"revision","currentDevice":\(Self.currentMobileConnectionJSON),"items":[\(item)],"nextCursor":\(next)}}
            """.utf8))
        }
        let service = makeService()
        service.fetchMobileConnections(
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .success(let snapshot) = result else {
                XCTFail("Expected mobile connection snapshot")
                completed.fulfill()
                return
            }
            XCTAssertEqual(snapshot.items.map(\.shortLabel), ["AAAAAA", "BBBBBB"])
            XCTAssertEqual(snapshot.used, 3)
            XCTAssertEqual(cursors.compactMap { $0 }, ["opaque-next"])
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testMobileDisconnectAndReceiptQueryPreserveOpaqueIdentifiers() throws {
        let completed = expectation(description: "mobile disconnect and query")
        var step = 0
        RemoteURLProtocolStub.install { request in
            step += 1
            let path = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?
                .percentEncodedPath
            if step == 1 {
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(path, "/api/remote/v1/mobile-connections/mobile%2Fa/disconnect")
                let object = try XCTUnwrap(JSONSerialization.jsonObject(
                    with: RemoteURLProtocolStub.bodyData(for: request)
                ) as? [String: Any])
                XCTAssertEqual(object["requestId"] as? String, "request/1")
                XCTAssertEqual(object["expectedConnectionToken"] as? String, "opaque-token")
            } else {
                XCTAssertEqual(request.httpMethod, "GET")
                XCTAssertEqual(path, "/api/remote/v1/mobile-connection-operations/request%2F1")
            }
            let released = step == 2
            return .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"requestId":"request/1","deviceId":"mobile/a","status":"\(released ? "released" : "closing")","slotReleased":\(released),"pollAfterMs":2000,"targetRetryNotBefore":"2026-09-21T08:00:30Z"}}
            """.utf8))
        }
        let service = makeService()
        service.disconnectMobileConnection(
            targetDeviceId: "mobile/a",
            request: .init(requestId: "request/1", expectedConnectionToken: "opaque-token"),
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { first in
            XCTAssertEqual(try? first.get().status, "closing")
            service.fetchMobileConnectionOperation(
                requestId: "request/1", for: RemoteTestFixture.user,
                localDevice: RemoteTestFixture.localDevice
            ) { second in
                XCTAssertEqual(try? second.get().isReleased, true)
                completed.fulfill()
            }
        }
        wait(for: [completed], timeout: 1)
    }

    func testMobileConnectionOperationRejectsMismatchedReceiptIdentity() {
        let completed = expectation(description: "mismatched mobile receipt rejected")
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 200, data: Data("""
            {"code":0,"message":"ok","data":{"requestId":"other-request","deviceId":"other-device","status":"released","slotReleased":true,"pollAfterMs":null,"targetRetryNotBefore":null}}
            """.utf8))
        }
        let service = makeService()
        service.disconnectMobileConnection(
            targetDeviceId: "mobile/a",
            request: .init(requestId: "request/1", expectedConnectionToken: "opaque-token"),
            for: RemoteTestFixture.user, localDevice: RemoteTestFixture.localDevice
        ) { result in
            guard case .failure(let error) = result else {
                XCTFail("Expected mismatched receipt to be rejected")
                completed.fulfill()
                return
            }
            XCTAssertEqual(
                (error as? RemoteDeviceServiceError)?.errorDescription,
                L10n.source("连接操作回执异常，请刷新后重试。")
            )
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
    }

    private static let currentMobileConnectionJSON = """
    {"deviceId":"self","displayName":"This Device","platform":"ios","shortLabel":"SELF01","appVersion":"1.0","state":"not_connected","connectionToken":null,"connectedAt":null,"lastHeartbeatAt":null,"recoveryUntil":null,"occupiesSlot":false,"canDisconnect":false}
    """

    private static func mobileConnectionJSON(id: String, label: String) -> String {
        """
        {"deviceId":"\(id)","displayName":"iPhone","platform":"ios","shortLabel":"\(label)","appVersion":"1.0","state":"active","connectionToken":"opaque-token","connectedAt":"2026-09-21T07:40:00Z","lastHeartbeatAt":"2026-09-21T07:59:50Z","recoveryUntil":null,"occupiesSlot":true,"canDisconnect":true}
        """
    }

    private func makeService(
        auth: RemoteAuthStub = RemoteAuthStub(),
        store: RemoteDeviceSnapshotStoring? = nil
    ) -> RemoteDeviceService {
        let api = RemoteAPIClient(
            baseURL: URL(string: "https://remote.test")!,
            session: RemoteURLProtocolStub.session()
        )
        return RemoteDeviceService(api: api, auth: auth, store: store)
    }
}
