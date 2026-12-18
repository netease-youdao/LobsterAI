import XCTest
import Combine

final class RemoteRealtimeCoordinatorTests: XCTestCase {
    func testConnectivityPublishesDistinctChangesOnMainThread() {
        let observer = RemoteNetworkObserverStub()
        let connectivity = RemoteConnectivity(observer: observer)
        let changed = expectation(description: "offline and online published")
        changed.expectedFulfillmentCount = 2
        var values: [Bool] = []
        let subscription = connectivity.$isAvailable.dropFirst().sink { available in
            XCTAssertTrue(Thread.isMainThread)
            values.append(available)
            changed.fulfill()
        }
        observer.send(false)
        observer.send(false)
        observer.send(true)
        wait(for: [changed], timeout: 1)
        XCTAssertEqual(values, [false, true])
        XCTAssertTrue(observer.didStart)
        withExtendedLifetime(subscription) {}
    }

    func testConnectivityReleasesObserverAndPendingCallbacks() {
        let observer = RemoteNetworkObserverStub()
        var connectivity: RemoteConnectivity? = RemoteConnectivity(observer: observer)
        weak var weakConnectivity = connectivity
        observer.send(false)
        connectivity = nil
        XCTAssertNil(weakConnectivity)
        XCTAssertTrue(observer.didCancel)
        XCTAssertNil(observer.updateHandler)
    }

    override func tearDown() {
        RemoteURLProtocolStub.reset()
        super.tearDown()
    }

    func testHelloSubscribesCatalogAndPublishesReconciliationSignals() throws {
        let socketOpened = expectation(description: "socket opened")
        let catalogSubscribed = expectation(description: "catalog subscribe sent")
        let reconcilePosted = expectation(forNotification: .remoteReconcileRequested, object: nil)
        let devicePosted = expectation(forNotification: .remoteDeviceChanged, object: nil)
        let socket = RemoteWebSocketConnectionStub()
        var catalogRequestId: String?
        socket.onResume = { socketOpened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe",
                  object["catalog"] as? Bool == true else { return }
            catalogRequestId = object["requestId"] as? String
            catalogSubscribed.fulfill()
        }
        installTicketStub()
        let coordinator = makeCoordinator(socketFactory: { _ in socket })

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [socketOpened], timeout: 1)

        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSubscribed], timeout: 1)
        let requestId = try XCTUnwrap(catalogRequestId)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(requestId)\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [reconcilePosted], timeout: 1)
        socket.deliver("{\"type\":\"device.changed\",\"deviceId\":\"sensitive-device\"}")
        wait(for: [devicePosted], timeout: 1)
        let catalogPosted = expectation(forNotification: .remoteCatalogChanged, object: nil) { notification in
            XCTAssertTrue(Thread.isMainThread)
            return notification.object as? RemoteCatalogChange
                == RemoteCatalogChange(deviceId: "desktop", resource: "agents")
        }
        socket.deliver(#"{"type":"catalog.changed","deviceId":"desktop","resource":"agents","catalogVersion":"5"}"#)
        wait(for: [catalogPosted], timeout: 1)

        let connected = expectation(description: "connected phase")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .connected)
            connected.fulfill()
        }
        wait(for: [connected], timeout: 1)

        coordinator.pause()
        let inactive = expectation(description: "inactive phase")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .inactive)
            XCTAssertFalse(socket.cancellationCodes.isEmpty)
            inactive.fulfill()
        }
        wait(for: [inactive], timeout: 1)
    }

    func testReadReceiptBeforeCatalogAcknowledgementAndTicketUpgrade() throws {
        let first = RemoteWebSocketConnectionStub()
        let next = RemoteWebSocketConnectionStub()
        let opened = expectation(description: "legacy connection")
        let upgraded = expectation(description: "upgraded connection")
        let subscribed = expectation(description: "sent catalog subscribe")
        first.onResume = { opened.fulfill() }
        next.onResume = { upgraded.fulfill() }
        next.onSend = { message in
            if Self.object(from: message)?["catalog"] as? Bool == true { subscribed.fulfill() }
        }
        var count = 0
        let coordinator = makeCoordinator { _ in
            count += 1
            return count == 1 ? first : next
        }
        defer { coordinator.stop() }
        installTicketStub()
        coordinator.activate(for: RemoteTestFixture.user, capabilities: RemoteTestFixture.capabilities(),
                             localDevice: RemoteTestFixture.localDevice)
        wait(for: [opened], timeout: 3)
        installTicketStub(expectsReads: true)
        let supported = RemoteTestFixture.capabilities(capabilityNames: ["reply_content_v1", RemoteReadReceipt.capability])
        coordinator.activate(for: RemoteTestFixture.user, capabilities: supported, localDevice: RemoteTestFixture.localDevice)
        wait(for: [upgraded], timeout: 3)
        XCTAssertFalse(first.cancellationCodes.isEmpty)
        next.deliver(Self.helloV4JSON)
        wait(for: [subscribed], timeout: 3)
        let received = expectation(forNotification: .remoteSessionRead, object: nil) { notification in
            guard let (scope, receipt) = notification.object as? (RemoteOwnerScope, RemoteReadReceipt) else { return false }
            return scope.mobileDeviceId == "mobile-device" && receipt == .init(deviceId: "d", sessionId: "s", runId: "r")
        }
        next.deliver(#"{"type":"session.read.changed","deviceId":"d","sessionId":"s","runId":"r"}"#)
        wait(for: [received], timeout: 2)
    }

    func testReadRecoveryIfCatalogSubscriptionStalls() {
        let socket = RemoteWebSocketConnectionStub()
        let subscription = expectation(description: "catalog subscription pending")
        socket.onResume = { [weak socket] in socket?.deliver(Self.helloV4JSON) }
        socket.onSend = { message in
            if Self.object(from: message)?["catalog"] as? Bool == true { subscription.fulfill() }
        }
        installTicketStub(expectsReads: true)
        let coordinator = makeCoordinator { _ in socket }
        defer { coordinator.stop() }
        let recovery = expectation(forNotification: .remoteReadRecoveryRequested, object: nil) {
            ($0.object as? RemoteOwnerScope)?.mobileDeviceId == "mobile-device"
        }
        let supported = RemoteTestFixture.capabilities(capabilityNames: ["reply_content_v1", RemoteReadReceipt.capability])
        coordinator.activate(for: RemoteTestFixture.user, capabilities: supported, localDevice: RemoteTestFixture.localDevice)
        wait(for: [subscription, recovery], timeout: 9, enforceOrder: true)
    }

    func testIndependentSubscriptionFailureIsScopedToItsSession() throws {
        let opened = expectation(description: "socket opened")
        let catalogSent = expectation(description: "catalog sent")
        let sessionSent = expectation(description: "isolated session sent")
        let resyncPosted = expectation(forNotification: .remoteSessionResyncRequired, object: nil) { notification in
            let request = notification.object as? RemoteSocketResyncRequired
            return request?.sessionId == "session-1" && request?.code == 47010
        }
        let socket = RemoteWebSocketConnectionStub()
        var catalogRequestId: String?
        var sessionRequestId: String?
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe" else { return }
            if object["catalog"] as? Bool == true {
                catalogRequestId = object["requestId"] as? String
                catalogSent.fulfill()
            } else {
                XCTAssertEqual(object["isolateSessions"] as? Bool, true)
                sessionRequestId = object["requestId"] as? String
                sessionSent.fulfill()
            }
        }
        installTicketStub()
        let coordinator = makeCoordinator { _ in socket }
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(
                capabilityNames: ["same_account_access", "reply_content_v1", "independent_subscriptions_v1"]
            ),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSent], timeout: 1)
        let catalogReady = expectation(forNotification: .remoteRealtimeConnected, object: nil)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(catalogRequestId))\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [catalogReady], timeout: 1)
        let connected = expectation(description: "connected")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .connected)
            connected.fulfill()
        }
        wait(for: [connected], timeout: 1)
        coordinator.subscribe(sessionId: "session-1", afterSeq: "12")
        wait(for: [sessionSent], timeout: 1)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(sessionRequestId))\",\"catalog\":false,\"sessions\":[],\"failedSessions\":[{\"sessionId\":\"session-1\",\"code\":47010,\"reason\":\"SESSION_DELETED\",\"details\":{\"retryAfterMs\":null}}]}")
        wait(for: [resyncPosted], timeout: 1)
        XCTAssertTrue(socket.cancellationCodes.isEmpty)
        coordinator.stop()
    }

    func testIndependentSubscriptionFallsBackWhenSocketRejectsCapability() throws {
        let opened = expectation(description: "socket opened")
        let catalogSent = expectation(description: "catalog sent")
        let isolatedSent = expectation(description: "isolated subscribe sent")
        let fallbackSent = expectation(description: "legacy subscribe sent")
        let socket = RemoteWebSocketConnectionStub()
        var catalogRequestId: String?
        var isolatedRequestId: String?
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe" else { return }
            if object["catalog"] as? Bool == true {
                catalogRequestId = object["requestId"] as? String
                catalogSent.fulfill()
            } else if object["isolateSessions"] as? Bool == true {
                isolatedRequestId = object["requestId"] as? String
                isolatedSent.fulfill()
            } else {
                XCTAssertNil(object["isolateSessions"])
                let sessions = object["sessions"] as? [[String: Any]]
                XCTAssertEqual(sessions?.first?["sessionId"] as? String, "session-1")
                XCTAssertEqual(sessions?.first?["afterSeq"] as? String, "12")
                fallbackSent.fulfill()
            }
        }
        installTicketStub()
        let coordinator = makeCoordinator { _ in socket }
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(
                capabilityNames: ["same_account_access", "reply_content_v1", "independent_subscriptions_v1"]
            ),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSent], timeout: 1)
        let catalogReady = expectation(forNotification: .remoteRealtimeConnected, object: nil)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(catalogRequestId))\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [catalogReady], timeout: 1)
        let connected = expectation(description: "connected")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .connected)
            connected.fulfill()
        }
        wait(for: [connected], timeout: 1)
        coordinator.subscribe(sessionId: "session-1", afterSeq: "12")
        wait(for: [isolatedSent], timeout: 1)
        socket.deliver("{\"type\":\"error\",\"requestId\":\"\(try XCTUnwrap(isolatedRequestId))\",\"code\":47017,\"reason\":\"CAPABILITY_UNSUPPORTED\"}")
        wait(for: [fallbackSent], timeout: 1)
        XCTAssertTrue(socket.cancellationCodes.isEmpty)
        coordinator.stop()
    }

    func testIndependentSubscriptionRetriesAtOriginalCursorWithoutReconnecting() throws {
        let opened = expectation(description: "socket opened")
        let catalogSent = expectation(description: "catalog sent")
        let firstSent = expectation(description: "first session subscribe")
        let retrySent = expectation(description: "retry same session")
        let socket = RemoteWebSocketConnectionStub()
        var catalogRequestId: String?
        var firstRequestId: String?
        var sessionSends = 0
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe" else { return }
            if object["catalog"] as? Bool == true {
                catalogRequestId = object["requestId"] as? String
                catalogSent.fulfill()
                return
            }
            sessionSends += 1
            let sessions = object["sessions"] as? [[String: Any]]
            XCTAssertEqual(sessions?.first?["sessionId"] as? String, "session-1")
            XCTAssertEqual(sessions?.first?["afterSeq"] as? String, "12")
            XCTAssertEqual(object["isolateSessions"] as? Bool, true)
            if sessionSends == 1 {
                firstRequestId = object["requestId"] as? String
                firstSent.fulfill()
            } else if sessionSends == 2 {
                retrySent.fulfill()
            }
        }
        installTicketStub()
        let coordinator = makeCoordinator { _ in socket }
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(
                capabilityNames: ["same_account_access", "reply_content_v1", "independent_subscriptions_v1"]
            ),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSent], timeout: 1)
        let catalogReady = expectation(forNotification: .remoteRealtimeConnected, object: nil)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(catalogRequestId))\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [catalogReady], timeout: 1)
        let connected = expectation(description: "connected")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .connected)
            connected.fulfill()
        }
        wait(for: [connected], timeout: 1)
        coordinator.subscribe(sessionId: "session-1", afterSeq: "12")
        wait(for: [firstSent], timeout: 1)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(firstRequestId))\",\"catalog\":false,\"sessions\":[],\"failedSessions\":[{\"sessionId\":\"session-1\",\"code\":47014,\"reason\":\"SYNC_IN_PROGRESS\",\"details\":{\"retryAfterMs\":1000}}]}")
        wait(for: [retrySent], timeout: 3.5)
        XCTAssertTrue(socket.cancellationCodes.isEmpty)
        coordinator.stop()
    }

    func testHasActiveSubscriptionTracksAckFailureResyncAndDisconnect() throws {
        let opened = expectation(description: "socket opened")
        let catalogSent = expectation(description: "catalog sent")
        let firstSent = expectation(description: "first session subscribe")
        let secondSent = expectation(description: "second session subscribe")
        let socket = RemoteWebSocketConnectionStub()
        var catalogRequestId: String?
        var sessionRequestIds: [String] = []
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe" else { return }
            if object["catalog"] as? Bool == true {
                catalogRequestId = object["requestId"] as? String
                catalogSent.fulfill()
                return
            }
            if let reqId = object["requestId"] as? String {
                sessionRequestIds.append(reqId)
                if sessionRequestIds.count == 1 { firstSent.fulfill() }
                else if sessionRequestIds.count == 2 { secondSent.fulfill() }
            }
        }
        installTicketStub()
        let coordinator = makeCoordinator { _ in socket }
        // Subscribing before connected is skipped and must not report active.
        coordinator.subscribe(sessionId: "session-1", afterSeq: "0")
        XCTAssertFalse(coordinator.hasActiveSubscription(for: "session-1"))

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(
                capabilityNames: ["same_account_access", "reply_content_v1", "independent_subscriptions_v1"]
            ),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSent], timeout: 1)
        let catalogReady = expectation(forNotification: .remoteRealtimeConnected, object: nil)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(catalogRequestId))\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [catalogReady], timeout: 1)

        // Initial subscribe fails with 47014 -> must clear active flag so snapshot refresh can re-subscribe.
        coordinator.subscribe(sessionId: "session-1", afterSeq: "0")
        wait(for: [firstSent], timeout: 1)
        XCTAssertTrue(coordinator.hasActiveSubscription(for: "session-1"))
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(sessionRequestIds.first))\",\"catalog\":false,\"sessions\":[],\"failedSessions\":[{\"sessionId\":\"session-1\",\"code\":47014,\"reason\":\"SYNC_IN_PROGRESS\",\"details\":{\"retryAfterMs\":10000}}]}")
        let settledFailure = expectation(description: "failure processed")
        coordinator.inspectPhase { _ in settledFailure.fulfill() }
        wait(for: [settledFailure], timeout: 1)
        XCTAssertFalse(coordinator.hasActiveSubscription(for: "session-1"))

        // Re-subscribing after snapshot succeeds -> acknowledged and active.
        coordinator.subscribe(sessionId: "session-1", afterSeq: "3")
        wait(for: [secondSent], timeout: 1)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(sessionRequestIds.last))\",\"catalog\":false,\"sessions\":[{\"sessionId\":\"session-1\"}],\"failedSessions\":[]}")
        let settledAck = expectation(description: "ack processed")
        coordinator.inspectPhase { _ in settledAck.fulfill() }
        wait(for: [settledAck], timeout: 1)
        XCTAssertTrue(coordinator.hasActiveSubscription(for: "session-1"))

        // Resync required clears active state until snapshot resubscribes.
        let resyncPosted = expectation(forNotification: .remoteSessionResyncRequired, object: nil)
        socket.deliver("{\"type\":\"resync.required\",\"sessionId\":\"session-1\",\"reason\":\"WINDOW_EXPIRED\"}")
        wait(for: [resyncPosted], timeout: 1)
        XCTAssertFalse(coordinator.hasActiveSubscription(for: "session-1"))

        coordinator.stop()
    }

    func testReplayRecoveryResubscribesOnlyAfterPersistedCatchupAndCancelsOnRevocation() throws {
        let socket = RemoteWebSocketConnectionStub()
        let opened = expectation(description: "opened")
        let catalogSent = expectation(description: "catalog")
        var catalogID: String?
        var subscriptions: [[String: Any]] = []
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message), object["type"] as? String == "subscribe" else { return }
            if object["catalog"] as? Bool == true {
                catalogID = object["requestId"] as? String; catalogSent.fulfill()
            } else { subscriptions.append(object) }
        }
        installTicketStub()
        let coordinator = makeCoordinator { _ in socket }
        coordinator.activate(for: RemoteTestFixture.user, capabilities: RemoteTestFixture.capabilities(), localDevice: RemoteTestFixture.localDevice)
        wait(for: [opened], timeout: 1)
        socket.deliver(Self.helloV4JSON)
        wait(for: [catalogSent], timeout: 1)
        let connected = expectation(forNotification: .remoteRealtimeConnected, object: nil)
        socket.deliver("{\"type\":\"subscribed\",\"requestId\":\"\(try XCTUnwrap(catalogID))\",\"catalog\":true,\"sessions\":[]}")
        wait(for: [connected], timeout: 1)
        func flush() {
            let done = expectation(description: "queue drained")
            coordinator.inspectPhase { _ in done.fulfill() }
            wait(for: [done], timeout: 1)
        }
        coordinator.subscribe(sessionId: "session-1", afterSeq: "10")
        flush()
        let resync = expectation(forNotification: .remoteSessionResyncRequired, object: nil)
        socket.deliver(#"{"type":"resync.required","sessionId":"session-1","reason":"REPLAY_LIMIT"}"#)
        wait(for: [resync], timeout: 1)
        coordinator.acknowledge(sessionId: "session-1", lastAppliedSeq: "11")
        flush()
        XCTAssertEqual(subscriptions.count, 1, "An intermediate ACK must not restart the subscription")
        coordinator.resumeSubscriptionAfterReplay(sessionId: "other-session", lastAppliedSeq: "500")
        coordinator.resumeSubscriptionAfterReplay(sessionId: "session-1", lastAppliedSeq: "15")
        coordinator.resumeSubscriptionAfterReplay(sessionId: "session-1", lastAppliedSeq: "15")
        flush()
        XCTAssertEqual(subscriptions.count, 2)
        XCTAssertEqual((subscriptions.last?["sessions"] as? [[String: Any]])?.first?["afterSeq"] as? String, "15")
        let again = expectation(forNotification: .remoteSessionResyncRequired, object: nil)
        socket.deliver(#"{"type":"resync.required","sessionId":"session-1","reason":"REPLAY_LIMIT"}"#)
        wait(for: [again], timeout: 1)
        let revoked = expectation(forNotification: .remoteSessionResyncRequired, object: nil)
        socket.deliver(#"{"type":"resync.required","sessionId":"session-1","reason":"ACCESS_REVOKED","code":47002}"#)
        wait(for: [revoked], timeout: 1)
        coordinator.resumeSubscriptionAfterReplay(sessionId: "session-1", lastAppliedSeq: "20")
        flush()
        XCTAssertEqual(subscriptions.count, 2)
        XCTAssertTrue(socket.cancellationCodes.isEmpty)
        coordinator.stop()
    }

    func testClose4409DoesNotAutomaticallyReconnect() {
        let firstOpened = expectation(description: "first socket opened")
        let secondOpened = expectation(description: "second foreground socket opened")
        let firstSocket = RemoteWebSocketConnectionStub()
        let secondSocket = RemoteWebSocketConnectionStub()
        firstSocket.onResume = { firstOpened.fulfill() }
        secondSocket.onResume = { secondOpened.fulfill() }
        var socketsCreated = 0
        installTicketStub()
        let coordinator = makeCoordinator { _ in
            socketsCreated += 1
            return socketsCreated == 1 ? firstSocket : secondSocket
        }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [firstOpened], timeout: 1)
        firstSocket.fail(closeCode: 4409)

        let suspended = expectation(description: "replacement suspended")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            coordinator.inspectPhase { phase in
                XCTAssertEqual(phase, .suspended(4409))
                XCTAssertEqual(socketsCreated, 1)
                suspended.fulfill()
            }
        }
        wait(for: [suspended], timeout: 1)

        coordinator.pause()
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [secondOpened], timeout: 1)
        XCTAssertEqual(socketsCreated, 2)
        coordinator.stop()
    }

    func testManualDisconnect4409SurvivesForegroundUntilExplicitResume() {
        let firstOpened = expectation(description: "first socket opened")
        let unexpectedForegroundReconnect = expectation(description: "no foreground reconnect")
        unexpectedForegroundReconnect.isInverted = true
        let explicitReconnect = expectation(description: "explicit reconnect")
        let disconnected = expectation(
            forNotification: .remoteMobileConnectionDisconnected, object: nil
        )
        let firstSocket = RemoteWebSocketConnectionStub()
        let secondSocket = RemoteWebSocketConnectionStub()
        firstSocket.onResume = { firstOpened.fulfill() }
        var expectsExplicitReconnect = false
        secondSocket.onResume = {
            if expectsExplicitReconnect {
                explicitReconnect.fulfill()
            } else {
                unexpectedForegroundReconnect.fulfill()
            }
        }
        var socketsCreated = 0
        installTicketStub()
        let coordinator = makeCoordinator { _ in
            socketsCreated += 1
            return socketsCreated == 1 ? firstSocket : secondSocket
        }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [firstOpened], timeout: 1)
        firstSocket.fail(closeCode: 4409, closeReason: "mobile_connection_disconnected")
        wait(for: [disconnected], timeout: 1)

        coordinator.pause()
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        coordinator.retryAfterMobileConnectionRelease()
        wait(for: [unexpectedForegroundReconnect], timeout: 0.15)
        XCTAssertEqual(socketsCreated, 1)

        expectsExplicitReconnect = true
        coordinator.resumeAfterManualDisconnect()
        wait(for: [explicitReconnect], timeout: 1)
        XCTAssertEqual(socketsCreated, 2)
        coordinator.stop()
    }

    func testRepeatedActivateKeepsSingleConnectionAttempt() {
        let opened = expectation(description: "single socket opened")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        var socketsCreated = 0
        installTicketStub()
        let coordinator = makeCoordinator { _ in
            socketsCreated += 1
            return socket
        }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )

        wait(for: [opened], timeout: 1)
        XCTAssertEqual(socketsCreated, 1)
        coordinator.stop()
    }

    func testProjectionTwoIsSentAndConfirmedBeforeCatalogSubscription() {
        let opened = expectation(description: "projection socket opened")
        let subscribed = expectation(description: "projection catalog subscribed")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message),
                  object["type"] as? String == "subscribe" else { return }
            subscribed.fulfill()
        }
        installTicketStub(expectedProjectionVersion: .v2)
        let coordinator = makeCoordinator(
            clientProjectionVersions: [.v1, .v2],
            socketFactory: { _ in socket }
        )

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(projectionVersions: [1, 2]),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver("{\"type\":\"hello\",\"protocolVersion\":1,\"projectionVersion\":2,\"connectionId\":\"connection\",\"connectionGeneration\":\"12\",\"heartbeatIntervalSeconds\":25,\"heartbeatTimeoutSeconds\":75,\"revalidateAt\":\"2099-09-11T01:00:00Z\",\"serverTime\":\"2026-09-11T00:00:00Z\"}")
        wait(for: [subscribed], timeout: 1)
        coordinator.stop()
    }

    func testProjectionFourIsNegotiatedOnlyWithReplyContentCapability() {
        let opened = expectation(description: "projection four socket opened")
        let subscribed = expectation(description: "projection four catalog subscribed")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        socket.onSend = { message in
            guard let object = Self.object(from: message),
                  object["type"] as? String == "subscribe" else { return }
            subscribed.fulfill()
        }
        installTicketStub(expectedProjectionVersion: .v4)
        let coordinator = makeCoordinator(
            clientProjectionVersions: [.v1, .v2, .v4],
            socketFactory: { _ in socket }
        )

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(
                projectionVersions: [1, 2, 4],
                capabilityNames: ["same_account_access", "reply_content_v1"]
            ),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.deliver("{\"type\":\"hello\",\"protocolVersion\":1,\"projectionVersion\":4,\"connectionId\":\"connection\",\"connectionGeneration\":\"12\",\"heartbeatIntervalSeconds\":25,\"heartbeatTimeoutSeconds\":75,\"revalidateAt\":\"2099-09-11T01:00:00Z\",\"serverTime\":\"2026-09-11T00:00:00Z\"}")
        wait(for: [subscribed], timeout: 1)
        coordinator.stop()
    }

    func testMissingProjectionFourDoesNotRequestTicket() {
        assertUnsupportedCapabilitiesDoNotConnect(
            RemoteTestFixture.capabilities(projectionVersions: [1, 2, 3])
        )
    }

    func testMissingReplyContentCapabilityDoesNotRequestTicket() {
        assertUnsupportedCapabilitiesDoNotConnect(
            RemoteTestFixture.capabilities(
                projectionVersions: [4],
                capabilityNames: ["same_account_access"]
            )
        )
    }

    func testProjectionTwoHelloWithoutProjectionBlocksWithoutReconnect() {
        let opened = expectation(description: "projection socket opened")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        var socketsCreated = 0
        installTicketStub(expectedProjectionVersion: .v2)
        let coordinator = makeCoordinator(
            clientProjectionVersions: [.v1, .v2]
        ) { _ in
            socketsCreated += 1
            return socket
        }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(projectionVersions: [1, 2]),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        let blockedNotification = expectation(
            forNotification: .remoteProtocolBlocked,
            object: nil
        ) { notification in
            notification.object as? RemoteProtocolBlockReason == .helloProjectionMismatch
        }
        socket.deliver(Self.helloWithoutProjectionJSON)

        let suspended = expectation(description: "projection mismatch blocked")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            coordinator.inspectPhase { phase in
                XCTAssertEqual(phase, .protocolBlocked)
                XCTAssertEqual(socketsCreated, 1)
                XCTAssertFalse(socket.cancellationCodes.isEmpty)
                suspended.fulfill()
            }
        }
        wait(for: [blockedNotification, suspended], timeout: 1)
        coordinator.stop()
    }

    func testTicket47009BlocksAutomaticReconnectAndOrdinaryReactivation() {
        let blockedNotification = expectation(
            forNotification: .remoteProtocolBlocked,
            object: nil
        ) { notification in
            notification.object as? RemoteProtocolBlockReason == .ticket47009
        }
        let network = RemoteNetworkObserverStub()
        var ticketRequests = 0
        RemoteURLProtocolStub.install { request in
            ticketRequests += 1
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "4")
            return .init(
                statusCode: 409,
                data: Data("{\"code\":47009,\"message\":\"unsupported\",\"data\":{\"reason\":\"PROTOCOL_UNSUPPORTED\",\"retryable\":false}}".utf8)
            )
        }
        let socket = RemoteWebSocketConnectionStub()
        let coordinator = makeCoordinator(networkObserver: network) { _ in socket }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [blockedNotification], timeout: 1)

        network.send(false)
        network.send(true)
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )

        let remainsBlocked = expectation(description: "47009 remains blocked")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            coordinator.inspectPhase { phase in
                XCTAssertEqual(phase, .protocolBlocked)
                XCTAssertEqual(ticketRequests, 1)
                XCTAssertFalse(socket.didResume)
                remainsBlocked.fulfill()
            }
        }
        wait(for: [remainsBlocked], timeout: 1)
        coordinator.stop()
    }

    func testManualRetryAfterCapabilitiesRefreshRequestsNewV4Ticket() {
        let blockedNotification = expectation(
            forNotification: .remoteProtocolBlocked,
            object: nil
        ) { notification in
            notification.object as? RemoteProtocolBlockReason == .ticket47009
        }
        let socketOpened = expectation(description: "socket opened after manual protocol retry")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { socketOpened.fulfill() }
        var ticketRequests = 0
        RemoteURLProtocolStub.install { request in
            ticketRequests += 1
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"), "4")
            if ticketRequests == 1 {
                return .init(
                    statusCode: 409,
                    data: Data("{\"code\":47009,\"message\":\"unsupported\",\"data\":{\"reason\":\"PROTOCOL_UNSUPPORTED\",\"retryable\":false}}".utf8)
                )
            }
            return .init(
                statusCode: 200,
                data: Data("{\"code\":0,\"message\":\"ok\",\"data\":{\"wsUrl\":\"wss://remote.test/api/remote/v1/ws?ticket=manual-retry\",\"expiresAt\":\"2099-09-11T01:00:00Z\",\"protocolVersion\":1,\"projectionVersion\":4}}".utf8)
            )
        }
        let coordinator = makeCoordinator { _ in socket }
        let capabilities = RemoteTestFixture.capabilities()

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: capabilities,
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [blockedNotification], timeout: 1)

        coordinator.retryAfterCapabilitiesRefresh(
            for: RemoteTestFixture.user,
            capabilities: capabilities,
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [socketOpened], timeout: 1)
        XCTAssertEqual(ticketRequests, 2)
        coordinator.stop()
    }

    func testOfflineStateWaitsForNetworkBeforeOpeningSocket() {
        let opened = expectation(description: "socket opened after network recovery")
        let network = RemoteNetworkObserverStub()
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        installTicketStub()
        let coordinator = makeCoordinator(networkObserver: network) { _ in socket }

        network.send(false)
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        let waiting = expectation(description: "waiting for network")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .waitingForNetwork)
            XCTAssertFalse(socket.didResume)
            waiting.fulfill()
        }
        wait(for: [waiting], timeout: 1)

        network.send(true)
        wait(for: [opened], timeout: 1)
        coordinator.stop()
    }

    func testNetworkLossInvalidatesLateTicketResponse() {
        let network = RemoteNetworkObserverStub()
        let openedAfterRecovery = expectation(description: "socket opened after recovery")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { openedAfterRecovery.fulfill() }
        var socketsCreated = 0
        installTicketStub(delay: 0.15)
        let coordinator = makeCoordinator(networkObserver: network) { _ in
            socketsCreated += 1
            return socket
        }
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )

        let ticketPending = expectation(description: "ticket pending")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .requestingTicket)
            ticketPending.fulfill()
        }
        wait(for: [ticketPending], timeout: 1)
        network.send(false)

        let lateResponseIgnored = expectation(description: "late ticket ignored")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            coordinator.inspectPhase { phase in
                XCTAssertEqual(phase, .waitingForNetwork)
                XCTAssertEqual(socketsCreated, 0)
                lateResponseIgnored.fulfill()
            }
        }
        wait(for: [lateResponseIgnored], timeout: 1)

        network.send(true)
        wait(for: [openedAfterRecovery], timeout: 1)
        XCTAssertEqual(socketsCreated, 1)
        coordinator.stop()
    }

    func testTerminalCloseCodesSuspendWithoutReconnect() {
        assertTerminalClose(code: 4410)
    }

    func testClose4403SuspendsAndClearsCurrentRestrictedCache() {
        let opened = expectation(description: "socket opened")
        let cacheCleared = expectation(description: "restricted cache cleared")
        let socket = RemoteWebSocketConnectionStub()
        let cache = RemoteRestrictedCacheStub()
        socket.onResume = { opened.fulfill() }
        cache.onClear = { scope in
            XCTAssertEqual(scope, RemoteOwnerScope(
                userId: "owner",
                scopeKey: "personal",
                mobileDeviceId: "mobile-device",
                syncTarget: RemoteTestFixture.syncTarget
            ))
            cacheCleared.fulfill()
        }
        installTicketStub()
        let coordinator = makeCoordinator(restrictedCache: cache) { _ in socket }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.fail(closeCode: 4403)
        wait(for: [cacheCleared], timeout: 1)

        let suspended = expectation(description: "4403 suspended")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .suspended(4403))
            suspended.fulfill()
        }
        wait(for: [suspended], timeout: 1)
        coordinator.stop()
    }

    func testClose4401RefreshesAuthenticationBeforeReconnect() {
        let firstOpened = expectation(description: "first socket opened")
        let secondOpened = expectation(description: "replacement socket opened")
        let firstSocket = RemoteWebSocketConnectionStub()
        let secondSocket = RemoteWebSocketConnectionStub()
        firstSocket.onResume = { firstOpened.fulfill() }
        secondSocket.onResume = { secondOpened.fulfill() }
        let auth = RemoteAuthStub()
        var socketsCreated = 0
        installTicketStub(expectedTokens: ["access-token", "refreshed-token"])
        let coordinator = makeCoordinator(auth: auth) { _ in
            socketsCreated += 1
            return socketsCreated == 1 ? firstSocket : secondSocket
        }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [firstOpened], timeout: 1)
        firstSocket.fail(closeCode: 4401)
        wait(for: [secondOpened], timeout: 1)
        XCTAssertEqual(auth.refreshCallCount, 1)
        coordinator.stop()
    }

    @MainActor func testExistingCoordinatorReconnectsToSelectedEnvironment() {
        let defaults = UserDefaults.standard
        let previous = defaults.object(forKey: AppConfiguration.environmentPreferenceKey)
        defer { defaults.set(previous, forKey: AppConfiguration.environmentPreferenceKey) }
        installTicketStub()
        var opened: XCTestExpectation?
        var socketHost: String?
        let coordinator = RemoteRealtimeCoordinator(
            api: RemoteAPIClient(session: RemoteURLProtocolStub.session()),
            auth: RemoteAuthStub(),
            baseURL: AppConfiguration.apiBaseURL,
            networkObserver: RemoteNetworkObserverStub(),
            socketFactory: { url in
                socketHost = url.host
                let socket = RemoteWebSocketConnectionStub()
                socket.onResume = { opened?.fulfill() }
                return socket
            }
        )
        for environment in [AppEnvironment.production, .test, .production] {
            coordinator.stop()
            AppConfiguration.select(environment)
            opened = expectation(description: "socket opened in \(environment)")
            coordinator.activate(for: RemoteTestFixture.user, capabilities: RemoteTestFixture.capabilities(),
                                 localDevice: RemoteTestFixture.localDevice)
            wait(for: [opened!], timeout: 2)
            XCTAssertEqual(socketHost, environment.apiBaseURL.host)
        }
        coordinator.stop()
    }

    private func makeCoordinator(
        auth: RemoteAuthenticating = RemoteAuthStub(),
        networkObserver: RemoteNetworkObserving = RemoteNetworkObserverStub(),
        restrictedCache: RemoteRestrictedCacheClearing? = nil,
        clientProjectionVersions: Set<RemoteProjectionVersion> = RemoteProjectionPolicy.supportedVersions,
        socketFactory: @escaping (URL) -> RemoteWebSocketConnection
    ) -> RemoteRealtimeCoordinator {
        RemoteRealtimeCoordinator(
            api: RemoteAPIClient(
                baseURL: URL(string: "https://remote.test")!,
                session: RemoteURLProtocolStub.session()
            ),
            auth: auth,
            baseURL: URL(string: "https://remote.test")!,
            networkObserver: networkObserver,
            restrictedCache: restrictedCache,
            socketFactory: socketFactory,
            randomUnit: { 0 },
            clientProjectionVersions: clientProjectionVersions
        )
    }

    private func assertTerminalClose(code: Int, file: StaticString = #filePath, line: UInt = #line) {
        let opened = expectation(description: "socket opened for close \(code)")
        let socket = RemoteWebSocketConnectionStub()
        socket.onResume = { opened.fulfill() }
        var socketsCreated = 0
        installTicketStub()
        let coordinator = makeCoordinator { _ in
            socketsCreated += 1
            return socket
        }
        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: RemoteTestFixture.capabilities(),
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [opened], timeout: 1)
        socket.fail(closeCode: code)

        let suspended = expectation(description: "close \(code) suspended")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            coordinator.inspectPhase { phase in
                XCTAssertEqual(phase, .suspended(code), file: file, line: line)
                XCTAssertEqual(socketsCreated, 1, file: file, line: line)
                suspended.fulfill()
            }
        }
        wait(for: [suspended], timeout: 1)
        coordinator.stop()
    }

    private func assertUnsupportedCapabilitiesDoNotConnect(
        _ capabilities: RemoteCapabilities,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        let ticketRequested = expectation(description: "ticket must not be requested")
        ticketRequested.isInverted = true
        RemoteURLProtocolStub.install { _ in
            ticketRequested.fulfill()
            return .init(statusCode: 500, data: Data())
        }
        let socket = RemoteWebSocketConnectionStub()
        let coordinator = makeCoordinator { _ in socket }

        coordinator.activate(
            for: RemoteTestFixture.user,
            capabilities: capabilities,
            localDevice: RemoteTestFixture.localDevice
        )
        wait(for: [ticketRequested], timeout: 0.15)
        XCTAssertFalse(socket.didResume, file: file, line: line)

        let inactive = expectation(description: "unsupported capabilities remain inactive")
        coordinator.inspectPhase { phase in
            XCTAssertEqual(phase, .inactive, file: file, line: line)
            inactive.fulfill()
        }
        wait(for: [inactive], timeout: 1)
        coordinator.stop()
    }

    private func installTicketStub(
        expectedTokens: Set<String> = ["access-token"],
        delay: TimeInterval = 0,
        expectedProjectionVersion: RemoteProjectionVersion = .v4,
        expectsReads: Bool = false
    ) {
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Session-Reads"), expectsReads ? "1" : nil)
            XCTAssertEqual(request.url?.path, "/api/remote/v1/connection-tickets")
            let authorization = request.value(forHTTPHeaderField: "Authorization") ?? ""
            XCTAssertTrue(expectedTokens.contains(authorization.replacingOccurrences(of: "Bearer ", with: "")))
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"), "mobile-device.mobile-key")
            let bodyData = try? RemoteURLProtocolStub.bodyData(for: request)
            let body = bodyData.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            if expectedProjectionVersion == .v1 {
                XCTAssertNil(body?["projectionVersion"])
                XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Projection-Version"))
            } else {
                XCTAssertEqual(body?["projectionVersion"] as? Int, expectedProjectionVersion.rawValue)
                XCTAssertEqual(
                    request.value(forHTTPHeaderField: "X-Remote-Projection-Version"),
                    String(expectedProjectionVersion.rawValue)
                )
            }
            let projectionJSON = expectedProjectionVersion == .v1
                ? ""
                : ",\"projectionVersion\":\(expectedProjectionVersion.rawValue)"
            return .init(
                statusCode: 200,
                data: Data("{\"code\":0,\"message\":\"ok\",\"data\":{\"wsUrl\":\"wss://\(request.url!.host!)/api/remote/v1/ws?ticket=single-use\",\"expiresAt\":\"2099-09-11T01:00:00Z\",\"protocolVersion\":1\(projectionJSON)}}".utf8),
                delay: delay
            )
        }
    }

    private static func object(from message: URLSessionWebSocketTask.Message) -> [String: Any]? {
        let data: Data
        switch message {
        case .data(let value): data = value
        case .string(let value): data = Data(value.utf8)
        @unknown default: return nil
        }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    private static let helloV4JSON = "{\"type\":\"hello\",\"protocolVersion\":1,\"projectionVersion\":4,\"connectionId\":\"connection\",\"connectionGeneration\":\"12\",\"heartbeatIntervalSeconds\":25,\"heartbeatTimeoutSeconds\":75,\"revalidateAt\":\"2099-09-11T01:00:00Z\",\"serverTime\":\"2026-09-11T00:00:00Z\"}"
    private static let helloWithoutProjectionJSON = "{\"type\":\"hello\",\"protocolVersion\":1,\"connectionId\":\"connection\",\"connectionGeneration\":\"12\",\"heartbeatIntervalSeconds\":25,\"heartbeatTimeoutSeconds\":75,\"revalidateAt\":\"2099-09-11T01:00:00Z\",\"serverTime\":\"2026-09-11T00:00:00Z\"}"
}

extension RemoteRealtimeCoordinatorTests {
    func testCloudStreamSubscribesToCurrentSnapshotAndHonorsVolatileCursor() throws {
        let socket = RemoteWebSocketConnectionStub()
        let stream = CloudTaskStream { _ in socket }
        let issued = CloudTaskStream.Ticket(wsUrl: "wss://cloud.example/api/cloud/v1/ws?ticket=opaque&protocolVersion=1",
                                            expiresAt: "2099-01-01T00:00:00Z", protocolVersion: 1)
        let origin = try XCTUnwrap(URL(string: "https://cloud.example"))
        XCTAssertNil(issued.url(for: URL(string: "https://other.example")!))
        let missingVersion = CloudTaskStream.Ticket(wsUrl: "wss://cloud.example/api/cloud/v1/ws?ticket=opaque",
                                                    expiresAt: issued.expiresAt, protocolVersion: 1)
        XCTAssertNil(missingVersion.url(for: origin))
        let sent = expectation(description: "subscribe after hello")
        socket.onSend = { _ in sent.fulfill() }
        stream.maintain(task: "a", afterSeq: "12", origin: origin) { $0(.success(issued)) }
        socket.deliver(#"{"type":"hello","protocolVersion":1,"heartbeatSeconds":25}"#)
        wait(for: [sent], timeout: 2)
        let sub = try XCTUnwrap(socket.decodedSentObjects().first)
        XCTAssertEqual(sub["tasks"] as? [[String:String]], [["taskId":"a","afterSeq":"12"]])
        let id = try XCTUnwrap(sub["requestId"] as? String)
        socket.deliver(#"{"type":"subscribed","requestId":"\#(id)","tasks":[{"taskId":"a","afterSeq":"12"}],"failedTasks":[]}"#)
        let applied = expectation(description: "deliver cloud delta")
        stream.onEvent = { event in
            XCTAssertEqual(event.payload?.text, " hello")
            applied.fulfill()
        }
        socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"a","seq":"13","eventType":"message.delta","payload":{"text":" hello"}}"#)
        wait(for: [applied], timeout: 2)
        XCTAssertTrue(stream.subscribed)
        socket.fail(closeCode: 1013, closeReason: "ACK_REQUIRED")
        wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in !stream.subscribed }, object: nil)], timeout: 2)
        stream.maintain(task: "a", afterSeq: "13", origin: origin) { _ in XCTFail("Backfill over HTTP during backoff") }
        XCTAssertEqual(socket.decodedSentObjects().count, 1)
        let newTicket = expectation(description: "Get a fresh ticket after ACK backpressure")
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) {
            stream.maintain(task: "a", afterSeq: "13", origin: origin) { _ in newTicket.fulfill() }
        }
        wait(for: [newTicket], timeout: 4)
        stream.stop()
    }

    func testCloudStreamDropsTicketAfterLeavingAndDeletesEvenAcrossGap() throws {
        let socket = RemoteWebSocketConnectionStub()
        let stream = CloudTaskStream { _ in socket }
        let url = try XCTUnwrap(URL(string: "https://cloud.example"))
        let ticket = CloudTaskStream.Ticket(wsUrl: "wss://cloud.example/api/cloud/v1/ws?ticket=test&protocolVersion=1",
                                            expiresAt: "2099-01-01T00:00:00Z", protocolVersion: 1)
        var late: ((Result<CloudTaskStream.Ticket, RemoteAPIError>) -> Void)?
        stream.maintain(task: "old", afterSeq: "5", origin: url) { late = $0 }
        stream.stop()
        late?(.success(ticket))
        XCTAssertFalse(socket.didResume)
        stream.maintain(task: "next", afterSeq: "6", origin: url) { $0(.success(ticket)) }
        let removed = expectation(description: "delete task immediately")
        stream.onRemoved = { removed.fulfill() }
        socket.onSend = { _ in
            let id = socket.decodedSentObjects().first?["requestId"] as? String ?? ""
            socket.deliver(#"{"type":"subscribed","requestId":"\#(id)","tasks":[{"taskId":"next","afterSeq":"6"}]}"#)
            socket.deliver(#"{"type":"task.event","protocolVersion":1,"taskId":"next","seq":"150","eventType":"task.deleted"}"#)
        }
        socket.deliver(#"{"type":"hello","protocolVersion":1,"heartbeatSeconds":25}"#)
        wait(for: [removed], timeout: 2)
        XCTAssertFalse(stream.subscribed)
    }
}
