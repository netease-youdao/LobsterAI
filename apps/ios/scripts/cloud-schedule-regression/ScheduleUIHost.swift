import SwiftUI
import UIKit

// This host only belongs to the disposable simulator workspace.
struct ScheduleUIHost: View {
    @StateObject private var cloud: CloudWorkspace
    @StateObject private var store = CloudScheduleStore()
    @State private var obscured = false
    @State private var active = true
    @State private var showingComposer = false
    @State private var scheduleAgent: ScheduleAgentDraft?
    @State private var navigation = AppNavigationState()
    @State private var disconnected = ProcessInfo.processInfo.environment["CASE"] == "retry"
    @State private var canPublish = ProcessInfo.processInfo.environment["CASE"] == "reading"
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
            if !navigation.showsSchedules && (showingComposer ? cloud.showsTaskDetail : fixture.isConversation) {
                CloudTaskDetailView(cloud: cloud, isActive: active, usesDrawer: false, leadingAction: {},
                                    showSchedule: { navigation.showScheduleDetail($0, identity: cloud.identityGeneration) })
            } else if showingComposer && !navigation.showsSchedules {
                ScheduleComposerHost(scheduleAgent: $scheduleAgent)
                    .environmentObject(cloud)
            } else if cloud.capabilities?.features.scheduledTasks == true && !(fixture.checksCache && obscured) {
                // The cache cases remove the page entirely while keeping the same workspace and store.
                CloudScheduleView(store: store, cloud: cloud, active: active && !obscured, seed: seed,
                                  autoSubmit: ProcessInfo.processInfo.environment["CASE"] == "auto",
                                  drawer: { obscured = true }, home: {}, open: { _ in },
                                  composeSchedule: { text in
                                      cloud.selectCloud(true)
                                      cloud.selectCreationMode("standard")
                                      cloud.showsTaskDetail = false
                                      cloud.openedTask = nil
                                      navigation.select(.home)
                                      scheduleAgent = ScheduleAgentDraft(identity: cloud.identityGeneration, text: text)
                                      showingComposer = true
                                  }, requestedDetail: $navigation.pendingScheduleDetail)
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
            CloudSharingPresenter(cloud: cloud, entryVisible: false)
        }
        .overlay(alignment: .topTrailing) {
            if canPublish && store.results && store.feed.loaded {
                Button("Publish fixture") {
                    fixture.publish()
                    canPublish = false
                    store.loadPage(history: false)
                }.padding().background(.regularMaterial)
            }
        }
        .overlay(alignment: .bottom) {
            if fixture.checksCache && !obscured && store.loaded && store.feed.loaded {
                HStack {
                    if store.loading { Text("Refreshing test tasks") }
                    if store.feed.loading { Text("Refreshing test results") }
                    if !store.loading && !store.feed.loading {
                        Button("Refresh test pages") {
                            store.loadPage(history: false)
                            store.refresh(force: true)
                        }
                    }
                }.padding().background(.regularMaterial)
            }
        }
        .preferredColorScheme(ProcessInfo.processInfo.environment["SCHEDULE_TEST_DARK"] == "1" ? .dark : .light)
        .onAppear {
            cloud.configure(LoginUser(userID: "fixture", ydUserID: "account", phone: nil, nickname: nil, avatarURL: nil))
        }
        .onChange(of: cloud.discovery == .ready) { ready in
            guard ready, fixture.isConversation, cloud.openedTask == nil else { return }
            cloud.showsTaskDetail = true
            cloud.open(fixture.conversationTask)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in active = true }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in active = false }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in store.suspend(privacy: true) }
    }
}

private struct ScheduleComposerHost: View {
    @StateObject private var home = HomeViewModel(provider: MockHomeContentProvider())
    @StateObject private var sessions = RemoteSessionsViewModel()
    @Binding var scheduleAgent: ScheduleAgentDraft?

    var body: some View {
        HomeView(viewModel: home, remoteSessionsViewModel: sessions, newTaskGeneration: 0,
                 openDrawer: {}, openDevices: {}, isMascotActive: false, isLoggedIn: true,
                 scheduleAgent: $scheduleAgent)
    }
}

private final class ScheduleServer {
    typealias Object = [String: Any]
    private let lock = NSLock()
    private let scenario = ProcessInfo.processInfo.environment["CASE"] ?? "empty"
    var checksCache: Bool { scenario == "cached" || scenario == "cached-empty" }
    var isConversation: Bool { scenario == "conversation" }
    private var agentEnabled: Bool { isConversation || scenario == "agent-tag" }
    private var sentText: String?
    private var schedule: Object?
    let conversationTask = CloudTaskSummary(id: "thread", title: "Research notes", version: "1", canContinue: true)
    private var initialReads = Set<String>()
    private let model: Object = ["modelRef": "quick", "version": "1", "displayName": "Quick"]
    private var currentModel: Object {
        guard scenario == "paused" else { return model }
        return ["modelRef": "quick", "version": "2", "displayName": "Quick", "presetId": "balanced", "costMultiplier": 0.1]
    }
    private let now = "2030-01-01T00:01:00.000Z"
    private var next = "2030-01-04T09:00:00.000Z"
    private var plan: Object?
    private var version = 1
    private var reconnected = false
    private var rejectedPreview = false
    private var published = false

    func publish() {
        lock.lock()
        defer { lock.unlock() }
        published = true
    }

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
        } else if checksCache || ["existing", "paused", "run-failure", "resume-failure", "switches",
                   "limit", "readonly", "results", "answer", "reading", "completed"].contains(scenario) {
            plan = ["id": "sch", "status": "active", "title": "Weekly report", "version": "1",
                    "model": model, "prompt": "Collect fixture data", "nextFireAt": next, "serverNow": now,
                    "rule": ["frequency": "daily", "localTime": "17:00", "timeZone": "Asia/Shanghai"]]
            if scenario == "paused" || scenario == "resume-failure" {
                plan?["status"] = "paused"
                plan?["nextFireAt"] = nil
            }
            if scenario == "paused" {
                plan?["model"] = model.merging(["presetId": "balanced", "costMultiplier": 0.05]) { _, new in new }
            }
        }
    }

    private var currentTask: Object {
        ["id": "thread", "title": conversationTask.title, "version": sentText == nil ? "1" : "2", "canContinue": true]
    }

    private var currentRun: Object {
        ["id": sentText == nil ? "run" : "turn", "taskId": "thread", "version": "1", "status": "succeeded",
         "selection": ["model": model]]
    }

    private func applySchedule() {
        schedule?["action"] = "created"
        schedule?["scheduleId"] = "sch"
        schedule?["status"] = "active"
        schedule?["version"] = "1"
        plan = schedule
        plan?["id"] = "sch"
        plan?["serverNow"] = now
    }

    private func snapshot() -> Object {
        let seq = sentText == nil ? "2" : "5"
        func page(_ items: [Object]) -> Object {
            ["snapshotId": "fixture-" + seq, "snapshotSeq": seq, "items": items]
        }
        var messages: [Object] = []
        var tools: [Object] = []
        if isConversation {
            messages.append(["runId": "run", "messageId": "q", "firstSeq": "1", "role": "user", "text": "Draft a report"])
            messages.append(["runId": "run", "messageId": "a", "firstSeq": "2", "role": "assistant", "text": "Summary and sources"])
        }
        if let sentText, let schedule {
            messages.append(["runId": "turn", "messageId": "q2", "firstSeq": "3", "role": "user", "text": sentText])
            tools.append(["runId": "turn", "toolCallId": "call", "stepId": "step", "firstSeq": "4", "revision": "2",
                          "name": "schedule_create", "status": "succeeded", "schedule": schedule])
            messages.append(["runId": "turn", "messageId": "a2", "firstSeq": "5", "role": "assistant", "text": isConversation ? "Morning report" : "已为你安排好每日 AI 新闻早报。"])
        }
        return ["snapshotId": "fixture-" + seq, "snapshotSeq": seq, "task": currentTask, "run": currentRun,
                "messages": page(messages), "tools": page(tools), "questions": page([]), "artifacts": page([])]
    }

    func reply(_ request: URLRequest) throws -> RemoteURLProtocolStub.Stub {
        lock.lock()
        defer { lock.unlock() }
        guard let url = request.url, url.host == "schedule.invalid", url.path.hasPrefix("/api/cloud/v1/") else {
            throw URLError(.unsupportedURL)
        }
        let path = String(url.path.dropFirst("/api/cloud/v1/".count))
        func ok(_ data: Object, status: Int = 200) throws -> RemoteURLProtocolStub.Stub {
            var response = RemoteURLProtocolStub.Stub(statusCode: status, data: try JSONSerialization.data(withJSONObject: ["code": 0, "data": data]))
            // Only the initial list and prefetch can satisfy a content assertion during the test.
            if checksCache && request.httpMethod == "GET" && ["schedules", "schedule-occurrences"].contains(path)
                && !initialReads.insert(path).inserted { response.delay = 45 }
            if scenario == "slow-first" && path == "schedules" { response.delay = 6 }
            return response
        }
        switch (request.httpMethod, path) {
        case ("GET", "capabilities"):
            let policy: Object = ["version": 1, "serverNow": now, "canActivate": scenario != "readonly",
                                  "supportsAgentTools": agentEnabled,
                                  "supportsResultFeed": true, "supportsDateRange": true,
                                  "maxSchedules": ["limit", "finished-limit"].contains(scenario) ? 1 : 20,
                                  "frequencies": ["daily", "weekly", "monthly", "once"]]
            return try ok(["protocolVersions": [1], "environmentId": "test", "admission": ["available": true],
                           "features": ["mainAgent": true, "scheduledTasks": true], "schedulePolicy": policy])
        case ("GET", "main-agent"):
            let mode: Object = ["executionMode": "standard", "defaultModelRef": "quick", "models": [currentModel]]
            return try ok(["catalogVersion": "v2", "executionModes": [mode]])
        case ("GET", "tasks") where agentEnabled:
            return try ok(["items": []])
        case ("GET", "tasks/thread/snapshot") where agentEnabled:
            return try ok(snapshot())
        case ("GET", "tasks/thread/events") where agentEnabled:
            return try ok(["latestSeq": sentText == nil ? "2" : "5", "items": []])
        case ("POST", "tasks/thread/runs") where isConversation, ("POST", "tasks") where scenario == "agent-tag":
            let body = try JSONDecoder().decode(CloudTurnRequest.self, from: RemoteURLProtocolStub.bodyData(for: request))
            guard sentText == nil, let zone = body.input.scheduleTimeZone, TimeZone(identifier: zone) != nil,
                  body.input.assets.isEmpty else { throw URLError(.badURL) }
            let text = body.input.text
            let review = text == "Every day at 09:00 use this format"
            if isConversation {
                guard body.expectedVersion == "1", review || text == "Every day at 08:00 summarize AI news"
                    else { throw URLError(.badURL) }
            } else {
                guard body.expectedVersion == nil, body.model?.modelRef == "quick",
                      text == "请创建云端定时任务：\n每天 08:30，整理三条 AI 新闻" else { throw URLError(.badURL) }
            }
            sentText = text
            let rule: Object = ["frequency": "daily", "localTime": review ? "09:00" : (isConversation ? "08:00" : "08:30"),
                                "timeZone": zone]
            schedule = ["action": review ? "review" : "created", "operation": "create",
                        "title": isConversation ? "Morning report" : "AI 新闻早报",
                        "prompt": isConversation ? "Summarize news with sources" : "整理三条 AI 新闻",
                        "rule": rule, "nextFireAt": review ? "2030-01-04T01:00:00Z" :
                            (isConversation ? "2030-01-04T00:00:00Z" : "2030-01-04T00:30:00Z"), "model": model]
            if review {
                schedule?["expiresAt"] = "2099-01-01T00:00:00Z"
                if let prompt = ProcessInfo.processInfo.environment["SCHEDULE_TEST_REVIEW_PROMPT"] {
                    schedule?["prompt"] = prompt
                }
            } else { applySchedule() }
            return try ok(["requestId": body.requestId, "inputMessageId": "q2", "task": currentTask, "run": currentRun],
                          status: 201)
        case ("POST", "tasks/thread/runs/turn/tools/call/schedule-confirm") where isConversation:
            let data = try RemoteURLProtocolStub.bodyData(for: request)
            guard let body = try JSONSerialization.jsonObject(with: data) as? Object,
                  let approve = body["approve"] as? Bool, body["revision"] as? String == "2",
                  schedule?["action"] as? String == "review" else { throw URLError(.badURL) }
            if approve { applySchedule() }
            else { schedule?["action"] = "cancelled" }
            guard let schedule else { throw URLError(.badServerResponse) }
            return try ok(schedule)
        case ("GET", "schedules"):
            if scenario == "retry", !reconnected {
                throw URLError(.notConnectedToInternet)
            }
            var rows = plan.map { [$0] } ?? []
            if scenario == "completed" {
                let running = initialReads.insert(path).inserted
                let run: Object = ["id": "occ", "scheduleId": "sch", "kind": "scheduled", "createdAt": now,
                                   "timeZone": "UTC", "outcome": "accepted", "taskId": "task", "runId": "run",
                                   "runStatus": running ? "running" : "succeeded"]
                rows[0][running ? "inFlight" : "lastOccurrence"] = run
            }
            if scenario == "switches", var other = plan {
                other["id"] = "other"
                other["title"] = "Other report"
                other["status"] = "active"
                other["nextFireAt"] = "2030-01-05T09:00:00.000Z"
                rows.append(other)
            }
            return try ok(["serverNow": now, "items": rows])
        case ("GET", "schedules/sch"):
            guard var plan else { throw URLError(.resourceUnavailable) }
            // The final run was marked for review after the list response.
            if scenario == "finished-review" { plan["needsReview"] = true }
            var response = try ok(plan)
            if scenario == "switches" { response.delay = 3 }
            return response
        case ("GET", "schedules/sch/occurrences"), ("GET", "schedule-occurrences"):
            var item: Object = ["id": "occ", "scheduleId": "sch", "kind": "scheduled",
                                "createdAt": now, "timeZone": "UTC", "scheduleTitle": "Weekly report"]
            switch scenario {
            case "reading":
                let rows = ((published ? 0 : 1)...18).map { index -> Object in
                    var row = item
                    row["id"] = "occ-\(index)"
                    row["outcome"] = "accepted"
                    row["taskId"] = "task-\(index)"
                    row["runId"] = "run-\(index)"
                    row["runStatus"] = "succeeded"
                    row["resultPreview"] = index == 0 ? "Newest result" : "Earlier result \(index)"
                    return row
                }
                return try ok(["items": rows])
            case "results":
                item["outcome"] = "rejected"
                item["reason"] = "MODEL_UNAVAILABLE"
            case "answer", "cached", "completed":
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
            let body = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
            if scenario == "past-once", body.rule?.frequency == .once {
                return .init(statusCode: 422, data: Data(#"{"code":48013,"message":"Invalid date","data":{"field":"rule.date"}}"#.utf8))
            }
            if scenario == "auto", let rule = body.rule, rule.frequency == .daily,
               let zone = TimeZone(identifier: rule.timeZone), let start = ScheduleClock.parse(now) {
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = zone
                let parts = rule.localTime.split(separator: ":").compactMap { Int($0) }
                guard parts.count == 2, let date = calendar.nextDate(after: start,
                    matching: DateComponents(hour: parts[0], minute: parts[1]), matchingPolicy: .strict) else {
                    throw URLError(.badURL)
                }
                next = ScheduleClock.utc(date)
                return try ok(["serverNow": now, "fireTimes": [next], "warnings": []])
            }
            // Jan 1, 2030 is Tuesday. Return distinct previews for the three week selections
            // so a stale weekday preview can't pass as a weekend after a quick change.
            if scenario == "weekly-preview", let rule = body.rule, let zone = TimeZone(identifier: rule.timeZone) {
                let dates: [String]
                switch rule.weekdays {
                case [6, 7]: dates = ["2030-01-05", "2030-01-06"]
                case [5, 6, 7]: dates = ["2030-01-04", "2030-01-05"]
                default: dates = ["2030-01-02", "2030-01-03"]
                }
                let local = ScheduleDraft.format("yyyy-MM-dd HH:mm", zone: zone)
                let times = dates.compactMap { local.date(from: $0 + " " + rule.localTime) }.map(ScheduleClock.utc)
                return try ok(["serverNow": now, "fireTimes": times, "warnings": []])
            }
            let times = body.rule?.frequency == .once ? [next] : [next, "2030-01-11T09:00:00.000Z"]
            return try ok(["serverNow": now, "fireTimes": times, "warnings": []])
        case ("POST", "schedules/sch/run-now") where scenario == "run-failure":
            return .init(statusCode: 409, data: Data(#"{"code":48021,"message":"Rejected","data":{"reason":"MODEL_UNAVAILABLE"}}"#.utf8))
        case ("POST", "schedules/sch/resume") where scenario == "resume-failure" && version == 1:
            return .init(statusCode: 409, data: Data(#"{"code":48021,"message":"Rejected","data":{"reason":"CATALOG_CHANGED"}}"#.utf8))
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
                          body.model?.modelRef == "quick", body.model?.version == (currentModel["version"] as? String),
                          body.confirmedNextFireAt == next else { throw URLError(.badURL) }
                    row["model"] = currentModel
                    row["rule"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(rule))
                    row["title"] = body.title
                    row["prompt"] = body.prompt
                }
                if path.hasSuffix("/pause") { row["status"] = "paused" }
                if path.hasSuffix("/resume") { row["status"] = "active" }
                row["nextFireAt"] = row["status"] as? String == "active" ? next : nil
                row["version"] = String(version)
                receipt["status"] = row["status"]
                receipt["nextFireAt"] = row["nextFireAt"]
                plan = row
            }
            var response = try ok(receipt, status: creating ? 201 : 200)
            if scenario == "switches" { response.delay = 3 }
            return response
        default:
            throw URLError(.unsupportedURL)
        }
    }
}
