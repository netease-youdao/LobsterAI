import Foundation

/// A foreground subscription for one cloud task. Socket callbacks are serialized
/// on the main queue with CloudWorkspace's snapshot and event mutations.
final class CloudTaskStream {
    struct Ticket: Decodable {
        let wsUrl: String
        let expiresAt: String
        let protocolVersion: Int

        func url(for origin: URL) -> URL? {
            guard protocolVersion == 1, origin.scheme == "https",
                  let expiry = RemoteISO8601.date(from: expiresAt), expiry > Date(),
                  let url = URL(string: wsUrl), url.scheme == "wss",
                  url.host?.lowercased() == origin.host?.lowercased(), (url.port ?? 443) == (origin.port ?? 443),
                  url.user == nil, url.password == nil, url.fragment == nil, url.path == "/api/cloud/v1/ws",
                  let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems, query.count == 2,
                  query.contains(URLQueryItem(name: "protocolVersion", value: "1")),
                  query.contains(where: { $0.name == "ticket" && !($0.value ?? "").isEmpty }) else { return nil }
            return url
        }
    }

    struct TicketRequest: Encodable {
        let protocolVersion = 1
        let clientConnectionId = UUID().uuidString.lowercased()
    }

    private struct Frame: Decodable {
        struct Subscription: Decodable { let taskId, afterSeq: String }
        let type: String
        let protocolVersion, heartbeatSeconds: Int?
        let taskId, requestId: String?
        let tasks: [Subscription]?
    }

    private enum Phase { case idle, ticket, hello, subscribing, subscribed }
    private let activityList: Bool
    var onActivityChange: (() -> Void)?
    private var phase = Phase.idle
    private var generation = UUID()
    private var socket: RemoteWebSocketConnection?
    private var projectionVersion: Int?
    private var taskID = ""
    private var after = ""
    private var requestID = ""
    private var lastFrame = Date()
    private var lastPing = Date()
    private var interval: TimeInterval = 25
    private var attempts = 0
    private var retryAt = Date.distantPast
    private let connect: (URL) -> RemoteWebSocketConnection
    init(activityList: Bool = false, connect: @escaping (URL) -> RemoteWebSocketConnection = {
        URLSessionRemoteWebSocketConnection(url: $0, diagnostics: CloudHandshakeDiagnostics())
    }) {
        self.activityList = activityList
        self.connect = connect
    }

    var subscribed: Bool { phase == .subscribed }
    var onEvent: ((CloudChatEvents.Event) -> Void)?
    var onSnapshotNeeded: (() -> Void)?
    var onRemoved: (() -> Void)?

    func stop() {
        generation = UUID()
        socket?.cancel(with: .goingAway)
        socket = nil
        phase = .idle
        attempts = 0
        retryAt = .distantPast
        taskID = ""
    }

    private func retry(after delay: TimeInterval? = nil) {
        let retries = min(attempts + 1, 5)
        let target = taskID
        stop()
        taskID = target
        attempts = retries
        retryAt = Date().addingTimeInterval(delay ?? min(60, pow(2, Double(retries)) * Double.random(in: 1...1.25)))
    }

    /// Called by the existing foreground timer. Healthy subscriptions only send heartbeats.
    func maintain(task: String, afterSeq: String, origin: URL, projectionVersion: Int? = nil,
                  ticket: (@escaping (Result<Ticket, RemoteAPIError>) -> Void) -> Void) {
        if taskID != task || self.projectionVersion != projectionVersion {
            stop()
            taskID = task
            self.projectionVersion = projectionVersion
        }
        if phase != .idle {
            if Date().timeIntervalSince(lastFrame) > (subscribed ? interval * 3 : 20) { retry(); return }
            if subscribed, Date().timeIntervalSince(lastPing) >= interval {
                lastPing = Date()
                send(["type":"ping", "requestId":UUID().uuidString])
            }
            return
        }
        guard Date() >= retryAt else { return }
        phase = .ticket
        lastFrame = Date()
        after = afterSeq
        let stamp = generation
        ticket { [weak self] result in
            guard let self, self.generation == stamp else { return }
            guard case .success(let ticket) = result, let url = ticket.url(for: origin) else {
                if case .success = result, self.attempts == 0 {
                    RemoteSyncDiagnostics.record("cloud_stream_ticket_invalid task=\(DiagnosticLog.artifactField(task))")
                }
                if case .failure(let error) = result, let ms = error.retryAfterMs {
                    self.retry(after: max(3, Double(ms) / 1000))
                } else { self.retry() }
                return
            }
            self.phase = .hello
            self.socket = self.connect(url)
            self.socket?.resume()
            self.receive(stamp)
        }
    }

    private func send(_ frame: [String: Any]) {
        let stamp = generation
        guard let data = try? JSONSerialization.data(withJSONObject: frame) else { retry(); return }
        socket?.send(.string(String(decoding: data, as: UTF8.self))) { [weak self] error in
            guard error != nil else { return }
            DispatchQueue.main.async { if self?.generation == stamp { self?.retry() } }
        }
    }

    private func receive(_ stamp: UUID) {
        socket?.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self, self.generation == stamp else { return }
                guard case .success(.string(let text)) = result, text.utf8.count <= 65536 else {
                    // We keep projections in memory and never ACK them as durable.
                    // Backfill over HTTP during backoff, then subscribe with a fresh ticket.
                    let reason = self.socket?.closeReason.flatMap { String(data: $0, encoding: .utf8) }
                    if self.attempts == 0, self.phase == .hello {
                        let code: Int?
                        if case .failure(let error) = result { code = (error as NSError).code } else { code = nil }
                        RemoteSyncDiagnostics.record("cloud_stream_hello_failed task=\(DiagnosticLog.artifactField(self.taskID)) http_status=\(self.socket?.handshakeHTTPStatus ?? 0) error_code=\(code.map(String.init) ?? "none")")
                    }
                    if reason == "ACK_REQUIRED" {
                        RemoteSyncDiagnostics.record("cloud_stream_fallback task=\(DiagnosticLog.artifactField(self.taskID)) reason=ack_required")
                    }
                    self.retry()
                    return
                }
                self.lastFrame = Date()
                self.handle(Data(text.utf8))
                if self.generation == stamp { self.receive(stamp) }
            }
        }
    }

    private func handle(_ data: Data) {
        let decoder = JSONDecoder()
        guard let frame = try? decoder.decode(Frame.self, from: data) else { retry(); return }
        switch frame.type {
        case "hello" where phase == .hello && frame.protocolVersion == 1:
            interval = TimeInterval(max(1, min(60, frame.heartbeatSeconds ?? 25)))
            requestID = UUID().uuidString
            phase = .subscribing
            if activityList {
                send(["type": "task-activity.subscribe", "requestId": requestID])
                return
            }
            var subscription: [String: Any] = ["taskId": taskID, "afterSeq": after]
            subscription["messageProjectionVersion"] = projectionVersion
            send(["type":"subscribe", "requestId":requestID, "tasks":[subscription]])
        case "task-activity.subscribed" where activityList && phase == .subscribing && frame.requestId == requestID:
            phase = .subscribed
            lastPing = Date()
            attempts = 0
            onActivityChange?()
        case "task-activity.invalidated" where activityList && subscribed:
            onActivityChange?()
        case "subscribed" where phase == .subscribing && frame.requestId == requestID:
            guard frame.tasks?.contains(where: { $0.taskId == taskID && $0.afterSeq == after }) == true else {
                retry(); onSnapshotNeeded?(); return
            }
            phase = .subscribed
            RemoteSyncDiagnostics.record("cloud_stream_subscribed task=\(DiagnosticLog.artifactField(taskID)) after=\(DiagnosticLog.artifactField(after))")
            lastPing = Date()
            attempts = 0
        case "task.event" where subscribed && frame.taskId == taskID && frame.protocolVersion == 1:
            guard let event = try? decoder.decode(CloudChatEvents.Event.self, from: data) else {
                retry(); onSnapshotNeeded?(); return
            }
            if event.eventType == "task.deleted" { stop(); onRemoved?() }
            else { onEvent?(event) }
        case "resync.required", "subscription.closed":
            guard frame.taskId == taskID else { retry(); return }
            retry(); onSnapshotNeeded?()
        case "reconnect.required": retry(after: 0)
        case "pong" where subscribed: break
        default: retry()
        }
    }
}

/// Record only the shape of failed Upgrade transactions. The URL, headers and
/// NSError userInfo may contain a one-use ticket and must never be logged raw.
private final class CloudHandshakeDiagnostics: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        guard let transaction = metrics.transactionMetrics.last,
              let response = transaction.response as? HTTPURLResponse, response.statusCode >= 400 else { return }
        let request = transaction.request
        let target = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        let original = task.originalRequest?.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
        let query = target?.queryItems ?? []
        let matchesOriginal = original != nil && target?.host?.lowercased() == original?.host?.lowercased()
            && (target?.port ?? 443) == (original?.port ?? 443) && target?.path == original?.path
            && target?.percentEncodedQuery == original?.percentEncodedQuery
        let ticket = query.first { $0.name == "ticket" }?.value
        let ticketShape = ticket?.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
        func header(_ key: String) -> String { request.value(forHTTPHeaderField: key) ?? "" }
        let connectionUpgrade = header("Connection").lowercased().split(separator: ",").contains {
            $0.trimmingCharacters(in: .whitespaces) == "upgrade"
        }
        let rawLength = request.value(forHTTPHeaderField: "Content-Length")
        let contentLength = rawLength.map { $0 == "0" ? "zero" : "nonzero_or_invalid" } ?? "absent"
        let contentType = header("Content-Type").lowercased().components(separatedBy: ";")[0]
        let wsKeySize = Data(base64Encoded: header("Sec-WebSocket-Key"))?.count
        let protocolName = transaction.networkProtocolName ?? ""
        let transport = ["http/1.1", "h2", "h3"].contains(protocolName) ? protocolName : "unknown"
        let diagnosticID = response.value(forHTTPHeaderField: "X-Cloud-Diagnostic-Id").flatMap { UUID(uuidString: $0) }
        let responseType = response.mimeType?.lowercased() ?? ""
        let contentFormat = ["application/json", "text/html", "text/plain"].contains(responseType) ? responseType : "other"
        let fields = [
            "status=\(response.statusCode)", "http=\(transport)", "redirects=\(metrics.redirectCount)",
            "get=\(request.httpMethod == "GET")", "path_ok=\(request.url?.path == "/api/cloud/v1/ws")",
            "target_matches_original=\(matchesOriginal)", "query_count=\(query.count)", "ticket_shape=\(ticketShape)", "v1=\(query.contains(URLQueryItem(name: "protocolVersion", value: "1")))",
            "body_bytes=\(transaction.countOfRequestBodyBytesSent)", "content_length=\(contentLength)", "transfer_encoding=\(!header("Transfer-Encoding").isEmpty)",
            "form=\(contentType.hasPrefix("multipart/") || contentType == "application/x-www-form-urlencoded")",
            "connection_upgrade=\(connectionUpgrade)", "websocket_upgrade=\(header("Upgrade").lowercased() == "websocket")",
            "ws13=\(header("Sec-WebSocket-Version") == "13")", "ws_key_16b=\(wsKeySize == 16)",
            "origin_present=\(!header("Origin").isEmpty)", "authorization_present=\(!header("Authorization").isEmpty)",
            "response_type=\(contentFormat)", "diagnostic_id=\(diagnosticID?.uuidString.lowercased() ?? "none")"
        ]
        RemoteSyncDiagnostics.record("cloud_ws_transaction " + fields.joined(separator: " "))
    }
}
