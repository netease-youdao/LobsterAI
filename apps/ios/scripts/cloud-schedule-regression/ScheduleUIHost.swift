import SwiftUI
import UIKit

// This host only belongs to the disposable simulator workspace.
struct ScheduleUIHost: View {
    @StateObject private var cloud: CloudWorkspace
    @StateObject private var store = CloudScheduleStore()
    @State private var obscured = false
    @State private var active = true
    @State private var disconnected = ProcessInfo.processInfo.environment["CASE"] == "retry"
    private let fixture: ScheduleServer
    private let seed = ProcessInfo.processInfo.environment["SCHEDULE_TEST_SEED"]

    init() {
        let fixture = ScheduleServer()
        self.fixture = fixture
        RemoteURLProtocolStub.install { try fixture.reply($0) }
        let auth = RemoteAuthStub()
        let claims = try! JSONEncoder().encode(["sub": UUID().uuidString, "accountMode": "personal"])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let api = RemoteAPIClient(baseURL: URL(string: "https://schedule.invalid")!, session: RemoteURLProtocolStub.session())
        _cloud = StateObject(wrappedValue: CloudWorkspace(auth: auth, client: api))
    }

    var body: some View {
        ZStack {
            if cloud.capabilities?.features.scheduledTasks == true {
                CloudScheduleView(store: store, cloud: cloud, active: active && !obscured, seed: seed,
                                  drawer: { obscured = true }, home: {}, open: { _ in })
                    .accessibilityHidden(obscured)
            }
            if obscured {
                Button("Close test sidebar") { obscured = false }.padding().background(.regularMaterial)
            }
            if disconnected {
                Button("Reconnect test service") {
                    fixture.reconnect()
                    disconnected = false
                }.padding().background(.regularMaterial)
            }
        }
        .onAppear {
            cloud.configure(LoginUser(userID: "fixture", ydUserID: "account", phone: nil, nickname: nil, avatarURL: nil))
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in active = true }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in active = false }
    }
}

private final class ScheduleServer {
    typealias Object = [String: Any]
    private let lock = NSLock()
    private let scenario = ProcessInfo.processInfo.environment["CASE"] ?? "empty"
    private let model: Object = ["modelRef": "quick", "version": "1", "displayName": "Quick"]
    private let now = "2030-01-01T00:01:00.000Z"
    private let next = "2030-01-04T09:00:00.000Z"
    private var plan: Object?
    private var version = 1
    private var reconnected = false
    private var rejectedPreview = false

    func reconnect() {
        lock.lock()
        defer { lock.unlock() }
        reconnected = true
    }

    init() {
        if ["finished", "finished-limit", "finished-review"].contains(scenario) {
            plan = ["id": "sch", "status": "finished", "title": "One-time report", "version": "1",
                    "model": model, "promptPreview": "Collect…", "prompt": "Collect fixture data", "serverNow": now,
                    "rule": ["frequency": "once", "date": "2029-12-30", "localTime": "17:00", "timeZone": "Asia/Shanghai"]]
        } else if ["existing", "paused", "run-failure", "limit", "readonly", "results", "answer"].contains(scenario) {
            plan = ["id": "sch", "status": "active", "title": "Weekly report", "version": "1",
                    "model": model, "prompt": "Collect fixture data", "nextFireAt": next, "serverNow": now,
                    "rule": ["frequency": "daily", "localTime": "17:00", "timeZone": "Asia/Shanghai"]]
            if scenario == "paused" {
                plan?["status"] = "paused"
                plan?["nextFireAt"] = nil
            }
        }
    }

    func reply(_ request: URLRequest) throws -> RemoteURLProtocolStub.Stub {
        lock.lock()
        defer { lock.unlock() }
        func ok(_ data: Object, status: Int = 200) throws -> RemoteURLProtocolStub.Stub {
            .init(statusCode: status, data: try JSONSerialization.data(withJSONObject: ["code": 0, "data": data]))
        }
        guard let url = request.url, url.host == "schedule.invalid", url.path.hasPrefix("/api/cloud/v1/") else {
            throw URLError(.unsupportedURL)
        }
        let path = String(url.path.dropFirst("/api/cloud/v1/".count))
        switch (request.httpMethod, path) {
        case ("GET", "capabilities"):
            let policy: Object = ["version": 1, "serverNow": now, "canActivate": scenario != "readonly",
                                  "supportsResultFeed": true, "supportsDateRange": true,
                                  "maxSchedules": ["limit", "finished-limit"].contains(scenario) ? 1 : 20,
                                  "frequencies": ["daily", "weekly", "monthly", "once"]]
            return try ok(["protocolVersions": [1], "environmentId": "test", "admission": ["available": true],
                           "features": ["mainAgent": true, "scheduledTasks": true], "schedulePolicy": policy])
        case ("GET", "main-agent"):
            let mode: Object = ["executionMode": "standard", "defaultModelRef": "quick", "models": [model]]
            return try ok(["catalogVersion": "v2", "executionModes": [mode]])
        case ("GET", "schedules"):
            if scenario == "retry", !reconnected {
                throw URLError(.notConnectedToInternet)
            }
            return try ok(["serverNow": now, "items": plan.map { [$0] } ?? []])
        case ("GET", "schedules/sch"):
            guard var plan else { throw URLError(.resourceUnavailable) }
            // The final run was marked for review after the list response.
            if scenario == "finished-review" { plan["needsReview"] = true }
            return try ok(plan)
        case ("GET", "schedules/sch/occurrences"), ("GET", "schedule-occurrences"):
            var item: Object = ["id": "occ", "scheduleId": "sch", "kind": "scheduled",
                                "createdAt": now, "timeZone": "UTC", "scheduleTitle": "Weekly report"]
            switch scenario {
            case "results":
                item["outcome"] = "rejected"
                item["reason"] = "MODEL_UNAVAILABLE"
            case "answer":
                item["outcome"] = "accepted"
                item["taskId"] = "task"
                item["runId"] = "run"
                item["runStatus"] = "succeeded"
                item["resultPreview"] = "First lines"
                item["resultTruncated"] = true
            default:
                return try ok(["items": []])
            }
            return try ok(["items": [item]])
        case ("GET", "schedule-occurrences/occ/result") where scenario == "answer":
            if let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "cursor" }) {
                guard cursor.value == "part2" else { throw URLError(.badURL) }
                return try ok(["text": " and page two."])
            }
            return try ok(["text": "Page one", "nextCursor": "part2"])
        case ("POST", "schedules/preview"):
            if scenario == "bad-preview", !rejectedPreview {
                rejectedPreview = true
                return try ok(["serverNow": now, "fireTimes": ["invalid"], "warnings": []])
            }
            return try ok(["serverNow": now, "fireTimes": [next, "2030-01-11T09:00:00.000Z"], "warnings": []])
        case ("POST", "schedules/sch/run-now") where scenario == "run-failure":
            return .init(statusCode: 409, data: Data(#"{"code":48021,"message":"Rejected","data":{"reason":"MODEL_UNAVAILABLE"}}"#.utf8))
        case ("POST", "schedules"), ("POST", "schedules/sch/pause"), ("POST", "schedules/sch/resume"),
             ("POST", "schedules/sch/delete"), ("POST", "schedules/sch/update"):
            let body = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
            let creating = path == "schedules"
            guard let id = creating ? body.requestId : body.commandId,
                  creating ? plan == nil : body.expectedVersion == String(version) else { throw URLError(.badURL) }
            version += 1
            var receipt: Object = [creating ? "requestId" : "commandId": id, "scheduleId": "sch", "version": String(version)]
            if path.hasSuffix("/delete") {
                plan = nil
                receipt["resourceState"] = "deleted"
            } else {
                var row = plan ?? ["id": "sch", "model": model, "status": "active", "serverNow": now]
                if creating || path.hasSuffix("/update") {
                    guard let rule = body.rule, TimeZone(identifier: rule.timeZone) != nil,
                          body.model?.modelRef == "quick", body.confirmedNextFireAt == next else { throw URLError(.badURL) }
                    row["rule"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(rule))
                    row["title"] = body.title
                    row["prompt"] = body.prompt
                }
                if path.hasSuffix("/pause") { row["status"] = "paused" }
                if path.hasSuffix("/resume") { row["status"] = "active" }
                row["nextFireAt"] = row["status"] as? String == "active" ? next : nil
                row["version"] = String(version)
                receipt["status"] = row["status"]
                plan = row
            }
            return try ok(receipt, status: creating ? 201 : 200)
        default:
            throw URLError(.unsupportedURL)
        }
    }
}
