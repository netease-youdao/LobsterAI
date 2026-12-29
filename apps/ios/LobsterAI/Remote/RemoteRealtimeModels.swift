import Foundation

struct RemoteConnectionTicketRequest: Encodable {
    let protocolVersion = 1
    let projectionVersion: Int?

    init(projectionVersion: RemoteProjectionVersion = .v1) {
        self.projectionVersion = projectionVersion == .v1 ? nil : projectionVersion.rawValue
    }
}

struct RemoteConnectionTicket: Decodable {
    let wsUrl: String
    let expiresAt: String
    let protocolVersion: Int
    let projectionVersion: Int?
    let admissionHint: RemoteMobileConnectionAdmissionHint?

    init(
        wsUrl: String,
        expiresAt: String,
        protocolVersion: Int,
        projectionVersion: Int? = nil,
        admissionHint: RemoteMobileConnectionAdmissionHint? = nil
    ) {
        self.wsUrl = wsUrl
        self.expiresAt = expiresAt
        self.protocolVersion = protocolVersion
        self.projectionVersion = projectionVersion
        self.admissionHint = admissionHint
    }

    func validatedURL(
        baseURL: URL,
        requestedProjectionVersion: RemoteProjectionVersion = .v1,
        now: Date = Date()
    ) throws -> URL {
        guard protocolVersion == 1,
              Self.matchesProjection(projectionVersion, requested: requestedProjectionVersion) else {
            throw RemoteRealtimeError.protocolMismatch
        }
        guard let expiration = RemoteISO8601.date(from: expiresAt), expiration > now,
              let url = URL(string: wsUrl), url.scheme?.lowercased() == "wss",
              baseURL.scheme?.lowercased() == "https",
              url.host?.lowercased() == baseURL.host?.lowercased(),
              Self.effectivePort(for: url) == Self.effectivePort(for: baseURL),
              url.path == "/api/remote/v1/ws",
              url.user == nil, url.password == nil, url.fragment == nil,
              URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.contains(where: { $0.name == "ticket" && !($0.value ?? "").isEmpty }) == true else {
            throw RemoteRealtimeError.invalidTicket
        }
        return url
    }

    private static func matchesProjection(_ response: Int?, requested: RemoteProjectionVersion) -> Bool {
        if requested == .v1 { return response == nil || response == RemoteProjectionVersion.v1.rawValue }
        return response == requested.rawValue
    }

    private static func effectivePort(for url: URL) -> Int? {
        if let port = url.port { return port }
        switch url.scheme?.lowercased() {
        case "https", "wss": return 443
        case "http", "ws": return 80
        default: return nil
        }
    }
}

enum RemoteProtocolBlockReason: String, Identifiable {
    case capabilityMissing = "capability_missing"
    case ticket47009 = "ticket_47009"
    case ticketProjectionMismatch = "ticket_projection_mismatch"
    case helloProjectionMismatch = "hello_projection_mismatch"

    var id: String { rawValue }
}

enum RemoteProtocolEnvironment {
    static var message: String { L10n.source("远控环境版本未就绪，请更新服务端和桌面端后重试。") }
}

enum RemoteRealtimeError: LocalizedError {
    case invalidTicket
    case invalidFrame
    case frameTooLarge
    case protocolMismatch
    case heartbeatTimeout
    case unavailable

    var errorDescription: String? {
        switch self {
        case .invalidTicket, .invalidFrame, .protocolMismatch:
            return L10n.source("远程实时服务协议异常。")
        case .frameTooLarge:
            return L10n.source("远程实时消息过大。")
        case .heartbeatTimeout, .unavailable:
            return L10n.source("远程实时连接暂不可用。")
        }
    }
}

struct RemoteSocketHello: Decodable, Equatable {
    let protocolVersion: Int
    let projectionVersion: Int?
    let type: String
    let connectionId: String
    let connectionGeneration: String
    let heartbeatIntervalSeconds: Int
    let heartbeatTimeoutSeconds: Int
    let revalidateAt: String
    let serverTime: String
}

struct RemoteSocketPong: Decodable, Equatable {
    let type: String
    let id: String
    let serverTime: String
}

struct RemoteSocketSubscriptionAck: Decodable, Equatable {
    let type: String
    let requestId: String
    let catalog: Bool?
    let sessions: [RemoteSocketSubscribedSession]?
    let failedSessions: [RemoteSocketFailedSession]?
}

struct RemoteSocketSubscribedSession: Decodable, Equatable {
    let sessionId: String
}

struct RemoteSocketFailedSession: Decodable, Equatable {
    let sessionId: String
    let code: Int
    let reason: String
    let details: RemoteSocketFailureDetails?
}

struct RemoteSocketFailureDetails: Decodable, Equatable {
    let retryAfterMs: Int?
}

struct RemoteSocketErrorFrame: Decodable, Equatable {
    let type: String
    let requestId: String?
    let code: Int
    let reason: String
    let message: String?
    let retryAfterMs: Int?
}

struct RemoteSocketReconnectRequired: Decodable, Equatable {
    let type: String
    let reason: String
    let retryAfterMs: Int?
}

struct RemoteSocketResyncRequired: Codable, Equatable {
    let type: String
    let sessionId: String
    let reason: String
    let code: Int?
}

struct RemoteInputPreparationUpdate: Decodable, Equatable {
    let type: String
    let preparationId: String
    let status: String
    let statusVersion: String
}

struct RemoteReadReceipt: Decodable, Hashable {
    static let capability = "session_reads_v1"
    static let headers = ["X-Remote-Session-Reads": "1"]

    // One malformed identifier would invalidate the whole server-side batch.
    static func validID(_ id: String) -> Bool {
        (1...64).contains(id.utf8.count) && id.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }
    }

    var isValid: Bool { Self.validID(deviceId) && Self.validID(sessionId) && Self.validID(runId) }

    let deviceId: String
    let sessionId: String
    let runId: String
}

struct RemoteSessionDeletionUpdate: Decodable, Equatable {
    let type: String
    let operationId: String
    let stateVersion: String
    let deviceId: String
}

enum RemoteCatalogInvalidation: String, Equatable {
    case catalog = "catalog.changed"
    case device = "device.changed"
    case access = "access.changed"
    case command = "command.changed"
}

// Catalog hints select which HTTP resources to reconcile; they are never message watermarks.
struct RemoteCatalogChange: Equatable {
    let deviceId: String?
    let resource: String?
    var sessionId: String? = nil
}

struct RemoteCatalogRefreshPlan: Equatable {
    var fullRefresh = false
    var sessions = false
    var agentDeviceIds = Set<String>()
    var inputDeviceIds = Set<String>()
    var sessionIdsByDevice: [String: Set<String>] = [:]

    var requiresPromptRefresh: Bool {
        fullRefresh || !agentDeviceIds.isEmpty || !inputDeviceIds.isEmpty
    }

    static func catalog(_ change: RemoteCatalogChange?) -> Self {
        guard let change = change,
              let deviceId = change.deviceId, !deviceId.isEmpty else {
            return Self(fullRefresh: true)
        }
        switch change.resource {
        case nil, "sessions":
            if let sessionId = change.sessionId, !sessionId.isEmpty {
                return Self(sessionIdsByDevice: [deviceId: [sessionId]])
            }
            return Self(sessions: true)
        case "agents": return Self(agentDeviceIds: [deviceId])
        case "models": return Self(inputDeviceIds: [deviceId])
        default: return Self(fullRefresh: true) // Preserve compatibility with new server resources.
        }
    }

    mutating func merge(_ other: Self) {
        fullRefresh = fullRefresh || other.fullRefresh
        sessions = sessions || other.sessions
        agentDeviceIds.formUnion(other.agentDeviceIds)
        inputDeviceIds.formUnion(other.inputDeviceIds)
        for (deviceId, ids) in other.sessionIdsByDevice {
            sessionIdsByDevice[deviceId, default: []].formUnion(ids)
        }
    }
}

// A bounded window, rather than a resetting debounce: continuous hints cannot starve
// refreshes, and an access/device hint cannot be overwritten by a later catalog hint.
final class RemoteCatalogRefreshCoalescer {
    typealias Schedule = (@escaping () -> Void) -> Void
    private let schedule: Schedule
    private let schedulePrompt: Schedule
    private let deliver: (RemoteCatalogRefreshPlan) -> Void
    private var pending: RemoteCatalogRefreshPlan?
    private var generation = 0
    private var promptScheduled = false

    init(
        schedule: Schedule? = nil,
        schedulePrompt: Schedule? = nil,
        deliver: @escaping (RemoteCatalogRefreshPlan) -> Void
    ) {
        self.schedule = schedule ?? { work in
            DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(5), execute: work)
        }
        self.schedulePrompt = schedulePrompt ?? schedule ?? { work in
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(250), execute: work)
        }
        self.deliver = deliver
    }

    func enqueue(_ plan: RemoteCatalogRefreshPlan) {
        if pending != nil {
            pending?.merge(plan)
            guard plan.requiresPromptRefresh && !promptScheduled else { return }
        } else {
            pending = plan
        }
        promptScheduled = pending?.requiresPromptRefresh == true
        generation += 1
        let expectedGeneration = generation
        let enqueue = promptScheduled ? schedulePrompt : schedule
        enqueue { [weak self] in
            guard let self = self, self.generation == expectedGeneration,
                  let plan = self.pending else { return }
            self.pending = nil
            self.promptScheduled = false
            self.deliver(plan)
        }
    }

    func cancel() {
        generation += 1
        pending = nil
        promptScheduled = false
    }
}

enum RemoteInboundFrame: Equatable {
    case hello(RemoteSocketHello)
    case pong(RemoteSocketPong)
    case subscribed(RemoteSocketSubscriptionAck)
    case unsubscribed(RemoteSocketSubscriptionAck)
    case invalidation(RemoteCatalogInvalidation, catalogChange: RemoteCatalogChange? = nil)
    case reconnectRequired(RemoteSocketReconnectRequired)
    case resyncRequired(RemoteSocketResyncRequired)
    case operationError(RemoteSocketErrorFrame)
    case sessionEvent(Data)
    case inputPreparationUpdated(RemoteInputPreparationUpdate)
    case sessionRead(RemoteReadReceipt)
    case sessionDeletionUpdated(RemoteSessionDeletionUpdate)
    case scheduleHint(DesktopScheduleHint)
    case unknown(String)
}

enum RemoteFrameCodec {
    static func decode(_ data: Data, maximumBytes: Int) throws -> RemoteInboundFrame {
        guard data.count <= maximumBytes else { throw RemoteRealtimeError.frameTooLarge }
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = object["type"] as? String else {
            throw RemoteRealtimeError.invalidFrame
        }
        let decoder = JSONDecoder()
        switch type {
        case "hello": return .hello(try decoder.decode(RemoteSocketHello.self, from: data))
        case "pong": return .pong(try decoder.decode(RemoteSocketPong.self, from: data))
        case "subscribed": return .subscribed(try decoder.decode(RemoteSocketSubscriptionAck.self, from: data))
        case "unsubscribed": return .unsubscribed(try decoder.decode(RemoteSocketSubscriptionAck.self, from: data))
        case "reconnect.required":
            return .reconnectRequired(try decoder.decode(RemoteSocketReconnectRequired.self, from: data))
        case "resync.required":
            return .resyncRequired(try decoder.decode(RemoteSocketResyncRequired.self, from: data))
        case "error": return .operationError(try decoder.decode(RemoteSocketErrorFrame.self, from: data))
        case "session.event": return .sessionEvent(data)
        case "input.preparation.updated":
            return .inputPreparationUpdated(try decoder.decode(RemoteInputPreparationUpdate.self, from: data))
        case "session.read.changed":
            guard let receipt = try? decoder.decode(RemoteReadReceipt.self, from: data), receipt.isValid else { return .unknown(type) }
            return .sessionRead(receipt)
        case "desktop-schedule.changed", "desktop-schedule.operation.updated":
            guard let hint = try? decoder.decode(DesktopScheduleHint.self, from: data),
                  !hint.deviceId.isEmpty, type == "desktop-schedule.changed" || hint.operationId != nil else { return .unknown(type) }
            return .scheduleHint(hint)
        case "deletion.changed":
            return .sessionDeletionUpdated(try decoder.decode(RemoteSessionDeletionUpdate.self, from: data))
        default:
            if let invalidation = RemoteCatalogInvalidation(rawValue: type) {
                let change = invalidation == .catalog ? RemoteCatalogChange(
                    deviceId: object["deviceId"] as? String,
                    resource: object["resource"] as? String,
                    sessionId: object["sessionId"] as? String
                ) : nil
                return .invalidation(invalidation, catalogChange: change)
            }
            return .unknown(type)
        }
    }

    static func encode<Value: Encodable>(_ value: Value) throws -> URLSessionWebSocketTask.Message {
        let data = try JSONEncoder().encode(value)
        guard let text = String(data: data, encoding: .utf8) else {
            throw RemoteRealtimeError.invalidFrame
        }
        return .string(text)
    }
}

struct RemoteCatalogSubscribeFrame: Encodable {
    let type = "subscribe"
    let requestId: String
    let catalog = true
    let sessions: [RemoteSessionSubscription] = []
}

struct RemoteSessionSubscription: Codable, Equatable {
    let sessionId: String
    let afterSeq: String
}

struct RemoteSessionSubscribeFrame: Encodable {
    let type = "subscribe"
    let requestId: String
    let catalog = false
    let isolateSessions: Bool?
    let sessions: [RemoteSessionSubscription]
}

struct RemoteUnsubscribeFrame: Encodable {
    let type = "unsubscribe"
    let requestId: String
    let catalog: Bool
    let sessionIds: [String]
}

struct RemotePingFrame: Encodable {
    let type = "ping"
    let id: String
}

struct RemoteAckFrame: Encodable {
    // The deployed WebSocket handler accepts one session/sequence pair per ACK.
    let type = "ack"
    let sessionId: String
    let seq: String
}

enum RemoteReconnectPolicy {
    static func delay(attempt: Int, randomUnit: Double) -> TimeInterval {
        let exponent = min(max(attempt, 0), 20)
        let ceiling = min(30, pow(2, Double(exponent)))
        return min(max(randomUnit, 0), 1) * ceiling
    }

    static func delay(
        attempt: Int,
        randomUnit: Double,
        serverDelayMs: Int?
    ) -> TimeInterval {
        let policyDelay = delay(attempt: attempt, randomUnit: randomUnit)
        let serverDelay = serverDelayMs.map { max(0, Double($0) / 1_000) } ?? 0
        return max(policyDelay, serverDelay)
    }
}

enum RemoteISO8601 {
    static func date(from value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: value)
    }
}

extension Notification.Name {
    static let remoteCatalogChanged = Notification.Name("RemoteCatalogChanged")
    static let remoteDeviceChanged = Notification.Name("RemoteDeviceChanged")
    static let remoteAccessChanged = Notification.Name("RemoteAccessChanged")
    static let remoteCommandChanged = Notification.Name("RemoteCommandChanged")
    static let remoteSessionEventReceived = Notification.Name("RemoteSessionEventReceived")
    static let remoteSessionResyncRequired = Notification.Name("RemoteSessionResyncRequired")
    static let remoteRealtimeConnected = Notification.Name("RemoteRealtimeConnected")
    static let remoteReconcileRequested = Notification.Name("RemoteReconcileRequested")
    static let remoteInputPreparationUpdated = Notification.Name("RemoteInputPreparationUpdated")
    static let remoteReadRecoveryRequested = Notification.Name("RemoteReadRecoveryRequested")
    static let remoteSessionRead = Notification.Name("RemoteSessionRead")
    static let remoteSessionDeletionUpdated = Notification.Name("RemoteSessionDeletionUpdated")
    static let remoteProtocolBlocked = Notification.Name("RemoteProtocolBlocked")
    static let remoteProtocolRetryRequested = Notification.Name("RemoteProtocolRetryRequested")
    static let remoteMobileConnectionSlotReleased = Notification.Name("RemoteMobileConnectionSlotReleased")
    static let remoteMobileConnectionLimitReached = Notification.Name("RemoteMobileConnectionLimitReached")
    static let remoteMobileConnectionDisconnected = Notification.Name("RemoteMobileConnectionDisconnected")
    static let remoteSyncTargetChanged = Notification.Name("RemoteSyncTargetChanged")
}
