import Foundation
import os.log

protocol RemoteDeviceSnapshotStoring: AnyObject {
    func replaceDeviceSnapshot(_ list: RemoteDesktopList, scope: RemoteOwnerScope)
    func loadDeviceSnapshot(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteDesktopDevice], RemoteStoreError>) -> Void
    )
}

extension RemoteDeviceSnapshotStoring {
    func loadDeviceSnapshot(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteDesktopDevice], RemoteStoreError>) -> Void
    ) {
        completion(.success([]))
    }
}

final class RemoteDeviceService {
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    private let store: RemoteDeviceSnapshotStoring?
    private var generation = 0
    private var refreshEpoch = 0
    private var activeRefresh: URLSessionDataTask?
    private var accessRequestIdsByDevice: [String: String] = [:]
    private var automaticAccessSuppressedDeviceIds: Set<String> = []

    init(api: RemoteAPIClient, auth: RemoteAuthenticating, store: RemoteDeviceSnapshotStoring? = nil) {
        self.api = api
        self.auth = auth
        self.store = store
    }

    #if !REMOTE_UNIT_TESTS
    convenience init() {
        self.init(api: RemoteAPIClient.shared, auth: RemoteAuthService.shared, store: RemoteStore.shared)
    }
    #endif

    func invalidate() {
        generation += 1
        refreshEpoch += 1
        activeRefresh?.cancel()
        activeRefresh = nil
        accessRequestIdsByDevice.removeAll()
        automaticAccessSuppressedDeviceIds.removeAll()
    }

    func fetchDevices(
        for user: LoginUser,
        capabilities: RemoteCapabilities,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteDesktopList, Error>) -> Void
    ) {
        refreshEpoch += 1
        let epoch = refreshEpoch
        let currentGeneration = generation
        activeRefresh?.cancel()
        withContext(for: user, localDevice: localDevice) { [weak self] context in
            guard let self = self, self.isCurrent(currentGeneration, epoch: epoch) else { return }
            switch context {
            case .failure(let error): completion(.failure(error))
            case .success(let value):
                self.fetchDevicePage(
                    context: value,
                    user: user,
                    capabilities: capabilities,
                    generation: currentGeneration,
                    epoch: epoch,
                    mayRefreshToken: true,
                    initializeAccess: true,
                    cursor: nil,
                    accumulatedItems: [],
                    seenCursors: [],
                    completion: { [weak self] result in
                        guard let self = self, self.isCurrent(currentGeneration, epoch: epoch) else { return }
                        if case .success(let list) = result,
                           let registration = localDevice.registration {
                            self.store?.replaceDeviceSnapshot(
                                list,
                                scope: RemoteOwnerScope(
                                    userId: registration.userId,
                                    scopeKey: registration.scopeKey,
                                    mobileDeviceId: registration.deviceId,
                                    syncTarget: registration.syncTarget
                                )
                            )
                        }
                        completion(result)
                    }
                )
            }
        }
    }

    func requestAccess(
        to deviceId: String,
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteAccessRequest, Error>) -> Void
    ) {
        let requestId = accessRequestIdsByDevice[deviceId] ?? UUID().uuidString.lowercased()
        accessRequestIdsByDevice[deviceId] = requestId
        automaticAccessSuppressedDeviceIds.remove(deviceId)
        let currentGeneration = generation
        executeAuthorized(
            for: user,
            localDevice: localDevice,
            generation: currentGeneration,
            operation: { [weak self] context, callback in
                self?.submitAccessRequest(deviceId: deviceId, requestId: requestId, context: context, completion: callback)
            }
        ) { [weak self] (result: Result<RemoteAccessRequest, Error>) in
            guard let self = self, self.generation == currentGeneration else { return }
            if case .success(let request) = result { self.updateRequestTracking(request) }
            completion(result)
        }
    }

    func queryAccess(
        requestId: String,
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteAccessRequest, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user,
            localDevice: localDevice,
            generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self = self else { return }
                self.api.get(
                    path: "/api/remote/v1/access-requests/\(self.encodedPathSegment(requestId))",
                    accessToken: context.token,
                    deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { [weak self] (result: Result<RemoteAccessRequest, Error>) in
            guard let self = self, self.generation == currentGeneration else { return }
            if case .success(let request) = result { self.updateRequestTracking(request) }
            completion(result)
        }
    }

    func revoke(
        grantId: String,
        deviceId: String,
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<Void, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user,
            localDevice: localDevice,
            generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self = self else { return }
                self.api.post(
                    path: "/api/remote/v1/grants/\(self.encodedPathSegment(grantId))/revoke",
                    body: RemoteEmptyBody(),
                    accessToken: context.token,
                    deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { [weak self] (result: Result<RemoteGrantStatus, Error>) in
            guard let self = self, self.generation == currentGeneration else { return }
            if case .success = result {
                self.accessRequestIdsByDevice.removeValue(forKey: deviceId)
                self.automaticAccessSuppressedDeviceIds.insert(deviceId)
            }
            completion(result.map { _ in () })
        }
    }

    func retire(
        deviceId: String,
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<Void, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user,
            localDevice: localDevice,
            generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self = self else { return }
                self.api.post(
                    path: "/api/remote/v1/devices/\(self.encodedPathSegment(deviceId))/retire",
                    body: RemoteEmptyBody(),
                    accessToken: context.token,
                    deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { [weak self] (result: Result<RemoteDeviceRetirement, Error>) in
            guard let self = self, self.generation == currentGeneration else { return }
            if case .success = result {
                self.accessRequestIdsByDevice.removeValue(forKey: deviceId)
                self.automaticAccessSuppressedDeviceIds.insert(deviceId)
            }
            completion(result.map { _ in () })
        }
    }

    func fetchConnections(
        for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteDeviceConnectionList, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user, localDevice: localDevice, generation: currentGeneration,
            operation: { [weak self] context, callback in
                self?.api.get(
                    path: "/api/remote/v2/device-connections",
                    accessToken: context.token, deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }, completion: completion
        )
    }

    func removeConnection(
        deviceId: String, request: RemoteDeviceConnectionOperationRequest,
        for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteDeviceConnectionOperation, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user, localDevice: localDevice, generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self else { return }
                self.api.post(
                    path: "/api/remote/v2/devices/\(self.encodedPathSegment(deviceId))/connection/remove",
                    body: request, accessToken: context.token,
                    deviceCredential: context.credential,
                    syncTarget: context.syncTarget, completion: callback
                )
            }
        ) { (result: Result<RemoteDeviceConnectionOperation, Error>) in
            completion(result.flatMap { operation in
                guard operation.requestId == request.requestId,
                      operation.deviceId == deviceId else {
                    os_log(
                        "Remote desktop connection receipt rejected; reason=identity_mismatch",
                        log: AppLog.remote, type: .error
                    )
                    return .failure(RemoteDeviceServiceError.invalidOperationResponse)
                }
                return .success(operation)
            })
        }
    }

    func fetchConnectionOperation(
        requestId: String, for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteDeviceConnectionOperation, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user, localDevice: localDevice, generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self else { return }
                self.api.get(
                    path: "/api/remote/v2/device-connection-operations/\(self.encodedPathSegment(requestId))",
                    accessToken: context.token, deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { (result: Result<RemoteDeviceConnectionOperation, Error>) in
            completion(result.flatMap { operation in
                guard operation.requestId == requestId else {
                    os_log(
                        "Remote desktop connection receipt rejected; reason=request_mismatch",
                        log: AppLog.remote, type: .error
                    )
                    return .failure(RemoteDeviceServiceError.invalidOperationResponse)
                }
                return .success(operation)
            })
        }
    }

    func fetchMobileConnections(
        for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteMobileConnectionSnapshot, Error>) -> Void
    ) {
        fetchMobileConnectionPage(
            cursor: nil, accumulated: [], seenCursors: [],
            for: user, localDevice: localDevice, generation: generation,
            completion: completion
        )
    }

    func disconnectMobileConnection(
        targetDeviceId: String, request: RemoteMobileConnectionDisconnectRequest,
        for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteMobileConnectionOperation, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user, localDevice: localDevice, generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self else { return }
                self.api.post(
                    path: "/api/remote/v1/mobile-connections/\(self.encodedPathSegment(targetDeviceId))/disconnect",
                    body: request, accessToken: context.token,
                    deviceCredential: context.credential,
                    syncTarget: context.syncTarget, completion: callback
                )
            }
        ) { (result: Result<RemoteMobileConnectionOperation, Error>) in
            completion(result.flatMap { operation in
                guard operation.requestId == request.requestId,
                      operation.deviceId == targetDeviceId else {
                    os_log(
                        "Remote mobile connection receipt rejected; reason=identity_mismatch",
                        log: AppLog.remote, type: .error
                    )
                    return .failure(RemoteDeviceServiceError.invalidOperationResponse)
                }
                return .success(operation)
            })
        }
    }

    func fetchMobileConnectionOperation(
        requestId: String, for user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteMobileConnectionOperation, Error>) -> Void
    ) {
        let currentGeneration = generation
        executeAuthorized(
            for: user, localDevice: localDevice, generation: currentGeneration,
            operation: { [weak self] context, callback in
                guard let self else { return }
                self.api.get(
                    path: "/api/remote/v1/mobile-connection-operations/\(self.encodedPathSegment(requestId))",
                    accessToken: context.token, deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { (result: Result<RemoteMobileConnectionOperation, Error>) in
            completion(result.flatMap { operation in
                guard operation.requestId == requestId else {
                    os_log(
                        "Remote mobile connection receipt rejected; reason=request_mismatch",
                        log: AppLog.remote, type: .error
                    )
                    return .failure(RemoteDeviceServiceError.invalidOperationResponse)
                }
                return .success(operation)
            })
        }
    }

    private func fetchMobileConnectionPage(
        cursor: String?, accumulated: [RemoteMobileConnection], seenCursors: Set<String>,
        for user: LoginUser, localDevice: RemoteLocalDeviceIdentity, generation: Int,
        completion: @escaping (Result<RemoteMobileConnectionSnapshot, Error>) -> Void
    ) {
        var query = [URLQueryItem(name: "limit", value: "50")]
        if let cursor { query.append(.init(name: "cursor", value: cursor)) }
        executeAuthorized(
            for: user, localDevice: localDevice, generation: generation,
            operation: { [weak self] context, callback in
                self?.api.get(
                    path: "/api/remote/v1/mobile-connections", queryItems: query,
                    accessToken: context.token, deviceCredential: context.credential,
                    syncTarget: context.syncTarget,
                    completion: callback
                )
            }
        ) { [weak self] (result: Result<RemoteMobileConnectionSnapshot, Error>) in
            guard let self, self.generation == generation else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let page):
                let items = accumulated + page.items
                guard items.count <= 500 else {
                    completion(.failure(RemoteDeviceServiceError.invalidPagination)); return
                }
                if let next = page.nextCursor, !next.isEmpty {
                    guard !seenCursors.contains(next) else {
                        completion(.failure(RemoteDeviceServiceError.invalidPagination)); return
                    }
                    var updated = seenCursors
                    updated.insert(next)
                    self.fetchMobileConnectionPage(
                        cursor: next, accumulated: items, seenCursors: updated,
                        for: user, localDevice: localDevice, generation: generation,
                        completion: completion
                    )
                } else {
                    completion(.success(RemoteMobileConnectionSnapshot(
                        limitScope: page.limitScope, limit: page.limit, used: page.used,
                        counts: page.counts, presenceAvailable: page.presenceAvailable,
                        managementAvailable: page.managementAvailable,
                        serverTime: page.serverTime, revision: page.revision,
                        currentDevice: page.currentDevice, items: items, nextCursor: nil
                    )))
                }
            }
        }
    }

    private func fetchDevicePage(
        context: AuthorizedContext,
        user: LoginUser,
        capabilities: RemoteCapabilities,
        generation: Int,
        epoch: Int,
        mayRefreshToken: Bool,
        initializeAccess: Bool,
        cursor: String?,
        accumulatedItems: [RemoteDesktopDevice],
        seenCursors: Set<String>,
        completion: @escaping (Result<RemoteDesktopList, Error>) -> Void
    ) {
        var queryItems = [URLQueryItem(name: "kind", value: "desktop"), URLQueryItem(name: "limit", value: "100"),
                          RemoteHistoryQuery.coverage]
        if let cursor = cursor {
            queryItems.append(URLQueryItem(name: "cursor", value: cursor))
        }
        activeRefresh = api.get(
            path: "/api/remote/v1/devices",
            queryItems: queryItems,
            accessToken: context.token,
            deviceCredential: context.credential,
            syncTarget: context.syncTarget
        ) { [weak self] (result: Result<RemoteDesktopList, RemoteAPIError>) in
            guard let self = self, self.isCurrent(generation, epoch: epoch) else { return }
            self.activeRefresh = nil
            switch result {
            case .failure(let error) where mayRefreshToken && error.isUnauthorized:
                os_log("Remote device list token rejected; refreshing once", log: AppLog.remote, type: .info)
                self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                    guard let self = self, self.isCurrent(generation, epoch: epoch) else { return }
                    switch refreshResult {
                    case .success(let token):
                        self.fetchDevicePage(
                            context: AuthorizedContext(
                                token: token,
                                credential: context.credential,
                                syncTarget: context.syncTarget
                            ),
                            user: user,
                            capabilities: capabilities,
                            generation: generation,
                            epoch: epoch,
                            mayRefreshToken: false,
                            initializeAccess: initializeAccess,
                            cursor: cursor,
                            accumulatedItems: accumulatedItems,
                            seenCursors: seenCursors,
                            completion: completion
                        )
                    case .failure(let error): completion(.failure(error))
                    }
                }
            case .failure(let error): completion(.failure(error))
            case .success(let list):
                let allItems = accumulatedItems + list.items
                let itemBudget = max(100, min(capabilities.limits.maxRegisteredDesktops, 1_000))
                guard allItems.count <= itemBudget else {
                    completion(.failure(RemoteDeviceServiceError.invalidPagination))
                    return
                }
                if let nextCursor = list.nextCursor, !nextCursor.isEmpty {
                    guard !seenCursors.contains(nextCursor) else {
                        completion(.failure(RemoteDeviceServiceError.invalidPagination))
                        return
                    }
                    var updatedCursors = seenCursors
                    updatedCursors.insert(nextCursor)
                    self.fetchDevicePage(
                        context: context,
                        user: user,
                        capabilities: capabilities,
                        generation: generation,
                        epoch: epoch,
                        mayRefreshToken: mayRefreshToken,
                        initializeAccess: initializeAccess,
                        cursor: nextCursor,
                        accumulatedItems: allItems,
                        seenCursors: updatedCursors,
                        completion: completion
                    )
                    return
                }
                let completeList = RemoteDesktopList(
                    items: allItems,
                    nextCursor: nil,
                    quota: list.quota,
                    serverTime: list.serverTime
                )
                if initializeAccess {
                    self.initializeAutomaticAccess(
                        in: completeList,
                        user: user,
                        capabilities: capabilities,
                        context: context,
                        generation: generation,
                        epoch: epoch,
                        completion: completion
                    )
                } else {
                    completion(.success(completeList))
                }
            }
        }
    }

    private func initializeAutomaticAccess(
        in list: RemoteDesktopList,
        user: LoginUser,
        capabilities: RemoteCapabilities,
        context: AuthorizedContext,
        generation: Int,
        epoch: Int,
        completion: @escaping (Result<RemoteDesktopList, Error>) -> Void
    ) {
        let startedAt = ProcessInfo.processInfo.systemUptime
        let serverSupportsAutomaticAccess = capabilities.capabilities.contains("same_account_access")
        let candidates = list.items.filter {
            $0.grant == nil && $0.remoteEnabled && $0.supportsAutomaticAccess
                && serverSupportsAutomaticAccess && !automaticAccessSuppressedDeviceIds.contains($0.deviceId)
        }
        RemoteSyncDiagnostics.record("automatic_access_start epoch=\(epoch) devices=\(list.items.count) candidates=\(candidates.count)")
        guard !candidates.isEmpty else {
            completion(.success(list))
            return
        }

        var remaining = candidates.count
        var approvedAny = false
        for device in candidates {
            let requestId = accessRequestIdsByDevice[device.deviceId] ?? UUID().uuidString.lowercased()
            accessRequestIdsByDevice[device.deviceId] = requestId
            submitAccessRequest(deviceId: device.deviceId, requestId: requestId, context: context) { [weak self] result in
                guard let self = self, self.isCurrent(generation, epoch: epoch) else { return }
                if case .success(let request) = result {
                    self.updateRequestTracking(request)
                    approvedAny = approvedAny || request.status == "approved"
                }
                remaining -= 1
                let status: String
                switch result {
                case .success(let request):
                    status = ["approved", "pending", "rejected", "expired"].contains(request.status)
                        ? request.status : "unknown"
                case .failure: status = "failed"
                }
                RemoteSyncDiagnostics.record("automatic_access_result epoch=\(epoch) remaining=\(remaining) status=\(status) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                guard remaining == 0 else { return }
                RemoteSyncDiagnostics.record("automatic_access_finished epoch=\(epoch) refetch=\(approvedAny) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                if approvedAny {
                    self.fetchDevicePage(
                        context: context,
                        user: user,
                        capabilities: capabilities,
                        generation: generation,
                        epoch: epoch,
                        mayRefreshToken: false,
                        initializeAccess: false,
                        cursor: nil,
                        accumulatedItems: [],
                        seenCursors: [],
                        completion: completion
                    )
                } else {
                    completion(.success(list))
                }
            }
        }
    }

    private func submitAccessRequest(
        deviceId: String,
        requestId: String,
        context: AuthorizedContext,
        completion: @escaping (Result<RemoteAccessRequest, RemoteAPIError>) -> Void
    ) {
        api.post(
            path: "/api/remote/v1/devices/\(encodedPathSegment(deviceId))/access-requests",
            body: RemoteAccessRequestBody(requestId: requestId, permissions: ["sessions:read", "sessions:control"]),
            accessToken: context.token,
            deviceCredential: context.credential,
            syncTarget: context.syncTarget,
            completion: completion
        )
    }

    private func executeAuthorized<Response: Decodable>(
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        generation: Int,
        operation: @escaping (AuthorizedContext, @escaping (Result<Response, RemoteAPIError>) -> Void) -> Void,
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        withContext(for: user, localDevice: localDevice) { [weak self] contextResult in
            guard let self = self, self.generation == generation else { return }
            switch contextResult {
            case .failure(let error): completion(.failure(error))
            case .success(let context):
                operation(context) { [weak self] result in
                    guard let self = self, self.generation == generation else { return }
                    guard case .failure(let error) = result, error.isUnauthorized else {
                        completion(result.mapError { $0 as Error })
                        return
                    }
                    os_log("Remote device operation token rejected; refreshing once", log: AppLog.remote, type: .info)
                    self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                        guard let self = self, self.generation == generation else { return }
                        switch refreshResult {
                        case .failure(let error): completion(.failure(error))
                        case .success(let token):
                            operation(AuthorizedContext(
                                token: token,
                                credential: context.credential,
                                syncTarget: context.syncTarget
                            )) { [weak self] retryResult in
                                guard let self = self, self.generation == generation else { return }
                                completion(retryResult.mapError { $0 as Error })
                            }
                        }
                    }
                }
            }
        }
    }

    private func withContext(
        for user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<AuthorizedContext, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteDeviceServiceError.bootstrapIncomplete))
            return
        }
        auth.accessToken(for: user) { result in
            completion(result.map {
                AuthorizedContext(
                    token: $0,
                    credential: credential,
                    syncTarget: localDevice.registration?.syncTarget
                )
            })
        }
    }

    private func updateRequestTracking(_ request: RemoteAccessRequest) {
        switch request.status {
        case "pending": accessRequestIdsByDevice[request.deviceId] = request.requestId
        case "approved", "rejected", "expired": accessRequestIdsByDevice.removeValue(forKey: request.deviceId)
        default: break
        }
    }

    private func isCurrent(_ expectedGeneration: Int, epoch: Int) -> Bool {
        generation == expectedGeneration && refreshEpoch == epoch
    }

    private func encodedPathSegment(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    private struct AuthorizedContext {
        let token: String
        let credential: String
        let syncTarget: RemoteSyncTarget?
    }
}

enum RemoteDeviceServiceError: LocalizedError {
    case bootstrapIncomplete
    case invalidPagination
    case invalidOperationResponse

    var errorDescription: String? {
        switch self {
        case .bootstrapIncomplete: return L10n.source("服务尚未就绪，请稍后重试。")
        case .invalidPagination: return L10n.source("电脑列表分页异常，请稍后重试。")
        case .invalidOperationResponse: return L10n.source("连接操作回执异常，请刷新后重试。")
        }
    }
}
