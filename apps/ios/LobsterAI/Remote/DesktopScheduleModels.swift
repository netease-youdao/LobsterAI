import Foundation
import CryptoKit

enum DesktopScheduleWire {
    static let capability = "desktop_schedules_v1"
    static let header = "X-Remote-Desktop-Schedules"
    static let change = Notification.Name("desktop-schedule.changed")
}

struct DesktopScheduleAccess: Decodable {
    struct Binding: Decodable, Equatable {
        let bindingId, bindingVersion, accountEpoch, mode: String

        var valid: Bool {
            UUID(uuidString: bindingId) != nil && UInt64(bindingVersion) != nil && UInt64(accountEpoch) != nil &&
                (mode == "view" || mode == "manage")
        }
    }

    let supported, online: Bool
    let timeZone, reason: String?
    let serverTime: String
    let binding: Binding?
    let actions: [String]

    func allows(_ operation: DesktopScheduleAction) -> Bool {
        supported && online && binding?.valid == true && actions.contains(operation.rawValue) &&
            (!operation.requiresManagement || binding?.mode == "manage")
    }
}

enum DesktopScheduleAction: String, Codable {
    case list, get, runs, preview, create, update, setEnabled, runNow, stopRun, delete
    var writes: Bool { ![.list, .get, .runs, .preview].contains(self) }
    var requiresManagement: Bool { self == .preview || writes }
}

enum DesktopScheduleFilter: String, CaseIterable {
    case all, enabled, paused, ended
    var title: String {
        switch self {
        case .all: return L10n.text("cloud.schedule.all")
        case .enabled: return L10n.text("cloud.schedule.active")
        case .paused: return L10n.text("cloud.schedule.paused")
        case .ended: return L10n.text("cloud.schedule.finished")
        }
    }
}

struct DesktopScheduleRule: Codable, Equatable {
    let kind: String
    var expr, tz, at: String?
    var everyMs, anchorMs: Int64?

    var summary: String {
        switch kind {
        case "at":
            guard let at else { break }
            return L10n.text("cloud.schedule.once") + " · " + ScheduleClock.display(at, zone: tz ?? TimeZone.current.identifier)
        case "every":
            guard let everyMs else { break }
            return L10n.text("desktop.schedule.every", Int(everyMs / 60_000))
        case "cron":
            if let expr { return DesktopScheduleTiming.describe(expr) }
        default: break
        }
        return L10n.text("desktop.schedule.readOnly")
    }

    func agrees(with rule: Self) -> Bool {
        if kind == "at", rule.kind == kind, let instant = ScheduleClock.parse(at) {
            return instant == ScheduleClock.parse(rule.at) && rule.expr == nil && rule.everyMs == nil && rule.anchorMs == nil
        }
        return self == rule
    }
}

struct DesktopScheduleModel: Codable, Equatable {
    let mode: String
    var modelRef, expectedVersion: String?
    static let inherit = Self(mode: "inherit")
}

struct DesktopScheduleAgent: Codable, Equatable {
    let agentId, version, defaultWorkspaceId: String
}

struct DesktopPlan: Decodable, Identifiable {
    let scheduleId, name: String
    let enabled: Bool
    let scheduleState: String
    let schedule: DesktopScheduleRule?
    let timeZone, agentLabel, modelLabel: String?
    let revision, activityRevision: String
    let nextRunAt, lastRunAt, lastStatus, runningRunId: String?
    let lastDeliveryFailed: Bool?
    let allowedActions: [String]
    let readOnlyReason, message, workspaceLabel, deliveryKind: String?
    let agent: DesktopScheduleAgent?
    let model: DesktopScheduleModel?
    var id: String { scheduleId }
    var status: String { DesktopScheduleFilter(rawValue: scheduleState)?.title ?? L10n.text("cloud.schedule.unknown") }
    var zone: String { schedule?.tz ?? timeZone ?? TimeZone.current.identifier }

    func allows(_ action: DesktopScheduleAction, enabled target: Bool? = nil) -> Bool {
        guard UUID(uuidString: scheduleId) != nil, !revision.isEmpty else { return false }
        if action == .setEnabled {
            guard let target, target != enabled else { return false }
            return allowedActions.contains(target ? "resume" : "pause")
        }
        if [.delete, .update, .runNow].contains(action), runningRunId != nil { return false }
        if action == .stopRun && runningRunId == nil { return false }
        return allowedActions.contains(action.rawValue)
    }
}

struct DesktopSchedulePage<Row: Decodable>: Decodable {
    let items: [Row]
    let nextCursor: String?
    let observedAt: String?
}

struct DesktopScheduleRun: Identifiable, Decodable {
    struct Reference: Decodable { let id, sourceId, revision: String }
    let runId, status, startedAt: String
    let finishedAt, deliveryStatus, errorReason: String?
    let durationMs: Int?
    let historyRef: Reference?
    var id: String { runId }

    static func title(_ value: String) -> String {
        if value == "running" { return L10n.text("cloud.schedule.running") }
        return DesktopHistoryPage.Item.Status(rawValue: value)?.title ?? L10n.text("cloud.schedule.unknown")
    }
}

// Mutations and preview.intent encode the same fields. Never send display labels,
// local paths, the current model on unrelated edits, or preset activation values.
struct DesktopScheduleIntent: Encodable, Equatable {
    struct Changes: Encodable, Equatable {
        var name, message: String?
        var enabled: Bool?
        var schedule: DesktopScheduleRule?
        var agent: DesktopScheduleAgent?
        var model: DesktopScheduleModel?
    }
    let type: DesktopScheduleAction
    var scheduleId, expectedRevision, expectedActivityRevision, expectedRunId: String?
    var enabled, confirmDelete: Bool?
    var value, patch: Changes?

    init(create: Changes) {
        type = .create
        value = create
    }

    init(_ action: DesktopScheduleAction, plan: DesktopPlan, patch: Changes? = nil) {
        type = action
        scheduleId = plan.id
        expectedRevision = plan.revision
        switch action {
        case .update: self.patch = patch
        case .setEnabled: enabled = !plan.enabled
        case .runNow: expectedActivityRevision = plan.activityRevision
        case .delete: expectedActivityRevision = plan.activityRevision; confirmDelete = true
        case .stopRun: expectedRunId = plan.runningRunId
        default: break
        }
    }

    var requiresPreview: Bool { [.create, .update, .runNow].contains(type) || enabled == true }
}

struct DesktopSchedulePreview: Decodable {
    let previewId, validUntil, timeZone: String
    let enabled: Bool
    let schedule: DesktopScheduleRule
    let nextRunTimes: [String]
    let agentLabel, modelLabel, workspaceLabel: String?

    func valid(for intent: DesktopScheduleIntent, now: Date) -> Bool {
        guard UUID(uuidString: previewId) != nil, let until = ScheduleClock.parse(validUntil), until > now,
              TimeZone(identifier: timeZone) != nil, nextRunTimes.count <= 3 else { return false }
        if let desired = intent.value?.enabled ?? intent.enabled, desired != enabled { return false }
        if let requested = intent.value?.schedule ?? intent.patch?.schedule, !requested.agrees(with: schedule) { return false }
        if intent.type == .runNow { return true }
        guard !nextRunTimes.isEmpty else { return false }
        if schedule.kind == "at" {
            guard nextRunTimes.count == 1, ScheduleClock.parse(schedule.at) == ScheduleClock.parse(nextRunTimes.first) else { return false }
        }
        var previous = now
        for stamp in nextRunTimes {
            guard let date = ScheduleClock.parse(stamp), date > previous else { return false }
            previous = date
        }
        return true
    }
}

struct DesktopScheduleRequest: Encodable {
    let operationId: String
    let type: DesktopScheduleAction
    let issuedAt, expiresAt: String
    let binding: DesktopScheduleAccess.Binding
    let scheduleId, cursor, previewId: String?
    let filter: DesktopScheduleFilter?
    let intent: DesktopScheduleIntent?

    init(_ action: DesktopScheduleAction, binding: DesktopScheduleAccess.Binding, now: Date, scheduleId: String? = nil,
         cursor: String? = nil, filter: DesktopScheduleFilter? = nil, intent: DesktopScheduleIntent? = nil,
         previewId: String? = nil) {
        operationId = UUID().uuidString.lowercased()
        type = action
        self.binding = binding
        issuedAt = ScheduleClock.utc(now)
        expiresAt = ScheduleClock.utc(now.addingTimeInterval(action.writes ? 60 : 30))
        self.scheduleId = scheduleId
        self.cursor = cursor
        self.filter = filter
        self.intent = intent
        self.previewId = previewId
    }

    private enum Key: CodingKey {
        case schemaVersion, operationId, type, issuedAt, expiresAt, bindingId, bindingVersion, accountEpoch
        case scheduleId, cursor, stateFilter, intent, previewId
    }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: Key.self)
        try fields.encode(1, forKey: .schemaVersion)
        try fields.encode(operationId, forKey: .operationId)
        try fields.encode(binding.bindingId, forKey: .bindingId)
        try fields.encode(binding.bindingVersion, forKey: .bindingVersion)
        try fields.encode(binding.accountEpoch, forKey: .accountEpoch)
        try fields.encode(issuedAt, forKey: .issuedAt)
        try fields.encode(expiresAt, forKey: .expiresAt)
        if type.writes {
            guard let intent, intent.type == type, intent.requiresPreview == (previewId != nil) else {
                throw RemoteAPIError.requestEncoding
            }
            try fields.encodeIfPresent(previewId, forKey: .previewId)
            try intent.encode(to: encoder)
        } else {
            try fields.encode(type, forKey: .type)
            try fields.encodeIfPresent(scheduleId, forKey: .scheduleId)
            try fields.encodeIfPresent(cursor, forKey: .cursor)
            try fields.encodeIfPresent(filter?.rawValue, forKey: .stateFilter)
            try fields.encodeIfPresent(intent, forKey: .intent)
        }
    }
}

struct DesktopScheduleReceipt<Payload: Decodable>: Decodable {
    struct Failure: Decodable { let code: Int?; let reason: String? }
    let operationId, status, statusVersion: String
    let retryAfterMs: Int?
    let result: Payload?
    let error: Failure?

    func resultStatus(for action: DesktopScheduleAction) -> Bool {
        action.writes ? status == "applied" : status == "succeeded"
    }
}

struct DesktopScheduleApplied: Decodable {
    let scheduleId, runId: String?
}

struct DesktopScheduleHint: Equatable, Decodable {
    let deviceId: String
    let operationId: String?
}

// One pending mutation per phone/desktop binding. Store only the opaque receipt
// identifier and submission time. A missing response never replays execution.
struct DesktopScheduleJournal {
    struct Entry: Codable, Equatable {
        let operationId: String
        let type: DesktopScheduleAction
        let recordedAt: Date
    }
    let url: URL

    init(owner: RemoteOwnerScope, device: String, binding: DesktopScheduleAccess.Binding, root: URL? = nil) {
        let components = [AppConfiguration.apiBaseURL.absoluteString, owner.namespaceKey, device,
                          binding.bindingId, binding.bindingVersion, binding.accountEpoch]
        let bytes = Data(components.map { "\($0.utf8.count):\($0)" }.joined().utf8)
        let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let directory = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        url = directory.appendingPathComponent("DesktopScheduleReceipts").appendingPathComponent(hash)
    }

    func read() throws -> Entry? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try JSONDecoder().decode(Entry.self, from: Data(contentsOf: url))
    }

    func record(_ entry: Entry) throws {
        let dir = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try JSONEncoder().encode(entry).write(to: url, options: [.atomic, .completeFileProtection])
    }

    func clear(_ id: String) throws {
        guard try read()?.operationId == id else { return }
        try FileManager.default.removeItem(at: url)
    }
}

// Date pickers edit wall-clock components in GMT, so selecting a nonexistent
// local minute cannot silently move the intended execution to another hour.
struct DesktopScheduleTiming: Equatable {
    enum Kind: CaseIterable { case cron, every, at }
    enum Period: CaseIterable { case hourly, daily, weekly, monthly, custom }

    var kind = Kind.cron
    var period = Period.daily
    var zone: String
    var weekdays = Set(1...5)
    var day = 1
    var clock: Date
    var custom = "0 9 * * *"
    var interval = "60"
    var first, single: Date
    var later = false
    static let gmt = TimeZone(secondsFromGMT: 0)!

    init(now: Date, zone: String, rule: DesktopScheduleRule? = nil) {
        self.zone = rule?.tz ?? zone
        let timeZone = TimeZone(identifier: self.zone) ?? Self.gmt
        func wall(_ date: Date) -> Date {
            date.addingTimeInterval(TimeInterval(timeZone.secondsFromGMT(for: date)))
        }
        single = wall(now.addingTimeInterval(3600))
        first = single
        clock = Date(timeIntervalSince1970: 9 * 3600)
        guard let rule else { return }
        switch rule.kind {
        case "at":
            kind = .at
            if let instant = ScheduleClock.parse(rule.at) {
                single = wall(instant)
                later = Self.laterOccurrence(instant, wall: single, zone: timeZone)
            }
        case "every":
            kind = .every
            if let value = rule.everyMs { interval = String(value / 60_000) }
            if let anchor = rule.anchorMs {
                let instant = Date(timeIntervalSince1970: Double(anchor) / 1000)
                first = wall(instant)
                later = Self.laterOccurrence(instant, wall: first, zone: timeZone)
            }
        case "cron":
            let expression = rule.expr ?? ""
            period = .custom
            custom = expression
            let fields = expression.split(separator: " ").map(String.init)
            guard fields.count == 5, fields[3] == "*", let minute = Int(fields[0]), (0...59).contains(minute) else { return }
            if fields[1...] == ["*", "*", "*", "*"] {
                period = .hourly
                clock = Date(timeIntervalSince1970: Double(minute * 60))
                return
            }
            guard let hour = Int(fields[1]), (0...23).contains(hour) else { return }
            clock = Date(timeIntervalSince1970: Double((hour * 60 + minute) * 60))
            if fields[2] == "*" {
                if fields[4] == "*" { period = .daily }
                else if fields[4] == "1-5" { period = .weekly }
                else {
                    let days = fields[4].split(separator: ",")
                    let numbers = days.compactMap { Int($0) }
                    guard !days.isEmpty, numbers.count == days.count, numbers.allSatisfy({ (0...6).contains($0) }) else { return }
                    weekdays = Set(numbers.map { $0 == 0 ? 7 : $0 })
                    period = .weekly
                }
            } else if let value = Int(fields[2]), (1...31).contains(value), fields[4] == "*" {
                period = .monthly
                day = value
            }
        default: break
        }
    }

    static func describe(_ expr: String) -> String {
        let timing = Self(now: .distantPast, zone: "UTC", rule: DesktopScheduleRule(kind: "cron", expr: expr))
        let time = ScheduleDraft.format("HH:mm").string(from: timing.clock)
        switch timing.period {
        case .hourly: return L10n.text("desktop.schedule.hourMinute", Int(timing.clock.timeIntervalSince1970 / 60))
        case .daily: return L10n.text("cloud.schedule.daily") + " " + time
        case .monthly: return L10n.text("cloud.schedule.monthDay", timing.day) + " " + time
        case .weekly:
            let days = timing.weekdays == Set(1...5) ? L10n.text("cloud.schedule.weekdays") :
                timing.weekdays.sorted().map { ScheduleRule.weekday($0) }.joined(separator: " ")
            return days + " " + time
        case .custom: return expr
        }
    }

    private static func laterOccurrence(_ instant: Date, wall: Date, zone: TimeZone) -> Bool {
        let options = instants(wall: wall, zone: zone)
        return options.count == 2 && abs(options[1].timeIntervalSince(instant)) < 60
    }

    private static func instants(wall: Date, zone: TimeZone) -> [Date] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = gmt
        let parts = calendar.dateComponents([.year,.month,.day,.hour,.minute], from: wall)
        calendar.timeZone = zone
        let dates = [Calendar.RepeatedTimePolicy.first, .last].compactMap { policy in
            calendar.nextDate(after: wall.addingTimeInterval(-36 * 3600), matching: parts,
                              matchingPolicy: .strict, repeatedTimePolicy: policy)
        }
        return Array(Set(dates)).sorted()
    }

    var options: [Date] {
        guard kind != .cron, let tz = TimeZone(identifier: zone) else { return [] }
        return Self.instants(wall: kind == .at ? single : first, zone: tz)
    }

    func sameSelection(as other: Self) -> Bool {
        guard kind == other.kind, zone == other.zone else { return false }
        switch kind {
        case .cron: return rule(now: .distantPast) == other.rule(now: .distantPast)
        case .every: return first == other.first && interval == other.interval && later == other.later
        case .at: return single == other.single && later == other.later
        }
    }

    func rule(now: Date) -> DesktopScheduleRule? {
        guard TimeZone(identifier: zone) != nil else { return nil }
        switch kind {
        case .at, .every:
            guard let date = later ? options.last : options.first, date > now else { return nil }
            if kind == .at { return DesktopScheduleRule(kind: "at", at: ScheduleClock.utc(date)) }
            guard let minutes = Int64(interval), (1...525600).contains(minutes) else { return nil }
            return DesktopScheduleRule(kind: "every", everyMs: minutes * 60_000, anchorMs: Int64(date.timeIntervalSince1970 * 1000))
        case .cron:
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = Self.gmt
            let minute = calendar.component(.minute, from: clock)
            let time = "\(minute) \(calendar.component(.hour, from: clock))"
            let expr: String
            switch period {
            case .daily: expr = "\(time) * * *"
            case .hourly: expr = "\(minute) * * * *"
            case .weekly:
                guard !weekdays.isEmpty else { return nil }
                let days = weekdays == Set(1...5) ? "1-5" : weekdays.sorted().map { String($0 % 7) }.joined(separator: ",")
                expr = "\(time) * * \(days)"
            case .monthly: expr = "\(time) \(day) * *"
            case .custom:
                let fields = custom.split(whereSeparator: \.isWhitespace)
                guard fields.count == 5 else { return nil }
                expr = fields.joined(separator: " ")
            }
            return DesktopScheduleRule(kind: "cron", expr: expr, tz: zone)
        }
    }
}

struct DesktopScheduleDraft: Identifiable, Equatable {
    let id = UUID()
    let agents: [RemoteAgentCatalogItem]
    let models: [RemoteModelCatalogItem]
    var original: DesktopPlan?
    var originalTiming: DesktopScheduleTiming
    var timing: DesktopScheduleTiming
    var name, message, agentID: String
    var model: DesktopScheduleModel
    var enabled: Bool
    var agent: RemoteAgentCatalogItem? { agents.first { $0.agentId == agentID } }

    init?(plan: DesktopPlan?, agents catalog: RemoteAgentCatalog, models modelCatalog: RemoteModelCatalog, now: Date, zone: String) {
        agents = catalog.items.filter(\.canCreate)
        models = modelCatalog.items.filter(\.available)
        guard let primary = agents.first(where: { $0.id == catalog.defaultAgentId }) ?? agents.first else { return nil }
        if let plan {
            guard plan.agent != nil, plan.model != nil, plan.message != nil, plan.schedule != nil,
                  plan.allows(.update) else { return nil }
        }
        original = plan
        name = plan?.name ?? ""
        message = plan?.message ?? ""
        agentID = plan?.agent?.agentId ?? primary.id
        model = plan?.model ?? .inherit
        enabled = plan?.enabled ?? true
        timing = DesktopScheduleTiming(now: now, zone: plan?.timeZone ?? zone, rule: plan?.schedule)
        originalTiming = timing
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.original?.revision == rhs.original?.revision && lhs.name == rhs.name &&
            lhs.message == rhs.message && lhs.agentID == rhs.agentID && lhs.model == rhs.model &&
            lhs.timing == rhs.timing && lhs.enabled == rhs.enabled
    }

    // Carry over only fields the user actually edited, after explicit approval.
    mutating func rebase(_ latest: DesktopPlan, now: Date) {
        guard let original, original.id == latest.id, let message = latest.message, let model = latest.model,
              latest.agent?.agentId == original.agent?.agentId else { return }
        if name == original.name { name = latest.name }
        if self.message == original.message { self.message = message }
        if self.model == original.model { self.model = model }
        let replacement = DesktopScheduleTiming(now: now, zone: latest.zone, rule: latest.schedule)
        if timing.sameSelection(as: originalTiming) { timing = replacement }
        originalTiming = replacement
        self.original = latest
        enabled = latest.enabled
    }

    func validation(now: Date) -> String? {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !(1...100).contains(clean.unicodeScalars.count) { return L10n.text("cloud.schedule.titleLimit", 100) }
        if message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return L10n.text("cloud.schedule.enterPrompt") }
        if message.utf8.count > 16384 { return L10n.text("cloud.schedule.promptLimit", 16384) }
        if original == nil && agent == nil { return L10n.text("desktop.schedule.catalog") }
        if model.mode != "inherit" && !models.contains(where: { $0.modelRef == model.modelRef && $0.version == model.expectedVersion }) {
            return L10n.text("cloud.schedule.selectModel")
        }
        if (original == nil || !timing.sameSelection(as: originalTiming)) && timing.rule(now: now) == nil {
            return L10n.text("desktop.schedule.timeError")
        }
        return nil
    }

    func intent(now: Date) -> DesktopScheduleIntent? {
        guard validation(now: now) == nil else { return nil }
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let original {
            let delta = DesktopScheduleIntent.Changes(
                name: name == original.name ? nil : clean,
                message: message == original.message ? nil : message,
                schedule: timing.sameSelection(as: originalTiming) ? nil : timing.rule(now: now),
                model: model == original.model ? nil : model)
            guard delta != .init() else { return nil }
            return DesktopScheduleIntent(.update, plan: original, patch: delta)
        }
        guard let agent, let workspace = agent.defaultWorkspaceId else { return nil }
        let source = DesktopScheduleAgent(agentId: agent.id, version: agent.version, defaultWorkspaceId: workspace)
        return DesktopScheduleIntent(create: .init(name: clean, message: message, enabled: enabled,
                                                   schedule: timing.rule(now: now), agent: source, model: model))
    }
}
