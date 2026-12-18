import Foundation

protocol RLogCancellable { func cancel() }
extension URLSessionTask: RLogCancellable {}

struct RLogResponse {
    var status: Int?
    var error: URLError.Code?
    var retryAfter: TimeInterval?
    var succeeded: Bool { error == nil && status.map { (200..<300).contains($0) } == true }
    var retryable: Bool {
        if let status { return status == 408 || status == 429 || (500..<600).contains(status) }
        return error.map { [.timedOut, .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed].contains($0) } == true
    }
}

protocol RLogTransport {
    func send(_ url: URL, completion: @escaping (RLogResponse) -> Void) -> RLogCancellable
}

final class RLogHTTPTransport: RLogTransport {
    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil; config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil; config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 10; config.timeoutIntervalForResource = 10
        config.httpMaximumConnectionsPerHost = 1
        return config
    }
    private let configuration: URLSessionConfiguration
    // send() is serialized by RLogReporter; disabled builds do not create a network session.
    private lazy var client = AnalyticsHTTPClient(configuration: configuration)
    init(configuration: URLSessionConfiguration = RLogHTTPTransport.configuration()) {
        self.configuration = configuration
    }
    func send(_ url: URL, completion: @escaping (RLogResponse) -> Void) -> RLogCancellable {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"; request.httpShouldHandleCookies = false
        return client.send(request, bodyLimit: 0) { _, response in completion(response) }
    }
    static func retryDelay(_ value: String) -> TimeInterval? {
        if let seconds = Double(value), seconds.isFinite { return min(300, max(0, seconds)) }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "EEE',' dd MMM yyyy HH':'mm':'ss z"
        return formatter.date(from: value).map { min(300, max(0, $0.timeIntervalSinceNow)) }
    }
}

/// Each owner has an isolated session. The delegate never retains the owner/session,
/// so destroying a client cancels requests instead of leaving a delegate cycle alive.
final class AnalyticsHTTPClient {
    private let delegate = AnalyticsHTTPDelegate()
    private let session: URLSession
    init(configuration: URLSessionConfiguration = RLogHTTPTransport.configuration()) {
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }
    deinit { session.invalidateAndCancel() }

    @discardableResult
    func send(_ request: URLRequest, bodyLimit: Int, completion: @escaping (Data?, RLogResponse) -> Void) -> URLSessionDataTask {
        let task = session.dataTask(with: request)
        delegate.register(task, limit: max(0, bodyLimit), completion: completion)
        task.resume()
        return task
    }
}

private final class AnalyticsHTTPDelegate: NSObject, URLSessionDataDelegate {
    private struct Entry {
        let limit: Int
        let completion: (Data?, RLogResponse) -> Void
        var response = RLogResponse()
        var data = Data()
    }
    private let lock = NSLock()
    private var entries: [Int: Entry] = [:]

    func register(_ task: URLSessionTask, limit: Int, completion: @escaping (Data?, RLogResponse) -> Void) {
        lock.lock(); defer { lock.unlock() }
        entries[task.taskIdentifier] = Entry(limit: limit, completion: completion)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let http = response as? HTTPURLResponse
        var result = RLogResponse(status: http?.statusCode,
                                  retryAfter: http?.value(forHTTPHeaderField: "Retry-After").flatMap(RLogHTTPTransport.retryDelay))
        lock.lock()
        let limit = entries[dataTask.taskIdentifier]?.limit
        entries[dataTask.taskIdentifier]?.response = result
        lock.unlock()
        guard let limit else { completionHandler(.cancel); return }
        // rlog only needs status; identity reads reject errors/oversize bodies before buffering.
        if limit == 0 || !result.succeeded || response.expectedContentLength > Int64(limit) {
            if limit > 0 && response.expectedContentLength > Int64(limit) { result.error = .dataLengthExceedsMaximum }
            finish(dataTask, overriding: result, discardBody: true)
            completionHandler(.cancel)
        } else { completionHandler(.allow) }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        guard let available = entries[dataTask.taskIdentifier].map({ $0.limit - $0.data.count }),
              var result = entries[dataTask.taskIdentifier]?.response else { lock.unlock(); return }
        let exceeds = data.count > available
        if !exceeds { entries[dataTask.taskIdentifier]?.data.append(data) }
        lock.unlock()
        if exceeds {
            result.error = .dataLengthExceedsMaximum
            finish(dataTask, overriding: result, discardBody: true)
            dataTask.cancel()
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); var result = entries[task.taskIdentifier]?.response; lock.unlock()
        if let error { result?.error = (error as? URLError)?.code ?? .unknown }
        finish(task, overriding: result, discardBody: error != nil)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    private func finish(_ task: URLSessionTask, overriding result: RLogResponse?, discardBody: Bool) {
        lock.lock(); let entry = entries.removeValue(forKey: task.taskIdentifier); lock.unlock()
        guard let entry else { return }
        entry.completion(discardBody ? nil : entry.data, result ?? entry.response)
    }
}

struct AnalyticsInstallation: Codable {
    let id: String
    let firstChannel: String
}

final class AnalyticsInstallationStore {
    private let file: URL
    init(directory: URL) { file = directory.appendingPathComponent("installation-v1.json") }
    func load(channel: String) throws -> AnalyticsInstallation {
        let fm = FileManager.default
        if fm.fileExists(atPath: file.path) {
            // The identity file is tiny. Do not read an unexpectedly large/corrupt file into memory.
            let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size <= 4_096 else { throw CocoaError(.fileReadCorruptFile) }
            let data = try Data(contentsOf: file)
            let existing = try JSONDecoder().decode(AnalyticsInstallation.self, from: data)
            guard UUID(uuidString: existing.id) != nil, Self.channels.contains(existing.firstChannel) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return existing
        }
        var directory = file.deletingLastPathComponent()
        try fm.createDirectory(at: directory, withIntermediateDirectories: true)
        var resource = URLResourceValues(); resource.isExcludedFromBackup = true
        try directory.setResourceValues(resource)
        let value = AnalyticsInstallation(id: UUID().uuidString.lowercased(), firstChannel: channel)
        #if os(iOS)
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try JSONEncoder().encode(value).write(to: file, options: .atomic)
        #endif
        return value
    }
    static let channels: Set<String> = ["app_store", "testflight", "internal", "unknown"]
}

enum RLogDiagnostic: String {
    case storageUnavailable = "storage_unavailable"
    case invalidEvent = "invalid_event"
    case queueFull = "queue_full"
    case expired, retry, deliveryFailed = "delivery_failed"
}

final class RLogReporter {
    struct Metrics { var queued = 0; var sent = 0; var dropped = 0; var failed = 0 }
    private struct Pending { let event: RLogEvent; let url: URL; var attempts = 0; var ready: Date }
    private let queue = DispatchQueue(label: "com.lobsterai.analytics", qos: .utility)
    private let admission = NSLock()
    private var admitted = 0
    private var accepts = false
    private let limit: Int
    private let transport: RLogTransport
    private let installation: () throws -> AnalyticsInstallation
    private let channel: String
    private let now: () -> Date
    private let jitter: () -> Double
    private let diagnostic: (RLogDiagnostic) -> Void
    private var lastDiagnostic: [RLogDiagnostic: Date] = [:]
    private var identity: AnalyticsInstallation?
    private var storageFailed = false
    private var enabled = false
    private var active = true
    private var revision = ""
    private var pending: [Pending] = []
    private var inFlight: RLogCancellable?
    private var inFlightID: UUID?
    private var timer: DispatchWorkItem?
    private var metrics = Metrics()

    init(transport: RLogTransport, channel: String, limit: Int = 500,
         now: @escaping () -> Date = Date.init, jitter: @escaping () -> Double = { Double.random(in: 0...0.5) },
         diagnostic: @escaping (RLogDiagnostic) -> Void = { _ in },
         installation: @escaping () throws -> AnalyticsInstallation) {
        self.transport = transport; self.channel = channel; self.limit = max(1, limit)
        self.now = now; self.jitter = jitter; self.installation = installation
        self.diagnostic = diagnostic
    }

    deinit { timer?.cancel(); inFlight?.cancel() }

    func configure(enabled: Bool, revision: String, active: Bool) {
        admission.lock(); accepts = enabled; admission.unlock()
        queue.async {
            if !enabled || self.revision != revision {
                self.timer?.cancel(); self.timer = nil
                self.inFlight?.cancel(); self.inFlight = nil; self.inFlightID = nil
                self.pending.removeAll()
            }
            self.enabled = enabled; self.revision = revision; self.active = active
            self.pump()
        }
    }

    func track(_ event: RLogEvent) {
        // Bound queued dispatch blocks too, not just the array populated by them.
        admission.lock()
        guard accepts, admitted < limit else { admission.unlock(); return }
        admitted += 1; admission.unlock()
        queue.async {
            defer { self.admission.lock(); self.admitted -= 1; self.admission.unlock() }
            guard self.enabled, event.context.revision == self.revision, !self.storageFailed else { return }
            if self.identity == nil {
                do { self.identity = try self.installation() }
                catch { self.storageFailed = true; self.metrics.dropped += 1; self.report(.storageUnavailable); return }
            }
            guard let identity = self.identity,
                  let url = event.url(installationID: identity.id, firstChannel: identity.firstChannel, currentChannel: self.channel) else {
                self.metrics.dropped += 1; self.report(.invalidEvent); return
            }
            if self.pending.count >= self.limit {
                self.report(.queueFull)
                // Never remove the head while its request owns a completion callback.
                if self.inFlightID != nil && self.pending.count == 1 { self.metrics.dropped += 1; return }
                self.pending.remove(at: self.inFlightID == nil ? 0 : 1)
                self.metrics.dropped += 1
            }
            self.pending.append(Pending(event: event, url: url, ready: self.now()))
            self.pump()
        }
    }

    func inspect(_ completion: @escaping (Metrics) -> Void) {
        queue.async { var metrics = self.metrics; metrics.queued = self.pending.count; completion(metrics) }
    }

    // Finite reason set; at most one log per reason per minute, never event URLs or identities.
    private func report(_ reason: RLogDiagnostic) {
        let date = now()
        if let last = lastDiagnostic[reason], date.timeIntervalSince(last) < 60 { return }
        lastDiagnostic[reason] = date
        diagnostic(reason)
    }

    private func pump() {
        guard enabled, active else { timer?.cancel(); timer = nil; return }
        guard inFlightID == nil else { return }
        while let first = pending.first, now().timeIntervalSince(first.event.createdAt) > 86_400 {
            pending.removeFirst(); metrics.dropped += 1
            report(.expired)
        }
        guard !pending.isEmpty else { timer?.cancel(); timer = nil; return }
        let delay = pending[0].ready.timeIntervalSince(now())
        if delay > 0 {
            // Enqueuing more events must not schedule another delayed block for the same head.
            guard timer == nil else { return }
            let work = DispatchWorkItem { [weak self] in
                self?.timer = nil
                self?.pump()
            }
            timer = work; queue.asyncAfter(deadline: .now() + min(delay, 300), execute: work)
            return
        }
        timer?.cancel(); timer = nil
        let requestID = UUID(); inFlightID = requestID; pending[0].attempts += 1
        inFlight = transport.send(pending[0].url) { [weak self] response in
            guard let self else { return }
            self.queue.async {
                guard self.inFlightID == requestID, !self.pending.isEmpty else { return }
                self.inFlight = nil; self.inFlightID = nil
                if response.succeeded { self.metrics.sent += 1; self.pending.removeFirst() }
                else if response.retryable, self.pending[0].attempts < 3 {
                    self.report(.retry)
                    let backoff: Double = self.pending[0].attempts == 1 ? 2 : 10
                    self.pending[0].ready = self.now().addingTimeInterval(max(backoff + self.jitter(), response.retryAfter ?? 0))
                } else { self.metrics.failed += 1; self.pending.removeFirst(); self.report(.deliveryFailed) }
                self.pump()
            }
        }
    }
}
