import Foundation

struct FeedbackLogFile {
    let url: URL
    let cleanup: () -> Void
}

@MainActor final class FeedbackService: FeedbackSubmitting {
    typealias ExportLogs = (@escaping (Result<FeedbackLogFile, Error>) -> Void) -> Void
    private let auth: RemoteAuthenticating
    private let exportLogs: ExportLogs
    private let currentOwner: () -> String?
    private let baseURLProvider: () -> URL
    private var baseURL: URL { baseURLProvider() }
    private let version: String
    private let session: URLSession
    private let redirectGuard = FeedbackRedirectGuard()
    private let files = DispatchQueue(label: "com.lobsterai.feedback.files", qos: .utility)
    private let temporaryRoot: URL
    private var submitting = false

    init(auth: RemoteAuthenticating, exportLogs: @escaping ExportLogs,
         currentOwner: @escaping () -> String?, baseURL: @autoclosure @escaping () -> URL = AppConfiguration.apiBaseURL,
         version: String = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
         session: URLSession? = nil, temporaryRoot: URL = FileManager.default.temporaryDirectory) {
        self.auth = auth; self.exportLogs = exportLogs; self.currentOwner = currentOwner
        self.baseURLProvider = baseURL; self.version = version; self.temporaryRoot = temporaryRoot
        if let session { self.session = session }
        else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 120
            configuration.timeoutIntervalForResource = 120
            configuration.httpCookieStorage = nil
            configuration.httpShouldSetCookies = false
            configuration.urlCache = nil
            self.session = URLSession(configuration: configuration)
        }
    }
    #if !REMOTE_UNIT_TESTS
    convenience init() {
        self.init(auth: RemoteAuthService.shared, exportLogs: { completion in
            AppDiagnostics.export { result in
                completion(result.map { archive in FeedbackLogFile(url: archive.url, cleanup: { try? archive.remove() }) })
            }
        }, currentOwner: { LoginClient.shared.currentUser.map(RemoteAuthService.ownerKey) })
    }
    #endif
    deinit { session.finishTasksAndInvalidate() }

    func submit(_ draft: FeedbackDraft, user: LoginUser, stage: @escaping (FeedbackStage) -> Void) async throws -> Int64 {
        guard !submitting else { throw FeedbackFailure.failed }
        submitting = true
        defer { submitting = false }
        try draft.validate()
        let baseURL = self.baseURL
        let revision = AppConfiguration.requestRevision
        let owner = RemoteAuthService.ownerKey(for: user)
        try checkOwner(owner, revision: revision)
        var token = try await accessToken(user, refresh: false)
        try checkOwner(owner, revision: revision)
        let log: FeedbackLogFile?
        if draft.includeLogs {
            stage(.logs)
            do { log = try await withCheckedThrowingContinuation { continuation in exportLogs { continuation.resume(with: $0) } } }
            catch { try checkOwner(owner, revision: revision); throw FeedbackFailure.logsFailed }
        } else { log = nil }
        defer { log?.cleanup() }
        try checkOwner(owner, revision: revision)
        let directory = temporaryRoot.appendingPathComponent("feedback-\(UUID().uuidString)", isDirectory: true)
        StorageMaintenance.shared.protect(directory)
        defer { try? FileManager.default.removeItem(at: directory) }
        let boundary = "LobsterFeedback-\(UUID().uuidString)"
        let body: URL = try await withCheckedThrowingContinuation { continuation in
            files.async { [version, temporaryRoot] in
                continuation.resume(with: Result {
                    FeedbackMultipart.removeAbandonedUploads(in: temporaryRoot)
                    return try FeedbackMultipart.write(draft, version: version, logs: log?.url, boundary: boundary, directory: directory)
                })
            }
        }
        for attempt in 0..<2 {
            try checkOwner(owner, revision: revision)
            stage(.uploading)
            guard baseURL.scheme == "https", var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { throw FeedbackFailure.failed }
            components.path = "/api/feedback"; components.query = nil; components.fragment = nil
            guard let url = BusinessRequestURL.make(components) else { throw FeedbackFailure.failed }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"; request.timeoutInterval = 120
            request.httpShouldHandleCookies = false
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue(L10n.language.rawValue, forHTTPHeaderField: "Accept-Language")
            let responseData: Data, response: URLResponse
            do { (responseData, response) = try await session.upload(for: request, fromFile: body, delegate: redirectGuard) }
            catch {
                try Task.checkCancellation()
                if let error = error as? URLError {
                    if error.code == .notConnectedToInternet { throw FeedbackFailure.offline }
                    if error.code == .timedOut { throw FeedbackFailure.timeout }
                }
                throw FeedbackFailure.failed
            }
            try checkOwner(owner, revision: revision)
            guard let http = response as? HTTPURLResponse else { throw FeedbackFailure.failed }
            let envelope = responseData.count <= 1_048_576 ? try? JSONDecoder().decode(Receipt.self, from: responseData) : nil
            DiagnosticLog.record("feedback_response request=\(draft.requestID) status=\(http.statusCode) code=\(envelope?.code ?? -1)")
            if http.statusCode == 401 || [401, 40100, 40101].contains(envelope?.code ?? -1) {
                guard attempt == 0 else { throw FeedbackFailure.login }
                token = try await accessToken(user, refresh: true)
                continue
            }
            if http.statusCode == 429 || envelope?.code == 50301 { throw FeedbackFailure.rateLimited }
            if http.statusCode == 413 { throw FeedbackFailure.failed }
            guard (200..<300).contains(http.statusCode), envelope?.code == 0,
                  let id = envelope?.data?.id, id > 0 else { throw FeedbackFailure.failed }
            return id
        }
        throw FeedbackFailure.login
    }
    private struct Receipt: Decodable {
        struct Value: Decodable { let id: Int64 }
        let code: Int
        let data: Value?
        private enum CodingKeys: String, CodingKey { case code, data }
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            code = try container.decode(Int.self, forKey: .code)
            data = try? container.decode(Value.self, forKey: .data)
        }
    }
    private func checkOwner(_ owner: String, revision: String) throws {
        try Task.checkCancellation()
        guard currentOwner() == owner, revision == AppConfiguration.requestRevision else { throw FeedbackFailure.accountChanged }
    }
    private func accessToken(_ user: LoginUser, refresh: Bool) async throws -> String {
        do {
            let token: String = try await withCheckedThrowingContinuation { continuation in
                if refresh { auth.refreshAccessToken(for: user) { continuation.resume(with: $0) } }
                else { auth.accessToken(for: user) { continuation.resume(with: $0) } }
            }
            guard !token.isEmpty else { throw FeedbackFailure.login }
            return token
        } catch {
            try Task.checkCancellation()
            if let error = error as? URLError {
                if error.code == .notConnectedToInternet { throw FeedbackFailure.offline }
                if error.code == .timedOut { throw FeedbackFailure.timeout }
            }
            if let apiError = error as? RemoteAPIError {
                if case .transport(let transport) = apiError {
                    if transport.code == .notConnectedToInternet { throw FeedbackFailure.offline }
                    if transport.code == .timedOut { throw FeedbackFailure.timeout }
                }
                throw apiError.isUnauthorized ? FeedbackFailure.login : FeedbackFailure.failed
            }
            if let sessionError = error as? AccountSessionRefreshError {
                switch sessionError {
                case .expired: throw FeedbackFailure.login
                case .cancelled: throw FeedbackFailure.accountChanged
                case .unavailable: throw FeedbackFailure.failed
                }
            }
            throw FeedbackFailure.login
        }
    }
}

private final class FeedbackRedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum FeedbackMultipart {
    /// A terminated process cannot run defer. Clean only our stale, UUID-named uploads.
    static func removeAbandonedUploads(in root: URL, now: Date = Date()) {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .contentModificationDateKey]
        let entries = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: Array(keys))) ?? []
        for entry in entries where entry.lastPathComponent.hasPrefix("feedback-") {
            guard UUID(uuidString: String(entry.lastPathComponent.dropFirst("feedback-".count))) != nil,
                  let values = try? entry.resourceValues(forKeys: keys), values.isDirectory == true,
                  values.isSymbolicLink != true, let modified = values.contentModificationDate,
                  now.timeIntervalSince(modified) > 24 * 60 * 60 else { continue }
            try? FileManager.default.removeItem(at: entry)
        }
    }

    static func write(_ draft: FeedbackDraft, version: String, logs: URL?, boundary: String, directory: URL) throws -> URL {
        try draft.validate()
        guard !version.isEmpty, version.utf16.count <= 64,
              draft.includeLogs == (logs != nil) else { throw FeedbackFailure.invalid }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var folder = directory
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        let url = directory.appendingPathComponent("body.multipart")
        try Data().write(to: url, options: .completeFileProtectionUntilFirstUserAuthentication)
        let output = try FileHandle(forWritingTo: url)
        defer { try? output.close() }
        func text(_ string: String) throws { try output.write(contentsOf: Data(string.utf8)) }
        func field(_ name: String, _ value: String) throws {
            try text("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        try field("requestId", draft.requestID)
        try field("category", draft.category.rawValue)
        try field("content", draft.content.trimmingCharacters(in: .whitespacesAndNewlines))
        try field("clientVersion", version); try field("platform", "ios")
        try field("includeLogs", draft.includeLogs ? "true" : "false")
        for (index, image) in draft.images.enumerated() {
            try text("--\(boundary)\r\nContent-Disposition: form-data; name=\"images\"; filename=\"image-\(index + 1).\(image.fileExtension)\"\r\nContent-Type: \(image.mimeType)\r\n\r\n")
            try output.write(contentsOf: image.data); try text("\r\n")
        }
        if let logs {
          do {
            let properties = try logs.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
            guard properties.isRegularFile == true, properties.isSymbolicLink != true,
                  let size = properties.fileSize, size > 0 else { throw FeedbackFailure.logsFailed }
            guard size <= FeedbackLimits.logBytes else { throw FeedbackFailure.logsSize }
            let input = try FileHandle(forReadingFrom: logs)
            defer { try? input.close() }
            guard try input.read(upToCount: 4) == Data([80,75,3,4]) else { throw FeedbackFailure.logsFailed }
            try input.seek(toOffset: 0)
            try text("--\(boundary)\r\nContent-Disposition: form-data; name=\"logs\"; filename=\"diagnostics.zip\"\r\nContent-Type: application/zip\r\n\r\n")
            var total = 0
            while let chunk = try input.read(upToCount: 65536), !chunk.isEmpty {
                total += chunk.count
                guard total <= FeedbackLimits.logBytes else { throw FeedbackFailure.logsSize }
                try output.write(contentsOf: chunk)
            }
            guard total == size else { throw FeedbackFailure.logsFailed }
            try text("\r\n")
          } catch let failure as FeedbackFailure { throw failure }
            catch { throw FeedbackFailure.logsFailed }
        }
        try text("--\(boundary)--\r\n")
        return url
    }
}
