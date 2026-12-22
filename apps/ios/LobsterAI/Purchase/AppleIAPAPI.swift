import Foundation
import StoreKit
import os.log

@MainActor protocol AppleIAPServing {
    func catalog(for user: LoginUser) async throws -> IAPCatalog
    func preflight(product: String, key: UUID, history: IAPPurchaseHistory, user: LoginUser, employeeOffer: IAPEmployeeAction?, grantUpgrade: String?, introTrial: Bool?, declineIntroTrial: Bool) async throws -> IAPPurchasePreflight
    func sync(jws: String, context: String?, user: LoginUser) async throws -> IAPSyncResult
    func result(id: String, user: LoginUser) async throws -> IAPSyncResult
    func entitlements(for user: LoginUser) async throws -> IAPEntitlements
    func refundReview(_ change: IAPRefundChange?, user: LoginUser) async throws -> IAPRefundReview
}

#if REMOTE_UNIT_TESTS
extension AppleIAPServing {
    func refundReview(_ change: IAPRefundChange?, user: LoginUser) async throws -> IAPRefundReview {
        throw IAPError.unavailable
    }
}
#endif

/// Separate transport: IAP accepts only a personal access token, never shared cookies.
@MainActor final class AppleIAPAPI: AppleIAPServing {
    private let auth: RemoteAuthenticating
    private let session: URLSession
    private let baseURLProvider: () -> URL
    private var baseURL: URL { baseURLProvider() }
    private let redirectGuard = IAPRedirectGuard()

    init(auth: RemoteAuthenticating, baseURL: @autoclosure @escaping () -> URL = AppConfiguration.apiBaseURL, session: URLSession? = nil) {
        self.auth = auth
        self.baseURLProvider = baseURL
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 30
        self.session = session ?? URLSession(configuration: configuration, delegate: redirectGuard, delegateQueue: nil)
    }

    func catalog(for user: LoginUser) async throws -> IAPCatalog { try await request("products", user: user) }
    func preflight(product: String, key: UUID, history: IAPPurchaseHistory, user: LoginUser, employeeOffer: IAPEmployeeAction? = nil, grantUpgrade: String? = nil, introTrial: Bool? = nil, declineIntroTrial: Bool = false) async throws -> IAPPurchasePreflight {
        var signedAppTransaction: String?
        if introTrial == false {
            guard #available(iOS 16.0, *) else { throw IAPPreflightIssue.unavailable }
            guard let transaction = try? await AppTransaction.shared else { throw IAPPreflightIssue.historyNotReady }
            guard case .verified = transaction else { throw IAPPreflightIssue.historyRejected }
            signedAppTransaction = transaction.jwsRepresentation
        }
        let body = try IAPPreflightRequest(productId: product, idempotencyKey: key.uuidString, history: history,
                                           employeeOffer: employeeOffer, grantUpgrade: grantUpgrade,
                                           introTrial: introTrial, signedAppTransaction: signedAppTransaction,
                                           declineIntroTrial: declineIntroTrial ? true : nil).encoded()
        do { return try await request("v2/purchase-context", user: user, body: body) }
        catch IAPError.server(_, 42201, _) { throw IAPPreflightIssue.historyRejected }
    }
    func sync(jws: String, context: String?, user: LoginUser) async throws -> IAPSyncResult {
        var body = ["signedTransactionInfo": jws]
        body["contextId"] = context
        return try await request("transactions/sync", user: user, body: JSONEncoder().encode(body))
    }
    func result(id: String, user: LoginUser) async throws -> IAPSyncResult {
        guard !id.isEmpty, id.count <= 64,
              let segment = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { throw IAPError.invalidResponse }
        return try await request("sync-results/" + segment, user: user)
    }
    func entitlements(for user: LoginUser) async throws -> IAPEntitlements { try await request("entitlements", user: user) }
    func refundReview(_ change: IAPRefundChange?, user: LoginUser) async throws -> IAPRefundReview {
        guard let change else { return try await request("refund-review", user: user) }
        let (path, data) = try change.encoded()
        return try await request(path, user: user, body: data)
    }

    private func token(_ user: LoginUser, refresh: Bool) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let callback: (Result<String, Error>) -> Void = { continuation.resume(with: $0) }
            if refresh { auth.refreshAccessToken(for: user, completion: callback) }
            else { auth.accessToken(for: user, completion: callback) }
        }
    }

    // Read on the generic executor, with a hard cap before allocating the full response.
    private nonisolated static func readResponse(session: URLSession, request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw IAPError.invalidResponse }
        guard response.expectedContentLength <= 1_048_576 else { throw IAPError.invalidResponse }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 1_048_576 else { throw IAPError.invalidResponse }
            data.append(byte)
        }
        return (data, http)
    }

    private struct Status: Decodable { let code: Int }
    private struct ConflictEnvelope: Decodable {
        struct Details: Decodable {
            let subscriptionChannelConflict: IAPSubscriptionConflict?
            enum CodingKeys: String, CodingKey { case subscriptionChannelConflict }
            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: CodingKeys.self)
                subscriptionChannelConflict = try? fields.decode(IAPSubscriptionConflict.self, forKey: .subscriptionChannelConflict)
            }
        }
        let message: String?
        let data: Details?
        enum CodingKeys: String, CodingKey { case message, data }
        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            message = try? fields.decode(String.self, forKey: .message)
            data = try? fields.decode(Details.self, forKey: .data)
        }
    }
    private struct Envelope<T: Decodable>: Decodable { let code: Int; let data: T? }
    private func request<T: Decodable>(_ path: String, user: LoginUser, body: Data? = nil) async throws -> T {
        let baseURL = self.baseURL
        let revision = AppConfiguration.requestRevision
        let requestID = UUID().uuidString
        let reference = IAPDiagnosticContext.reference ?? "none"
        let route = String(path.split(separator: "/").first ?? "unknown")
        let started = ProcessInfo.processInfo.systemUptime
        defer { IAPDiagnostics.record("request_end request=\(requestID) route=\(route) total_ms=\(IAPDiagnostics.elapsed(since: started)) cancelled=\(Task.isCancelled)") }
        for attempt in 0..<2 {
            IAPDiagnostics.record("request_start request=\(requestID) ref=\(reference) route=\(route) attempt=\(attempt) stage=auth")
            let access = try await token(user, refresh: attempt == 1)
            IAPDiagnostics.record("auth_ready request=\(requestID) elapsed_ms=\(IAPDiagnostics.elapsed(since: started))")
            try Task.checkCancellation()
            guard revision == AppConfiguration.requestRevision else { throw CancellationError() }
            guard !access.isEmpty, baseURL.scheme == "https",
                  var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { throw IAPError.unavailable }
            components.percentEncodedPath = "/api/iap/apple/" + path
            components.query = nil
            guard let url = BusinessRequestURL.make(components) else { throw IAPError.unavailable }
            var request = URLRequest(url: url)
            request.httpMethod = body == nil ? "GET" : "POST"
            request.httpShouldHandleCookies = false
            request.setValue(requestID, forHTTPHeaderField: "X-Request-ID")
            request.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue(L10n.language.rawValue, forHTTPHeaderField: "Accept-Language")
            if path == "products" {
                request.setValue("1", forHTTPHeaderField: "X-Grant-Upgrade")
                request.setValue("1", forHTTPHeaderField: "X-Employee-Subscription")
            }
            request.httpBody = body
            guard (request.httpBody?.count ?? 0) <= 256 * 1024 else { throw IAPError.invalidResponse }
            let networkStart = ProcessInfo.processInfo.systemUptime
            let data: Data
            let http: HTTPURLResponse
            do { (data, http) = try await Self.readResponse(session: session, request: request) }
            catch {
                IAPDiagnostics.record("request_failed request=\(requestID) route=\(route) transport=\((error as? URLError)?.code.rawValue ?? 0) duration_ms=\(IAPDiagnostics.elapsed(since: networkStart))")
                throw error
            }
            try Task.checkCancellation()
            guard revision == AppConfiguration.requestRevision else { throw CancellationError() }
            let envelope = try? JSONDecoder().decode(Envelope<T>.self, from: data)
            let code = (try? JSONDecoder().decode(Status.self, from: data))?.code ?? -1
            os_log("IAP request completed; route=%{public}@ status=%{public}d code=%{public}d",
                   log: AppLog.network, type: .info, String(path.split(separator: "/").first ?? "unknown"), http.statusCode, code)
            IAPDiagnostics.record("response request=\(requestID) route=\(route) http=\(http.statusCode) code=\(code) decode_ok=\(envelope != nil) bytes=\(data.count) network_ms=\(IAPDiagnostics.elapsed(since: networkStart))")
            if attempt == 0 && (http.statusCode == 401 || [401, 40100, 40101].contains(code)) { continue }
            guard (200..<300).contains(http.statusCode), code == 0 else {
                if http.statusCode == 200, code == 42205 {
                    let conflict = try? JSONDecoder().decode(ConflictEnvelope.self, from: data)
                    throw IAPError.subscriptionConflict(conflict?.data?.subscriptionChannelConflict, conflict?.message)
                }
                throw IAPError.server(http.statusCode, code, http.value(forHTTPHeaderField: "Retry-After").flatMap(Int.init))
            }
            guard let value = envelope?.data else { throw IAPError.invalidResponse }
            return value
        }
        throw IAPError.unavailable
    }
}

private final class IAPRedirectGuard: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
