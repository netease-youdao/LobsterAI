import Foundation
import os.log

enum RemoteHistoryQuery {
    static let coverage = URLQueryItem(name: "historyCoverage", value: "1")
    static let anchor = URLQueryItem(name: "historyAnchor", value: "1")
}

enum RemoteSessionServiceError: LocalizedError {
    case bootstrapIncomplete
    case invalidIdentifier
    case fileUploadUnavailable
    case fileTypeNotAllowed
    case fileLimitExceeded
    case invalidUploadReceipt
    case artifactDownloadUnavailable
    case attachmentDownloadUnavailable
    case contentChanged

    var errorDescription: String? {
        switch self {
        case .bootstrapIncomplete: return L10n.source("服务尚未就绪，请稍后重试。")
        case .invalidIdentifier: return L10n.source("会话标识无效，请刷新后重试。")
        case .fileUploadUnavailable: return L10n.source("当前环境尚未开启附件上传。")
        case .fileTypeNotAllowed: return L10n.source("所选附件类型暂不支持。")
        case .fileLimitExceeded: return L10n.source("附件数量、大小或上传额度超过当前限制。")
        case .invalidUploadReceipt: return L10n.source("附件上传状态异常，请重新选择后重试。")
        case .artifactDownloadUnavailable: return L10n.source("该产物当前不可下载。")
        case .attachmentDownloadUnavailable: return L10n.source("该历史附件当前不可下载。")
        case .contentChanged: return L10n.source("会话内容已更新，请重新打开。")
        }
    }
}

// Main-queue scheduler shared by all catalog pages (history, recent and agent groups).
/// Main-thread queue for one remote session. Backoff frees a slot for other images.
final class RemoteThumbnailQueue<Value> {
    typealias Completion = (Result<Value, Error>) -> Void
    private struct Request {
        let start: (@escaping Completion) -> Void
        var listeners: [Completion]
        var retries = 0
    }

    private let schedule: (TimeInterval, @escaping () -> Void) -> Void
    private var requests: [String: Request] = [:]
    private var pending: [String] = []
    private var active = 0
    private var generation = 0

    init(schedule: @escaping (TimeInterval, @escaping () -> Void) -> Void = { delay, work in
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }) {
        self.schedule = schedule
    }

    func enqueue(key: String, start: @escaping (@escaping Completion) -> Void, completion: @escaping Completion) {
        if requests[key] != nil {
            requests[key]?.listeners.append(completion)
            return
        }
        requests[key] = Request(start: start, listeners: [completion])
        pending.append(key)
        pump()
    }

    func cancel() {
        generation += 1
        requests.removeAll()
        pending.removeAll()
        active = 0
    }

    private func pump() {
        let expected = generation
        while active < 2, !pending.isEmpty {
            let key = pending.removeFirst()
            guard let request = requests[key] else { continue }
            active += 1
            request.start { [weak self] result in
                guard let self, self.generation == expected else { return }
                self.active -= 1
                if case .failure(let error) = result,
                   let delay = self.retryDelay(error, attempt: request.retries) {
                    self.requests[key]?.retries += 1
                    self.schedule(delay) { [weak self] in
                        guard let self, self.generation == expected else { return }
                        self.pending.append(key)
                        self.pump()
                    }
                } else {
                    self.requests.removeValue(forKey: key)?.listeners.forEach { $0(result) }
                }
                self.pump()
            }
        }
    }

    private func retryDelay(_ error: Error, attempt: Int) -> TimeInterval? {
        let delays: [TimeInterval] = [1, 3, 5]
        guard attempt < delays.count else { return nil }
        switch error {
        case let RemoteAPIError.server(status, _, _, details) where status == 408 || status == 429 || (500...599).contains(status):
            return max(delays[attempt], Double(details?.retryAfterMs ?? 0) / 1_000)
        case let RemoteAPIError.transport(cause) where cause.code != .cancelled:
            return delays[attempt]
        default:
            return nil
        }
    }
}

// Only idempotent list reads are retried; command submission is never replayed here.
final class RemoteCatalogRequestQueue<Value> {
    typealias Completion = (Result<Value, Error>) -> Void
    private struct Request {
        let key: String
        let start: (@escaping Completion) -> Void
        var completions: [Completion]
        var retries = 0
    }
    private let now: () -> TimeInterval
    private let schedule: (TimeInterval, @escaping () -> Void) -> Void
    private let retryDelay: (Error, Int) -> TimeInterval?
    private var pending: [Request] = []
    private var active: Request?
    private var generation = 0
    private var wakeScheduled = false
    private var nextStart: TimeInterval = 0

    init(
        now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        schedule: @escaping (TimeInterval, @escaping () -> Void) -> Void = { delay, work in
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        },
        retryDelay: @escaping (Error, Int) -> TimeInterval?
    ) {
        self.now = now
        self.schedule = schedule
        self.retryDelay = retryDelay
    }

    func enqueue(key: String, start: @escaping (@escaping Completion) -> Void,
                 completion: @escaping Completion) {
        // Share queued pages, but never attach a newer invalidation to an older
        // in-flight response: it must get a fresh read after that response.
        if let index = pending.firstIndex(where: { $0.key == key }) {
            pending[index].completions.append(completion)
        } else {
            pending.append(Request(key: key, start: start, completions: [completion]))
        }
        pump()
    }

    func cancel() {
        generation += 1
        pending.removeAll()
        active = nil
        wakeScheduled = false
        nextStart = 0
    }

    private func pump() {
        guard active == nil, !pending.isEmpty, !wakeScheduled else { return }
        let expected = generation
        let delay = max(0, nextStart - now())
        if delay > 0 {
            wakeScheduled = true
            schedule(delay) { [weak self] in
                guard let self = self, self.generation == expected else { return }
                self.wakeScheduled = false
                self.pump()
            }
            return
        }
        let request = pending.removeFirst()
        active = request
        request.start { [weak self] result in
            guard let self = self, self.generation == expected else { return }
            self.active = nil
            self.nextStart = self.now() + 0.2
            if case .failure(let error) = result,
               let wait = self.retryDelay(error, request.retries) {
                // Even an exhausted request pauses all other queued pages.
                self.nextStart = self.now() + max(1, wait)
                if request.retries < 3 {
                    var retry = request
                    retry.retries += 1
                    self.pending.insert(retry, at: 0)
                    self.pump()
                    return
                }
            }
            for completion in request.completions {
                guard self.generation == expected else { return }
                completion(result)
            }
            self.pump()
        }
    }
}

final class RemoteSessionService {
    enum SessionRead {
        case snapshot(RemoteSessionSnapshot)
        case view(RemoteSessionReadView)
    }

    private(set) var readViewUnavailable = false

    // Only an explicit unsupported-capability response permits this fallback.
    // A missing session, revoked grant, or unavailable dependency is not evidence
    // that the endpoint is unsupported.
    @discardableResult
    func disableReadViewIfUnsupported(_ error: Error) -> Bool {
        guard case let RemoteAPIError.server(status, code, _, _) = error,
              (400..<500).contains(status), code == 47017 else { return false }
        readViewUnavailable = true
        return true
    }

    private enum Limit {
        // Keep one binary body comfortably below typical iOS foreground memory budgets.
        static let uploadPartBytes = 16 * 1_024 * 1_024
        static let imagePreviewBytes = 12 * 1_024 * 1_024
        static let artifactChunkBytes = 4 * 1_024 * 1_024
        static let artifactBytes = 256 * 1_024 * 1_024
        static let attachmentBytes = 128 * 1_024 * 1_024
    }

    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    private let artifactFiles: RemoteArtifactFileStore
    private let attachmentFiles: RemoteInputAttachmentFileStore
    private var previewWaiters: [[String]: [(Result<URL, Error>) -> Void]] = [:]
    private let artifactQueue = DispatchQueue(label: "org.lobsterai.artifact-files", qos: .utility)
    private var generation = 0
    private var tasks: [URLSessionDataTask] = []
    private var fileReadGeneration = 0
    private var fileReadTasks: [URLSessionDataTask] = []
    private var projectionVersion: RemoteProjectionVersion = .v1
    private var stagedAttachments: [RemoteUploadAttachment] = []
    private var catalogIdentity: [String]?
    static func readRetryDelay(for error: Error, attempt: Int) -> TimeInterval? {
        guard case let RemoteAPIError.server(status, code, _, details) = error,
              status == 429 || (status == 503 && code == 47003) else { return nil }
        return max(Double(details?.retryAfterMs ?? 0) / 1_000, pow(2, Double(attempt)))
    }

    private let catalogRequests = RemoteCatalogRequestQueue<RemoteSessionListResponse>(
        retryDelay: RemoteSessionService.readRetryDelay
    )

    #if REMOTE_UNIT_TESTS
    init(
        api: RemoteAPIClient, auth: RemoteAuthenticating,
        artifactFiles: RemoteArtifactFileStore = .shared,
        attachmentFiles: RemoteInputAttachmentFileStore = .shared
    ) {
        self.api = api
        self.auth = auth
        self.artifactFiles = artifactFiles
        self.attachmentFiles = attachmentFiles
    }
    #else
    init(
        api: RemoteAPIClient = .shared, auth: RemoteAuthenticating = RemoteAuthService.shared,
        artifactFiles: RemoteArtifactFileStore = .shared,
        attachmentFiles: RemoteInputAttachmentFileStore = .shared
    ) {
        self.api = api
        self.auth = auth
        self.artifactFiles = artifactFiles
        self.attachmentFiles = attachmentFiles
    }
    #endif

    var sessionReadsEnabled = false

    func configureProjection(_ version: RemoteProjectionVersion) {
        if projectionVersion != version { readViewUnavailable = false }
        projectionVersion = version
    }

    // An access invalidation must stop file bytes, including pending token refreshes,
    // without invalidating unrelated command receipts, uploads or catalog requests.
    func cancelFileReads() {
        fileReadGeneration += 1
        previewWaiters.removeAll()
        fileReadTasks.forEach { $0.cancel() }
        fileReadTasks.removeAll()
    }

    func invalidate() {
        generation += 1
        cancelFileReads()
        catalogRequests.cancel()
        catalogIdentity = nil
        readViewUnavailable = false
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
        stagedAttachments.forEach { $0.cleanup() }
        stagedAttachments.removeAll()
    }

    func fetchAgentSettingsCapabilities(deviceId: String, agentId: String, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity, isCurrent: @escaping () -> Bool = { true },
        completion: @escaping (Result<RemoteAgentSettingsCapabilities, Error>) -> Void) {
        guard let device = encoded(deviceId), let agent = encoded(agentId) else {
            completion(.failure(RemoteAPIError.requestEncoding)); return
        }
        // Recheck the server on refresh instead of permanently failing against the
        // bootstrap snapshot from before a rollout. The target endpoint verifies
        // the desktop capability and permissions authoritatively.
        get(path: "/api/remote/v1/capabilities", query: [], user: user, localDevice: localDevice) {
            [weak self] (response: Result<RemoteCapabilities, Error>) in
            guard let self = self else { return }
            guard isCurrent() else {
                completion(.failure(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY"))); return
            }
            switch response {
            case .failure(let error): completion(.failure(error))
            case .success(let capabilities):
                // Targetless peers are compatible only before sync_target_v1 negotiation.
                guard capabilities.syncTarget == localDevice.registration?.syncTarget,
                      capabilities.syncTarget?.isValid ?? !capabilities.capabilities.contains("sync_target_v1") else {
                    completion(.failure(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY"))); return
                }
                let supported = capabilities.capabilities.contains("agent_settings_v1")
                RemoteSyncDiagnostics.record("settings_capability environment=\(AppConfiguration.environment.rawValue) server_supported=\(supported)")
                guard supported else {
                    completion(.failure(RemoteAgentSettingsFailure(reason: "SERVER_SETTINGS_UNAVAILABLE"))); return
                }
                self.get(path: "/api/remote/v1/devices/\(device)/agents/\(agent)/settings-capabilities",
                    query: [], user: user, localDevice: localDevice, completion: completion)
            }
        }
    }

    func submitAgentSettings<Request: Encodable>(deviceId: String, agentId: String, request: Request,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteAgentSettingsOperation, Error>) -> Void) {
        guard let device = encoded(deviceId), let agent = encoded(agentId) else {
            completion(.failure(RemoteAPIError.requestEncoding)); return
        }
        post(path: "/api/remote/v1/devices/\(device)/agents/\(agent)/settings-operations",
            body: request, user: user, localDevice: localDevice, completion: completion)
    }

    func fetchConversationSettingsChanges(deviceId: String, agentId: String, commandId: String,
        cursor: String?, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSettingsConversationPage, Error>) -> Void) {
        guard let device = encoded(deviceId), let agent = encoded(agentId) else {
            completion(.failure(RemoteAPIError.requestEncoding)); return
        }
        var query = [URLQueryItem(name: "commandId", value: commandId), URLQueryItem(name: "limit", value: "20")]
        if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        get(path: "/api/remote/v1/devices/\(device)/agents/\(agent)/conversation-changes",
            query: query, user: user, localDevice: localDevice, completion: completion)
    }

    func fetchAgentSettingsOperation(_ id: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteAgentSettingsOperation, Error>) -> Void) {
        guard let id = encoded(id) else { completion(.failure(RemoteAPIError.requestEncoding)); return }
        get(path: "/api/remote/v1/agent-settings-operations/\(id)", query: [],
            user: user, localDevice: localDevice, completion: completion)
    }

    func fetchSessions(
        deviceId: String? = nil,
        agentId: String? = nil,
        cursor: String? = nil,
        limit: Int = 50,
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionListResponse, Error>) -> Void
    ) {
        let registration = localDevice.registration
        let identity = [user.userID, user.ydUserID ?? "", localDevice.installationId,
                        localDevice.deviceKey, registration?.deviceId ?? "", registration?.userId ?? "",
                        registration?.scopeKey ?? "", registration?.syncTarget?.dataSpaceId ?? "",
                        registration?.syncTarget?.dataGeneration ?? ""]
        if catalogIdentity != identity {
            catalogRequests.cancel()
            catalogIdentity = identity
        }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 100)))), RemoteHistoryQuery.coverage]
        if sessionReadsEnabled { query.append(.init(name: "readState", value: "1")) }
        if let deviceId = deviceId, !deviceId.isEmpty { query.append(.init(name: "deviceId", value: deviceId)) }
        if let agentId = agentId, deviceId != nil, !agentId.isEmpty {
            query.append(.init(name: "agentId", value: agentId))
        }
        if let cursor = cursor, !cursor.isEmpty { query.append(.init(name: "cursor", value: cursor)) }
        var components = URLComponents()
        components.queryItems = query
        let key = components.percentEncodedQuery ?? ""
        catalogRequests.enqueue(key: key, start: { [weak self] reply in
            self?.get(path: "/api/remote/v1/sessions", query: query, user: user,
                      localDevice: localDevice, completion: reply)
        }, completion: completion)
    }

    private struct ReadResult: Decodable {
        let accepted: Bool
        let retryable: Bool?
    }

    private struct ReadQuery: Encodable {
        let deviceId: String
        let sessionIds: [String]
    }

    private struct ReadPage: Decodable {
        struct Item: Decodable {
            struct Fields: Decodable {
                let deviceId: String?
                let sessionId: String
                let runId: String
            }
            let fields: Fields?
            init(from decoder: Decoder) throws { fields = try? Fields(from: decoder) }
        }
        let items: [Item]
    }

    func queryReads(deviceId: String, sessionIds: [String], user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
                    completion: @escaping ([RemoteReadReceipt]?) -> Void) {
        post(path: "/api/remote/v1/session-reads/query", body: ReadQuery(deviceId: deviceId, sessionIds: sessionIds),
             user: user, localDevice: localDevice) { (result: Result<ReadPage, Error>) in
            switch result {
            case .success(let page):
                completion(page.items.compactMap { item in
                    guard let fields = item.fields, fields.deviceId == nil || fields.deviceId == deviceId,
                          sessionIds.contains(fields.sessionId) else { return nil }
                    let receipt = RemoteReadReceipt(deviceId: deviceId, sessionId: fields.sessionId, runId: fields.runId)
                    return receipt.isValid ? receipt : nil
                })
            case .failure(let error):
                if case let RemoteAPIError.server(status, code, _, _) = error,
                   status == 403 || status == 410 || code == 47002 {
                    completion([])
                } else { completion(nil) }
            }
        }
    }

    func markRead(_ receipt: RemoteReadReceipt, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
                  completion: @escaping (Bool) -> Void) {
        guard let id = encoded(receipt.sessionId) else { completion(false); return }
        post(path: "/api/remote/v1/sessions/\(id)/read", body: ["runId": receipt.runId],
             user: user, localDevice: localDevice) { (result: Result<ReadResult, Error>) in
            // A stale run is a terminal no-op. The phone can only display a server-confirmed completion.
            switch result {
            case .success(let value): completion(value.accepted || value.retryable == false)
            case .failure(let error):
                if case let RemoteAPIError.server(status, code, _, _) = error {
                    completion(status == 403 || status == 410 || code == 47002)
                } else { completion(false) }
            }
        }
    }

    func requestSessionDeletion(
        sessionId: String, request: RemoteSessionDeletionRequest,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionOperation, Error>) -> Void
    ) {
        guard let encodedId = encoded(sessionId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(
            path: "/api/remote/v1/sessions/\(encodedId)/deletions", body: request,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchSessionDeletionRequest(
        requestId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionOperation, Error>) -> Void
    ) {
        guard let encodedId = encoded(requestId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: "/api/remote/v1/session-deletion-requests/\(encodedId)", query: [],
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchSessionDeletion(
        operationId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionOperation, Error>) -> Void
    ) {
        guard let encodedId = encoded(operationId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: "/api/remote/v1/session-deletions/\(encodedId)", query: [],
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchUnresolvedSessionDeletions(
        cursor: String? = nil, limit: Int = 20,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionPage, Error>) -> Void
    ) {
        var query = [
            URLQueryItem(name: "state", value: "unresolved"),
            URLQueryItem(name: "limit", value: String(max(1, min(limit, 50))))
        ]
        if let cursor, !cursor.isEmpty { query.append(.init(name: "cursor", value: cursor)) }
        get(
            path: "/api/remote/v1/session-deletions", query: query,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func confirmSessionDeletion(
        operationId: String, request: RemoteSessionDeletionConfirmationRequest,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionOperation, Error>) -> Void
    ) {
        guard let encodedId = encoded(operationId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(
            path: "/api/remote/v1/session-deletions/\(encodedId)/confirm", body: request,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func withdrawSessionDeletion(
        operationId: String, request: RemoteSessionDeletionWithdrawalRequest,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionDeletionOperation, Error>) -> Void
    ) {
        guard let encodedId = encoded(operationId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(
            path: "/api/remote/v1/session-deletions/\(encodedId)/withdraw", body: request,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchDevices(
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteDesktopList, Error>) -> Void
    ) {
        // An incomplete first page must never look like a revocation of the
        // selected desktop. Publish one complete list or keep the prior state.
        var seen = Set<String>()
        var ids = Set<String>()
        var items: [RemoteDesktopDevice] = []
        weak var service = self
        func load(_ cursor: String?) {
            var query = [URLQueryItem(name: "kind", value: "desktop"), .init(name: "limit", value: "100"),
                         RemoteHistoryQuery.coverage]
            if let cursor { query.append(.init(name: "cursor", value: cursor)) }
            service?.get(path: "/api/remote/v1/devices", query: query, user: user,
                         localDevice: localDevice) { (result: Result<RemoteDesktopList, Error>) in
                switch result {
                case .failure(let error): completion(.failure(error))
                case .success(let page):
                    guard items.count + page.items.count <= 1_000,
                          page.items.allSatisfy({ !$0.deviceId.isEmpty && ids.insert($0.deviceId).inserted })
                    else { return completion(.failure(RemoteDeviceServiceError.invalidPagination)) }
                    items.append(contentsOf: page.items)
                    if let next = page.nextCursor, !next.isEmpty {
                        guard seen.count < 1_000, seen.insert(next).inserted else {
                            return completion(.failure(RemoteDeviceServiceError.invalidPagination))
                        }
                        load(next)
                    } else {
                        completion(.success(RemoteDesktopList(items: items, nextCursor: nil,
                                                              quota: page.quota, serverTime: page.serverTime)))
                    }
                }
            }
        }
        load(nil)
    }

    func fetchAgents(
        deviceId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteAgentCatalog, Error>) -> Void
    ) {
        guard let encodedId = encoded(deviceId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(path: "/api/remote/v1/devices/\(encodedId)/agents", query: [],
            user: user, localDevice: localDevice, completion: completion)
    }

    func fetchInputCapabilities(
        deviceId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputCapabilities, Error>) -> Void
    ) {
        guard let encodedId = encoded(deviceId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(path: "/api/remote/v1/devices/\(encodedId)/input-capabilities", query: [],
            user: user, localDevice: localDevice, completion: completion)
    }

    func fetchModels(
        deviceId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteModelCatalog, Error>) -> Void
    ) {
        guard let encodedId = encoded(deviceId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        DiagnosticLog.record("model_picker_models_start environment=\(AppConfiguration.environment.rawValue)", category: .remote)
        get(path: "/api/remote/v1/devices/\(encodedId)/models", query: [],
            user: user, localDevice: localDevice) { (result: Result<RemoteModelCatalog, Error>) in
                if case .success(let catalog) = result {
                    DiagnosticLog.record("model_picker_models_success count=\(catalog.items.count) with_id=\(catalog.items.filter { !($0.modelId ?? "").isEmpty }.count)", category: .remote)
                } else {
                    DiagnosticLog.record("model_picker_models_failure outcome=\(DiagnosticLog.outcome(result))", category: .remote)
                }
                completion(result)
            }
    }

    func fetchFilePolicy(
        deviceId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteFilePolicy, Error>) -> Void
    ) {
        guard !deviceId.isEmpty else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(path: "/api/remote/v1/file-policy", query: [.init(name: "deviceId", value: deviceId)],
            user: user, localDevice: localDevice, completion: completion)
    }

    func fetchArtifacts(
        sessionId: String, cursor: String? = nil, limit: Int = 20,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteArtifactPage, Error>) -> Void
    ) {
        guard let session = encoded(sessionId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 50))))]
        if let cursor = cursor, !cursor.isEmpty { query.append(.init(name: "cursor", value: cursor)) }
        get(
            path: "/api/remote/v1/sessions/\(session)/artifacts", query: query,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchArtifact(
        sessionId: String, artifactId: String, version: String? = nil,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteArtifact, Error>) -> Void
    ) {
        guard let session = encoded(sessionId), let artifact = encoded(artifactId),
              version == nil || encoded(version!) != nil else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        let query = version.map { [URLQueryItem(name: "version", value: $0)] } ?? []
        get(
            path: "/api/remote/v1/sessions/\(session)/artifacts/\(artifact)", query: query,
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func downloadArtifact(
        sessionId: String, artifact: RemoteArtifact, version: RemoteArtifactVersion, purpose: RemoteArtifactPurpose = .content,
        scope: RemoteOwnerScope, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        if purpose == .preview, let copy = version.compatibleVersion {
            downloadArtifactBytes(sessionId: sessionId, artifact: artifact, version: copy, representation: .compatible,
                scope: scope, user: user, localDevice: localDevice, progress: progress, completion: completion)
            return
        }
        guard purpose != .content, version.mimeType.lowercased() == "text/html", let bundle = version.previewBundle else {
            downloadArtifactBytes(sessionId: sessionId, artifact: artifact, version: version, representation: .content,
                                  scope: scope, user: user, localDevice: localDevice, progress: progress, completion: completion)
            return
        }
        guard let name = version.fileName, RemoteHTMLPreview.validEntryName(name),
              let originalSize = version.validatedSize, originalSize <= RemoteHTMLPreview.byteLimit,
              version.hasValidDigest, let size = Int64(bundle.sizeBytes), size > 0, size <= RemoteHTMLPreview.byteLimit else {
            completion(.failure(RemoteArtifactFileError.invalidMetadata))
            return
        }
        let archive = RemoteArtifactVersion(artifactVersion: version.artifactVersion, assetId: version.assetId,
            assetVersion: version.assetVersion, fileName: "preview.zip", mimeType: "application/zip",
            sizeBytes: bundle.sizeBytes, sha256: bundle.sha256, publishedAt: version.publishedAt)
        let key = [scope.namespaceKey, sessionId, artifact.artifactId, version.artifactVersion, bundle.sha256]
        if previewWaiters[key] != nil {
            previewWaiters[key]?.append(completion)
            return
        }
        previewWaiters[key] = [completion]
        let expectedGeneration = fileReadGeneration
        let finish: (Result<URL, Error>) -> Void = { [weak self] result in
            guard let self, self.fileReadGeneration == expectedGeneration else { return }
            self.previewWaiters.removeValue(forKey: key)?.forEach { $0(result) }
        }
        downloadArtifactBytes(sessionId: sessionId, artifact: artifact, version: archive, representation: .htmlBundle,
                              scope: scope, user: user, localDevice: localDevice, progress: progress) { result in
            switch result {
            case .failure(let error): finish(.failure(error))
            case .success(let url):
                self.artifactQueue.async {
                    let entry = Result {
                        do {
                            return try RemoteHTMLPreview.unpack(url, entryName: name, size: originalSize, sha256: version.sha256)
                        } catch {
                            // Discard this archive so a retry can recover from a damaged local copy.
                            try? FileManager.default.removeItem(at: url)
                            if let fileError = error as? RemoteArtifactFileError { throw fileError }
                            if (error as NSError).domain == NSCocoaErrorDomain { throw error }
                            throw RemoteArtifactFileError.invalidResponse
                        }
                    }
                    DispatchQueue.main.async { finish(entry) }
                }
            }
        }
    }

    private func downloadArtifactBytes(
        sessionId: String, artifact: RemoteArtifact, version: RemoteArtifactVersion, representation: RemoteArtifactRepresentation,
        scope: RemoteOwnerScope, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        guard artifact.availability == "ready", artifact.sessionId == sessionId,
              version.validatedSize.map({ $0 <= Int64(Limit.artifactBytes) }) == true,
              version.hasValidDigest else {
            completion(.failure(RemoteSessionServiceError.artifactDownloadUnavailable)); return
        }
        let analytics = AppAnalytics.begin(.file, [.operation: "download", .resourceSource: "artifact",
            .fileCategory: AppAnalytics.fileCategory(version.mimeType), .fileBytes: String(version.validatedSize ?? 0)])
        let originalCompletion = completion
        let completion: (Result<URL, Error>) -> Void = { result in
            switch result {
            case .success: analytics.record(stage: "end", outcome: "success")
            case .failure(let error): analytics.record(stage: "end", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            originalCompletion(result)
        }
        let expectedGeneration = fileReadGeneration
        artifactQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let prepared = try self.artifactFiles.prepare(
                    scope: scope, sessionId: sessionId, artifact: artifact, version: version, representation: representation
                )
                DispatchQueue.main.async {
                    guard self.fileReadGeneration == expectedGeneration else { return }
                    if let cached = prepared.cachedURL {
                        progress(prepared.metadata.sizeBytes, prepared.metadata.sizeBytes)
                        completion(.success(cached))
                    } else {
                        self.downloadArtifactChunk(
                            sessionId: sessionId, artifactId: artifact.artifactId,
                            version: version, representation: representation, scope: scope, metadata: prepared.metadata,
                            partURL: prepared.partURL, finalURL: prepared.finalURL,
                            user: user, localDevice: localDevice, generation: expectedGeneration,
                            progress: progress, completion: completion
                        )
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    guard self.fileReadGeneration == expectedGeneration else { return }
                    completion(.failure(error))
                }
            }
        }
    }

    func clearArtifactFiles(scope: RemoteOwnerScope, sessionId: String? = nil) {
        artifactQueue.async { [artifactFiles, attachmentFiles] in
            if let sessionId = sessionId {
                artifactFiles.clear(scope: scope, sessionId: sessionId)
                attachmentFiles.clear(scope: scope, sessionId: sessionId)
            } else {
                artifactFiles.clear(scope: scope)
                attachmentFiles.clear(scope: scope)
            }
        }
    }

    func fetchInputAttachmentPreview(
        assetId: String, sessionId: String, messageId: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<Data, Error>) -> Void
    ) {
        guard let asset = encoded(assetId), !sessionId.isEmpty, !messageId.isEmpty else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        getData(
            path: "/api/remote/v1/input-assets/\(asset)/content",
            query: [
                .init(name: "sessionId", value: sessionId),
                .init(name: "messageId", value: messageId)
            ],
            maximumBytes: Limit.imagePreviewBytes,
            user: user,
            localDevice: localDevice,
            completion: completion
        )
    }

    func fetchInputAttachmentMetadata(
        assetId: String, sessionId: String, messageId: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputAssetMetadata, Error>) -> Void
    ) {
        guard let asset = encoded(assetId), !sessionId.isEmpty, !messageId.isEmpty else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: "/api/remote/v1/input-assets/\(asset)",
            query: [
                .init(name: "sessionId", value: sessionId),
                .init(name: "messageId", value: messageId)
            ], user: user, localDevice: localDevice, completion: completion
        )
    }

    func downloadInputAttachment(
        block: RemoteContentBlock, asset: RemoteInputAssetMetadata,
        sessionId: String, messageId: String, scope: RemoteOwnerScope,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        guard asset.validatedSize.map({ $0 <= Int64(Limit.attachmentBytes) }) == true,
              asset.hasValidDigest else {
            completion(.failure(RemoteSessionServiceError.attachmentDownloadUnavailable)); return
        }
        let analytics = AppAnalytics.begin(.file, [.operation: "download", .resourceSource: "input_attachment",
            .fileCategory: AppAnalytics.fileCategory(asset.mimeType), .fileBytes: String(asset.validatedSize ?? 0)])
        let originalCompletion = completion
        let completion: (Result<URL, Error>) -> Void = { result in
            switch result {
            case .success: analytics.record(stage: "end", outcome: "success")
            case .failure(let error): analytics.record(stage: "end", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            originalCompletion(result)
        }
        let expectedGeneration = fileReadGeneration
        artifactQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                let prepared = try self.attachmentFiles.prepare(
                    scope: scope, sessionId: sessionId, messageId: messageId,
                    block: block, asset: asset
                )
                DispatchQueue.main.async {
                    guard self.fileReadGeneration == expectedGeneration else { return }
                    if let cached = prepared.cachedURL {
                        progress(prepared.metadata.sizeBytes, prepared.metadata.sizeBytes)
                        completion(.success(cached))
                    } else {
                        self.downloadInputAttachmentChunk(
                            asset: asset, sessionId: sessionId, messageId: messageId,
                            scope: scope, metadata: prepared.metadata,
                            partURL: prepared.partURL, finalURL: prepared.finalURL,
                            user: user, localDevice: localDevice, generation: expectedGeneration,
                            progress: progress, completion: completion
                        )
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    guard self.fileReadGeneration == expectedGeneration else { return }
                    completion(.failure(error))
                }
            }
        }
    }

    func createInputAsset(
        deviceId: String, request: RemoteInputAssetCreateRequest, policyVersion: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(deviceId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(path: "/api/remote/v1/devices/\(encodedId)/input-assets", body: request,
             user: user, localDevice: localDevice,
             additionalHeaders: ["X-Remote-File-Policy-Version": policyVersion], completion: completion)
    }

    func fetchInputAsset(
        assetId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(assetId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(path: "/api/remote/v1/input-assets/\(encodedId)", query: [],
            user: user, localDevice: localDevice, completion: completion)
    }

    func uploadInputAssetPart(
        assetId: String, partNo: Int, data: Data, sha256: String, policyVersion: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputAssetPartReceipt, Error>) -> Void
    ) {
        guard partNo > 0, let encodedId = encoded(assetId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        put(path: "/api/remote/v1/input-assets/\(encodedId)/parts/\(partNo)", body: data,
            additionalHeaders: [
                "X-Content-SHA256": sha256,
                "X-Remote-File-Policy-Version": policyVersion,
                "Content-Length": String(data.count)
            ], user: user, localDevice: localDevice, completion: completion)
    }

    func completeInputAsset(
        assetId: String, sha256: String, policyVersion: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(assetId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(path: "/api/remote/v1/input-assets/\(encodedId)/complete",
             body: RemoteInputAssetCompleteRequest(sha256: sha256),
             user: user, localDevice: localDevice,
             additionalHeaders: ["X-Remote-File-Policy-Version": policyVersion], completion: completion)
    }

    func uploadInputAttachments(
        deviceId: String, draftId: String, attachments: [RemoteUploadAttachment],
        recovery: [RemoteInputRecoveryAttachment]? = nil,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (_ completedBytes: Int64, _ totalBytes: Int64) -> Void,
        checkpoint: ((_ index: Int, _ policyVersion: String, _ asset: RemoteInputAssetReceipt) -> Void)? = nil,
        completion: @escaping (Result<[RemotePreparationAttachment], Error>) -> Void
    ) {
        guard !attachments.isEmpty else { completion(.success([])); return }
        guard recovery == nil || recovery?.count == attachments.count else {
            completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
        }
        // Recovery-owned files must survive service invalidation when the app
        // backgrounds or the in-memory request is cancelled. Their lifetime is
        // controlled by the persisted recovery record instead.
        if recovery == nil { stagedAttachments.append(contentsOf: attachments) }
        let analytics = AppAnalytics.begin(.file, [.operation: recovery == nil ? "upload" : "resume_upload",
            .resourceSource: "input_attachment", .attachmentCount: String(attachments.count)])
        let diagnosticUploadID = UUID().uuidString
        let diagnosticStarted = ProcessInfo.processInfo.systemUptime
        DiagnosticLog.record("attachment_upload_start request=\(diagnosticUploadID) count=\(attachments.count) recovery=\(recovery != nil)", category: .remote)
        var didFinish = false
        let finish: (Result<[RemotePreparationAttachment], Error>) -> Void = { [weak self] result in
            guard !didFinish else { return }
            didFinish = true
            switch result {
            case .success: analytics.record(stage: "end", outcome: "success")
            case .failure(let error): analytics.record(stage: "end", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            DiagnosticLog.record("attachment_upload_end request=\(diagnosticUploadID) outcome=\(DiagnosticLog.outcome(result)) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: diagnosticStarted))", category: .remote)
            if recovery == nil { attachments.forEach { $0.cleanup() } }
            self?.stagedAttachments.removeAll { attachments.contains($0) }
            completion(result)
        }
        fetchFilePolicy(deviceId: deviceId, user: user, localDevice: localDevice) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let error): finish(.failure(error))
            case .success(let policy):
                do { try Self.validate(attachments, against: policy) }
                catch { finish(.failure(error)); return }
                guard let total = Self.totalSize(of: attachments) else {
                    finish(.failure(RemoteSessionServiceError.fileLimitExceeded)); return
                }
                self.uploadInputAttachment(
                    at: 0, deviceId: deviceId, draftId: draftId, attachments: attachments,
                    recovery: recovery, policy: policy, completedBytes: 0, totalBytes: total,
                    uploaded: [], user: user, localDevice: localDevice,
                    progress: progress, checkpoint: checkpoint, completion: finish
                )
            }
        }
    }

    private func uploadInputAttachment(
        at index: Int, deviceId: String, draftId: String,
        attachments: [RemoteUploadAttachment], recovery: [RemoteInputRecoveryAttachment]?,
        policy: RemoteFilePolicy, completedBytes: Int64, totalBytes: Int64,
        uploaded: [RemotePreparationAttachment], user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        checkpoint: ((Int, String, RemoteInputAssetReceipt) -> Void)?,
        completion: @escaping (Result<[RemotePreparationAttachment], Error>) -> Void
    ) {
        guard index < attachments.count else { completion(.success(uploaded)); return }
        let attachment = attachments[index]
        let request = RemoteInputAssetCreateRequest(
            uploadRequestId: recovery?[index].uploadRequestId ?? UUID().uuidString.lowercased(),
            draftId: draftId, fileName: attachment.fileName, mimeType: attachment.mimeType,
            sizeBytes: String(attachment.sizeBytes), sha256: attachment.sha256
        )
        let consume: (Result<RemoteInputAssetReceipt, Error>) -> Void = { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let receipt):
                guard receipt.sha256 == attachment.sha256,
                      receipt.sizeBytes == String(attachment.sizeBytes) else {
                    completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
                }
                checkpoint?(index, policy.policyVersion, receipt)
                self.uploadParts(
                    attachment: attachment, receipt: receipt, policy: policy,
                    completedBytes: completedBytes, totalBytes: totalBytes,
                    user: user, localDevice: localDevice, progress: progress,
                    checkpoint: { checkpoint?(index, policy.policyVersion, $0) }
                ) { result in
                    switch result {
                    case .failure(let error): completion(.failure(error))
                    case .success(let ready):
                        var next = uploaded
                        next.append(RemotePreparationAttachment(
                            assetId: ready.assetId, version: ready.version, intent: attachment.intent
                        ))
                        self.uploadInputAttachment(
                            at: index + 1, deviceId: deviceId, draftId: draftId,
                            attachments: attachments, recovery: recovery, policy: policy,
                            completedBytes: completedBytes + attachment.sizeBytes,
                            totalBytes: totalBytes, uploaded: next, user: user,
                            localDevice: localDevice, progress: progress,
                            checkpoint: checkpoint, completion: completion
                        )
                    }
                }
            }
        }
        if let assetId = recovery?[index].asset?.assetId {
            fetchInputAsset(
                assetId: assetId, user: user, localDevice: localDevice, completion: consume
            )
        } else {
            createInputAssetResilient(
                deviceId: deviceId, request: request, policyVersion: policy.policyVersion,
                user: user, localDevice: localDevice, mayRetry: true, completion: consume
            )
        }
    }

    private func createInputAssetResilient(
        deviceId: String, request: RemoteInputAssetCreateRequest, policyVersion: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity, mayRetry: Bool,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        createInputAsset(
            deviceId: deviceId, request: request, policyVersion: policyVersion,
            user: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self = self else { return }
            guard case .failure(let error) = result, mayRetry, Self.isUncertain(error) else {
                completion(result); return
            }
            os_log("Remote input asset create retrying with same request id",
                   log: AppLog.remote, type: .info)
            self.createInputAssetResilient(
                deviceId: deviceId, request: request, policyVersion: policyVersion,
                user: user, localDevice: localDevice, mayRetry: false, completion: completion
            )
        }
    }

    private func uploadParts(
        attachment: RemoteUploadAttachment, receipt: RemoteInputAssetReceipt,
        policy: RemoteFilePolicy, completedBytes: Int64, totalBytes: Int64,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        checkpoint: @escaping (RemoteInputAssetReceipt) -> Void,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        guard ["uploading", "ready"].contains(receipt.status),
              let partBytes = Self.validatedPartBytes(
                receipt: receipt, attachment: attachment, policy: policy
              ) else {
            completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
        }
        if receipt.status == "ready" {
            checkpoint(receipt)
            progress(completedBytes + attachment.sizeBytes, totalBytes)
            completion(.success(receipt)); return
        }
        let completed = Set(receipt.completedParts)
        uploadPart(
            number: 1, attachment: attachment, receipt: receipt, partBytes: partBytes,
            completedParts: completed, policy: policy, completedBytes: completedBytes,
            totalBytes: totalBytes, user: user, localDevice: localDevice,
            progress: progress, checkpoint: checkpoint, completion: completion
        )
    }

    private func uploadPart(
        number: Int, attachment: RemoteUploadAttachment, receipt: RemoteInputAssetReceipt,
        partBytes: Int, completedParts: Set<Int>, policy: RemoteFilePolicy,
        completedBytes: Int64, totalBytes: Int64, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        progress: @escaping (Int64, Int64) -> Void,
        checkpoint: @escaping (RemoteInputAssetReceipt) -> Void,
        completion: @escaping (Result<RemoteInputAssetReceipt, Error>) -> Void
    ) {
        guard number <= receipt.partCount else {
            completeInputAsset(assetId: receipt.assetId, sha256: receipt.sha256,
                               policyVersion: policy.policyVersion, user: user,
                               localDevice: localDevice) { [weak self] result in
                guard let self = self else { return }
                switch result {
                case .success(let ready):
                    guard ready.status == "ready", ready.assetId == receipt.assetId,
                          Self.validatedPartBytes(receipt: ready, attachment: attachment, policy: policy) != nil else {
                        completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
                    }
                    checkpoint(ready)
                    completion(.success(ready))
                case .failure(let error):
                    self.fetchInputAsset(assetId: receipt.assetId, user: user,
                                         localDevice: localDevice) { state in
                        guard case .success(let ready) = state, ready.status == "ready" else {
                            completion(.failure(error)); return
                        }
                        guard ready.assetId == receipt.assetId,
                              Self.validatedPartBytes(receipt: ready, attachment: attachment, policy: policy) != nil else {
                            completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
                        }
                        checkpoint(ready)
                        completion(.success(ready))
                    }
                }
            }
            return
        }
        let start = Int64(number - 1) * Int64(partBytes)
        let end = min(start + Int64(partBytes), attachment.sizeBytes)
        if completedParts.contains(number) {
            progress(completedBytes + Int64(end), totalBytes)
            uploadPart(number: number + 1, attachment: attachment, receipt: receipt,
                       partBytes: partBytes, completedParts: completedParts, policy: policy,
                       completedBytes: completedBytes, totalBytes: totalBytes, user: user,
                       localDevice: localDevice, progress: progress,
                       checkpoint: checkpoint, completion: completion)
            return
        }
        let part: Data
        do { part = try attachment.read(offset: start, count: Int(end - start)) }
        catch { completion(.failure(error)); return }
        guard part.count == Int(end - start) else {
            completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
        }
        let partHash = RemoteCommandCodec.hash(part)
        uploadInputAssetPart(assetId: receipt.assetId, partNo: number, data: part,
                             sha256: partHash, policyVersion: policy.policyVersion,
                             user: user, localDevice: localDevice) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let partReceipt):
                guard partReceipt.assetId == receipt.assetId,
                      partReceipt.partNo == number,
                      partReceipt.sha256 == partHash,
                      Int64(partReceipt.sizeBytes) == Int64(part.count) else {
                    completion(.failure(RemoteSessionServiceError.invalidUploadReceipt)); return
                }
                progress(completedBytes + Int64(end), totalBytes)
                let updated = receipt.recordingCompletedPart(number)
                checkpoint(updated)
                self.uploadPart(number: number + 1, attachment: attachment, receipt: updated,
                                partBytes: partBytes, completedParts: Set(updated.completedParts), policy: policy,
                                completedBytes: completedBytes, totalBytes: totalBytes, user: user,
                                localDevice: localDevice, progress: progress,
                                checkpoint: checkpoint, completion: completion)
            case .failure(let error):
                self.fetchInputAsset(assetId: receipt.assetId, user: user,
                                     localDevice: localDevice) { state in
                    // A stale or unrelated status must never cause an already confirmed part to be sent again.
                    guard case .success(let current) = state, current.assetId == receipt.assetId,
                          ["uploading", "ready"].contains(current.status),
                          current.completedParts.contains(number), completedParts.isSubset(of: current.completedParts),
                          Self.validatedPartBytes(receipt: current, attachment: attachment, policy: policy) != nil else {
                        completion(.failure(error)); return
                    }
                    checkpoint(current)
                    self.uploadParts(
                        attachment: attachment, receipt: current, policy: policy,
                        completedBytes: completedBytes, totalBytes: totalBytes,
                        user: user, localDevice: localDevice, progress: progress,
                        checkpoint: checkpoint,
                        completion: completion
                    )
                }
            }
        }
    }

    private static func validate(_ attachments: [RemoteUploadAttachment], against policy: RemoteFilePolicy) throws {
        guard policy.features.inputUpload else { throw RemoteSessionServiceError.fileUploadUnavailable }
        guard let partBytes = Int(policy.limits.partBytes),
              (1...Limit.uploadPartBytes).contains(partBytes) else {
            throw RemoteSessionServiceError.invalidUploadReceipt
        }
        guard attachments.count <= policy.limits.maxInputCount else { throw RemoteSessionServiceError.fileLimitExceeded }
        guard let total = totalSize(of: attachments) else {
            throw RemoteSessionServiceError.fileLimitExceeded
        }
        guard let maxTotal = Int64(policy.limits.maxInputBytes),
              let remaining = Int64(policy.usage.uploadRemainingBytes),
              total <= maxTotal, total <= remaining else { throw RemoteSessionServiceError.fileLimitExceeded }
        var imageBytes: Int64 = 0
        var imageFrameBytes: Int64 = 0
        for attachment in attachments {
            let ext = (attachment.fileName as NSString).pathExtension.lowercased()
            guard !ext.isEmpty,
                  let type = policy.types.first(where: {
                      $0.permitsMobileDraft(extension: ext, mime: attachment.mimeType)
                  }),
                  let maximum = Int64(type.maxFileBytes), attachment.sizeBytes > 0 else {
                throw RemoteSessionServiceError.fileTypeNotAllowed
            }
            guard attachment.sizeBytes <= maximum else { throw RemoteSessionServiceError.fileLimitExceeded }
            if attachment.intent == .image {
                guard type.category == "image" else { throw RemoteSessionServiceError.fileTypeNotAllowed }
                imageBytes += attachment.sizeBytes
                imageFrameBytes += 4 * ((attachment.sizeBytes + 2) / 3)
            }
        }
        guard let maxImageBytes = Int64(policy.limits.maxImageBytes),
              let maxImageFrameBytes = Int64(policy.limits.maxImageFrameBytes),
              imageBytes <= maxImageBytes, imageFrameBytes <= maxImageFrameBytes else {
            throw RemoteSessionServiceError.fileLimitExceeded
        }
    }

    private static func partCount(sizeBytes: Int64, partBytes: Int) -> Int? {
        guard sizeBytes > 0, partBytes > 0 else { return nil }
        let width = Int64(partBytes)
        let quotient = sizeBytes / width
        let remainder = sizeBytes % width
        guard quotient <= Int64(Int.max) - (remainder == 0 ? 0 : 1) else { return nil }
        return Int(quotient) + (remainder == 0 ? 0 : 1)
    }

    private static func validatedPartBytes(
        receipt: RemoteInputAssetReceipt, attachment: RemoteUploadAttachment,
        policy: RemoteFilePolicy
    ) -> Int? {
        guard !receipt.assetId.isEmpty, !receipt.version.isEmpty,
              receipt.sha256 == attachment.sha256,
              Int64(receipt.sizeBytes) == attachment.sizeBytes,
              let partBytes = Int(receipt.partBytes), partBytes > 0,
              partBytes <= Limit.uploadPartBytes,
              partBytes == Int(policy.limits.partBytes),
              let expectedPartCount = partCount(sizeBytes: attachment.sizeBytes, partBytes: partBytes),
              receipt.partCount == expectedPartCount,
              receipt.completedParts.allSatisfy({ (1...receipt.partCount).contains($0) }) else { return nil }
        return partBytes
    }

    private static func totalSize(of attachments: [RemoteUploadAttachment]) -> Int64? {
        var total: Int64 = 0
        for attachment in attachments {
            let next = total.addingReportingOverflow(attachment.sizeBytes)
            guard !next.overflow else { return nil }
            total = next.partialValue
        }
        return total
    }

    private static func isUncertain(_ error: Error) -> Bool {
        guard let error = error as? RemoteAPIError else { return false }
        switch error {
        case .transport, .invalidResponse, .responseTooLarge, .decoding: return true
        case .server(_, 47060, _, let details) where details?.reason == "PRIVATE_INPUT_STORAGE_UNAVAILABLE"
            && details?.reasonDetail == "WRITE_OUTCOME_UNKNOWN":
            return false
        case .server(_, _, _, let details): return details?.retryable == true
        default: return false
        }
    }

    func createInputPreparation(
        deviceId: String, request: RemoteInputPreparationRequest,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputPreparationReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(deviceId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(path: "/api/remote/v1/devices/\(encodedId)/input-preparations", body: request,
             user: user, localDevice: localDevice, completion: completion)
    }

    func fetchInputPreparation(
        preparationId: String, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputPreparationReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(preparationId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(path: "/api/remote/v1/input-preparations/\(encodedId)", query: [],
            user: user, localDevice: localDevice, completion: completion)
    }

    func cancelInputPreparation(
        preparationId: String, statusVersion: String?, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteInputPreparationReceipt, Error>) -> Void
    ) {
        guard let encodedId = encoded(preparationId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        post(path: "/api/remote/v1/input-preparations/\(encodedId)/cancel",
             body: RemoteCancelInputPreparationRequest(expectedStatusVersion: statusVersion),
             user: user, localDevice: localDevice, completion: completion)
    }

    func fetchSessionRead(
        sessionId: String, allowsPartialRead: Bool,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        onFallback: @escaping () -> Void = {},
        completion: @escaping (Result<SessionRead, Error>) -> Void
    ) {
        guard allowsPartialRead, projectionVersion.supportsQuestionResponse, !readViewUnavailable else {
            os_log("Remote session read requested; path=snapshot", log: AppLog.remote, type: .info)
            fetchSnapshot(sessionId: sessionId, user: user, localDevice: localDevice) {
                completion($0.map(SessionRead.snapshot))
            }
            return
        }
        os_log("Remote session read requested; path=read_view", log: AppLog.remote, type: .info)
        let expectedGeneration = generation
        let finish: (Result<RemoteSessionReadView, Error>) -> Void = { [weak self] result in
            guard let self, self.generation == expectedGeneration else { return }
            switch result {
            case .success(let view):
                // A parallel page may already have established that this
                // context must use snapshots. Do not restore its old cursors.
                guard !self.readViewUnavailable else {
                    onFallback()
                    guard self.generation == expectedGeneration else { return }
                    self.fetchSnapshot(sessionId: sessionId, user: user, localDevice: localDevice) {
                        completion($0.map(SessionRead.snapshot))
                    }
                    return
                }
                completion(.success(.view(view)))
            case .failure(let error):
                guard self.disableReadViewIfUnsupported(error) else {
                    completion(.failure(error)); return
                }
                // Keep the negotiated projection and original identity. Only the
                // read endpoint changes; no commands are retried here.
                os_log("Remote read-view unavailable; using snapshot", log: AppLog.remote, type: .info)
                onFallback()
                guard self.generation == expectedGeneration else { return }
                self.fetchSnapshot(sessionId: sessionId, user: user, localDevice: localDevice) {
                    completion($0.map(SessionRead.snapshot))
                }
            }
        }
        // A complete decision section can span several pages even while messages are syncing.
        // Resolve that list before replacing pending approvals from the previous read.
        func collect(_ view: RemoteSessionReadView, seen: Set<String>) {
            guard let cursor = view.decisions.approvalsNextCursor else { finish(.success(view)); return }
            guard !seen.contains(cursor), seen.count < 20 else {
                finish(.failure(RemoteSessionServiceError.contentChanged)); return
            }
            fetchReadView(sessionId: sessionId, approvalsCursor: cursor, user: user, localDevice: localDevice) { result in
                guard self.generation == expectedGeneration else { return }
                switch result {
                case .failure(let error): finish(.failure(error))
                case .success(let page):
                    guard page.viewVersion == view.viewVersion, page.identity == view.identity,
                          page.readSeq == view.readSeq, page.readerGeneration == view.readerGeneration,
                          page.controlCheckpointVersion == view.controlCheckpointVersion,
                          page.activeSnapshotVersion == view.activeSnapshotVersion, page.approvalsReady else {
                        finish(.failure(RemoteSessionServiceError.contentChanged)); return
                    }
                    var merged = view
                    merged.decisions.approvals = RemoteSessionMerge.approvals(view.decisions.approvals, incoming: page.decisions.approvals)
                    merged.decisions.approvalsNextCursor = page.decisions.approvalsNextCursor
                    collect(merged, seen: seen.union([cursor]))
                }
            }
        }
        fetchReadView(sessionId: sessionId, user: user, localDevice: localDevice) { result in
            guard self.generation == expectedGeneration else { return }
            if case .success(let view) = result, view.viewVersion == "1", view.identity.sessionId == sessionId,
               view.approvalsReady, !view.isComplete, !self.readViewUnavailable {
                collect(view, seen: [])
            } else {
                finish(result)
            }
        }
    }

    func fetchSnapshot(
        sessionId: String,
        messageLimit: Int = 50,
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionSnapshot, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "snapshot") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: path,
            query: [.init(name: "messageLimit", value: String(max(1, min(messageLimit, 100)))), RemoteHistoryQuery.anchor],
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchReadView(
        sessionId: String, messageLimit: Int = 50,
        beforeCursor: String? = nil, toolsCursor: String? = nil,
        approvalsCursor: String? = nil, questionsCursor: String? = nil,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionReadView, Error>) -> Void
    ) {
        guard let encodedId = encoded(sessionId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [URLQueryItem(name: "messageLimit", value: String(max(1, min(messageLimit, 100)))),
                     RemoteHistoryQuery.anchor]
        for (name, cursor) in [
            ("beforeCursor", beforeCursor), ("toolsCursor", toolsCursor),
            ("approvalsCursor", approvalsCursor), ("questionsCursor", questionsCursor)
        ] {
            if let cursor, !cursor.isEmpty { query.append(.init(name: name, value: cursor)) }
        }
        get(
            path: "/api/remote/v2/sessions/\(encodedId)/read-view",
            query: query,
            user: user, localDevice: localDevice
        ) { (result: Result<RemoteSessionReadView, Error>) in
            completion(result.flatMap { view in
                guard view.identity.sessionId == sessionId,
                      view.session.map({ $0.sessionId == sessionId && $0.deviceId == view.identity.deviceId }) ?? true else {
                    return .failure(RemoteSessionServiceError.contentChanged)
                }
                return .success(view)
            })
        }
    }

    func fetchMessages(
        sessionId: String, beforeCursor: String?, limit: Int = 50, prioritizeHistory: Bool = false,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteMessagePage, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "messages") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 100))))]
        query.append(RemoteHistoryQuery.anchor)
        if prioritizeHistory { query.append(.init(name: "historyPriority", value: "1")) }
        if let cursor = beforeCursor, !cursor.isEmpty { query.append(.init(name: "beforeCursor", value: cursor)) }
        get(path: path, query: query, user: user, localDevice: localDevice, completion: completion)
    }

    func fetchMessage(
        sessionId: String, messageId: String, minimumRevision: String,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteMessageDetail, Error>) -> Void
    ) {
        guard let session = encoded(sessionId), let message = encoded(messageId) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: "/api/remote/v1/sessions/\(session)/messages/\(message)",
            query: [.init(name: "minRevision", value: minimumRevision)],
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchReplyContentVersion(
        sessionId: String, reference: RemoteReplyContentReference,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteReplyContentVersion, Error>) -> Void
    ) {
        guard let session = encoded(sessionId),
              let content = encoded(reference.contentId),
              let version = encoded(reference.version) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: "/api/remote/v1/sessions/\(session)/contents/\(content)/versions/\(version)",
            query: [], user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchReplyContentChunks(
        sessionId: String, reference: RemoteReplyContentReference, cursor: String?,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteReplyContentChunkPage, Error>) -> Void
    ) {
        guard let session = encoded(sessionId),
              let content = encoded(reference.contentId),
              let version = encoded(reference.version) else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        let query = cursor.map { [URLQueryItem(name: "cursor", value: $0)] } ?? []
        get(
            path: "/api/remote/v1/sessions/\(session)/contents/\(content)/versions/\(version)/chunks",
            query: query, user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchEvents(
        sessionId: String, afterSeq: String, limit: Int = 100,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteSessionEventPage, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "events") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        get(
            path: path,
            query: [
                .init(name: "afterSeq", value: afterSeq),
                .init(name: "limit", value: String(max(1, min(limit, 200))))
            ],
            user: user, localDevice: localDevice, completion: completion
        )
    }

    func fetchTools(
        sessionId: String, cursor: String?, limit: Int = 100,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteToolPage, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "tools") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 200))))]
        if let cursor = cursor, !cursor.isEmpty { query.append(.init(name: "cursor", value: cursor)) }
        get(path: path, query: query, user: user, localDevice: localDevice, completion: completion)
    }

    func fetchPendingApprovals(
        sessionId: String, cursor: String?, limit: Int = 100,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteApprovalPage, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "approvals") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [
            URLQueryItem(name: "status", value: "pending"),
            URLQueryItem(name: "limit", value: String(max(1, min(limit, 100))))
        ]
        if let cursor = cursor, !cursor.isEmpty { query.append(.init(name: "cursor", value: cursor)) }
        get(path: path, query: query, user: user, localDevice: localDevice, completion: completion)
    }

    func fetchPendingQuestions(
        sessionId: String, cursor: String?, limit: Int = 10,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteQuestionPage, Error>) -> Void
    ) {
        guard let path = sessionPath(sessionId, suffix: "questions") else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier)); return
        }
        var query = [URLQueryItem(name: "limit", value: String(max(1, min(limit, 20))))]
        if let cursor = cursor, !cursor.isEmpty {
            query.append(.init(name: "cursor", value: cursor))
        } else {
            query.append(.init(name: "status", value: "pending"))
        }
        get(path: path, query: query, user: user, localDevice: localDevice, completion: completion)
    }

    private func downloadInputAttachmentChunk(
        asset: RemoteInputAssetMetadata, sessionId: String, messageId: String,
        scope: RemoteOwnerScope, metadata: RemoteInputAttachmentFileMetadata,
        partURL: URL, finalURL: URL, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity, generation: Int,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        guard self.fileReadGeneration == generation, metadata.downloadedBytes < metadata.sizeBytes,
              let encodedAsset = encoded(asset.assetId) else { return }
        let remaining = metadata.sizeBytes - metadata.downloadedBytes
        let length = min(Int64(Limit.artifactChunkBytes), remaining)
        let shouldRange = metadata.downloadedBytes > 0
            || metadata.sizeBytes > Int64(Limit.artifactChunkBytes)
        let range = shouldRange
            ? "bytes=\(metadata.downloadedBytes)-\(metadata.downloadedBytes + length - 1)"
            : nil
        getBinary(
            path: "/api/remote/v1/input-assets/\(encodedAsset)/content",
            query: [
                .init(name: "sessionId", value: sessionId),
                .init(name: "messageId", value: messageId)
            ], range: range, maximumBytes: Int(length),
            user: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self = self, self.fileReadGeneration == generation else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let response):
                self.artifactQueue.async {
                    var next = metadata
                    do {
                        let etag = try Self.validateFileResponse(
                            response, expectedMimeType: metadata.mimeType,
                            sizeBytes: metadata.sizeBytes, sha256: metadata.sha256,
                            downloadedBytes: metadata.downloadedBytes,
                            requestedRange: range
                        )
                        if let previous = metadata.etag, previous != etag {
                            try self.attachmentFiles.resetPartial(
                                metadata: &next, partURL: partURL
                            )
                            DispatchQueue.main.async {
                                self.downloadInputAttachmentChunk(
                                    asset: asset, sessionId: sessionId, messageId: messageId,
                                    scope: scope, metadata: next, partURL: partURL,
                                    finalURL: finalURL, user: user, localDevice: localDevice,
                                    generation: generation, progress: progress,
                                    completion: completion
                                )
                            }
                            return
                        }
                        try self.attachmentFiles.append(
                            response.data, etag: etag, metadata: &next,
                            partURL: partURL, scope: scope
                        )
                        if next.downloadedBytes == next.sizeBytes {
                            let url = try self.attachmentFiles.finish(
                                metadata: &next, partURL: partURL, finalURL: finalURL
                            )
                            DispatchQueue.main.async {
                                guard self.fileReadGeneration == generation else { return }
                                progress(next.sizeBytes, next.sizeBytes)
                                completion(.success(url))
                            }
                        } else {
                            DispatchQueue.main.async {
                                guard self.fileReadGeneration == generation else { return }
                                progress(next.downloadedBytes, next.sizeBytes)
                                self.downloadInputAttachmentChunk(
                                    asset: asset, sessionId: sessionId, messageId: messageId,
                                    scope: scope, metadata: next, partURL: partURL,
                                    finalURL: finalURL, user: user, localDevice: localDevice,
                                    generation: generation, progress: progress,
                                    completion: completion
                                )
                            }
                        }
                    } catch {
                        DispatchQueue.main.async {
                            guard self.fileReadGeneration == generation else { return }
                            completion(.failure(error))
                        }
                    }
                }
            }
        }
    }

    private func downloadArtifactChunk(
        sessionId: String, artifactId: String, version: RemoteArtifactVersion, representation: RemoteArtifactRepresentation,
        scope: RemoteOwnerScope, metadata: RemoteArtifactFileMetadata,
        partURL: URL, finalURL: URL, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity, generation: Int,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        guard self.fileReadGeneration == generation, metadata.downloadedBytes < metadata.sizeBytes,
              let session = encoded(sessionId), let artifact = encoded(artifactId),
              let encodedVersion = encoded(version.artifactVersion) else { return }
        let remaining = metadata.sizeBytes - metadata.downloadedBytes
        let length = min(Int64(Limit.artifactChunkBytes), remaining)
        let shouldRange = metadata.downloadedBytes > 0 || metadata.sizeBytes > Int64(Limit.artifactChunkBytes)
        let range = shouldRange
            ? "bytes=\(metadata.downloadedBytes)-\(metadata.downloadedBytes + length - 1)"
            : nil
        getBinary(
            path: "/api/remote/v1/sessions/\(session)/artifacts/\(artifact)/versions/\(encodedVersion)/\(representation.rawValue)",
            range: range, maximumBytes: Int(length), user: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self = self, self.fileReadGeneration == generation else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let response):
                self.artifactQueue.async {
                    var next = metadata
                    var stage = "response"
                    do {
                        let etag = try Self.validateArtifactResponse(
                            response, metadata: metadata, requestedRange: range
                        )
                        if let previous = metadata.etag, previous != etag {
                            stage = "reset_partial"
                            try self.artifactFiles.resetPartial(metadata: &next, partURL: partURL)
                            DispatchQueue.main.async {
                                self.downloadArtifactChunk(
                                    sessionId: sessionId, artifactId: artifactId, version: version,
                                    representation: representation, scope: scope, metadata: next, partURL: partURL, finalURL: finalURL,
                                    user: user, localDevice: localDevice, generation: generation,
                                    progress: progress, completion: completion
                                )
                            }
                            return
                        }
                        stage = "append"
                        try self.artifactFiles.append(
                            response.data, etag: etag, metadata: &next,
                            partURL: partURL, scope: scope
                        )
                        if next.downloadedBytes == next.sizeBytes {
                            stage = "finish"
                            let url = try self.artifactFiles.finish(
                                metadata: &next, partURL: partURL, finalURL: finalURL
                            )
                            DispatchQueue.main.async {
                                guard self.fileReadGeneration == generation else { return }
                                progress(next.sizeBytes, next.sizeBytes)
                                completion(.success(url))
                            }
                        } else {
                            DispatchQueue.main.async {
                                guard self.fileReadGeneration == generation else { return }
                                progress(next.downloadedBytes, next.sizeBytes)
                                self.downloadArtifactChunk(
                                    sessionId: sessionId, artifactId: artifactId, version: version,
                                    representation: representation, scope: scope, metadata: next, partURL: partURL, finalURL: finalURL,
                                    user: user, localDevice: localDevice, generation: generation,
                                    progress: progress, completion: completion
                                )
                            }
                        }
                    } catch {
                        DiagnosticLog.record("artifact_download_failed stage=\(stage) representation=\(representation.rawValue) code=\((error as NSError).code)", category: .remote)
                        DispatchQueue.main.async {
                            guard self.fileReadGeneration == generation else { return }
                            completion(.failure(error))
                        }
                    }
                }
            }
        }
    }

    private static func validateArtifactResponse(
        _ response: RemoteBinaryResponse, metadata: RemoteArtifactFileMetadata,
        requestedRange: String?
    ) throws -> String {
        try validateFileResponse(
            response, expectedMimeType: metadata.mimeType,
            sizeBytes: metadata.sizeBytes, sha256: metadata.sha256,
            downloadedBytes: metadata.downloadedBytes, requestedRange: requestedRange
        )
    }

    private static func validateFileResponse(
        _ response: RemoteBinaryResponse, expectedMimeType: String,
        sizeBytes: Int64, sha256: String, downloadedBytes: Int64,
        requestedRange: String?
    ) throws -> String {
        let lengthHeader = response.header("content-length")
        let contentLength = lengthHeader.flatMap(Int64.init)
        func rejected(_ field: String) -> RemoteArtifactFileError {
            let coding = response.header("content-encoding")?.lowercased()
            let encoding = coding.map { ["identity", "gzip", "br", "deflate", "zstd"].contains($0) ? $0 : "other" } ?? "absent"
            DiagnosticLog.record("file_response_rejected field=\(field) status=\(response.statusCode) header_bytes=\(contentLength ?? -1) body_bytes=\(response.data.count) expected_bytes=\(sizeBytes) offset=\(downloadedBytes) ranged=\(requestedRange != nil) encoding=\(encoding)", category: .remote)
            return .invalidResponse
        }
        guard let contentLength, contentLength > 0, contentLength == Int64(response.data.count) else {
            throw rejected(lengthHeader == nil ? "content_length_missing" : "content_length_invalid")
        }
        guard response.header("content-disposition")?.lowercased().hasPrefix("attachment") == true else { throw rejected("disposition") }
        guard response.header("x-content-type-options")?.lowercased() == "nosniff" else { throw rejected("nosniff") }
        let cache = response.header("cache-control")?.lowercased()
        guard cache?.contains("private") == true, cache?.contains("no-store") == true else { throw rejected("cache_control") }
        guard response.header("content-type")?.split(separator: ";").first?
            .trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == expectedMimeType.lowercased() else { throw rejected("mime_type") }
        guard let rawETag = response.header("etag") else { throw rejected("etag_missing") }
        let etag = rawETag.trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            .lowercased()
        guard etag == sha256.lowercased() else {
            throw rejected("etag_digest")
        }
        if requestedRange == nil {
            guard response.statusCode == 200,
                  downloadedBytes == 0,
                  Int64(response.data.count) == sizeBytes else {
                throw rejected("full_response")
            }
        } else {
            guard response.statusCode == 206,
                  let contentRange = response.header("content-range"),
                  validContentRange(
                    contentRange, start: downloadedBytes,
                    length: Int64(response.data.count), total: sizeBytes
                  ) else { throw rejected("content_range") }
        }
        return etag
    }

    private static func validContentRange(
        _ value: String, start: Int64, length: Int64, total: Int64
    ) -> Bool {
        let prefix = "bytes "
        guard value.lowercased().hasPrefix(prefix), length > 0 else { return false }
        let components = value.dropFirst(prefix.count).split(separator: "/", omittingEmptySubsequences: false)
        guard components.count == 2, Int64(components[1]) == total else { return false }
        let bounds = components[0].split(separator: "-", omittingEmptySubsequences: false)
        guard bounds.count == 2, Int64(bounds[0]) == start,
              Int64(bounds[1]) == start + length - 1 else { return false }
        return true
    }

    private func getBinary(
        path: String, query: [URLQueryItem] = [], range: String?, maximumBytes: Int,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemoteBinaryResponse, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteSessionServiceError.bootstrapIncomplete)); return
        }
        let expectedGeneration = fileReadGeneration
        auth.accessToken(for: user) { [weak self] result in
            guard let self = self, self.fileReadGeneration == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                self.performGetBinary(
                    path: path, query: query, range: range, maximumBytes: maximumBytes,
                    token: token, credential: credential, user: user,
                    syncTarget: localDevice.registration?.syncTarget,
                    generation: expectedGeneration, mayRefresh: true,
                    completion: completion
                )
            }
        }
    }

    private func performGetBinary(
        path: String, query: [URLQueryItem], range: String?, maximumBytes: Int,
        token: String, credential: String, user: LoginUser,
        syncTarget: RemoteSyncTarget?,
        generation: Int, mayRefresh: Bool,
        completion: @escaping (Result<RemoteBinaryResponse, Error>) -> Void
    ) {
        let task = api.getBinary(
            path: path, queryItems: query, accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget,
            range: range, maximumBytes: maximumBytes, requestIdentityEncoding: true
        ) { [weak self] result in
            guard let self = self, self.fileReadGeneration == generation else { return }
            self.fileReadTasks.removeAll { $0.state == .completed || $0.state == .canceling }
            guard case .failure(let error) = result, error.isUnauthorized, mayRefresh else {
                completion(result.mapError { $0 as Error }); return
            }
            self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                guard let self = self, self.fileReadGeneration == generation else { return }
                switch refreshResult {
                case .failure(let error): completion(.failure(error))
                case .success(let refreshed):
                    self.performGetBinary(
                        path: path, query: query, range: range, maximumBytes: maximumBytes,
                        token: refreshed, credential: credential, user: user,
                        syncTarget: syncTarget,
                        generation: generation, mayRefresh: false, completion: completion
                    )
                }
            }
        }
        if let task = task { fileReadTasks.append(task) }
    }

    private struct HistoryQuestionBody: Encodable {
        let deviceId: String
        let id: String
        let revision: String
        let requestId: String
        let text: String
        let createFromIm: Bool?
    }

    func askAboutRun(device: String, item: DesktopHistoryPage.Item, draft: RunQuestionDraft,
                     user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
                     completion: @escaping (Result<RunConversation, Error>) -> Void) {
        guard item.acceptsQuestion || item.allowsIndependentTask, draft.valid, localDevice.registration?.syncTarget != nil else {
            completion(.failure(RemoteSessionServiceError.invalidIdentifier))
            return
        }
        let body = HistoryQuestionBody(deviceId: device, id: item.id, revision: item.revision,
                                       requestId: draft.requestId, text: draft.text,
                                       createFromIm: item.allowsIndependentTask ? true : nil)
        post(path: "/api/remote/v1/automation-history/follow-up", body: body,
             user: user, localDevice: localDevice, completion: completion)
    }

    func automationHistory(device: String, kind: DesktopHistoryKind, cursor: String?,
                           user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
                           completion: @escaping (Result<DesktopHistoryPage, Error>) -> Void) {
        var query = [URLQueryItem(name: "deviceId", value: device), URLQueryItem(name: "kind", value: kind.rawValue),
                     URLQueryItem(name: "actions", value: "1")]
        if let cursor = cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        get(path: "/api/remote/v1/automation-history", query: query, user: user, localDevice: localDevice,
            completion: completion)
    }

    private func get<Response: Decodable>(
        path: String, query: [URLQueryItem], user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteSessionServiceError.bootstrapIncomplete)); return
        }
        let expectedGeneration = generation
        auth.accessToken(for: user) { [weak self] tokenResult in
            guard let self = self, self.generation == expectedGeneration else { return }
            switch tokenResult {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                self.performGet(
                    path: path, query: query, token: token, credential: credential,
                    syncTarget: localDevice.registration?.syncTarget,
                    user: user, generation: expectedGeneration, mayRefresh: true,
                    additionalHeaders: additionalHeaders,
                    completion: completion
                )
            }
        }
    }

    private func performGet<Response: Decodable>(
        path: String, query: [URLQueryItem], token: String, credential: String,
        syncTarget: RemoteSyncTarget?,
        user: LoginUser, generation: Int, mayRefresh: Bool,
        additionalHeaders: [String: String],
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        let task = api.get(
            path: path, queryItems: query, accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget,
            additionalHeaders: additionalHeaders
        ) { [weak self] (result: Result<Response, RemoteAPIError>) in
            guard let self = self, self.generation == generation else { return }
            self.tasks.removeAll { $0.state == .completed || $0.state == .canceling }
            DispatchQueue.main.async { [weak self] in
                self?.tasks.removeAll { $0.state == .completed || $0.state == .canceling }
            }
            guard case .failure(let error) = result, error.isUnauthorized, mayRefresh else {
                completion(result.mapError { $0 as Error }); return
            }
            os_log("Remote session request refreshing rejected token once", log: AppLog.remote, type: .info)
            self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                guard let self = self, self.generation == generation else { return }
                switch refreshResult {
                case .failure(let error): completion(.failure(error))
                case .success(let refreshed):
                    self.performGet(
                        path: path, query: query, token: refreshed, credential: credential,
                        syncTarget: syncTarget,
                        user: user, generation: generation, mayRefresh: false,
                        additionalHeaders: additionalHeaders, completion: completion
                    )
                }
            }
        }
        if let task = task { tasks.append(task) }
    }

    private func getData(
        path: String, query: [URLQueryItem], maximumBytes: Int,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<Data, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteSessionServiceError.bootstrapIncomplete)); return
        }
        let expectedGeneration = fileReadGeneration
        auth.accessToken(for: user) { [weak self] result in
            guard let self = self, self.fileReadGeneration == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                self.performGetData(
                    path: path, query: query, maximumBytes: maximumBytes,
                    token: token, credential: credential, user: user,
                    syncTarget: localDevice.registration?.syncTarget,
                    generation: expectedGeneration, mayRefresh: true,
                    completion: completion
                )
            }
        }
    }

    private func performGetData(
        path: String, query: [URLQueryItem], maximumBytes: Int,
        token: String, credential: String, user: LoginUser,
        syncTarget: RemoteSyncTarget?,
        generation: Int, mayRefresh: Bool,
        completion: @escaping (Result<Data, Error>) -> Void
    ) {
        let task = api.getData(
            path: path, queryItems: query, accessToken: token,
            deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget,
            maximumBytes: maximumBytes
        ) { [weak self] result in
            guard let self = self, self.fileReadGeneration == generation else { return }
            self.fileReadTasks.removeAll { $0.state == .completed || $0.state == .canceling }
            guard case .failure(let error) = result, error.isUnauthorized, mayRefresh else {
                completion(result.mapError { $0 as Error }); return
            }
            self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                guard let self = self, self.fileReadGeneration == generation else { return }
                switch refreshResult {
                case .failure(let error): completion(.failure(error))
                case .success(let refreshed):
                    self.performGetData(
                        path: path, query: query, maximumBytes: maximumBytes,
                        token: refreshed, credential: credential, user: user,
                        syncTarget: syncTarget,
                        generation: generation, mayRefresh: false,
                        completion: completion
                    )
                }
            }
        }
        if let task = task { fileReadTasks.append(task) }
    }

    private func post<Response: Decodable, Body: Encodable>(
        path: String, body: Body, user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteSessionServiceError.bootstrapIncomplete)); return
        }
        let expectedGeneration = generation
        auth.accessToken(for: user) { [weak self] tokenResult in
            guard let self = self, self.generation == expectedGeneration else { return }
            switch tokenResult {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                self.performPost(path: path, body: body, token: token, credential: credential,
                                 syncTarget: localDevice.registration?.syncTarget,
                                 user: user, generation: expectedGeneration, mayRefresh: true,
                                 additionalHeaders: additionalHeaders,
                                 completion: completion)
            }
        }
    }

    private func performPost<Response: Decodable, Body: Encodable>(
        path: String, body: Body, token: String, credential: String,
        syncTarget: RemoteSyncTarget?, user: LoginUser,
        generation: Int, mayRefresh: Bool,
        additionalHeaders: [String: String],
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        let task = api.post(
            path: path, body: body, accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget,
            additionalHeaders: additionalHeaders
        ) { [weak self] (result: Result<Response, RemoteAPIError>) in
            guard let self = self, self.generation == generation else { return }
            self.tasks.removeAll { $0.state == .completed || $0.state == .canceling }
            guard case .failure(let error) = result, error.isUnauthorized, mayRefresh else {
                completion(result.mapError { $0 as Error }); return
            }
            self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                guard let self = self, self.generation == generation else { return }
                switch refreshResult {
                case .failure(let error): completion(.failure(error))
                case .success(let refreshed):
                    self.performPost(path: path, body: body, token: refreshed, credential: credential,
                                     syncTarget: syncTarget,
                                     user: user, generation: generation, mayRefresh: false,
                                     additionalHeaders: additionalHeaders,
                                     completion: completion)
                }
            }
        }
        if let task = task { tasks.append(task) }
    }

    private func put<Response: Decodable>(
        path: String, body: Data, additionalHeaders: [String: String], user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteSessionServiceError.bootstrapIncomplete)); return
        }
        let expectedGeneration = generation
        auth.accessToken(for: user) { [weak self] result in
            guard let self = self, self.generation == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                self.performPut(path: path, body: body, token: token, credential: credential,
                                syncTarget: localDevice.registration?.syncTarget,
                                user: user, generation: expectedGeneration, mayRefresh: true,
                                additionalHeaders: additionalHeaders, completion: completion)
            }
        }
    }

    private func performPut<Response: Decodable>(
        path: String, body: Data, token: String, credential: String,
        syncTarget: RemoteSyncTarget?, user: LoginUser,
        generation: Int, mayRefresh: Bool, additionalHeaders: [String: String],
        completion: @escaping (Result<Response, Error>) -> Void
    ) {
        let task = api.put(
            path: path, bodyData: body, accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget,
            additionalHeaders: additionalHeaders
        ) { [weak self] (result: Result<Response, RemoteAPIError>) in
            guard let self = self, self.generation == generation else { return }
            self.tasks.removeAll { $0.state == .completed || $0.state == .canceling }
            guard case .failure(let error) = result, error.isUnauthorized, mayRefresh else {
                completion(result.mapError { $0 as Error }); return
            }
            self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                guard let self = self, self.generation == generation else { return }
                switch refreshResult {
                case .failure(let error): completion(.failure(error))
                case .success(let refreshed):
                    self.performPut(path: path, body: body, token: refreshed, credential: credential,
                                    syncTarget: syncTarget,
                                    user: user, generation: generation, mayRefresh: false,
                                    additionalHeaders: additionalHeaders, completion: completion)
                }
            }
        }
        if let task = task { tasks.append(task) }
    }

    private func sessionPath(_ sessionId: String, suffix: String) -> String? {
        guard let session = encoded(sessionId) else { return nil }
        return "/api/remote/v1/sessions/\(session)/\(suffix)"
    }

    private func encoded(_ value: String) -> String? {
        guard !value.isEmpty else { return nil }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed)
    }
}
