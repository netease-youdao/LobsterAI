import Foundation
import os.log

/// Timing breadcrumbs contain only redacted routes, counts, and local request IDs.
/// Persist off the caller's queue so diagnostics do not block UI publication.
enum RemoteSyncDiagnostics {

    static func elapsed(since start: TimeInterval) -> Int {
        Int(max(0, ProcessInfo.processInfo.systemUptime - start) * 1_000)
    }

    static func record(_ event: String) {
        let uptime = ProcessInfo.processInfo.systemUptime
        #if REMOTE_UNIT_TESTS
        os_log("Sync diagnostic; %{public}@", log: AppLog.network, type: .info, event)
        #else
        DiagnosticLog.record("sync event_uptime=\(uptime) \(event)", category: .remote)
        #endif
    }
}

struct RemoteBinaryResponse {
    let data: Data
    let statusCode: Int
    let headers: [String: String]

    func header(_ name: String) -> String? { headers[name.lowercased()] }
}

enum RemoteAPIError: LocalizedError {
    case invalidConfiguration
    case requestEncoding
    case transport(URLError)
    case invalidResponse
    case responseTooLarge
    case decoding
    case server(status: Int, code: Int, message: String, details: RemoteErrorDetails?)

    var isUnauthorized: Bool {
        if case let .server(status, code, _, _) = self {
            return status == 401 || code == 401 || code == 40100 || code == 40101
        }
        return false
    }

    // Only evaluated for the account callback, never for command/payment business errors.
    var isAccountSessionRejected: Bool {
        if isUnauthorized { return true }
        if case let .server(_, code, message, _) = self {
            return code == -1 && message == "未获取到有道用户信息"
        }
        return false
    }

    var requiresNewAuthentication: Bool {
        isUnauthorized
    }

    var requiresNewDeviceIdentity: Bool {
        if case let .server(_, code, _, details) = self {
            return code == 47013 || code == 47023
                || details?.reason == "DEVICE_CREDENTIAL_INVALID"
                || details?.reason == "DEVICE_RETIRED"
        }
        return false
    }

    var isProtocolUnsupported: Bool {
        if case let .server(_, code, _, details) = self {
            return code == 47009 || details?.reason == "PROTOCOL_UNSUPPORTED"
        }
        return false
    }

    var isSyncTargetChanged: Bool {
        if case let .server(status, code, _, details) = self {
            return status == 409 && (code == 47039 || details?.reason == "SYNC_TARGET_CHANGED")
        }
        return false
    }

    var requiresReplyContentReconciliation: Bool {
        if case let .server(status, code, _, _) = self {
            return status == 403 || status == 404 || code == 47002
        }
        return false
    }

    var retryAfterMs: Int? {
        if case .server(_, _, _, let details) = self { return details?.retryAfterMs }
        return nil
    }

    var isMobileConnectionLimit: Bool {
        if case let .server(status, code, _, details) = self {
            return status == 429 && code == 47011
                && details?.limitKind == "mobile_connections"
        }
        return false
    }

    var isOperationNotFound: Bool {
        if case let .server(status, code, _, details) = self {
            return status == 404 && (code == 47019 || details?.reason == "OPERATION_NOT_FOUND")
        }
        return false
    }

    static func isUncertainDeletionSubmission(_ error: Error) -> Bool {
        guard let apiError = error as? RemoteAPIError else { return false }
        switch apiError {
        case .transport, .invalidResponse, .responseTooLarge, .decoding:
            return true
        case .server(let status, _, _, _):
            return status >= 500 || status == 408
        case .invalidConfiguration, .requestEncoding:
            return false
        }
    }

    static func isMissingSessionDeletion(_ error: Error) -> Bool {
        if case let RemoteAPIError.server(status, code, _, details) = error {
            return status == 404
                && ((code != -1 && code != 47000) || details?.reason == "OPERATION_NOT_FOUND")
        }
        return false
    }

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration:
            return L10n.source("远程服务地址配置无效。")
        case .requestEncoding:
            return L10n.source("请求参数处理失败。")
        case .transport(let error):
            if error.code == .notConnectedToInternet {
                return L10n.source("网络不可用，请检查网络连接。")
            }
            if error.code == .timedOut {
                return L10n.source("请求超时，请稍后重试。")
            }
            return L10n.source("网络请求失败，请稍后重试。")
        case .invalidResponse, .decoding:
            return L10n.source("服务返回异常，请稍后重试。")
        case .responseTooLarge:
            return L10n.source("服务返回内容过大。")
        case .server(_, let code, _, let details)
            where code == 47009 || details?.reason == "PROTOCOL_UNSUPPORTED":
            return RemoteProtocolEnvironment.message
        case .server(_, let code, _, let details)
            where code == 47039 || details?.reason == "SYNC_TARGET_CHANGED":
            return L10n.source("服务数据已更新，正在重新连接。")
        case .server(_, 47060, _, let details) where details?.reason == "PRIVATE_INPUT_STORAGE_UNAVAILABLE":
            return details?.reasonDetail == "WRITE_OUTCOME_UNKNOWN"
                ? L10n.text("remote.delivery.inputUnconfirmed")
                : L10n.text("remote.delivery.inputUnavailable")
        case .server(_, _, _, let details) where details?.reason == "NOS_PRIVATE_STORAGE_UNAVAILABLE":
            return L10n.text("artifact.status.syncUnavailable")
        case .server(_, _, _, let details) where details?.reason == "FILE_SOURCE_CHANGED":
            return L10n.text("remote.delivery.sourceChanged")
        case .server(_, 47004, _, _):
            return L10n.text("remote.session.busy")
        case .server(let status, let code, _, let details) where status == 429 && code == 47011:
            switch details?.limitKind {
            case "mobile_connections":
                return L10n.source("当前空间 App 连接数已达上限，请断开其他设备后重试。")
            case "device_reconnect_cooldown", "device_connection_closing":
                return L10n.source("设备连接正在断开或等待恢复，请稍后重试。")
            default:
                return L10n.source("请求过于频繁，请稍后重试。")
            }
        case .server(_, _, let message, _):
            guard !message.isEmpty else { return L10n.source("服务暂时不可用。") }
            let normalized = message.lowercased()
            if message.contains("服务数据身份")
                || message.contains("数据身份尚未就绪")
                || normalized.contains("service data identity") {
                return L10n.source("服务尚未就绪，请稍后重试。")
            }
            return message
        }
    }
}

final class RemoteAPIClient {
    static let shared = RemoteAPIClient()

    private enum Limit {
        static let responseBytes = 1_048_576
    }

    private let baseURLProvider: () -> URL?
    private var baseURL: URL? { baseURLProvider() }
    private let session: URLSession
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    init(baseURL: @autoclosure @escaping () -> URL? = AppConfiguration.apiBaseURL, session: URLSession? = nil) {
        self.baseURLProvider = baseURL
        if let session = session {
            self.session = session
        } else {
            let configuration = URLSessionConfiguration.default
            configuration.timeoutIntervalForRequest = 20
            configuration.timeoutIntervalForResource = 30
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.urlCache = nil
            configuration.httpCookieStorage = .shared
            configuration.httpShouldSetCookies = true
            self.session = URLSession(configuration: configuration)
        }
    }

    @discardableResult
    func get<Response: Decodable>(
        path: String,
        queryItems: [URLQueryItem] = [],
        accessToken: String?,
        deviceCredential: String? = nil,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        request(
            path: path,
            queryItems: queryItems,
            method: "GET",
            body: nil,
            accessToken: accessToken,
            deviceCredential: deviceCredential,
            projectionVersion: projectionVersion,
            syncTarget: syncTarget,
            contentType: nil,
            additionalHeaders: additionalHeaders,
            completion: completion
        )
    }

    @discardableResult
    func getData(
        path: String,
        queryItems: [URLQueryItem] = [],
        accessToken: String,
        deviceCredential: String,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        maximumBytes: Int,
        completion: @escaping (Result<Data, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        guard let baseURL = baseURL,
              path.hasPrefix("/"),
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            dispatch(.failure(.invalidConfiguration), completion: completion)
            return nil
        }
        components.percentEncodedPath = path
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = BusinessRequestURL.make(components), url.scheme == baseURL.scheme, url.host == baseURL.host else {
            dispatch(.failure(.invalidConfiguration), completion: completion)
            return nil
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/octet-stream", forHTTPHeaderField: "Accept")
        request.setValue(L10n.language.rawValue, forHTTPHeaderField: "Accept-Language")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(deviceCredential, forHTTPHeaderField: "X-Remote-Device-Credential")
        if let projectionVersion = projectionVersion {
            request.setValue(String(projectionVersion.rawValue), forHTTPHeaderField: "X-Remote-Projection-Version")
        }
        Self.apply(syncTarget: syncTarget, to: &request)
        let loggedPath = Self.redactedLogPath(path)
        let diagnosticRequest = UUID().uuidString
        let diagnosticStart = ProcessInfo.processInfo.systemUptime
        request.setValue(diagnosticRequest, forHTTPHeaderField: "X-Request-ID")
        DiagnosticLog.record("binary_start request=\(diagnosticRequest) path=\(loggedPath)", category: .remote)
        let revision = AppConfiguration.requestRevision
        let task = session.dataTask(with: request) { [decoder] data, response, error in
            // Capture only scalar metadata, never retain a failed/oversized response for logging.
            let diagnosticStatus = (response as? HTTPURLResponse)?.statusCode ?? 0
            let diagnosticBytes = data?.count ?? 0
            let diagnosticTransport = (error as? URLError)?.code.rawValue ?? 0
            let finish: (Result<Data, RemoteAPIError>) -> Void = { result in
                DiagnosticLog.record("binary_end request=\(diagnosticRequest) path=\(loggedPath) status=\(diagnosticStatus) bytes=\(diagnosticBytes) transport_code=\(diagnosticTransport) outcome=\(DiagnosticLog.outcome(result)) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: diagnosticStart))", category: .remote)
                guard revision == AppConfiguration.requestRevision else {
                    completion(.failure(.transport(URLError(.cancelled))))
                    return
                }
                completion(result)
            }
            if let urlError = error as? URLError {
                self.dispatch(.failure(.transport(urlError)), completion: finish)
                return
            }
            guard let response = response as? HTTPURLResponse, let data = data else {
                self.dispatch(.failure(.invalidResponse), completion: finish)
                return
            }
            guard (200..<300).contains(response.statusCode) else {
                let envelope = try? decoder.decode(RemoteAPIEnvelope<RemoteErrorDetails>.self, from: data)
                let failure = RemoteAPIError.server(
                        status: response.statusCode,
                        code: envelope?.code ?? -1,
                        message: envelope?.message ?? Self.fallbackMessage(for: response.statusCode),
                        details: envelope?.data
                )
                self.reportSyncTargetChangeIfNeeded(failure)
                self.dispatch(.failure(failure), completion: finish)
                return
            }
            guard data.count <= maximumBytes else {
                self.dispatch(.failure(.responseTooLarge), completion: finish)
                return
            }
            os_log(
                "HTTP binary request completed; path=%{public}@ status=%{public}d bytes=%{public}d",
                log: AppLog.network, type: .debug, loggedPath, response.statusCode, data.count
            )
            self.dispatch(.success(data), completion: finish)
        }
        task.resume()
        return task
    }

    @discardableResult
    func getBinary(
        path: String,
        queryItems: [URLQueryItem] = [],
        accessToken: String,
        deviceCredential: String? = nil,
        cloudEnvironment: String? = nil,
        ifRange: String? = nil,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        range: String? = nil,
        maximumBytes: Int,
        requestIdentityEncoding: Bool = false,
        accept: String = "application/octet-stream",
        completion: @escaping (Result<RemoteBinaryResponse, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        guard maximumBytes > 0, let baseURL = baseURL, path.hasPrefix("/"),
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            dispatch(.failure(.invalidConfiguration), completion: completion); return nil
        }
        components.percentEncodedPath = path
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = BusinessRequestURL.make(components), url.scheme == baseURL.scheme, url.host == baseURL.host else {
            dispatch(.failure(.invalidConfiguration), completion: completion); return nil
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        // Byte ranges, Content-Length and the manifest digest describe the original representation.
        if requestIdentityEncoding { request.setValue("identity", forHTTPHeaderField: "Accept-Encoding") }
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue(L10n.language.rawValue, forHTTPHeaderField: "Accept-Language")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue(deviceCredential, forHTTPHeaderField: "X-Remote-Device-Credential")
        request.setValue(cloudEnvironment, forHTTPHeaderField: "X-Cloud-Environment-Id")
        request.setValue(ifRange, forHTTPHeaderField: "If-Range")
        if let projectionVersion = projectionVersion {
            request.setValue(String(projectionVersion.rawValue), forHTTPHeaderField: "X-Remote-Projection-Version")
        }
        Self.apply(syncTarget: syncTarget, to: &request)
        if let range = range { request.setValue(range, forHTTPHeaderField: "Range") }
        let loggedPath = Self.redactedLogPath(path)
        let diagnosticRequest = UUID().uuidString
        let diagnosticStart = ProcessInfo.processInfo.systemUptime
        request.setValue(diagnosticRequest, forHTTPHeaderField: "X-Request-ID")
        DiagnosticLog.record("binary_start request=\(diagnosticRequest) path=\(loggedPath)", category: .remote)
        let revision = AppConfiguration.requestRevision
        let task = session.dataTask(with: request) { [decoder] data, response, error in
            // Capture only scalar metadata, never retain a failed/oversized response for logging.
            let diagnosticStatus = (response as? HTTPURLResponse)?.statusCode ?? 0
            let diagnosticBytes = data?.count ?? 0
            let diagnosticTransport = (error as? URLError)?.code.rawValue ?? 0
            let finish: (Result<RemoteBinaryResponse, RemoteAPIError>) -> Void = { result in
                DiagnosticLog.record("binary_end request=\(diagnosticRequest) path=\(loggedPath) status=\(diagnosticStatus) bytes=\(diagnosticBytes) transport_code=\(diagnosticTransport) outcome=\(DiagnosticLog.outcome(result)) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: diagnosticStart))", category: .remote)
                guard revision == AppConfiguration.requestRevision else {
                    completion(.failure(.transport(URLError(.cancelled))))
                    return
                }
                completion(result)
            }
            if let urlError = error as? URLError {
                self.dispatch(.failure(.transport(urlError)), completion: finish); return
            }
            guard let response = response as? HTTPURLResponse, let data = data else {
                self.dispatch(.failure(.invalidResponse), completion: finish); return
            }
            guard [200, 206].contains(response.statusCode) else {
                let envelope = try? decoder.decode(RemoteAPIEnvelope<RemoteErrorDetails>.self, from: data)
                let failure = RemoteAPIError.server(
                    status: response.statusCode, code: envelope?.code ?? -1,
                    message: envelope?.message ?? Self.fallbackMessage(for: response.statusCode),
                    details: envelope?.data
                )
                self.reportSyncTargetChangeIfNeeded(failure)
                self.dispatch(.failure(failure), completion: finish)
                return
            }
            guard data.count <= maximumBytes else {
                self.dispatch(.failure(.responseTooLarge), completion: finish); return
            }
            var headers: [String: String] = [:]
            for (key, value) in response.allHeaderFields {
                headers[String(describing: key).lowercased()] = String(describing: value)
            }
            os_log(
                "HTTP artifact content completed; path=%{public}@ status=%{public}d bytes=%{public}d",
                log: AppLog.network, type: .debug, loggedPath, response.statusCode, data.count
            )
            self.dispatch(.success(RemoteBinaryResponse(
                data: data, statusCode: response.statusCode, headers: headers
            )), completion: finish)
        }
        task.resume()
        return task
    }

    @discardableResult
    func post<Response: Decodable, Body: Encodable>(
        path: String,
        body: Body,
        accessToken: String? = nil,
        deviceCredential: String? = nil,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        let encodedBody: Data
        do {
            encodedBody = try encoder.encode(body)
        } catch {
            dispatch(.failure(.requestEncoding), completion: completion)
            return nil
        }
        return request(
            path: path,
            queryItems: [],
            method: "POST",
            body: encodedBody,
            accessToken: accessToken,
            deviceCredential: deviceCredential,
            projectionVersion: projectionVersion,
            syncTarget: syncTarget,
            contentType: "application/json",
            additionalHeaders: additionalHeaders,
            completion: completion
        )
    }

    /// Sends already persisted JSON bytes without re-encoding them. Command retries must use this path.
    @discardableResult
    func post<Response: Decodable>(
        path: String,
        bodyData: Data,
        accessToken: String? = nil,
        deviceCredential: String? = nil,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        request(
            path: path,
            queryItems: [],
            method: "POST",
            body: bodyData,
            accessToken: accessToken,
            deviceCredential: deviceCredential,
            projectionVersion: projectionVersion,
            syncTarget: syncTarget,
            contentType: "application/json",
            additionalHeaders: additionalHeaders,
            completion: completion
        )
    }

    /// Uploads one in-memory file as multipart/form-data. This path is intended for
    /// bounded request bodies such as the mobile ASR WAV payload, not large assets.
    @discardableResult
    func postMultipart<Response: Decodable>(
        path: String,
        fieldName: String,
        fileName: String,
        mimeType: String,
        fileData: Data,
        accessToken: String,
        timeout: TimeInterval,
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        guard !fieldName.isEmpty,
              !fileName.isEmpty,
              !mimeType.isEmpty,
              !fileData.isEmpty,
              Self.isSafeMultipartHeaderValue(fieldName),
              Self.isSafeMultipartHeaderValue(fileName),
              Self.isSafeMultipartHeaderValue(mimeType) else {
            dispatch(.failure(.requestEncoding), completion: completion)
            return nil
        }

        let boundary = "LobsterAI-\(UUID().uuidString)"
        var body = Data()
        body.append(Data("--\(boundary)\r\n".utf8))
        body.append(Data(
            "Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(fileName)\"\r\n".utf8
        ))
        body.append(Data("Content-Type: \(mimeType)\r\n\r\n".utf8))
        body.append(fileData)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        return request(
            path: path,
            queryItems: [],
            method: "POST",
            body: body,
            accessToken: accessToken,
            deviceCredential: nil,
            projectionVersion: nil,
            syncTarget: nil,
            contentType: "multipart/form-data; boundary=\(boundary)",
            additionalHeaders: [:],
            timeout: timeout,
            completion: completion
        )
    }

    private static func isSafeMultipartHeaderValue(_ value: String) -> Bool {
        !value.unicodeScalars.contains { scalar in
            scalar.value == 0x0A || scalar.value == 0x0D
        }
    }

    @discardableResult
    func put<Response: Decodable>(
        path: String,
        bodyData: Data,
        accessToken: String,
        deviceCredential: String? = nil,
        projectionVersion: RemoteProjectionVersion? = nil,
        syncTarget: RemoteSyncTarget? = nil,
        additionalHeaders: [String: String] = [:],
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        request(
            path: path,
            queryItems: [],
            method: "PUT",
            body: bodyData,
            accessToken: accessToken,
            deviceCredential: deviceCredential,
            projectionVersion: projectionVersion,
            syncTarget: syncTarget,
            contentType: "application/octet-stream",
            additionalHeaders: additionalHeaders,
            completion: completion
        )
    }

    private func request<Response: Decodable>(
        path: String,
        queryItems: [URLQueryItem],
        method: String,
        body: Data?,
        accessToken: String?,
        deviceCredential: String?,
        projectionVersion: RemoteProjectionVersion?,
        syncTarget: RemoteSyncTarget?,
        contentType: String?,
        additionalHeaders: [String: String],
        timeout: TimeInterval? = nil,
        completion: @escaping (Result<Response, RemoteAPIError>) -> Void
    ) -> URLSessionDataTask? {
        guard let baseURL = baseURL,
              path.hasPrefix("/"),
              var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            dispatch(.failure(.invalidConfiguration), completion: completion)
            return nil
        }
        components.percentEncodedPath = path
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = BusinessRequestURL.make(components), url.scheme == baseURL.scheme, url.host == baseURL.host else {
            dispatch(.failure(.invalidConfiguration), completion: completion)
            return nil
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        if let timeout = timeout {
            request.timeoutInterval = timeout
        }
        // Extension headers are applied first so callers cannot replace authentication,
        // negotiated projection, or the body content type by mistake.
        for (name, value) in additionalHeaders {
            request.setValue(value, forHTTPHeaderField: name)
        }
        if path.hasPrefix("/api/cloud/v1/"), request.value(forHTTPHeaderField: "X-LobsterAI-Client-Capabilities") == nil {
            request.setValue("cloud-model-presets-v1,cloud-image-generation-v1", forHTTPHeaderField: "X-LobsterAI-Client-Capabilities")
        }
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(L10n.language.rawValue, forHTTPHeaderField: "Accept-Language")
        if body != nil, let contentType = contentType {
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        if let accessToken = accessToken {
            request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        }
        if let deviceCredential = deviceCredential {
            request.setValue(deviceCredential, forHTTPHeaderField: "X-Remote-Device-Credential")
        }
        if let projectionVersion = projectionVersion {
            request.setValue(String(projectionVersion.rawValue), forHTTPHeaderField: "X-Remote-Projection-Version")
        }
        Self.apply(syncTarget: syncTarget, to: &request)
        let startedAt = Date()
        let syncStartedAt = ProcessInfo.processInfo.systemUptime
        let diagnosticRequestId = UUID().uuidString
        request.setValue(diagnosticRequestId, forHTTPHeaderField: "X-Request-ID")
        let loggedPath = Self.redactedLogPath(path)
        // Never log query values: device IDs, agent IDs, and cursors are private.
        let limit = queryItems.first(where: { $0.name == "limit" })?.value.flatMap(Int.init) ?? 0
        RemoteSyncDiagnostics.record("http_start request=\(diagnosticRequestId) method=\(method) path=\(loggedPath) limit=\(limit) paginated=\(queryItems.contains { $0.name == "cursor" }) device_filter=\(queryItems.contains { $0.name == "deviceId" })")
        os_log("HTTP request started; method=%{public}@ path=%{public}@", log: AppLog.network, type: .debug, method, loggedPath)
        let revision = AppConfiguration.requestRevision
        let task = session.dataTask(with: request) { [decoder] data, response, error in
            let responseAt = ProcessInfo.processInfo.systemUptime
            let timedCompletion: (Result<Response, RemoteAPIError>) -> Void = { result in
                let outcome: String
                switch result {
                case .success: outcome = "success"
                case .failure(.decoding): outcome = "decoding_failed"
                case .failure(.responseTooLarge): outcome = "response_too_large"
                case .failure(.transport): outcome = "transport_failed"
                case .failure(.server): outcome = "server_failed"
                case .failure: outcome = "invalid_response"
                }
                RemoteSyncDiagnostics.record("http_delivered request=\(diagnosticRequestId) path=\(loggedPath) outcome=\(outcome) response_to_main_ms=\(RemoteSyncDiagnostics.elapsed(since: responseAt)) total_ms=\(RemoteSyncDiagnostics.elapsed(since: syncStartedAt))")
                guard revision == AppConfiguration.requestRevision else {
                    completion(.failure(.transport(URLError(.cancelled))))
                    return
                }
                completion(result)
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let transportCode = (error as? URLError)?.code.rawValue ?? 0
            RemoteSyncDiagnostics.record("http_response request=\(diagnosticRequestId) path=\(loggedPath) status=\(status) bytes=\(data?.count ?? 0) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: syncStartedAt)) transport_code=\(transportCode)")
            defer {
                RemoteSyncDiagnostics.record("http_processed request=\(diagnosticRequestId) path=\(loggedPath) processing_ms=\(RemoteSyncDiagnostics.elapsed(since: responseAt))")
            }
            let durationMs = Int(Date().timeIntervalSince(startedAt) * 1_000)
            if let urlError = error as? URLError {
                os_log(
                    "HTTP request failed; method=%{public}@ path=%{public}@ duration_ms=%{public}d error=%{public}ld",
                    log: AppLog.network,
                    type: .error,
                    method,
                    loggedPath,
                    durationMs,
                    urlError.code.rawValue
                )
                self.dispatch(.failure(.transport(urlError)), completion: timedCompletion)
                return
            }
            guard let httpResponse = response as? HTTPURLResponse, let data = data else {
                self.dispatch(.failure(.invalidResponse), completion: timedCompletion)
                return
            }
            guard data.count <= Limit.responseBytes else {
                self.dispatch(.failure(.responseTooLarge), completion: timedCompletion)
                return
            }

            let header: RemoteAPIEnvelopeHeader
            do {
                header = try decoder.decode(RemoteAPIEnvelopeHeader.self, from: data)
            } catch {
                os_log(
                    "HTTP response decoding failed; path=%{public}@ status=%{public}d bytes=%{public}d",
                    log: AppLog.network,
                    type: .error,
                    loggedPath,
                    httpResponse.statusCode,
                    data.count
                )
                if !(200..<300).contains(httpResponse.statusCode) {
                    self.dispatch(
                        .failure(.server(
                            status: httpResponse.statusCode,
                            code: -1,
                            message: Self.fallbackMessage(for: httpResponse.statusCode),
                            details: Self.rateLimitDetails(nil, response: httpResponse)
                        )),
                        completion: timedCompletion
                    )
                } else {
                    self.dispatch(.failure(.decoding), completion: timedCompletion)
                }
                return
            }

            guard (200..<300).contains(httpResponse.statusCode), header.code == 0 else {
                let decodedDetails = try? decoder.decode(RemoteAPIEnvelope<RemoteErrorDetails>.self, from: data).data
                let details = Self.rateLimitDetails(decodedDetails, response: httpResponse)
                RemoteSyncDiagnostics.record("http_rejected request=\(diagnosticRequestId) path=\(loggedPath) status=\(httpResponse.statusCode) code=\(header.code) retry_after_ms=\(details?.retryAfterMs ?? 0)")
                os_log(
                    "HTTP response rejected; path=%{public}@ status=%{public}d code=%{public}d duration_ms=%{public}d",
                    log: AppLog.network,
                    type: .error,
                    loggedPath,
                    httpResponse.statusCode,
                    header.code,
                    durationMs
                )
                let failure = RemoteAPIError.server(
                        status: httpResponse.statusCode,
                        code: header.code,
                        message: header.message ?? "",
                        details: details
                )
                self.reportSyncTargetChangeIfNeeded(failure)
                self.dispatch(.failure(failure), completion: timedCompletion)
                return
            }

            let envelope: RemoteAPIEnvelope<Response>
            do {
                envelope = try decoder.decode(RemoteAPIEnvelope<Response>.self, from: data)
            } catch {
                os_log(
                    "HTTP success payload decoding failed; path=%{public}@ bytes=%{public}d reason=%{public}@",
                    log: AppLog.network,
                    type: .error,
                    loggedPath,
                    data.count,
                    Self.decodingDiagnostic(error)
                )
                DiagnosticLog.record("http_decode_failed request=\(diagnosticRequestId)", category: .remote)
                self.dispatch(.failure(.decoding), completion: timedCompletion)
                return
            }
            guard let value = envelope.data else {
                self.dispatch(.failure(.invalidResponse), completion: timedCompletion)
                return
            }

            os_log(
                "HTTP request completed; path=%{public}@ status=%{public}d duration_ms=%{public}d",
                log: AppLog.network,
                type: .debug,
                loggedPath,
                httpResponse.statusCode,
                durationMs
            )
            self.dispatch(.success(value), completion: timedCompletion)
        }
        task.resume()
        return task
    }

    private func dispatch<Value>(
        _ result: Result<Value, RemoteAPIError>,
        completion: @escaping (Result<Value, RemoteAPIError>) -> Void
    ) {
        DispatchQueue.main.async {
            completion(result)
        }
    }

    private static func apply(syncTarget: RemoteSyncTarget?, to request: inout URLRequest) {
        guard let syncTarget = syncTarget, syncTarget.isValid else { return }
        request.setValue(syncTarget.dataSpaceId, forHTTPHeaderField: "X-Remote-Data-Space-Id")
        request.setValue(syncTarget.dataGeneration, forHTTPHeaderField: "X-Remote-Data-Generation")
    }

    private func reportSyncTargetChangeIfNeeded(_ error: RemoteAPIError) {
        guard error.isSyncTargetChanged else { return }
        DispatchQueue.main.async {
            NotificationCenter.default.post(name: .remoteSyncTargetChanged, object: error)
        }
    }

    private static func decodingDiagnostic(_ error: Error) -> String {
        func path(_ context: DecodingError.Context, appending key: CodingKey? = nil) -> String {
            let components = context.codingPath.map(\.stringValue)
                + [key?.stringValue].compactMap { $0 }
            return components.isEmpty ? "root" : components.joined(separator: ".")
        }

        switch error {
        case DecodingError.keyNotFound(let key, let context):
            return "key_not_found@\(path(context, appending: key))"
        case DecodingError.typeMismatch(_, let context):
            return "type_mismatch@\(path(context))"
        case DecodingError.valueNotFound(_, let context):
            return "value_not_found@\(path(context))"
        case DecodingError.dataCorrupted(let context):
            return "data_corrupted@\(path(context))"
        default:
            return "unknown"
        }
    }

    private static func rateLimitDetails(_ details: RemoteErrorDetails?, response: HTTPURLResponse) -> RemoteErrorDetails? {
        guard let header = response.value(forHTTPHeaderField: "Retry-After") else { return details }
        let path = response.url?.path ?? ""
        let settings = path.hasSuffix("/api/remote/v1/capabilities") || path.hasSuffix("/settings-capabilities")
            || path.hasSuffix("/settings-operations") || path.contains("/agent-settings-operations/")
        guard response.statusCode == 429 || (settings && (500...599).contains(response.statusCode)) else { return details }
        let seconds: Double?
        if let number = Double(header), number.isFinite, number >= 0 {
            seconds = number
        } else {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss z"
            seconds = formatter.date(from: header).map { max(0, $0.timeIntervalSinceNow) }
        }
        guard let seconds = seconds, seconds < Double(Int.max / 1_000) else { return details }
        return RemoteErrorDetails(
            field: details?.field, currentVersion: details?.currentVersion,
            error: details?.error, diagnosticId: details?.diagnosticId, reason: details?.reason, retryable: details?.retryable,
            retryAfterMs: max(details?.retryAfterMs ?? 0, Int(ceil(seconds * 1_000))),
            reasonDetail: details?.reasonDetail, requestId: details?.requestId,
            limitKind: details?.limitKind, limit: details?.limit, current: details?.current,
            counts: details?.counts, syncTarget: details?.syncTarget
        )
    }

    private static func fallbackMessage(for statusCode: Int) -> String {
        switch statusCode {
        case 401: return L10n.source("登录状态已过期，请重新登录。")
        case 403: return L10n.source("当前账号无权执行此操作。")
        case 404: return L10n.source("远程服务接口暂不可用。")
        case 408: return L10n.source("请求超时，请稍后重试。")
        case 429: return L10n.source("请求过于频繁，请稍后重试。")
        case 500...599: return L10n.source("远程服务暂时不可用，请稍后重试。")
        default: return L10n.source("服务返回异常，请稍后重试。")
        }
    }

    private static func redactedLogPath(_ path: String) -> String {
        let identifierCollections: Set<String> = [
            "devices", "access-requests", "grants", "sessions", "commands",
            "messages", "tools", "approvals", "runs", "input-assets", "order",
            "schedules", "schedule-occurrences", "schedule-requests",
            "tasks", "questions", "uploads", "input-preparations", "artifacts", "artifact-uploads", "agents", "agent-settings-operations"
        ]
        let staticDeviceRoutes: Set<String> = ["register"]
        let segments = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        var result: [String] = []
        var redactNext = false
        var previousCollection: String?
        for segment in segments {
            if redactNext {
                if previousCollection == "devices", staticDeviceRoutes.contains(segment) {
                    result.append(segment)
                } else {
                    result.append(":id")
                }
                redactNext = false
                previousCollection = nil
                continue
            }
            result.append(segment)
            if identifierCollections.contains(segment) {
                redactNext = true
                previousCollection = segment
            }
        }
        return "/" + result.joined(separator: "/")
    }
}
