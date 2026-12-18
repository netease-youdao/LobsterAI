import Foundation
import os.log

enum RemoteCommandServiceError: LocalizedError {
    case invalidRequest
    case textTooLarge
    case bootstrapIncomplete

    var errorDescription: String? {
        switch self {
        case .invalidRequest: return L10n.source("命令内容无效，请刷新后重试。")
        case .textTooLarge: return L10n.source("输入内容过长，请精简后重试。")
        case .bootstrapIncomplete: return L10n.source("服务尚未就绪，请稍后重试。")
        }
    }
}

final class RemoteCommandService {
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    private let store: RemoteCommandStoring
    private typealias Completion = (Result<RemotePendingCommand, Error>) -> Void
    private struct InFlight {
        let body: Data
        var completions: [Completion]
    }
    private var inFlight: [String: InFlight] = [:]
    private var generation = 0
    private var tasks: [URLSessionDataTask] = []
    private var projectionVersion: RemoteProjectionVersion = .v1

    init(
        api: RemoteAPIClient = .shared,
        auth: RemoteAuthenticating = RemoteAuthService.shared,
        store: RemoteCommandStoring = RemoteStore.shared
    ) {
        self.api = api
        self.auth = auth
        self.store = store
    }

    func invalidate() {
        generation += 1
        inFlight.removeAll()
        tasks.forEach { $0.cancel() }
        tasks.removeAll()
    }

    func configureProjection(_ version: RemoteProjectionVersion) {
        projectionVersion = version
    }

    // Realtime recovery can fire while POST is still awaiting its response.
    // Join that operation instead of querying/resubmitting the same command.
    private func coalesce(commandId: String, body: Data, scope: RemoteOwnerScope,
                          completion: @escaping Completion, operation: (@escaping Completion) -> Void) {
        let key = scope.namespaceKey + "|" + commandId
        if let existing = inFlight[key] {
            guard existing.body == body else {
                completion(.failure(RemoteStoreError.commandConflict))
                return
            }
            inFlight[key]?.completions.append(completion)
            return
        }
        let expectedGeneration = generation
        inFlight[key] = InFlight(body: body, completions: [completion])
        operation { [weak self] result in
            guard let self, self.generation == expectedGeneration else { return }
            let callbacks = self.inFlight.removeValue(forKey: key)?.completions ?? []
            callbacks.forEach { $0(result) }
        }
    }

    func submit(
        _ request: RemoteCommandRequest, maxTextBytes: Int, scope: RemoteOwnerScope,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        guard Self.isValid(request, maxTextBytes: maxTextBytes) else {
            completion(.failure(Self.validationError(request, maxTextBytes: maxTextBytes)))
            return
        }
        guard let body = try? RemoteCommandCodec.encode(request) else {
            completion(.failure(RemoteCommandServiceError.invalidRequest))
            return
        }
        coalesce(commandId: request.commandId, body: body, scope: scope, completion: completion) { done in
            submitOnce(request, body: body, scope: scope,
                       user: user, localDevice: localDevice, completion: done)
        }
    }

    func reconcile(
        _ pending: RemotePendingCommand, scope: RemoteOwnerScope,
        user: LoginUser, localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        coalesce(commandId: pending.commandId, body: pending.requestBody, scope: scope, completion: completion) { done in
            reconcileOnce(pending, scope: scope, user: user, localDevice: localDevice, completion: done)
        }
    }

    private func submitOnce(
        _ request: RemoteCommandRequest,
        body: Data,
        scope: RemoteOwnerScope,
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        let pending = RemotePendingCommand(
            request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .queuedLocal, response: nil, firstSubmittedAt: nil,
            nextReconcileAt: nil, updatedAt: Date()
        )
        let expectedGeneration = generation
        store.persistCommand(pending, scope: scope) { [weak self] result in
            guard let self, self.generation == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let persisted) where persisted.status.isTerminal:
                completion(.success(persisted))
            case .success(let persisted) where persisted.firstSubmittedAt != nil:
                self.reconcileOnce(
                    persisted, scope: scope, user: user, localDevice: localDevice,
                    completion: completion
                )
            case .success(let persisted):
                var fields: [RLogField: String] = [.commandID: request.commandId, .commandType: request.type.rawValue,
                    .conversationState: request.sessionId == nil ? "new" : "continue"]
                if case .approvalResponse(_, _, _, _, let decision) = request.payload { fields[.decision] = decision.rawValue }
                if case .questionResponse(_, _, _, _, let action, _) = request.payload { fields[.decision] = action.rawValue }
                let analytics = AppAnalytics.begin(.command, fields, id: request.commandId)
                self.beginSubmission(
                    persisted, scope: scope, user: user, localDevice: localDevice,
                    completion: { result in
                        switch result {
                        case .success(let command):
                            analytics.record(stage: "receipt", outcome: "received", fields: [.commandStatus: command.status.rawValue])
                        case .failure(let error):
                            analytics.record(stage: "receipt", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
                        }
                        completion(result)
                    }
                )
            }
        }
    }

    private func reconcileOnce(
        _ pending: RemotePendingCommand,
        scope: RemoteOwnerScope,
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        guard !pending.status.isTerminal else { completion(.success(pending)); return }
        authenticated(
            user: user, localDevice: localDevice, generation: generation,
            operation: { [weak self] token, credential, syncTarget, mayRefresh, done in
                self?.performQuery(
                    pending, scope: scope, user: user, token: token, credential: credential,
                    syncTarget: syncTarget, mayRefresh: mayRefresh,
                    resubmitIfMissing: true, completion: done
                )
            }, completion: completion
        )
    }

    func recoverUnresolved(
        scope: RemoteOwnerScope,
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<[RemotePendingCommand], Error>) -> Void
    ) {
        let expectedGeneration = generation
        store.loadUnresolvedCommands(scope: scope) { [weak self] result in
            guard let self, self.generation == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let commands):
                guard !commands.isEmpty else { completion(.success([])); return }
                // All store/API callbacks arrive on main. A closure-based batch can be
                // released when invalidation drops callbacks; a DispatchGroup waiting
                // for cancelled callbacks would retain its notify closure indefinitely.
                var recovered = commands
                var remaining = commands.count
                let receive: (Int, RemotePendingCommand) -> Void = { [weak self] index, value in
                    guard let self, self.generation == expectedGeneration else { return }
                    recovered[index] = value
                    remaining -= 1
                    if remaining == 0 { completion(.success(recovered)) }
                }
                for (index, command) in commands.enumerated() {
                    self.reconcile(command, scope: scope, user: user, localDevice: localDevice) { [weak self] result in
                        guard let self, self.generation == expectedGeneration else { return }
                        if case .success(let value) = result {
                            receive(index, value)
                        } else {
                            // Publish the persisted rejection, never a stale submitting snapshot.
                            self.store.loadCommand(commandId: command.commandId, scope: scope) { latest in
                                if case .success(let value?) = latest { receive(index, value) }
                                else { receive(index, command) }
                            }
                        }
                    }
                }
            }
        }
    }

    private func beginSubmission(
        _ pending: RemotePendingCommand, scope: RemoteOwnerScope, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        var submitting = pending
        submitting.status = .submitting
        submitting.firstSubmittedAt = pending.firstSubmittedAt ?? Date()
        submitting.updatedAt = Date()
        let expectedGeneration = generation
        store.updateCommand(submitting, scope: scope) { [weak self] result in
            guard let self, self.generation == expectedGeneration else { return }
            if case .failure(let error) = result {
                completion(.failure(error)); return
            }
            self.authenticated(
                user: user, localDevice: localDevice, generation: self.generation,
                operation: { [weak self] token, credential, syncTarget, mayRefresh, done in
                    self?.performPost(
                        submitting, scope: scope, user: user, token: token,
                        credential: credential, syncTarget: syncTarget,
                        mayRefresh: mayRefresh,
                        queryAfterUncertainFailure: true, completion: done
                    )
                }, completion: completion
            )
        }
    }

    private func authenticated(
        user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity,
        generation expectedGeneration: Int,
        operation: @escaping (
            String, String, RemoteSyncTarget?, Bool,
            @escaping (Result<RemotePendingCommand, Error>) -> Void
        ) -> Void,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        guard let credential = localDevice.credentialHeader else {
            completion(.failure(RemoteCommandServiceError.bootstrapIncomplete)); return
        }
        auth.accessToken(for: user) { [weak self] result in
            guard let self = self, self.generation == expectedGeneration else { return }
            switch result {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                operation(token, credential, localDevice.registration?.syncTarget, true, completion)
            }
        }
    }

    private func performPost(
        _ pending: RemotePendingCommand, scope: RemoteOwnerScope, user: LoginUser,
        token: String, credential: String, syncTarget: RemoteSyncTarget?, mayRefresh: Bool,
        queryAfterUncertainFailure: Bool,
        missingRunAttempt: Int = 0,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        DiagnosticLog.record("command_post command=\(pending.commandId) type=\(pending.request.type.rawValue)", category: .remote)
        let submission: (path: String, body: Data)
        do { submission = try RemoteCommandCodec.submission(pending.request, originalBody: pending.requestBody) }
        catch { completion(.failure(error)); return }
        let currentGeneration = generation
        let task = api.post(
            path: submission.path, bodyData: submission.body,
            accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget
        ) { [weak self] (result: Result<RemoteCommand, RemoteAPIError>) in
            guard let self = self, self.generation == currentGeneration else { return }
            self.pruneTasks()
            DiagnosticLog.record("command_post_result command=\(pending.commandId) outcome=\(DiagnosticLog.outcome(result))", category: .remote)
            if case .failure(let error) = result,
               let delay = Self.missingRunRetryDelay(pending: pending, error: error, attempt: missingRunAttempt) {
                RemoteSyncDiagnostics.record("cancel_waiting_for_run command=\(pending.commandId.prefix(8)) run=\((pending.runId ?? "none").prefix(8)) attempt=\(missingRunAttempt + 1) delay_ms=\(Int(delay * 1000))")
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    guard let self, self.generation == currentGeneration else { return }
                    self.performPost(pending, scope: scope, user: user, token: token,
                        credential: credential, syncTarget: syncTarget, mayRefresh: mayRefresh,
                        queryAfterUncertainFailure: queryAfterUncertainFailure,
                        missingRunAttempt: missingRunAttempt + 1, completion: completion)
                }
                return
            }
            switch result {
            case .success(let response):
                self.persist(response, into: pending, scope: scope, completion: completion)
            case .failure(let error) where error.isUnauthorized && mayRefresh:
                self.auth.refreshAccessToken(for: user) { [weak self] refreshed in
                    guard let self = self, self.generation == currentGeneration else { return }
                    switch refreshed {
                    case .failure(let refreshError): completion(.failure(refreshError))
                    case .success(let newToken):
                        self.performPost(
                            pending, scope: scope, user: user, token: newToken,
                            credential: credential, syncTarget: syncTarget,
                            mayRefresh: false,
                            queryAfterUncertainFailure: queryAfterUncertainFailure,
                            missingRunAttempt: missingRunAttempt,
                            completion: completion
                        )
                    }
                }
            case .failure(let error) where queryAfterUncertainFailure && Self.isUncertain(error):
                var reconciling = pending
                reconciling.status = .reconciling
                reconciling.nextReconcileAt = Date().addingTimeInterval(1)
                reconciling.updatedAt = Date()
                self.store.updateCommand(reconciling, scope: scope) { [weak self] _ in
                    guard let self, self.generation == currentGeneration else { return }
                    self.performQuery(
                        reconciling, scope: scope, user: user, token: token,
                        credential: credential, syncTarget: syncTarget,
                        mayRefresh: mayRefresh,
                        resubmitIfMissing: true
                    ) { result in
                        switch result {
                        case .success:
                            completion(result)
                        case .failure:
                            // The POST outcome is unknown. Preserve that truth for the UI and
                            // let the recovery poll retry GET rather than presenting a false
                            // rejection or encouraging the user to submit a second command.
                            self.store.loadCommand(commandId: pending.commandId, scope: scope) { latest in
                                if case .success(let value?) = latest, value.status.isTerminal {
                                    completion(.success(value))
                                } else {
                                    completion(.success(reconciling))
                                }
                            }
                        }
                    }
                }
            case .failure(let error) where error.isSyncTargetChanged:
                completion(.failure(error))
            case .failure(let error):
                var rejected = pending
                rejected.status = .rejected
                rejected.updatedAt = Date()
                self.store.updateCommand(rejected, scope: scope) { _ in completion(.failure(error)) }
            }
        }
        if let task = task { tasks.append(task) }
    }

    private func performQuery(
        _ pending: RemotePendingCommand, scope: RemoteOwnerScope, user: LoginUser,
        token: String, credential: String, syncTarget: RemoteSyncTarget?, mayRefresh: Bool,
        resubmitIfMissing: Bool = false,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        guard let commandId = encoded(pending.commandId) else {
            completion(.failure(RemoteCommandServiceError.invalidRequest)); return
        }
        let currentGeneration = generation
        let task = api.get(
            path: "/api/remote/v1/commands/\(commandId)",
            accessToken: token, deviceCredential: credential,
            projectionVersion: projectionVersion == .v1 ? nil : projectionVersion,
            syncTarget: syncTarget
        ) { [weak self] (result: Result<RemoteCommand, RemoteAPIError>) in
            guard let self = self, self.generation == currentGeneration else { return }
            self.pruneTasks()
            switch result {
            case .success(let response):
                self.persist(response, into: pending, scope: scope, completion: completion)
            case .failure(let error) where resubmitIfMissing && Self.isMissing(error)
                && pending.firstSubmittedAt.map({ Date().timeIntervalSince($0) <= 86_400 }) == true:
                self.performPost(
                    pending, scope: scope, user: user, token: token, credential: credential,
                    syncTarget: syncTarget, mayRefresh: mayRefresh,
                    queryAfterUncertainFailure: false,
                    completion: completion
                )
            case .failure(let error) where error.isUnauthorized && mayRefresh:
                self.auth.refreshAccessToken(for: user) { [weak self] refreshed in
                    guard let self = self, self.generation == currentGeneration else { return }
                    switch refreshed {
                    case .failure(let refreshError): completion(.failure(refreshError))
                    case .success(let newToken):
                        self.performQuery(
                            pending, scope: scope, user: user, token: newToken,
                            credential: credential, syncTarget: syncTarget,
                            mayRefresh: false,
                            resubmitIfMissing: resubmitIfMissing, completion: completion
                        )
                    }
                }
            case .failure(let error): completion(.failure(error))
            }
        }
        if let task = task { tasks.append(task) }
    }

    private func persist(
        _ response: RemoteCommand, into pending: RemotePendingCommand,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand, Error>) -> Void
    ) {
        let updated = RemoteCommandReducer.merge(response, into: pending)
        let expectedGeneration = generation
        DiagnosticLog.record("command_state command=\(pending.commandId) status=\(updated.status.rawValue)", category: .remote)
        store.updateCommand(updated, scope: scope) { [weak self] result in
            switch result {
            case .success:
                if self?.generation == expectedGeneration, updated.status != pending.status {
                    AppAnalytics.record(.command, [.commandID: pending.commandId, .operationID: pending.commandId, .commandType: pending.request.type.rawValue,
                        .stage: "state", .commandStatus: updated.status.rawValue])
                }
                completion(.success(updated))
            case .failure(let error): completion(.failure(error))
            }
        }
    }

    private func pruneTasks() {
        tasks.removeAll { $0.state == .completed || $0.state == .canceling }
    }

    private func encoded(_ value: String) -> String? {
        guard !value.isEmpty else { return nil }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return value.addingPercentEncoding(withAllowedCharacters: allowed)
    }

    private static func validationError(_ request: RemoteCommandRequest, maxTextBytes: Int) -> Error {
        switch request.payload {
        case .createSession(let text, _, _, _), .sendMessage(let text):
            if text.utf8.count > maxTextBytes { return RemoteCommandServiceError.textTooLarge }
        case .preparedInput: break
        default: break
        }
        return RemoteCommandServiceError.invalidRequest
    }

    static func isValid(_ request: RemoteCommandRequest, maxTextBytes: Int) -> Bool {
        guard UUID(uuidString: request.commandId) != nil,
              !request.deviceId.isEmpty,
              RemoteCommandDate.date(request.expiresAt) != nil else { return false }
        switch (request.type, request.payload) {
        case (.createSession, .createSession(let text, _, let agentId, let agentVersion)):
            return request.sessionId == nil && request.expectedControlVersion == nil
                && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && text.utf8.count <= maxTextBytes
                && ((agentId == nil && agentVersion == nil)
                    || (agentId?.isEmpty == false
                        && RemoteDecimalString.normalized(agentVersion ?? "") != nil))
        case (.sendMessage, .sendMessage(let text)):
            return request.sessionId?.isEmpty == false
                && RemoteDecimalString.normalized(request.expectedControlVersion ?? "") != nil
                && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && text.utf8.count <= maxTextBytes
        case (.createSession, .preparedInput(let preparationId, let digest)):
            return request.inputSchemaVersion == 2 && request.sessionId == nil
                && request.expectedControlVersion == nil && request.expectedInputVersion == nil
                && UUID(uuidString: preparationId) != nil && isDigest(digest)
        case (.sendMessage, .preparedInput(let preparationId, let digest)):
            return request.inputSchemaVersion == 2 && request.sessionId?.isEmpty == false
                && RemoteDecimalString.normalized(request.expectedControlVersion ?? "") != nil
                && RemoteDecimalString.normalized(request.expectedInputVersion ?? "") != nil
                && UUID(uuidString: preparationId) != nil && isDigest(digest)
        case (.cancelRun, .cancelRun(let runId)):
            return request.sessionId?.isEmpty == false && !runId.isEmpty
                && (request.expectedControlVersion == nil
                    || RemoteDecimalString.normalized(request.expectedControlVersion ?? "") != nil)
        case (.approvalResponse, .approvalResponse(let runId, let id, let version, let digest, _)):
            return request.sessionId?.isEmpty == false && !runId.isEmpty && !id.isEmpty
                && RemoteDecimalString.normalized(version) != nil && !digest.isEmpty
                && request.expectedControlVersion == nil
        case (.questionResponse, .questionResponse(let runId, let id, let version, let digest, let action, let answers)):
            guard request.sessionId?.isEmpty == false, !runId.isEmpty, !id.isEmpty,
                  RemoteDecimalString.normalized(version) != nil, isDigest(digest),
                  request.expectedControlVersion == nil else { return false }
            let encodedBytes = (try? JSONEncoder().encode(answers).count) ?? Int.max
            return encodedBytes <= 16_384 && (action == .answer || answers.isEmpty)
        case (.setPermissionPreset, .setPermissionPreset):
            return request.inputSchemaVersion == nil && request.sessionId?.isEmpty == false
                && RemoteDecimalString.normalized(request.expectedControlVersion ?? "") != nil
                && request.expectedInputVersion == nil
        default: return false
        }
    }

    private static func isDigest(_ value: String) -> Bool {
        value.count == 64 && value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "0123456789abcdef").contains($0)
        }
    }

    /// A launch receipt can precede the run projection. Retain the stop intent,
    /// retrying only this explicit pre-admission rejection with the exact same
    /// command/body/deadline. Never extend the original 30-second lifetime.
    static func missingRunRetryDelay(pending: RemotePendingCommand, error: RemoteAPIError,
                                     attempt: Int, now: Date = Date()) -> TimeInterval? {
        guard pending.request.type == .cancelRun,
              case .server(400, 47019, "Unknown run", _) = error,
              let submittedAt = pending.firstSubmittedAt, attempt < 12 else { return nil }
        let delay = min(2, 0.5 * pow(2, Double(min(attempt, 2))))
        guard now.timeIntervalSince(submittedAt) + delay < 25 else { return nil }
        return delay
    }

    private static func isUncertain(_ error: RemoteAPIError) -> Bool {
        switch error {
        case .transport, .invalidResponse, .responseTooLarge, .decoding: return true
        case .server(let status, _, _, _): return status >= 500
        default: return false
        }
    }

    private static func isMissing(_ error: RemoteAPIError) -> Bool {
        if case .server(let status, let code, _, _) = error {
            return status == 404 && code != 47000
        }
        return false
    }
}
