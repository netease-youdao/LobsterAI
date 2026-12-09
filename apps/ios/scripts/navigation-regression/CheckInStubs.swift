import Foundation
import os.log
enum DiagnosticCategory { case remote }
enum DiagnosticLog {
    static func record(_ event: String, category: DiagnosticCategory) { print(event) }
    static func outcome<T, E: Error>(_ result: Result<T, E>) -> String { "test_outcome" }
}
enum AppLog { static let renderer = OSLog(subsystem: "model-picker.review", category: "renderer") }

// Only network/auth are substituted; the check-in store and views are production code.
enum AppConfiguration {
    static let requestRevision = "navigation-test"
    static let environmentWillChange = Notification.Name("test.environment.willChange")
    static let environmentDidChange = Notification.Name("test.environment.didChange")
}
enum AccountSessionRefreshError: Error { case expired, unavailable, cancelled }
enum RemoteAPIError: Error {
    case server(Int, Int, String, String?)
    var requiresProfileAuthentication: Bool { false }
}
protocol RemoteAuthenticating {
    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void)
    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void)
}
final class RemoteAuthService: RemoteAuthenticating {
    static let shared = RemoteAuthService()
    static func ownerKey(for user: LoginUser) -> String { "test-owner" }
    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) { completion(.success("test-token")) }
    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) { completion(.success("test-token")) }
}
enum ProfileLoadErrorPresentation { static func localizedMessage(for error: Error) -> String { "测试网络错误" } }
enum APIProfileContentProvider { static func formattedCredits(_ value: Decimal) -> String { "\(value)" } }
final class RemoteAPIClient {
    static let shared = RemoteAPIClient()
    func get<T: Decodable>(path: String, accessToken: String?, additionalHeaders: [String: String] = [:], completion: @escaping (Result<T, RemoteAPIError>) -> Void) -> URLSessionDataTask? {
        if path == "/api/models/available" {
            precondition(accessToken == "test-token")
            precondition(additionalHeaders["X-LobsterAI-Client-Capabilities"] == "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1")
            let json = #"[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0.18},{"modelId":"yd-ultra","presetId":"ultimate","costMultiplier":2.37}]"#
            let value = try! JSONDecoder().decode(T.self, from: Data(json.utf8))
            DispatchQueue.main.async { completion(.success(value)) }
            return nil
        }
        precondition(path == "/api/models/pricing-catalog" && accessToken == nil)
        let json = ##"{"textModels":[{"modelId":"glm-5.3","modelName":"GLM-5.3","costMultiplier":1.08},{"modelId":"kimi-k3","modelName":"Kimi-K3","costMultiplier":1.35,"subscriptionPriority":true},{"modelId":"kimi-k3.1-pro","modelName":"kimi-k3.1-pro","costMultiplier":0,"limitedFreeActive":true},{"modelId":"MiniMax-M3","modelName":"MiniMax-M3","costMultiplier":0.24,"customTag":{"text":"限时5折","textEn":"50% off","color":"#F97316"}}],"imageModels":[],"videoModels":[]}"##
        let value = try! JSONDecoder().decode(T.self, from: Data(json.utf8))
        DispatchQueue.main.async { completion(.success(value)) }
        return nil
    }
    private var claimed = false
    private var context: String {
        """
        {"activityCode":"test-daily","configRevision":1,"lifecycleState":"active","serverTime":"2026-11-03T08:00:00Z","authenticated":true,"state":{"claimedToday":\(claimed),"completed":false,"timezone":"Asia/Shanghai","rewardCredits":100},"actions":["check_in"]}
        """
    }
    func get<T: Decodable>(path: String, queryItems: [URLQueryItem], accessToken: String?, completion: @escaping (Result<T, RemoteAPIError>) -> Void) {
        let json = path.hasSuffix("/slot")
            ? #"{"slotState":"available","activity":{"activityCode":"test-daily","configRevision":1,"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1"}}"# : context
        let result = try! JSONDecoder().decode(T.self, from: Data(json.utf8))
        DispatchQueue.main.async { completion(.success(result)) }
    }
    func post<T: Decodable, B: Encodable>(path: String, body: B, accessToken: String?, completion: @escaping (Result<T, RemoteAPIError>) -> Void) {
        claimed = true
        let json = """
        {"context":\(context),"result":{"creditsGranted":100,"claimedAt":"2026-11-01T00:00:00Z","expiresAt":"2026-12-03T08:00:00Z"}}
        """
        let result = try! JSONDecoder().decode(T.self, from: Data(json.utf8))
        DispatchQueue.main.asyncAfter(deadline: .now() + (ProcessInfo.processInfo.arguments.contains("--slow-claim") ? 3 : 0.2)) { completion(.success(result)) }
    }
}
