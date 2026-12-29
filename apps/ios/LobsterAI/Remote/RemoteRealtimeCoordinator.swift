import Foundation
import Network
import Combine
import os.log

// Shared presentation state; a satisfied path is not proof that the server is reachable.
final class RemoteConnectivity: ObservableObject {
    static let shared = RemoteConnectivity()
    @Published private(set) var isAvailable = true
    private let observer: RemoteNetworkObserving

    init(observer: RemoteNetworkObserving = RemoteNetworkObserver()) {
        self.observer = observer
        observer.updateHandler = { [weak self] available in
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isAvailable != available else { return }
                os_log("Remote connectivity changed; available=%{public}@",
                       log: AppLog.network, type: .info, available ? "true" : "false")
                self.isAvailable = available
            }
        }
        observer.start()
    }

    deinit {
        observer.updateHandler = nil
        observer.cancel()
    }
}

protocol RemoteWebSocketConnection: AnyObject {
    var closeCode: URLSessionWebSocketTask.CloseCode { get }
    var closeReason: Data? { get }
    var handshakeHTTPStatus: Int? { get }
    func resume()
    func receive(completion: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void)
    func send(_ message: URLSessionWebSocketTask.Message, completion: @escaping (Error?) -> Void)
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode)
}

extension RemoteWebSocketConnection {
    var handshakeHTTPStatus: Int? { nil }
}

final class URLSessionRemoteWebSocketConnection: RemoteWebSocketConnection {
    private let session: URLSession
    private let task: URLSessionWebSocketTask

    init(url: URL, diagnostics: URLSessionTaskDelegate? = nil) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        session = URLSession(configuration: configuration)
        task = session.webSocketTask(with: url)
        if let diagnostics { task.delegate = diagnostics }
    }

    var handshakeHTTPStatus: Int? { (task.response as? HTTPURLResponse)?.statusCode }
    var closeCode: URLSessionWebSocketTask.CloseCode { task.closeCode }
    var closeReason: Data? { task.closeReason }

    func resume() { task.resume() }

    func receive(completion: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void) {
        task.receive(completionHandler: completion)
    }

    func send(_ message: URLSessionWebSocketTask.Message, completion: @escaping (Error?) -> Void) {
        task.send(message, completionHandler: completion)
    }

    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode) {
        task.cancel(with: closeCode, reason: nil)
        session.finishTasksAndInvalidate()
    }
}

protocol RemoteNetworkObserving: AnyObject {
    var updateHandler: ((Bool) -> Void)? { get set }
    func start()
    func cancel()
}

final class RemoteNetworkObserver: RemoteNetworkObserving {
    var updateHandler: ((Bool) -> Void)?

    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "org.lobsterai.remote-network", qos: .utility)

    func start() {
        monitor.pathUpdateHandler = { [weak self] path in
            self?.updateHandler?(path.status == .satisfied)
        }
        monitor.start(queue: queue)
    }

    func cancel() {
        monitor.cancel()
        updateHandler = nil
    }
}

enum RemoteRealtimePhase: Equatable {
    case inactive
    case waitingForNetwork
    case requestingTicket
    case awaitingHello
    case subscribingCatalog
    case connected
    case backoff
    case protocolBlocked
    case suspended(Int)
}

final class RemoteRealtimeCoordinator {
    #if !REMOTE_UNIT_TESTS
    static let shared = RemoteRealtimeCoordinator(
        api: RemoteAPIClient.shared,
        auth: RemoteAuthService.shared,
        baseURL: AppConfiguration.apiBaseURL,
        networkObserver: RemoteNetworkObserver(),
        restrictedCache: RemoteStore.shared,
        socketFactory: { URLSessionRemoteWebSocketConnection(url: $0) }
    )
    #endif

    private struct Context {
        let user: LoginUser
        let capabilities: RemoteCapabilities
        let localDevice: RemoteLocalDeviceIdentity
        let scope: RemoteOwnerScope
        let projectionVersion: RemoteProjectionVersion
    }

    private struct PendingSessionSubscription {
        let sessionId: String
        let afterSeq: String
        let isolated: Bool
    }

    private struct ProtocolBlockKey: Equatable {
        let apiHost: String
        let scope: RemoteOwnerScope
        let projectionVersion: RemoteProjectionVersion
    }

    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    private let baseURLProvider: () -> URL?
    private var baseURL: URL? { baseURLProvider() }
    private let networkObserver: RemoteNetworkObserving
    private let restrictedCache: RemoteRestrictedCacheClearing?
    private let socketFactory: (URL) -> RemoteWebSocketConnection
    private let randomUnit: () -> Double
    private let clientProjectionVersions: Set<RemoteProjectionVersion>
    private let queue = DispatchQueue(label: "org.lobsterai.remote-realtime", qos: .utility)

    private var context: Context?
    private var socket: RemoteWebSocketConnection?
    private var generation = 0
    private var phase: RemoteRealtimePhase = .inactive {
        didSet {
            if phase != oldValue {
                DiagnosticLog.record("socket_phase from=\(Self.phaseName(oldValue)) to=\(Self.phaseName(phase)) generation=\(generation)", category: .remote)
            }
        }
    }
    private var isActive = false
    private var networkAvailable = true
    private var automaticReconnectBlocked = false
    private var protocolBlockKey: ProtocolBlockKey?
    private var retryAttempt = 0
    private var requiresTokenRefresh = false
    private var suspendedCode: Int?
    private var manualDisconnectPaused = false
    private var heartbeatInterval: TimeInterval = 25
    private var heartbeatTimeout: TimeInterval = 75
    private var catalogSubscriptionRequestId: String?
    private var pendingSessionSubscriptions: [String: PendingSessionSubscription] = [:]
    private let subscriptionStateLock = NSLock()
    private var acknowledgedSessionIds: Set<String> = []
    private var inflightSessionIds: Set<String> = []
    private var sessionsAwaitingReplayRecovery: Set<String> = []
    private var subscriptionRetryWorks: [String: DispatchWorkItem] = [:]
    private var subscriptionRetryAttempts: [String: Int] = [:]
    private var independentSubscriptionsUnavailable = false
    private var pendingPingId: String?
    private var reconnectWork: DispatchWorkItem?
    private var heartbeatWork: DispatchWorkItem?
    private var heartbeatTimeoutWork: DispatchWorkItem?
    private var stableConnectionWork: DispatchWorkItem?
    private var reconcileWork: DispatchWorkItem?
    private var readRecoveryWork: DispatchWorkItem?

    init(
        api: RemoteAPIClient,
        auth: RemoteAuthenticating,
        baseURL: @autoclosure @escaping () -> URL?,
        networkObserver: RemoteNetworkObserving,
        restrictedCache: RemoteRestrictedCacheClearing? = nil,
        socketFactory: @escaping (URL) -> RemoteWebSocketConnection,
        randomUnit: @escaping () -> Double = { Double.random(in: 0...1) },
        clientProjectionVersions: Set<RemoteProjectionVersion> = RemoteProjectionPolicy.supportedVersions
    ) {
        self.api = api
        self.auth = auth
        self.baseURLProvider = baseURL
        self.networkObserver = networkObserver
        self.restrictedCache = restrictedCache
        self.socketFactory = socketFactory
        self.randomUnit = randomUnit
        self.clientProjectionVersions = clientProjectionVersions
        networkObserver.updateHandler = { [weak self] available in
            self?.queue.async { self?.handleNetworkChange(available) }
        }
        networkObserver.start()
    }

    deinit {
        networkObserver.cancel()
        cancelScheduledWork()
        socket?.cancel(with: .goingAway)
    }

    func activate(for user: LoginUser, capabilities: RemoteCapabilities, localDevice: RemoteLocalDeviceIdentity) {
        configure(
            for: user,
            capabilities: capabilities,
            localDevice: localDevice,
            allowsProtocolRetry: false
        )
    }

    func retryAfterCapabilitiesRefresh(
        for user: LoginUser,
        capabilities: RemoteCapabilities,
        localDevice: RemoteLocalDeviceIdentity
    ) {
        configure(
            for: user,
            capabilities: capabilities,
            localDevice: localDevice,
            allowsProtocolRetry: true
        )
    }

    private func configure(
        for user: LoginUser,
        capabilities: RemoteCapabilities,
        localDevice: RemoteLocalDeviceIdentity,
        allowsProtocolRetry: Bool
    ) {
        guard let registration = localDevice.registration else {
            os_log("Remote realtime configuration skipped; reason=missing_registration",
                   log: AppLog.remote, type: .error)
            return
        }
        guard capabilities.supportsProtocolV1 else {
            os_log(
                "Remote realtime configuration skipped; reason=protocol_unavailable enabled=%{public}@ protocol_v1=%{public}@",
                log: AppLog.remote, type: .error,
                capabilities.enabled ? "true" : "false",
                capabilities.protocolVersions.contains(1) ? "true" : "false"
            )
            return
        }
        guard let projectionVersion = RemoteProjectionPolicy.negotiate(
                serverVersions: capabilities.projectionVersions,
                serverCapabilities: capabilities.capabilities,
                clientVersions: clientProjectionVersions
              ) else {
            let serverVersions = (capabilities.projectionVersions ?? [1]).map(String.init).joined(separator: ",")
            let clientVersions = clientProjectionVersions.map(\.rawValue).sorted().map(String.init).joined(separator: ",")
            os_log(
                "Remote realtime configuration skipped; reason=no_projection_match server=%{public}@ client=%{public}@",
                log: AppLog.remote, type: .error, serverVersions, clientVersions
            )
            return
        }
        let scope = RemoteOwnerScope(
            userId: registration.userId,
            scopeKey: registration.scopeKey,
            mobileDeviceId: registration.deviceId,
            syncTarget: registration.syncTarget
        )
        let blockKey = ProtocolBlockKey(
            apiHost: Self.apiHostKey(baseURL),
            scope: scope,
            projectionVersion: projectionVersion
        )
        queue.async { [weak self] in
            guard let self = self else { return }
            os_log(
                "Remote realtime configured; projection=%{public}d protocol=1 retry_after_refresh=%{public}@",
                log: AppLog.remote, type: .info, projectionVersion.rawValue,
                allowsProtocolRetry ? "true" : "false"
            )
            if self.context?.scope != scope || self.context?.projectionVersion != projectionVersion {
                self.resetConnection(incrementGeneration: true)
                self.phase = .inactive
                self.retryAttempt = 0
                self.automaticReconnectBlocked = false
                self.protocolBlockKey = nil
                self.requiresTokenRefresh = false
                self.suspendedCode = nil
                self.manualDisconnectPaused = false
            } else if let previous = self.context, !self.automaticReconnectBlocked,
                      previous.capabilities.capabilities.contains(RemoteReadReceipt.capability) !=
                        capabilities.capabilities.contains(RemoteReadReceipt.capability) {
                // The ticket binds session-read support for the lifetime of the socket.
                self.resetConnection(incrementGeneration: true)
                self.phase = .inactive
            }
            self.context = Context(
                user: user,
                capabilities: capabilities,
                localDevice: localDevice,
                scope: scope,
                projectionVersion: projectionVersion
            )
            if self.protocolBlockKey == blockKey {
                guard allowsProtocolRetry else {
                    self.phase = .protocolBlocked
                    return
                }
                self.resetConnection(incrementGeneration: true)
                self.retryAttempt = 0
                self.automaticReconnectBlocked = false
                self.protocolBlockKey = nil
                self.requiresTokenRefresh = false
                self.suspendedCode = nil
                os_log("Remote protocol block cleared after capabilities refresh",
                       log: AppLog.remote, type: .info)
            }
            if !self.isActive, self.suspendedCode == 4409, !self.manualDisconnectPaused {
                self.automaticReconnectBlocked = false
                self.suspendedCode = nil
            }
            self.isActive = true
            guard !self.automaticReconnectBlocked else { return }
            guard self.socket == nil, self.reconnectWork == nil else { return }
            guard self.phase != .requestingTicket else { return }
            self.beginConnection()
        }
    }

    func pause() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.isActive = false
            self.resetConnection(incrementGeneration: true)
            self.phase = .inactive
            os_log("Remote realtime paused", log: AppLog.remote, type: .debug)
        }
    }

    func retryAfterMobileConnectionRelease() {
        queue.async { [weak self] in
            guard let self, self.isActive, self.context != nil else { return }
            if self.suspendedCode == 4409, !self.manualDisconnectPaused {
                self.automaticReconnectBlocked = false
                self.suspendedCode = nil
            }
            guard !self.automaticReconnectBlocked else {
                os_log(
                    "Remote realtime slot release retry skipped; reason=explicit_resume_required",
                    log: AppLog.remote, type: .info
                )
                return
            }
            self.reconnectWork?.cancel()
            self.reconnectWork = nil
            guard self.socket == nil, self.phase != .requestingTicket else { return }
            self.retryAttempt = 0
            self.beginConnection()
            os_log(
                "Remote realtime retry requested after mobile slot release",
                log: AppLog.remote, type: .info
            )
        }
    }

    func resumeAfterManualDisconnect() {
        queue.async { [weak self] in
            guard let self, self.isActive, self.context != nil,
                  self.manualDisconnectPaused else { return }
            self.manualDisconnectPaused = false
            self.automaticReconnectBlocked = false
            self.suspendedCode = nil
            self.retryAttempt = 0
            self.reconnectWork?.cancel()
            self.reconnectWork = nil
            guard self.socket == nil, self.phase != .requestingTicket else { return }
            self.beginConnection()
            os_log("Remote realtime resumed after explicit user action", log: AppLog.remote, type: .info)
        }
    }

    func stop() {
        queue.async { [weak self] in
            guard let self = self else { return }
            self.isActive = false
            self.context = nil
            self.retryAttempt = 0
            self.automaticReconnectBlocked = false
            self.protocolBlockKey = nil
            self.requiresTokenRefresh = false
            self.suspendedCode = nil
            self.manualDisconnectPaused = false
            self.resetConnection(incrementGeneration: true)
            self.phase = .inactive
            os_log("Remote realtime stopped", log: AppLog.remote, type: .info)
        }
    }

    func subscribe(sessionId: String, afterSeq: String) {
        queue.async { [weak self] in
            guard let self = self else { return }
            guard self.phase == .connected else {
                os_log("Remote session WebSocket subscribe skipped; reason=not_connected",
                       log: AppLog.remote, type: .info)
                return
            }
            self.sendSessionSubscription(sessionId: sessionId, afterSeq: afterSeq)
        }
    }

    func unsubscribe(sessionId: String) {
        clearSubscriptionState(for: sessionId)
        queue.async { [weak self] in
            guard let self = self else { return }
            self.clearSubscriptionState(for: sessionId)
            self.sessionsAwaitingReplayRecovery.remove(sessionId)
            self.subscriptionRetryWorks.removeValue(forKey: sessionId)?.cancel()
            self.subscriptionRetryAttempts.removeValue(forKey: sessionId)
            self.pendingSessionSubscriptions = self.pendingSessionSubscriptions.filter {
                $0.value.sessionId != sessionId
            }
            guard self.phase == .connected else { return }
            self.send(RemoteUnsubscribeFrame(
                requestId: Self.requestId(prefix: "unsub_session"),
                catalog: false,
                sessionIds: [sessionId]
            ), generation: self.generation)
        }
    }

    func acknowledge(sessionId: String, lastAppliedSeq: String) {
        sendWhenConnected(RemoteAckFrame(
            sessionId: sessionId, seq: lastAppliedSeq
        ))
    }

    /// Called only after HTTP catch-up and all event persistence have drained.
    func resumeSubscriptionAfterReplay(sessionId: String, lastAppliedSeq: String) {
        queue.async { [weak self] in
            guard let self, self.phase == .connected,
                  self.sessionsAwaitingReplayRecovery.remove(sessionId) != nil else { return }
            self.sendSessionSubscription(sessionId: sessionId, afterSeq: lastAppliedSeq)
        }
    }

    func inspectPhase(completion: @escaping (RemoteRealtimePhase) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let phase = self.phase
            DispatchQueue.main.async { completion(phase) }
        }
    }

    /// True when the current live WebSocket has acknowledged this session or has a
    /// subscribe request in flight for it. False when skipped offline, failed/retrying,
    /// unsubscribed, or disconnected so fallback snapshot refreshes can self-heal.
    func hasActiveSubscription(for sessionId: String) -> Bool {
        subscriptionStateLock.lock()
        defer { subscriptionStateLock.unlock() }
        return acknowledgedSessionIds.contains(sessionId) || inflightSessionIds.contains(sessionId)
    }

    private func beginConnection() {
        beginConnectionImplementation()
    }
}

private extension RemoteRealtimeCoordinator {
    func markSubscriptionInflight(_ sessionId: String) {
        subscriptionStateLock.lock()
        acknowledgedSessionIds.remove(sessionId)
        inflightSessionIds.insert(sessionId)
        subscriptionStateLock.unlock()
    }

    func markSubscriptionAcknowledged(_ sessionId: String) {
        subscriptionStateLock.lock()
        inflightSessionIds.remove(sessionId)
        acknowledgedSessionIds.insert(sessionId)
        subscriptionStateLock.unlock()
    }

    func clearSubscriptionState(for sessionId: String) {
        subscriptionStateLock.lock()
        inflightSessionIds.remove(sessionId)
        acknowledgedSessionIds.remove(sessionId)
        subscriptionStateLock.unlock()
    }

    func clearAllSubscriptionStates() {
        subscriptionStateLock.lock()
        inflightSessionIds.removeAll()
        acknowledgedSessionIds.removeAll()
        subscriptionStateLock.unlock()
    }

    func sendSessionSubscription(sessionId: String, afterSeq: String) {
        guard phase == .connected else { return }
        sessionsAwaitingReplayRecovery.remove(sessionId)
        subscriptionRetryWorks.removeValue(forKey: sessionId)?.cancel()
        pendingSessionSubscriptions = pendingSessionSubscriptions.filter {
            $0.value.sessionId != sessionId
        }
        let isolated = context?.capabilities.capabilities.contains("independent_subscriptions_v1") == true
            && !independentSubscriptionsUnavailable
        let requestId = Self.requestId(prefix: "sub_session")
        pendingSessionSubscriptions[requestId] = PendingSessionSubscription(
            sessionId: sessionId, afterSeq: afterSeq, isolated: isolated
        )
        markSubscriptionInflight(sessionId)
        send(RemoteSessionSubscribeFrame(
            requestId: requestId,
            isolateSessions: isolated ? true : nil,
            sessions: [.init(sessionId: sessionId, afterSeq: afterSeq)]
        ), generation: generation)
        os_log("Remote session WebSocket subscribe sent; after_seq=%{public}@ isolated=%{public}@",
               log: AppLog.remote, type: .info, afterSeq, isolated ? "true" : "false")
    }

    private func scheduleSessionSubscriptionRetry(_ pending: PendingSessionSubscription, retryAfterMs: Int?) {
        guard phase == .connected else { return }
        subscriptionRetryWorks.removeValue(forKey: pending.sessionId)?.cancel()
        let attempt = min(subscriptionRetryAttempts[pending.sessionId, default: 0] + 1, 5)
        subscriptionRetryAttempts[pending.sessionId] = attempt
        let delay = max(Double(max(0, retryAfterMs ?? 0)) / 1_000, min(30, pow(2, Double(attempt))))
        let expectedGeneration = generation
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == expectedGeneration, self.phase == .connected else { return }
            self.subscriptionRetryWorks.removeValue(forKey: pending.sessionId)
            self.sendSessionSubscription(sessionId: pending.sessionId, afterSeq: pending.afterSeq)
        }
        subscriptionRetryWorks[pending.sessionId] = work
        queue.asyncAfter(deadline: .now() + delay, execute: work)
        os_log("Remote session subscription retry scheduled; code_delay_ms=%{public}d",
               log: AppLog.remote, type: .info, Int(delay * 1_000))
    }

    private func handleSessionSubscriptionFailure(
        _ pending: PendingSessionSubscription, code: Int, reason: String, retryAfterMs: Int?
    ) {
        switch code {
        case 47002, 47008, 47010, 47015:
            post(.remoteSessionResyncRequired, object: RemoteSocketResyncRequired(
                type: "resync.required", sessionId: pending.sessionId, reason: reason, code: code
            ))
        default:
            scheduleSessionSubscriptionRetry(pending, retryAfterMs: retryAfterMs)
        }
    }

    func beginConnectionImplementation() {
        guard isActive, let context = context else { return }
        guard networkAvailable else {
            phase = .waitingForNetwork
            os_log("Remote realtime connection deferred; reason=network_unavailable",
                   log: AppLog.remote, type: .info)
            return
        }
        guard !automaticReconnectBlocked, let baseURL = baseURL else {
            phase = .suspended(0)
            os_log(
                "Remote realtime connection suspended; reason=%{public}@",
                log: AppLog.remote, type: .error,
                automaticReconnectBlocked ? "automatic_reconnect_blocked" : "missing_base_url"
            )
            return
        }

        let currentGeneration = generation
        if context.capabilities.capabilities.contains(RemoteReadReceipt.capability) {
            scheduleReadRecovery(scope: context.scope, generation: currentGeneration)
        }
        phase = .requestingTicket
        os_log(
            "Remote realtime connection started; generation=%{public}d projection=%{public}d token_refresh=%{public}@",
            log: AppLog.remote, type: .info, currentGeneration,
            context.projectionVersion.rawValue, requiresTokenRefresh ? "true" : "false"
        )
        let tokenCompletion: (Result<String, Error>) -> Void = { [weak self] result in
            self?.queue.async {
                guard let self = self, self.generation == currentGeneration, self.isActive else { return }
                switch result {
                case .failure(let error):
                    let nsError = error as NSError
                    DiagnosticLog.record("socket_auth_failed code=\(nsError.code)", category: .remote)
                    os_log(
                        "Remote realtime auth token unavailable; domain=%{public}@ code=%{public}ld",
                        log: AppLog.remote, type: .error, nsError.domain, nsError.code
                    )
                    self.scheduleReconnect()
                case .success(let token):
                    self.requiresTokenRefresh = false
                    self.requestTicket(
                        token: token,
                        credential: context.localDevice.credentialHeader,
                        baseURL: baseURL,
                        generation: currentGeneration,
                        mayRefreshToken: true
                    )
                }
            }
        }
        if requiresTokenRefresh {
            auth.refreshAccessToken(for: context.user, completion: tokenCompletion)
        } else {
            auth.accessToken(for: context.user, completion: tokenCompletion)
        }
    }

    func requestTicket(
        token: String,
        credential: String?,
        baseURL: URL,
        generation: Int,
        mayRefreshToken: Bool
    ) {
        guard let credential = credential, let context = context else {
            phase = .suspended(0)
            os_log("Remote realtime ticket skipped; reason=missing_device_credential_or_context",
                   log: AppLog.remote, type: .error)
            return
        }
        os_log(
            "Remote realtime ticket requested; projection=%{public}d token_refresh_allowed=%{public}@",
            log: AppLog.remote, type: .info, context.projectionVersion.rawValue,
            mayRefreshToken ? "true" : "false"
        )
        api.post(
            path: "/api/remote/v1/connection-tickets",
            body: RemoteConnectionTicketRequest(projectionVersion: context.projectionVersion),
            accessToken: token,
            deviceCredential: credential,
            projectionVersion: context.projectionVersion == .v1 ? nil : context.projectionVersion,
            syncTarget: context.localDevice.registration?.syncTarget,
            additionalHeaders: (context.capabilities.capabilities.contains(RemoteReadReceipt.capability)
                ? RemoteReadReceipt.headers : [:]).merging([DesktopScheduleWire.header: DesktopScheduleWire.capability]) { _, new in new }
        ) { [weak self] (result: Result<RemoteConnectionTicket, RemoteAPIError>) in
            self?.queue.async {
                guard let self = self, self.generation == generation, self.isActive else { return }
                switch result {
                case .failure(let error) where error.isSyncTargetChanged:
                    self.logTicketFailure(error, action: "refresh_sync_target")
                    self.automaticReconnectBlocked = true
                    self.resetConnection(incrementGeneration: true)
                    self.phase = .suspended(47039)
                case .failure(let error) where error.isProtocolUnsupported:
                    self.logTicketFailure(error, action: "block_protocol")
                    self.blockProtocol(reason: .ticket47009)
                case .failure(let error) where mayRefreshToken && error.isUnauthorized:
                    self.logTicketFailure(error, action: "refresh_token")
                    self.auth.refreshAccessToken(for: context.user) { [weak self] refreshResult in
                        self?.queue.async {
                            guard let self = self, self.generation == generation, self.isActive else { return }
                            switch refreshResult {
                            case .success(let refreshedToken):
                                self.requestTicket(
                                    token: refreshedToken,
                                    credential: credential,
                                    baseURL: baseURL,
                                    generation: generation,
                                    mayRefreshToken: false
                                )
                            case .failure(let error):
                                let nsError = error as NSError
                                os_log(
                                    "Remote realtime token refresh failed; domain=%{public}@ code=%{public}ld",
                                    log: AppLog.remote, type: .error, nsError.domain, nsError.code
                                )
                                self.scheduleReconnect()
                            }
                        }
                    }
                case .failure(let error) where error.isMobileConnectionLimit:
                    self.logTicketFailure(error, action: "manage_mobile_connections")
                    self.post(.remoteMobileConnectionLimitReached)
                    self.scheduleReconnect(serverDelayMs: error.retryAfterMs)
                case .failure(let error):
                    self.logTicketFailure(error, action: "reconnect")
                    self.scheduleReconnect(serverDelayMs: error.retryAfterMs)
                case .success(let ticket):
                    do {
                        let url = try ticket.validatedURL(
                            baseURL: baseURL,
                            requestedProjectionVersion: context.projectionVersion
                        )
                        os_log(
                            "Remote realtime ticket accepted; projection=%{public}d",
                            log: AppLog.remote, type: .info, context.projectionVersion.rawValue
                        )
                        self.openSocket(url: url, generation: generation)
                    } catch RemoteRealtimeError.protocolMismatch {
                        DiagnosticLog.record("socket_ticket_rejected reason=protocol_mismatch", category: .remote)
                        self.blockProtocol(reason: .ticketProjectionMismatch)
                    } catch {
                        self.phase = .suspended(4410)
                        self.automaticReconnectBlocked = true
                        self.suspendedCode = 4410
                        os_log("Remote realtime ticket rejected locally", log: AppLog.remote, type: .error)
                    }
                }
            }
        }
    }

    func openSocket(url: URL, generation: Int) {
        let connection = socketFactory(url)
        socket = connection
        phase = .awaitingHello
        connection.resume()
        os_log("Remote realtime socket opened; awaiting_hello=true", log: AppLog.remote, type: .info)
        receiveNext(connection: connection, generation: generation)
    }

    func receiveNext(connection: RemoteWebSocketConnection, generation: Int) {
        connection.receive { [weak self, weak connection] result in
            self?.queue.async {
                guard let self = self, let connection = connection,
                      self.generation == generation, self.socket === connection else { return }
                switch result {
                case .failure(let error):
                    let nsError = error as NSError
                    DiagnosticLog.record("socket_receive_failed code=\(nsError.code) close_code=\(connection.closeCode.rawValue)", category: .remote)
                    os_log(
                        "Remote realtime receive failed; close_code=%{public}d domain=%{public}@ error=%{public}ld",
                        log: AppLog.remote, type: .error,
                        Int(connection.closeCode.rawValue), nsError.domain, nsError.code
                    )
                    self.handleDisconnect(
                        closeCode: connection.closeCode, closeReason: connection.closeReason
                    )
                case .success(let message):
                    var frameBytes = 0
                    do {
                        let data: Data
                        switch message {
                        case .data(let value): data = value
                        case .string(let value): data = Data(value.utf8)
                        @unknown default: throw RemoteRealtimeError.invalidFrame
                        }
                        frameBytes = data.count
                        let limit = max(1, min(self.context?.capabilities.limits.maxWsFrameBytes ?? 65_536, 4_194_304))
                        let frame = try RemoteFrameCodec.decode(data, maximumBytes: limit)
                        try self.handle(frame, rawData: data, generation: generation)
                        self.receiveNext(connection: connection, generation: generation)
                    } catch RemoteRealtimeError.protocolMismatch {
                        os_log("Remote realtime protocol mismatch; phase=%{public}@ bytes=%{public}ld",
                               log: AppLog.remote, type: .error,
                               Self.phaseName(self.phase), frameBytes)
                        self.blockProtocol(reason: .helloProjectionMismatch)
                    } catch {
                        DiagnosticLog.record("socket_frame_rejected reason=invalid_frame bytes=\(frameBytes)", category: .remote)
                        os_log("Remote realtime frame rejected; phase=%{public}@ bytes=%{public}ld error=%{public}@",
                               log: AppLog.remote, type: .error,
                               Self.phaseName(self.phase), frameBytes, String(describing: error))
                        self.disconnectAndReconnect(closeCode: .unsupportedData)
                    }
                }
            }
        }
    }

    func handle(_ frame: RemoteInboundFrame, rawData: Data, generation: Int) throws {
        if phase == .awaitingHello {
            guard case .hello(let hello) = frame else { throw RemoteRealtimeError.invalidFrame }
            try acceptHello(hello, generation: generation)
            return
        }

        switch frame {
        case .hello:
            throw RemoteRealtimeError.invalidFrame
        case .pong(let pong):
            guard pong.id == pendingPingId else { return }
            pendingPingId = nil
            heartbeatTimeoutWork?.cancel()
            heartbeatTimeoutWork = nil
            os_log("Remote realtime heartbeat acknowledged", log: AppLog.remote, type: .debug)
            scheduleHeartbeat(generation: generation)
        case .subscribed(let ack):
            if ack.catalog != true {
                guard let pending = pendingSessionSubscriptions.removeValue(forKey: ack.requestId) else { return }
                if pending.isolated {
                    guard ack.sessions != nil, let failed = ack.failedSessions else {
                        independentSubscriptionsUnavailable = true
                        sendSessionSubscription(sessionId: pending.sessionId, afterSeq: pending.afterSeq)
                        return
                    }
                    if let failure = failed.first(where: { $0.sessionId == pending.sessionId }) {
                        clearSubscriptionState(for: pending.sessionId)
                        os_log("Remote session WebSocket subscription failed; code=%{public}d",
                               log: AppLog.remote, type: .info, failure.code)
                        handleSessionSubscriptionFailure(
                            pending, code: failure.code, reason: failure.reason,
                            retryAfterMs: failure.details?.retryAfterMs
                        )
                        return
                    }
                }
                guard ack.sessions?.contains(where: { $0.sessionId == pending.sessionId }) == true else {
                    clearSubscriptionState(for: pending.sessionId)
                    scheduleSessionSubscriptionRetry(pending, retryAfterMs: nil)
                    return
                }
                markSubscriptionAcknowledged(pending.sessionId)
                DiagnosticLog.record("socket_session_subscribed", category: .remote)
                subscriptionRetryWorks.removeValue(forKey: pending.sessionId)?.cancel()
                subscriptionRetryAttempts.removeValue(forKey: pending.sessionId)
                os_log("Remote session WebSocket subscription acknowledged", log: AppLog.remote, type: .info)
                return
            }
            guard ack.catalog == true, ack.requestId == catalogSubscriptionRequestId else { return }
            phase = .connected
            cancelReadRecovery()
            scheduleStableReset(generation: generation)
            scheduleReconcile(generation: generation)
            post(.remoteReconcileRequested)
            post(.remoteRealtimeConnected)
            os_log("Remote catalog subscribed", log: AppLog.remote, type: .info)
        case .unsubscribed:
            break
        case .invalidation(let kind, let change):
            guard phase == .connected || phase == .subscribingCatalog else { return }
            os_log("Remote realtime invalidation received; kind=%{public}@",
                   log: AppLog.remote, type: .info, String(describing: kind))
            switch kind {
            case .catalog: post(.remoteCatalogChanged, object: change)
            case .device: post(.remoteDeviceChanged)
            case .access: post(.remoteAccessChanged)
            case .command: post(.remoteCommandChanged)
            }
        case .reconnectRequired(let request):
            requiresTokenRefresh = true
            os_log(
                "Remote realtime reconnect requested by server; reason=%{public}@ retry_after_ms=%{public}d",
                log: AppLog.remote, type: .info, request.reason, request.retryAfterMs ?? 0
            )
            scheduleReconnect(serverDelayMs: request.retryAfterMs)
        case .resyncRequired(let request):
            DiagnosticLog.record("socket_resync_required", category: .remote)
            guard phase == .connected else { return }
            clearSubscriptionState(for: request.sessionId)
            subscriptionRetryWorks.removeValue(forKey: request.sessionId)?.cancel()
            pendingSessionSubscriptions = pendingSessionSubscriptions.filter {
                $0.value.sessionId != request.sessionId
            }
            if request.reason == "REPLAY_LIMIT" {
                sessionsAwaitingReplayRecovery.insert(request.sessionId)
            } else {
                sessionsAwaitingReplayRecovery.remove(request.sessionId)
            }
            post(.remoteSessionResyncRequired, object: request)
            os_log("Remote session resync requested; reason=%{public}@", log: AppLog.remote, type: .info, request.reason)
        case .operationError(let error):
            DiagnosticLog.record("socket_operation_failed code=\(error.code)", category: .remote)
            os_log("Remote WebSocket operation error; code=%{public}d",
                   log: AppLog.remote, type: .error, error.code)
            if [4403, 4409, 4410].contains(error.code) {
                automaticReconnectBlocked = true
                phase = .suspended(error.code)
                suspendedCode = error.code
                resetConnection(incrementGeneration: true)
            } else if let requestId = error.requestId,
               let pending = pendingSessionSubscriptions.removeValue(forKey: requestId) {
                clearSubscriptionState(for: pending.sessionId)
                if pending.isolated && [47017, 47019].contains(error.code) {
                    independentSubscriptionsUnavailable = true
                    sendSessionSubscription(sessionId: pending.sessionId, afterSeq: pending.afterSeq)
                } else if [47002, 47003, 47008, 47010, 47011, 47014, 47015].contains(error.code) {
                    handleSessionSubscriptionFailure(
                        pending, code: error.code, reason: error.reason,
                        retryAfterMs: error.retryAfterMs
                    )
                } else {
                    scheduleReconnect(serverDelayMs: error.retryAfterMs)
                }
            } else {
                scheduleReconnect(serverDelayMs: error.retryAfterMs)
            }
        case .sessionEvent:
            guard phase == .connected else {
                os_log("Remote session WebSocket frame dropped; reason=not_connected", log: AppLog.remote, type: .error)
                return
            }
            os_log("Remote session WebSocket frame received; bytes=%{public}ld",
                   log: AppLog.remote, type: .info, rawData.count)
            DiagnosticLog.sampled("socket_frame_received bytes=\(rawData.count) generation=\(generation)", key: .socketFrame)
            post(.remoteSessionEventReceived, object: rawData)
        case .inputPreparationUpdated(let update):
            guard phase == .connected else { return }
            post(.remoteInputPreparationUpdated, object: update)
        case .sessionRead(let receipt):
            // The server can deliver these immediately after hello, before the catalog ack.
            guard phase == .connected || phase == .subscribingCatalog, let context,
                  context.capabilities.capabilities.contains(RemoteReadReceipt.capability) else { return }
            post(.remoteSessionRead, object: (context.scope, receipt))
        case .scheduleHint(let hint):
            guard phase == .connected || phase == .subscribingCatalog else { return }
            post(DesktopScheduleWire.change, object: hint)
        case .sessionDeletionUpdated(let update):
            guard phase == .connected else { return }
            os_log(
                "Remote session deletion update received; state_version=%{public}@",
                log: AppLog.remote, type: .info, update.stateVersion
            )
            post(.remoteSessionDeletionUpdated, object: update)
        case .unknown(let type):
            os_log("Remote realtime frame ignored; type=%{public}@", log: AppLog.remote, type: .debug, type)
        }
    }

    func acceptHello(_ hello: RemoteSocketHello, generation: Int) throws {
        os_log(
            "Remote realtime hello received; protocol=%{public}d projection=%{public}d heartbeat_interval=%{public}d heartbeat_timeout=%{public}d",
            log: AppLog.remote, type: .info, hello.protocolVersion,
            hello.projectionVersion ?? 0, hello.heartbeatIntervalSeconds,
            hello.heartbeatTimeoutSeconds
        )
        guard let expectedProjection = context?.projectionVersion,
              hello.type == "hello", hello.protocolVersion == 1,
              Self.matchesProjection(hello.projectionVersion, expected: expectedProjection) else {
            throw RemoteRealtimeError.protocolMismatch
        }
        guard
              !hello.connectionId.isEmpty, !hello.connectionGeneration.isEmpty,
              (1...300).contains(hello.heartbeatIntervalSeconds),
              hello.heartbeatTimeoutSeconds > hello.heartbeatIntervalSeconds,
              hello.heartbeatTimeoutSeconds <= 900,
              RemoteISO8601.date(from: hello.revalidateAt) != nil else {
            throw RemoteRealtimeError.protocolMismatch
        }
        phase = .subscribingCatalog
        catalogSubscriptionRequestId = Self.requestId(prefix: "sub_catalog")
        heartbeatInterval = TimeInterval(hello.heartbeatIntervalSeconds)
        heartbeatTimeout = TimeInterval(hello.heartbeatTimeoutSeconds)
        scheduleHeartbeat(generation: generation)
        send(
            RemoteCatalogSubscribeFrame(requestId: catalogSubscriptionRequestId!),
            generation: generation
        )
        os_log("Remote catalog subscription sent", log: AppLog.remote, type: .info)
    }

    static func matchesProjection(_ received: Int?, expected: RemoteProjectionVersion) -> Bool {
        if expected == .v1 { return received == nil || received == RemoteProjectionVersion.v1.rawValue }
        return received == expected.rawValue
    }

    func scheduleHeartbeat(generation: Int) {
        heartbeatWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == generation, self.isActive else { return }
            let pingId = Self.requestId(prefix: "ping")
            self.pendingPingId = pingId
            self.send(RemotePingFrame(id: pingId), generation: generation)
            os_log("Remote realtime heartbeat sent", log: AppLog.remote, type: .debug)
            self.scheduleHeartbeatTimeout(generation: generation, timeout: self.heartbeatTimeout)
        }
        heartbeatWork = work
        queue.asyncAfter(deadline: .now() + max(1, heartbeatInterval), execute: work)
    }

    func scheduleHeartbeatTimeout(generation: Int, timeout: TimeInterval) {
        heartbeatTimeoutWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == generation, self.pendingPingId != nil else { return }
            os_log("Remote realtime heartbeat timed out", log: AppLog.remote, type: .error)
            self.disconnectAndReconnect(closeCode: .goingAway)
        }
        heartbeatTimeoutWork = work
        queue.asyncAfter(deadline: .now() + max(2, timeout), execute: work)
    }

    func scheduleStableReset(generation: Int) {
        stableConnectionWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == generation, self.phase == .connected else { return }
            self.retryAttempt = 0
            os_log("Remote realtime connection stabilized", log: AppLog.remote, type: .debug)
        }
        stableConnectionWork = work
        queue.asyncAfter(deadline: .now() + 30, execute: work)
    }

    // HTTP can recover before the socket. Keep the work item across backoff attempts so
    // a prolonged outage triggers just one check, followed by a fresh check on subscription.
    func scheduleReadRecovery(scope: RemoteOwnerScope, generation: Int) {
        guard readRecoveryWork == nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.generation == generation, self.context?.scope == scope,
                  self.isActive, self.networkAvailable, !self.automaticReconnectBlocked,
                  self.phase != .connected else { return }
            self.post(.remoteReadRecoveryRequested, object: scope)
        }
        readRecoveryWork = work
        queue.asyncAfter(deadline: .now() + 5, execute: work)
    }

    func cancelReadRecovery() {
        readRecoveryWork?.cancel()
        readRecoveryWork = nil
    }

    func scheduleReconcile(generation: Int) {
        reconcileWork?.cancel()
        let configured = context?.capabilities.limits.reconcileIntervalSeconds ?? 30
        let base = Double(max(30, min(configured, 60)))
        let delay = base * (0.9 + 0.2 * max(0, min(randomUnit(), 1)))
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == generation, self.phase == .connected, self.isActive else { return }
            self.post(.remoteReconcileRequested)
            self.scheduleReconcile(generation: generation)
        }
        reconcileWork = work
        queue.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func sendWhenConnected<Value: Encodable>(_ value: Value) {
        queue.async { [weak self] in
            guard let self = self, self.phase == .connected else { return }
            self.send(value, generation: self.generation)
        }
    }

    func send<Value: Encodable>(_ value: Value, generation: Int) {
        guard let socket = socket else {
            os_log("Remote realtime frame send skipped; reason=missing_socket phase=%{public}@",
                   log: AppLog.remote, type: .error, Self.phaseName(phase))
            return
        }
        do {
            let message = try RemoteFrameCodec.encode(value)
            socket.send(message) { [weak self, weak socket] error in
                guard let error = error else { return }
                self?.queue.async {
                    guard let self = self, let socket = socket,
                          self.generation == generation, self.socket === socket else { return }
                    let nsError = error as NSError
                    os_log(
                        "Remote realtime frame send failed; phase=%{public}@ close_code=%{public}d domain=%{public}@ error=%{public}ld",
                        log: AppLog.remote, type: .error, Self.phaseName(self.phase),
                        Int(socket.closeCode.rawValue), nsError.domain, nsError.code
                    )
                    self.handleDisconnect(closeCode: socket.closeCode, closeReason: socket.closeReason)
                }
            }
        } catch {
            os_log("Remote realtime frame encoding failed; phase=%{public}@ error=%{public}@",
                   log: AppLog.remote, type: .error,
                   Self.phaseName(phase), String(describing: error))
            disconnectAndReconnect(closeCode: .unsupportedData)
        }
    }

    func handleDisconnect(
        closeCode: URLSessionWebSocketTask.CloseCode, closeReason: Data? = nil
    ) {
        let rawCode = Int(closeCode.rawValue)
        DiagnosticLog.record("socket_disconnect code=\(rawCode)", category: .remote)
        let reason = closeReason.flatMap { String(data: $0, encoding: .utf8) }
        let manuallyDisconnected = rawCode == 4409 && reason == "mobile_connection_disconnected"
        if rawCode == 4401 { requiresTokenRefresh = true }
        if [4403, 4409, 4410].contains(rawCode) {
            automaticReconnectBlocked = true
            suspendedCode = rawCode
            if manuallyDisconnected {
                manualDisconnectPaused = true
            }
            if rawCode == 4403, let scope = context?.scope {
                restrictedCache?.clearRemoteData(scope: scope)
            }
            resetConnection(incrementGeneration: true)
            phase = .suspended(rawCode)
            if rawCode == 4403 {
                post(.remoteAccessChanged)
                post(.remoteReconcileRequested)
            }
            if manuallyDisconnected {
                post(.remoteMobileConnectionDisconnected)
            }
            os_log(
                "Remote realtime reconnect suspended; close_code=%{public}d classification=%{public}@",
                log: AppLog.remote, type: .info, rawCode,
                manuallyDisconnected ? "manual_disconnect" : "security_pause"
            )
            return
        }
        os_log("Remote realtime disconnected; close_code=%{public}d", log: AppLog.remote, type: .info, rawCode)
        disconnectAndReconnect(closeCode: .goingAway)
    }

    func disconnectAndReconnect(closeCode: URLSessionWebSocketTask.CloseCode) {
        socket?.cancel(with: closeCode)
        socket = nil
        cancelConnectionTimers()
        scheduleReconnect()
    }

    func scheduleReconnect(serverDelayMs: Int? = nil) {
        socket?.cancel(with: .goingAway)
        socket = nil
        cancelConnectionTimers()
        clearAllSubscriptionStates()
        reconnectWork?.cancel()
        guard isActive, !automaticReconnectBlocked else { return }
        guard networkAvailable else {
            phase = .waitingForNetwork
            return
        }
        let delay = RemoteReconnectPolicy.delay(
            attempt: retryAttempt,
            randomUnit: randomUnit(),
            serverDelayMs: serverDelayMs
        )
        DiagnosticLog.record("socket_reconnect attempt=\(retryAttempt) delay_ms=\(Int(delay * 1_000))", category: .remote)
        retryAttempt = min(retryAttempt + 1, 30)
        phase = .backoff
        let expectedGeneration = generation
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.generation == expectedGeneration, self.isActive else { return }
            self.reconnectWork = nil
            self.beginConnection()
        }
        reconnectWork = work
        queue.asyncAfter(deadline: .now() + delay, execute: work)
        os_log(
            "Remote realtime reconnect scheduled; attempt=%{public}d delay_ms=%{public}d server_delay_ms=%{public}d",
            log: AppLog.remote, type: .info, retryAttempt,
            Int(delay * 1_000), serverDelayMs ?? 0
        )
    }

    func handleNetworkChange(_ available: Bool) {
        let wasAvailable = networkAvailable
        networkAvailable = available
        if wasAvailable != available {
            DiagnosticLog.record("network_change available=\(available)", category: .remote)
            os_log("Remote realtime network changed; available=%{public}@",
                   log: AppLog.remote, type: .info, available ? "true" : "false")
        }
        guard isActive else { return }
        guard protocolBlockKey == nil else { return }
        if !available {
            resetConnection(incrementGeneration: true)
            phase = .waitingForNetwork
            os_log("Remote realtime waiting for network", log: AppLog.remote, type: .debug)
        } else if !wasAvailable, !automaticReconnectBlocked {
            beginConnection()
        }
    }

    func resetConnection(incrementGeneration: Bool) {
        cancelReadRecovery()
        if incrementGeneration { generation += 1 }
        reconnectWork?.cancel()
        reconnectWork = nil
        socket?.cancel(with: .goingAway)
        socket = nil
        cancelConnectionTimers()
        catalogSubscriptionRequestId = nil
        pendingSessionSubscriptions.removeAll()
        clearAllSubscriptionStates()
        sessionsAwaitingReplayRecovery.removeAll()
        for work in subscriptionRetryWorks.values { work.cancel() }
        subscriptionRetryWorks.removeAll()
        subscriptionRetryAttempts.removeAll()
        independentSubscriptionsUnavailable = false
    }

    func cancelConnectionTimers() {
        heartbeatWork?.cancel()
        heartbeatTimeoutWork?.cancel()
        stableConnectionWork?.cancel()
        reconcileWork?.cancel()
        heartbeatWork = nil
        heartbeatTimeoutWork = nil
        stableConnectionWork = nil
        reconcileWork = nil
        pendingPingId = nil
    }

    func cancelScheduledWork() {
        cancelReadRecovery()
        reconnectWork?.cancel()
        reconnectWork = nil
        cancelConnectionTimers()
    }

    func post(_ name: Notification.Name, object: Any? = nil) {
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: name, object: object)
        }
    }

    func blockProtocol(reason: RemoteProtocolBlockReason) {
        guard let context = context else { return }
        automaticReconnectBlocked = true
        protocolBlockKey = ProtocolBlockKey(
            apiHost: Self.apiHostKey(baseURL),
            scope: context.scope,
            projectionVersion: context.projectionVersion
        )
        suspendedCode = 47009
        resetConnection(incrementGeneration: true)
        phase = .protocolBlocked
        os_log("Remote protocol blocked; reason=%{public}@",
               log: AppLog.remote, type: .error, reason.rawValue)
        post(.remoteProtocolBlocked, object: reason)
    }

    func logTicketFailure(_ error: RemoteAPIError, action: String) {
        switch error {
        case .server(let status, let code, _, let details):
            os_log(
                "Remote realtime ticket failed; kind=server status=%{public}d code=%{public}d reason=%{public}@ retryable=%{public}@ retry_after_ms=%{public}d action=%{public}@",
                log: AppLog.remote, type: .error, status, code,
                details?.reason ?? "none", details?.retryable == true ? "true" : "false",
                details?.retryAfterMs ?? 0, action
            )
        case .transport(let urlError):
            os_log(
                "Remote realtime ticket failed; kind=transport code=%{public}ld action=%{public}@",
                log: AppLog.remote, type: .error, urlError.errorCode, action
            )
        default:
            os_log("Remote realtime ticket failed; kind=%{public}@ action=%{public}@",
                   log: AppLog.remote, type: .error,
                   String(describing: error), action)
        }
    }

    static func phaseName(_ phase: RemoteRealtimePhase) -> String {
        switch phase {
        case .inactive: return "inactive"
        case .waitingForNetwork: return "waiting_for_network"
        case .requestingTicket: return "requesting_ticket"
        case .awaitingHello: return "awaiting_hello"
        case .subscribingCatalog: return "subscribing_catalog"
        case .connected: return "connected"
        case .backoff: return "backoff"
        case .protocolBlocked: return "protocol_blocked"
        case .suspended(let code): return "suspended_\(code)"
        }
    }

    static func apiHostKey(_ url: URL?) -> String {
        guard let url = url else { return "invalid" }
        return "\(url.scheme?.lowercased() ?? "")://\(url.host?.lowercased() ?? ""):\(url.port ?? 443)"
    }

    static func requestId(prefix: String) -> String {
        "\(prefix)_\(UUID().uuidString.lowercased())"
    }
}
