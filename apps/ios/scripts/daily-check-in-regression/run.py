#!/usr/bin/env python3
"""Run the production check-in store with deterministic API/auth callbacks."""
from pathlib import Path
import subprocess, tempfile
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='checkin-tests-'))
source = (repo/'LobsterAI/Profile/DailyCheckInView.swift').read_text().split('struct DailyCheckInView: View')[0].replace('import SwiftUI', 'import Foundation')
(root/'Store.swift').write_text(source)
import sys
sys.path.insert(0, str(repo/'scripts'))
from analytics_regression_support import prepare_core
prepare_core(repo, root)
(root/'Harness.swift').write_text(r'''import Foundation
import Combine
struct LoginUser { let supportsDailyCheckIn = true }
enum AccountSessionRefreshError: Error { case expired, unavailable, cancelled }
enum AppConfiguration { static var requestRevision = 1 }
enum L10n { static func text(_ key: String, _ args: CVarArg...) -> String { key } }
enum ProfileLoadErrorPresentation { static func localizedMessage(for error: Error) -> String { "load-error" } }
enum APIProfileContentProvider { static func formattedCredits(_ value: Decimal) -> String { "\(value)" } }
protocol RemoteAuthenticating {
    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void)
    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void)
}
final class RemoteAuthService: RemoteAuthenticating {
    static let shared = RemoteAuthService()
    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) { completion(.success("token")) }
    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) { completion(.success("refreshed")) }
}
enum RemoteAPIError: Error {
    case server(Int, Int, String, String?)
    case transport
    var requiresProfileAuthentication: Bool { if case .server(_, 401, _, _) = self { return true }; return false }
}
final class RemoteAPIClient {
    static let shared = RemoteAPIClient()
    var callbacks: [(Result<Data, RemoteAPIError>) -> Void] = []
    var bodies: [Data] = []
    var queries: [[URLQueryItem]] = []
    func get<T: Decodable>(path: String, queryItems: [URLQueryItem], accessToken: String?, completion: @escaping (Result<T, RemoteAPIError>) -> Void) {
        queries.append(queryItems)
        callbacks.append { completion($0.map { try! JSONDecoder().decode(T.self, from: $0) }) }
    }
    func post<T: Decodable, B: Encodable>(path: String, body: B, accessToken: String?, completion: @escaping (Result<T, RemoteAPIError>) -> Void) {
        precondition(path.hasSuffix("/actions/check_in"))
        bodies.append(try! JSONEncoder().encode(body))
        callbacks.append { completion($0.map { try! JSONDecoder().decode(T.self, from: $0) }) }
    }
    func reply(_ json: String) { callbacks.removeFirst()(.success(Data(json.utf8))) }
    func fail(_ error: RemoteAPIError) { callbacks.removeFirst()(.failure(error)) }
}
@main struct Check {
    static func main() throws {
        let slot = #"{"slotState":"available","activity":{"activityCode":"daily-2026","configRevision":2,"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1"}}"#
        func context(claimed: Bool = false, completed: Bool = false) -> String {
            """
            {"activityCode":"daily-2026","configRevision":2,"lifecycleState":"active","serverTime":"2026-11-03T16:01:00Z","authenticated":true,"state":{"claimedToday":\(claimed),"completed":\(completed),"timezone":"Asia/Shanghai","rewardCredits":100},"actions":["check_in"]}
            """
        }
        func reward(start: String, end: String) throws -> DailyCheckInReward.Reward {
            let json = """
            {"creditsGranted":100,"claimedAt":"\(start)","expiresAt":"\(end)"}
            """
            return try JSONDecoder().decode(DailyCheckInReward.Reward.self, from: Data(json.utf8))
        }
        precondition(try! reward(start: "2026-11-01T00:00:00Z", end: "2026-12-01T00:00:00Z").validityDays == 30)
        precondition(try! reward(start: "2026-11-01T00:00:00Z", end: "2026-11-01T00:01:00Z").validityDays == 1)
        precondition(try! reward(start: "invalid", end: "2026-12-01T00:00:00Z").validityDays == nil)
        precondition(try! reward(start: "2026-11-01T00:00:00Z", end: "2026-11-01T00:00:00Z").validityDays == nil)
        let api = RemoteAPIClient()
        let store = DailyCheckInStore(user: LoginUser(), api: api)
        store.reload()
        precondition(store.loading && !store.showsHomeBanner)
        api.reply(slot)
        precondition(store.loading && !store.showsHomeBanner)
        api.reply(context(claimed: true))
        precondition(!store.loading && !store.showsHomeBanner)
        store.reload()
        precondition(!store.showsHomeBanner)
        api.fail(.transport)
        precondition(!store.showsHomeBanner)
        store.invalidate()
        func load() {
            store.reload()
            precondition(store.showsLoadingIndicator)
            api.reply(slot); api.reply(context())
            precondition(store.showsHomeBanner && !store.showsLoadingIndicator)
        }
        load()
        precondition(api.queries[0].contains(URLQueryItem(name: "platform", value: "darwin")))
        precondition(api.queries[0].contains(URLQueryItem(name: "clientVersion", value: "2026.10.23")))
        precondition(store.context?.claimable == true && store.context?.serverDay == "2026-11-04")
        store.reload()
        precondition(store.loading && store.showsHomeBanner && !store.showsLoadingIndicator)
        api.reply(slot); api.reply(context())
        precondition(!store.showsLoadingIndicator)
        var changed = 0
        store.claim { changed += 1 }
        store.claim { changed += 1 }
        precondition(api.bodies.count == 1 && store.claiming && store.showsLoadingIndicator)
        api.fail(.transport)
        api.reply(slot); api.reply(context())
        var delivered: DailyCheckInFeedback?
        store.claim(onFeedback: { delivered = $0 }) { changed += 1 }
        let first = try JSONSerialization.jsonObject(with: api.bodies[0]) as! [String: Any]
        let second = try JSONSerialization.jsonObject(with: api.bodies[1]) as! [String: Any]
        precondition(first["idempotencyKey"] as! String == second["idempotencyKey"] as! String)
        api.reply("""
        {"context":\(context(claimed: true)),"result":{"creditsGranted":12.5,"claimedAt":"2026-11-01T00:00:00Z","expiresAt":"2026-12-01T00:00:00Z"}}
        """)
        precondition(delivered?.credits != nil && delivered == store.feedback)
        precondition(changed == 1 && store.context?.claimable == false && !store.claiming)
        precondition(!store.showsHomeBanner)
        store.claim { changed += 1 }; precondition(api.callbacks.isEmpty)
        print("PASS: desktop campaign compatibility, duplicate tap guard, idempotent retry, success and balance refresh")
        store.reload(); let stale = api.callbacks.removeFirst()
        store.invalidate(); stale(.success(Data(slot.utf8)))
        precondition(store.context == nil && api.callbacks.isEmpty)
        store.reload(); AppConfiguration.requestRevision += 1
        api.reply(slot); precondition(store.context == nil && api.callbacks.isEmpty)
        store.invalidate(); load()
        store.claim { changed += 1 }; api.fail(.server(409, 51104, "claimed", nil))
        api.reply(slot); api.reply(context(claimed: true))
        precondition(store.context?.claimable == false && changed == 2)
        let completed = try JSONDecoder().decode(DailyCheckInContext.self, from: Data(context(claimed: true, completed: true).utf8))
        precondition(!completed.visible && !completed.claimable)
        store.invalidate(); store.reload(); api.fail(.transport)
        precondition(store.loadError == "load-error" && !store.loading)
        precondition(store.showsHomeBanner)
        store.reload()
        precondition(store.showsHomeBanner)
        api.reply(#"{"slotState":"empty"}"#)
        precondition(!store.showsHomeBanner)
        precondition(store.context == nil && store.loadError == nil && !store.loading)
        print("PASS: stale account/environment callbacks, already claimed across devices, completed activity hidden, empty slot distinguished from request failure")
        load()
        store.claim { changed += 1 }; api.fail(.server(401, 51102, "login", nil))
        precondition(store.needsLogin && store.loginRequest == 1 && !store.claiming && api.callbacks.isEmpty)
        store.invalidate(); load()
        store.claim { changed += 1 }
        api.fail(.server(401, 401, "expired", nil))
        let retryBodies = api.bodies.suffix(2).map { try! JSONSerialization.jsonObject(with: $0) as! [String: Any] }
        precondition(retryBodies[0]["idempotencyKey"] as! String == retryBodies[1]["idempotencyKey"] as! String)
        api.fail(.server(401, 401, "expired", nil))
        precondition(store.needsLogin && store.loginRequest == 2 && !store.claiming)
        store.invalidate(); load()
        store.claim { changed += 1 }; api.fail(.transport); api.fail(.transport)
        precondition(store.loadError != nil)
        load(); store.claim { changed += 1 }
        let retryAfterReadFailure = api.bodies.suffix(2).map { try! JSONSerialization.jsonObject(with: $0) as! [String: Any] }
        precondition(retryAfterReadFailure[0]["idempotencyKey"] as! String == retryAfterReadFailure[1]["idempotencyKey"] as! String)
        api.fail(.server(409, 51106, "changed", nil))
        precondition(store.feedback?.title == "checkin.failed" && store.context == nil)
        api.reply(#"{"slotState":"empty"}"#)
        precondition(store.feedback?.title == "checkin.failed")
        print("PASS: login-required handling, expired-token retry with same key, failed reconciliation retry, revision mismatch feedback")
        store.invalidate(); load()
        delivered = nil
        store.claim(onFeedback: { delivered = $0 }) { changed += 1 }
        let beforeSwitch = changed
        store.invalidate(); AppConfiguration.requestRevision += 1
        api.reply("""
        {"context":\(context(claimed: true)),"result":{"creditsGranted":100,"claimedAt":"2026-11-01T00:00:00Z","expiresAt":"2026-12-01T00:00:00Z"}}
        """)
        precondition(changed == beforeSwitch && store.context == nil && store.feedback == nil && delivered == nil)
        load(); store.claim { changed += 1 }; api.fail(.transport)
        api.reply(slot)
        api.reply(context().replacingOccurrences(of: "2026-11-03T16:01:00Z", with: "2026-11-04T16:01:00Z"))
        store.claim { changed += 1 }
        let days = api.bodies.suffix(2).map { try! JSONSerialization.jsonObject(with: $0) as! [String: Any] }
        precondition(days[0]["idempotencyKey"] as! String != days[1]["idempotencyKey"] as! String)
        print("PASS: old claim response cannot update another account/environment; next server day uses a new idempotency key")
    }
}
''')
subprocess.run(['swiftc', '-module-cache-path', str(root/'cache'), str(root/'Store.swift'), str(root/'Harness.swift'), str(root/'RLogEvent.swift'), str(root/'RLogReporter.swift'), str(root/'AnalyticsOperations.swift'), str(root/'AnalyticsBridge.swift'), '-o', str(root/'check')], check=True)
for mode in ['off', 'on', 'failure', 'storage-failure']:
    print('Analytics mode:', mode, flush=True)
    subprocess.run([str(root/'check'), mode], check=True)
