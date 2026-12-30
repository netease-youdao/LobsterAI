import CryptoKit
import Foundation

enum RemoteCommandType: String, Codable, CaseIterable {
    case createSession = "create_session"
    case sendMessage = "send_message"
    case cancelRun = "cancel_run"
    case approvalResponse = "approval_response"
    case questionResponse = "question_response"
    case setPermissionPreset = "set_permission_preset"
}

enum RemotePermissionPreset: String, Codable, CaseIterable, Identifiable {
    case readOnly = "read-only"
    case workspaceWrite = "workspace-write"
    case fullAccess = "danger-full-access"

    static func desktopDefault(_ capabilities: [String]) -> Self? {
        let prefix = "permission.default."
        let markers = capabilities.filter { $0.hasPrefix(prefix) }
        guard markers.count == 1, let marker = markers.first else { return nil }
        return Self(rawValue: String(marker.dropFirst(prefix.count)))
    }

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .readOnly: return L10n.source("仅可查看")
        case .workspaceWrite: return L10n.source("工作区内修改")
        case .fullAccess: return L10n.source("完全权限")
        }
    }
}

// The desktop can acknowledge a change before the read model has caught up.
extension RemoteCommandRequest {
    func isPermissionReflected(in session: RemoteSessionSummary) -> Bool {
        guard type == .setPermissionPreset, sessionId == session.sessionId, deviceId == session.deviceId,
              case .setPermissionPreset(let preset) = payload, preset == session.permissionPreset,
              let expectedControlVersion else { return false }
        return RemoteDecimalString.compare(session.controlVersion, expectedControlVersion) == .orderedDescending
    }
}

enum RemoteApprovalDecision: String, Codable {
    case approve
    case deny
}

enum RemoteCommandPayload: Codable, Equatable {
    case createSession(text: String, workspaceId: String?, agentId: String?, expectedAgentVersion: String?)
    case sendMessage(text: String)
    case preparedInput(inputPreparationId: String, inputDigest: String)
    case cancelRun(runId: String)
    case approvalResponse(
        runId: String,
        approvalId: String,
        approvalVersion: String,
        operationDigest: String,
        decision: RemoteApprovalDecision
    )
    case questionResponse(
        runId: String,
        questionId: String,
        questionVersion: String,
        operationDigest: String,
        action: RemoteQuestionAction,
        answers: [String: [String]]
    )
    case setPermissionPreset(preset: RemotePermissionPreset)

    private enum CodingKeys: String, CodingKey {
        case text, workspaceId, agentId, expectedAgentVersion, inputPreparationId, inputDigest
        case runId, approvalId, approvalVersion, operationDigest, decision
        case questionId, questionVersion, action, answers, permissionPreset
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        if let preparationId = try values.decodeIfPresent(String.self, forKey: .inputPreparationId) {
            self = .preparedInput(
                inputPreparationId: preparationId,
                inputDigest: try values.decode(String.self, forKey: .inputDigest)
            )
        } else if let questionId = try values.decodeIfPresent(String.self, forKey: .questionId) {
            self = .questionResponse(
                runId: try values.decode(String.self, forKey: .runId),
                questionId: questionId,
                questionVersion: try values.decode(String.self, forKey: .questionVersion),
                operationDigest: try values.decode(String.self, forKey: .operationDigest),
                action: try values.decode(RemoteQuestionAction.self, forKey: .action),
                answers: try values.decode([String: [String]].self, forKey: .answers)
            )
        } else if let approvalId = try values.decodeIfPresent(String.self, forKey: .approvalId) {
            self = .approvalResponse(
                runId: try values.decode(String.self, forKey: .runId),
                approvalId: approvalId,
                approvalVersion: try values.decode(String.self, forKey: .approvalVersion),
                operationDigest: try values.decode(String.self, forKey: .operationDigest),
                decision: try values.decode(RemoteApprovalDecision.self, forKey: .decision)
            )
        } else if let runId = try values.decodeIfPresent(String.self, forKey: .runId) {
            self = .cancelRun(runId: runId)
        } else if let preset = try values.decodeIfPresent(RemotePermissionPreset.self, forKey: .permissionPreset) {
            self = .setPermissionPreset(preset: preset)
        } else if let text = try values.decodeIfPresent(String.self, forKey: .text) {
            if values.contains(.workspaceId) || values.contains(.agentId) || values.contains(.expectedAgentVersion) {
                self = .createSession(
                    text: text,
                    workspaceId: try values.decodeIfPresent(String.self, forKey: .workspaceId),
                    agentId: try values.decodeIfPresent(String.self, forKey: .agentId),
                    expectedAgentVersion: try values.decodeIfPresent(String.self, forKey: .expectedAgentVersion)
                )
            } else {
                self = .sendMessage(text: text)
            }
        } else {
            throw DecodingError.dataCorruptedError(
                forKey: .text,
                in: values,
                debugDescription: "Unsupported remote command payload"
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .createSession(let text, let workspaceId, let agentId, let expectedAgentVersion):
            try values.encode(text, forKey: .text)
            try values.encodeIfPresent(workspaceId, forKey: .workspaceId)
            try values.encodeIfPresent(agentId, forKey: .agentId)
            try values.encodeIfPresent(expectedAgentVersion, forKey: .expectedAgentVersion)
        case .sendMessage(let text):
            try values.encode(text, forKey: .text)
        case .preparedInput(let preparationId, let digest):
            try values.encode(preparationId, forKey: .inputPreparationId)
            try values.encode(digest, forKey: .inputDigest)
        case .cancelRun(let runId):
            try values.encode(runId, forKey: .runId)
        case .approvalResponse(let runId, let approvalId, let version, let digest, let decision):
            try values.encode(runId, forKey: .runId)
            try values.encode(approvalId, forKey: .approvalId)
            try values.encode(version, forKey: .approvalVersion)
            try values.encode(digest, forKey: .operationDigest)
            try values.encode(decision, forKey: .decision)
        case .questionResponse(let runId, let questionId, let version, let digest, let action, let answers):
            try values.encode(runId, forKey: .runId)
            try values.encode(questionId, forKey: .questionId)
            try values.encode(version, forKey: .questionVersion)
            try values.encode(digest, forKey: .operationDigest)
            try values.encode(action, forKey: .action)
            try values.encode(answers, forKey: .answers)
        case .setPermissionPreset(let preset):
            try values.encode(preset, forKey: .permissionPreset)
        }
    }
}

struct RemoteCommandRequest: Codable, Equatable {
    let commandId: String
    let type: RemoteCommandType
    let deviceId: String
    let sessionId: String?
    let expectedControlVersion: String?
    let expectedInputVersion: String?
    let inputSchemaVersion: Int?
    let expiresAt: String
    var initialPermissionPreset: RemotePermissionPreset? = nil
    let payload: RemoteCommandPayload

    private enum CodingKeys: String, CodingKey {
        case commandId, type, deviceId, sessionId, expectedControlVersion, expectedInputVersion
        case inputSchemaVersion, expiresAt, payload, initialPermissionPreset
    }

    init(
        commandId: String, type: RemoteCommandType, deviceId: String,
        sessionId: String?, expectedControlVersion: String?, expectedInputVersion: String? = nil,
        inputSchemaVersion: Int? = nil, expiresAt: String,
        payload: RemoteCommandPayload
    ) {
        self.commandId = commandId
        self.type = type
        self.deviceId = deviceId
        self.sessionId = sessionId
        self.expectedControlVersion = expectedControlVersion
        self.expectedInputVersion = expectedInputVersion
        self.inputSchemaVersion = inputSchemaVersion
        self.expiresAt = expiresAt
        self.payload = payload
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        commandId = try values.decode(String.self, forKey: .commandId)
        type = try values.decode(RemoteCommandType.self, forKey: .type)
        deviceId = try values.decode(String.self, forKey: .deviceId)
        sessionId = try values.decodeIfPresent(String.self, forKey: .sessionId)
        expectedControlVersion = try values.decodeIfPresent(String.self, forKey: .expectedControlVersion)
        expectedInputVersion = try values.decodeIfPresent(String.self, forKey: .expectedInputVersion)
        inputSchemaVersion = try values.decodeIfPresent(Int.self, forKey: .inputSchemaVersion)
        expiresAt = try values.decode(String.self, forKey: .expiresAt)
        initialPermissionPreset = try values.decodeIfPresent(RemotePermissionPreset.self, forKey: .initialPermissionPreset)
        let decoded = try values.decode(RemoteCommandPayload.self, forKey: .payload)
        if type == .createSession, case .sendMessage(let text) = decoded {
            payload = .createSession(text: text, workspaceId: nil, agentId: nil, expectedAgentVersion: nil)
        } else {
            payload = decoded
        }
    }

    static func createSession(
        commandId: UUID = UUID(), deviceId: String, text: String,
        workspaceId: String? = nil, agentId: String? = nil,
        expectedAgentVersion: String? = nil, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .createSession,
            deviceId: deviceId, sessionId: nil, expectedControlVersion: nil,
            expiresAt: expiresAt, payload: .createSession(
                text: text, workspaceId: workspaceId, agentId: agentId,
                expectedAgentVersion: expectedAgentVersion
            )
        )
    }

    static func sendMessage(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        controlVersion: String, text: String, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .sendMessage,
            deviceId: deviceId, sessionId: sessionId,
            expectedControlVersion: controlVersion, expiresAt: expiresAt,
            payload: .sendMessage(text: text)
        )
    }

    static func preparedCreateSession(
        commandId: UUID = UUID(), deviceId: String, preparationId: String,
        inputDigest: String, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .createSession,
            deviceId: deviceId, sessionId: nil, expectedControlVersion: nil,
            inputSchemaVersion: 2, expiresAt: expiresAt,
            payload: .preparedInput(inputPreparationId: preparationId, inputDigest: inputDigest)
        )
    }

    static func preparedSendMessage(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        controlVersion: String, inputVersion: String, preparationId: String,
        inputDigest: String, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .sendMessage,
            deviceId: deviceId, sessionId: sessionId, expectedControlVersion: controlVersion,
            expectedInputVersion: inputVersion, inputSchemaVersion: 2, expiresAt: expiresAt,
            payload: .preparedInput(inputPreparationId: preparationId, inputDigest: inputDigest)
        )
    }

    static func cancelRun(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        runId: String, expiresAt: String, controlVersion: String? = nil
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .cancelRun,
            deviceId: deviceId, sessionId: sessionId, expectedControlVersion: controlVersion,
            expiresAt: expiresAt, payload: .cancelRun(runId: runId)
        )
    }

    static func respondToApproval(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        approval: RemoteApproval, decision: RemoteApprovalDecision, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .approvalResponse,
            deviceId: deviceId, sessionId: sessionId, expectedControlVersion: nil,
            expiresAt: expiresAt,
            payload: .approvalResponse(
                runId: approval.runId, approvalId: approval.approvalId,
                approvalVersion: approval.approvalVersion,
                operationDigest: approval.operationDigest, decision: decision
            )
        )
    }

    static func respondToQuestion(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        question: RemoteQuestion, action: RemoteQuestionAction,
        answers: [String: [String]], expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .questionResponse,
            deviceId: deviceId, sessionId: sessionId, expectedControlVersion: nil,
            expiresAt: expiresAt,
            payload: .questionResponse(
                runId: question.runId, questionId: question.questionId,
                questionVersion: question.questionVersion,
                operationDigest: question.operationDigest, action: action, answers: answers
            )
        )
    }

    static func setPermissionPreset(
        commandId: UUID = UUID(), deviceId: String, sessionId: String,
        controlVersion: String, preset: RemotePermissionPreset, expiresAt: String
    ) -> RemoteCommandRequest {
        RemoteCommandRequest(
            commandId: commandId.uuidString.lowercased(), type: .setPermissionPreset,
            deviceId: deviceId, sessionId: sessionId, expectedControlVersion: controlVersion,
            expiresAt: expiresAt, payload: .setPermissionPreset(preset: preset)
        )
    }
}

struct RemoteCommandResult: Codable, Equatable {
    let outcome: String
}

struct RemoteExecutionTarget: Codable, Equatable {
    // Older commands and non-agent execution paths may legitimately contain a
    // partial executionTarget. It is diagnostic metadata and must not make the
    // authoritative command receipt undecodable.
    let agentId: String?
    let agentVersion: String?
    let workspaceId: String?
}

struct RemoteCommand: Codable, Equatable {
    let commandId: String
    let type: RemoteCommandType
    let deviceId: String
    let sessionId: String?
    let runId: String?
    let status: String
    let statusVersion: String
    let acceptedAt: String?
    let updatedAt: String
    let expiresAt: String
    let result: RemoteCommandResult?
    let error: RemoteCommonError?
    var executionTarget: RemoteExecutionTarget? = nil

    var isTerminal: Bool {
        ["applied", "rejected", "expired"].contains(status)
    }
}

enum RemoteLocalCommandStatus: String, Codable {
    case queuedLocal
    case submitting
    case accepted
    case received
    case applied
    case rejected
    case expired
    case reconciling

    var isTerminal: Bool {
        self == .applied || self == .rejected || self == .expired
    }
}

struct RemotePendingCommand: Equatable {
    let request: RemoteCommandRequest
    let requestBody: Data
    let bodyHash: String
    var status: RemoteLocalCommandStatus
    var response: RemoteCommand?
    var firstSubmittedAt: Date?
    var nextReconcileAt: Date?
    var updatedAt: Date

    var commandId: String { request.commandId }
    var runId: String? { response?.runId ?? request.payload.runId }
}

enum RemoteRunControlResolver {
    static func canRequestStop(status: String, hasExpiredQuestion: Bool = false) -> Bool {
        ["queued", "running", "reconciling"].contains(status)
            || (status == "waiting_local" && hasExpiredQuestion)
    }

    static func stopBlocksRetry(commandStatus: RemoteLocalCommandStatus, runStatus: String) -> Bool {
        if commandStatus == .rejected || commandStatus == .expired { return false }
        // An applied stop only confirms delivery. A reconciling run explicitly
        // means the computer could not confirm termination; allow a user retry.
        return !(commandStatus == .applied && runStatus == "reconciling")
    }

    static func refreshInterval(status: String?) -> TimeInterval? {
        switch status {
        case "queued", "running": return 6
        case "cancelling", "reconciling": return 15
        default: return nil
        }
    }

    static func currentRun(
        sessionId: String,
        projectedRun: RemoteSessionRun?,
        pendingCommands: [RemotePendingCommand]
    ) -> RemoteSessionRun? {
        if let projectedRun, !isTerminal(projectedRun.status) { return projectedRun }

        let command = pendingCommands
            .filter {
                [.createSession, .sendMessage].contains($0.request.type)
                    && ($0.request.sessionId ?? $0.response?.sessionId) == sessionId
                    && $0.status != .rejected && $0.status != .expired
                    && $0.runId != nil
            }
            .max { $0.updatedAt < $1.updatedAt }
        guard let command, let runId = command.runId else { return nil }

        // A terminal projection for this exact run is newer than the launch receipt.
        if projectedRun?.runId == runId { return nil }
        return RemoteSessionRun(
            runId: runId,
            status: "queued",
            statusVersion: "0",
            startedAt: command.response?.acceptedAt,
            finishedAt: nil,
            error: nil
        )
    }

    private static func isTerminal(_ status: String) -> Bool {
        ["succeeded", "failed", "cancelled", "interrupted"].contains(status)
    }
}

struct RemoteDraft: Equatable {
    let deviceId: String
    let sessionKey: String
    let text: String
    let updatedAt: Date
}

private extension RemoteCommandPayload {
    var runId: String? {
        switch self {
        case .cancelRun(let value), .approvalResponse(let value, _, _, _, _),
             .questionResponse(let value, _, _, _, _, _): return value
        case .createSession, .sendMessage, .preparedInput, .setPermissionPreset: return nil
        }
    }
}

enum RemoteCommandCodec {
    static func encode(_ request: RemoteCommandRequest) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(request)
    }

    /// Legacy cancel requests never carry a control version. Persisting the v4
    /// version in the original request fixes the protocol across retries/relaunch;
    /// capability changes must not silently switch an existing command's policy.
    static func submission(_ request: RemoteCommandRequest, originalBody: Data) throws -> (path: String, body: Data) {
        guard request.type == .cancelRun, let version = request.expectedControlVersion,
              let sessionId = request.sessionId, case .cancelRun(let runId) = request.payload else {
            return ("/api/remote/v1/commands", originalBody)
        }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard let encodedId = sessionId.addingPercentEncoding(withAllowedCharacters: allowed) else {
            throw RemoteCommandServiceError.invalidRequest
        }
        let body = try JSONSerialization.data(withJSONObject: [
            "commandId": request.commandId, "deviceId": request.deviceId,
            "runId": runId, "expectedControlVersion": version, "expiresAt": request.expiresAt
        ], options: [.sortedKeys])
        return ("/api/remote/v4/sessions/\(encodedId)/run-cancellations", body)
    }

    static func hash(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

enum RemoteCommandReducer {
    static func matches(_ receipt: RemoteCommand, request: RemoteCommandRequest) -> Bool {
        receipt.commandId == request.commandId && receipt.deviceId == request.deviceId
            && receipt.type == request.type
            && (request.sessionId == nil || receipt.sessionId == request.sessionId)
            && (request.payload.runId == nil || receipt.runId == request.payload.runId)
            && RemoteDecimalString.normalized(receipt.statusVersion) != nil
    }

    private static func advances(_ old: RemoteCommand, to new: RemoteCommand) -> Bool {
        guard !old.isTerminal,
              old.sessionId == nil || old.sessionId == new.sessionId,
              old.runId == nil || old.runId == new.runId else { return false }
        return RemoteDecimalString.compare(old.statusVersion, new.statusVersion) == .orderedAscending
    }

    static func mergeLocal(_ incoming: RemotePendingCommand,
                           into current: RemotePendingCommand?) -> RemotePendingCommand {
        guard let current else { return incoming }
        guard incoming.commandId == current.commandId, incoming.requestBody == current.requestBody,
              incoming.bodyHash == current.bodyHash else { return current }
        if let receipt = incoming.response, !matches(receipt, request: current.request) { return current }
        // Server receipts outrank local guesses; stale local snapshots must not
        // erase a confirmed result, while a real receipt can resolve a local rejection.
        if let old = current.response {
            guard let new = incoming.response, advances(old, to: new) else {
                // A retry deadline is independent of the receipt version.
                if !old.isTerminal, incoming.response == old,
                   let date = incoming.nextReconcileAt, date > (current.nextReconcileAt ?? .distantPast) {
                    var deferred = current
                    deferred.nextReconcileAt = date
                    return deferred
                }
                return current
            }
        } else if incoming.response == nil && (current.status.isTerminal ||
                  (current.firstSubmittedAt != nil && incoming.firstSubmittedAt == nil)) {
            return current
        }
        var result = incoming
        result.firstSubmittedAt = current.firstSubmittedAt ?? incoming.firstSubmittedAt
        return result
    }

    static func merge(_ incoming: RemoteCommand, into current: RemotePendingCommand) -> RemotePendingCommand {
        guard matches(incoming, request: current.request) else { return current }
        if let existing = current.response, !advances(existing, to: incoming) { return current }
        var updated = current
        updated.nextReconcileAt = nil
        updated.response = incoming
        updated.status = RemoteLocalCommandStatus(rawValue: incoming.status) ?? .reconciling
        updated.updatedAt = RemoteCommandDate.date(incoming.updatedAt) ?? Date()
        return updated
    }
}

struct RemoteServerClock {
    private(set) var offset: TimeInterval = 0

    mutating func update(serverTime: String, receivedAt: Date = Date()) {
        guard let value = RemoteCommandDate.date(serverTime) else { return }
        offset = value.timeIntervalSince(receivedAt)
    }

    func now(localNow: Date = Date()) -> Date {
        localNow.addingTimeInterval(offset)
    }

    func expiration(for type: RemoteCommandType, now localNow: Date = Date(), noLaterThan deadline: Date? = nil) -> String {
        let lifetime: TimeInterval = (type == .cancelRun || type == .approvalResponse || type == .questionResponse || type == .setPermissionPreset) ? 30 : 60
        return RemoteCommandDate.string(min(deadline ?? .distantFuture, now(localNow: localNow).addingTimeInterval(lifetime)))
    }
}

enum RemoteCommandDate {
    static func date(_ value: String) -> Date? {
        let key = value as NSString
        if let cached = parsedDates.object(forKey: key) { return cached as Date }
        guard let date = fractional.date(from: value) ?? standard.date(from: value) else { return nil }
        parsedDates.setObject(date as NSDate, forKey: key)
        return date
    }

    static func string(_ value: Date) -> String {
        fractional.string(from: value)
    }

    // The home badge, agent groups and timeline rows frequently share the same timestamps.
    private static let parsedDates: NSCache<NSString, NSDate> = {
        let cache = NSCache<NSString, NSDate>()
        cache.countLimit = 512
        return cache
    }()

    private static let fractional: ISO8601DateFormatter = {
        let value = ISO8601DateFormatter()
        value.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return value
    }()

    private static let standard: ISO8601DateFormatter = {
        let value = ISO8601DateFormatter()
        value.formatOptions = [.withInternetDateTime]
        return value
    }()
}
