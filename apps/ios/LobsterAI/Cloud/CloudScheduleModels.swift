import Foundation

struct CloudSchedulePolicy: Decodable {
    var supportsAgentTools: Bool?
    var supportsDialogInterpretation: Bool?
    let version: Int?
    let serverNow, reason: String?
    let canActivate, dispatchEnabled, supportsDateRange, supportsResultFeed: Bool?
    let maxSchedules, maxTitleCodePoints, maxPromptBytes, graceSeconds: Int?
    let frequencies: [String]?
    struct Recovery: Decodable {
        let version, queueBudgetSeconds, runBudgetSeconds, recoveryWindowSeconds, failureNoticeThreshold: Int?
        let retryDelaysSeconds: [Int]?
    }
    let recoveryPolicy: Recovery?
    var allowsActivation: Bool { version == 1 && canActivate == true }
}

enum ScheduleFrequency: String, Codable, CaseIterable {
    case daily, weekly, monthly, once, unknown
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
    var label: String {
        switch self {
        case .daily: return L10n.text("cloud.schedule.daily")
        case .weekly: return L10n.text("cloud.schedule.weekly")
        case .monthly: return L10n.text("cloud.schedule.monthly")
        case .once: return L10n.text("cloud.schedule.once")
        case .unknown: return L10n.text("cloud.schedule.unknown")
        }
    }
}

struct ScheduleRule: Codable, Equatable {
    let frequency: ScheduleFrequency
    let localTime, timeZone: String
    var weekdays: [Int]?
    var dayOfMonth: Int?
    var date, startDate, endDate: String?

    static func weekday(_ isoDay: Int, long: Bool = false) -> String {
        let formatter = DateFormatter()
        formatter.locale = L10n.locale
        formatter.calendar = Calendar(identifier: .gregorian)
        guard (1...7).contains(isoDay) else { return "" }
        return (long ? formatter.weekdaySymbols : formatter.shortWeekdaySymbols)[isoDay % 7]
    }

    var summary: String {
        let repeatText: String
        switch frequency {
        case .weekly:
            if weekdays == [1,2,3,4,5] { repeatText = L10n.text("cloud.schedule.weekdays") }
            else if weekdays == [6,7] { repeatText = L10n.text("cloud.schedule.weekend") }
            else { repeatText = (weekdays ?? []).map { Self.weekday($0) }.joined(separator: " ") }
        case .monthly: repeatText = L10n.text("cloud.schedule.monthDay", dayOfMonth ?? 0)
        case .once: repeatText = date ?? frequency.label
        default: repeatText = frequency.label
        }
        return repeatText + " " + localTime
    }
}

enum ScheduleStatus: String, Decodable {
    case active, paused, blocked, finished, deleted, unknown
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
    var label: String {
        switch self {
        case .active: return L10n.text("cloud.schedule.active")
        case .paused: return L10n.text("cloud.schedule.paused")
        case .blocked: return L10n.text("cloud.schedule.blocked")
        case .finished: return L10n.text("cloud.schedule.finished")
        case .deleted: return L10n.text("cloud.schedule.deleted")
        case .unknown: return L10n.text("cloud.schedule.unknown")
        }
    }
}

struct CloudSchedule: Decodable, Identifiable {
    let id, title: String
    private(set) var version: String
    private(set) var status: ScheduleStatus
    let rule: ScheduleRule
    let reason, updatedAt, promptPreview: String?
    private(set) var nextFireAt: String?
    var lastOccurrence, inFlight: ScheduleOccurrence?
    private(set) var needsReview, needsReauthorization: Bool?
    let consecutiveFailures: Int?
    // Details only. A list preview must never be submitted in place of the prompt.
    let serverNow, prompt, catalogVersion, reauthorizationToken: String?
    let model: CloudCatalog.Model?

    var requiresAttention: Bool { needsReview == true || needsReauthorization == true || status == .blocked }
    var canRun: Bool {
        (status == .active || status == .paused) && !requiresAttention && inFlight == nil
            && lastOccurrence?.unknownState != true && rule.frequency != .unknown
    }
    /// Reflect a confirmed switch immediately. A late receipt must not roll back a newer read.
    mutating func applyToggle(_ receipt: ScheduleReceipt, operation: ScheduleOperation) {
        guard operation.isToggle, receipt.scheduleId == id, receipt.resourceState != "deleted",
              let updatedVersion = receipt.version, let revision = UInt64(updatedVersion),
              revision > (UInt64(version) ?? 0),
              let raw = receipt.status, let updated = ScheduleStatus(rawValue: raw),
              updated == (operation == .pause ? .paused : .active) else { return }
        version = updatedVersion
        status = updated
        nextFireAt = updated == .active ? receipt.nextFireAt : nil
        if updated == .active {
            needsReview = false
            needsReauthorization = false
        }
    }
    func merging(_ fresh: Self) -> Self {
        guard id == fresh.id, (UInt64(fresh.version) ?? 0) >= (UInt64(version) ?? 0) else { return self }
        var value = fresh
        if let previous = lastOccurrence, let incoming = fresh.lastOccurrence, previous.id == incoming.id {
            value.lastOccurrence = previous.merging(incoming)
        }
        if let previous = inFlight, let incoming = fresh.inFlight, previous.id == incoming.id {
            value.inFlight = previous.merging(incoming)
        }
        return value
    }
    static func ordered(_ lhs: Self, _ rhs: Self) -> Bool {
        if lhs.requiresAttention != rhs.requiresAttention { return lhs.requiresAttention }
        if (lhs.status == .active) != (rhs.status == .active) { return lhs.status == .active }
        if lhs.status == .active, lhs.nextFireAt != rhs.nextFireAt {
            return (ScheduleClock.parse(lhs.nextFireAt) ?? .distantFuture) < (ScheduleClock.parse(rhs.nextFireAt) ?? .distantFuture)
        }
        if lhs.updatedAt == rhs.updatedAt { return lhs.id < rhs.id }
        return (ScheduleClock.parse(lhs.updatedAt) ?? .distantPast) > (ScheduleClock.parse(rhs.updatedAt) ?? .distantPast)
    }
}

struct ScheduleOccurrence: Decodable, Identifiable {
    struct Recovery: Decodable {
        let retryCount, retryLimit: Int?
        let retryAt, queueExpiresAt, resumeBefore: String?
    }
    let id, scheduleId, timeZone, kind, createdAt, outcome: String
    let scheduleVersion, scheduledAt, missedThrough, endedAt, reason: String?
    let taskId, runId, runStatus, runVersion, runPhase, runReason: String?
    let needsReview, resultUnavailable: Bool?
    let task: CloudTaskSummary?
    let recovery: Recovery?
    let scheduleTitle, resultPreview: String?
    let resultTruncated, artifactAvailable, previewPending: Bool?

    var canOpen: Bool {
        outcome == "accepted" && resultUnavailable != true && taskId.map(CloudWorkspace.validID) == true
            && runId.map(CloudWorkspace.validID) == true
    }
    var terminal: Bool {
        outcome == "skipped" || outcome == "rejected" || ["succeeded","failed","cancelled"].contains(runStatus ?? "")
    }
    var unknownState: Bool {
        guard resultUnavailable != true, !terminal else { return false }
        return outcome != "accepted" || !["queued","preparing","running","waiting_user","cancelling","persisting","reconciling"].contains(runStatus ?? "")
    }
    var visibleText: String? {
        guard canOpen, runStatus == "succeeded", let resultPreview, !resultPreview.isEmpty else { return nil }
        return resultPreview
    }
    func merging(_ fresh: Self) -> Self {
        guard id == fresh.id, resultUnavailable != true else { return self }
        if fresh.resultUnavailable == true { return fresh }
        guard runId == fresh.runId else { return self }
        if terminal && !fresh.terminal { return self }
        if let known = runVersion.flatMap(UInt64.init), (fresh.runVersion.flatMap(UInt64.init) ?? 0) < known { return self }
        return fresh
    }
}

struct ScheduleClock {
    private let reference: Date
    private let uptime: TimeInterval
    init?(_ timestamp: String?) {
        guard let time = Self.parse(timestamp) else { return nil }
        reference = time
        uptime = ProcessInfo.processInfo.systemUptime
    }
    var now: Date { reference.addingTimeInterval(ProcessInfo.processInfo.systemUptime - uptime) }
    static func parse(_ timestamp: String?) -> Date? {
        timestamp.flatMap(RemoteCommandDate.date)
    }
    static func utc(_ date: Date) -> String {
        RemoteCommandDate.string(date)
    }

    // Rows in both tabs are laid out during a switch. Reuse formatters without
    // changing the time zone of one already used by a different row.
    private static let formatters: NSCache<NSString, DateFormatter> = {
        let cache = NSCache<NSString, DateFormatter>()
        cache.countLimit = 16
        return cache
    }()
    private static func formatted(_ date: Date, zone: TimeZone, template: String) -> String {
        let locale = L10n.locale
        let key = "\(locale.identifier)|\(zone.identifier)|\(template)" as NSString
        if let cached = formatters.object(forKey: key) { return cached.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = zone
        formatter.setLocalizedDateFormatFromTemplate(template)
        formatters.setObject(formatter, forKey: key)
        return formatter.string(from: date)
    }

    static func nextDay(_ stamp: String?, zone: String, now: Date) -> String {
        guard let date = parse(stamp), let tz = TimeZone(identifier: zone), tz == .current else {
            return display(stamp, zone: zone)
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = tz
        let today = calendar.startOfDay(for: now)
        let days = calendar.dateComponents([.day], from: today, to: calendar.startOfDay(for: date)).day
        if days == 0 { return L10n.text("cloud.schedule.today") }
        if days == 1 { return L10n.text("cloud.schedule.tomorrow") }
        let template = calendar.isDate(now, equalTo: date, toGranularity: .year) ? "MMMd" : "yMMMd"
        return formatted(date, zone: tz, template: template)
    }
    static func display(_ timestamp: String?, zone: String, seconds: Bool = false) -> String {
        guard let time = parse(timestamp) else { return L10n.text("cloud.schedule.unknown") }
        let template = seconds ? "yMMMdEEEHHmmss" : "yMMMdEEEHHmm"
        let tz = TimeZone(identifier: zone) ?? TimeZone(secondsFromGMT: 0)!
        let primary = formatted(time, zone: tz, template: template)
        guard tz.identifier != TimeZone.current.identifier else { return primary }
        let local = formatted(time, zone: .current, template: template)
        return primary + " " + tz.identifier + "\n" + L10n.text("cloud.schedule.local", local)
    }
}

struct ScheduleList: Decodable { let serverNow: String; let items: [CloudSchedule] }
struct SchedulePage: Decodable { let items: [ScheduleOccurrence]; let nextCursor: String? }
struct ScheduleResultText: Decodable { let text: String; let nextCursor: String? }
struct SchedulePreview: Decodable {
    let serverNow: String
    let fireTimes, warnings: [String]

    func isValid(for rule: ScheduleRule) -> Bool {
        guard var previous = ScheduleClock.parse(serverNow),
              (1...(rule.frequency == .once ? 1 : 3)).contains(fireTimes.count) else { return false }
        for stamp in fireTimes {
            guard let date = ScheduleClock.parse(stamp), date > previous else { return false }
            previous = date
        }
        return true
    }
}
struct SchedulePreviewRequest: Encodable { let rule: ScheduleRule }

enum ScheduleOperation: String, Codable {
    case create, update, pause, resume, delete
    case runNow = "run_now"
    var isToggle: Bool { self == .pause || self == .resume }
    var path: String { self == .runNow ? "run-now" : rawValue }
    var label: String {
        switch self {
        case .create: return L10n.text("cloud.schedule.create")
        case .update: return L10n.text("cloud.schedule.edit")
        case .resume: return L10n.text("cloud.schedule.resume")
        case .pause: return L10n.text("cloud.schedule.pause")
        case .runNow: return L10n.text("cloud.schedule.runOnce")
        case .delete: return L10n.text("cloud.schedule.delete")
        }
    }
}

struct ScheduleCommand: Codable {
    var requestId, commandId, expectedVersion, confirmedNextFireAt, validUntil: String?
    var title, prompt, catalogVersion: String?
    var rule: ScheduleRule?
    var model: CloudTurnRequest.Model?
    var reviewAcknowledged: Bool?
    var reauthorizationToken: String?
}

struct ScheduleIntent: Codable, Identifiable {
    let id: String
    let operation: ScheduleOperation
    let scheduleId: String?
    let path: String
    private(set) var body: ScheduleCommand?
    init(operation: ScheduleOperation, target: CloudSchedule?, command: ScheduleCommand) {
        let key = UUID().uuidString.lowercased()
        id = key
        self.operation = operation
        scheduleId = target?.id
        var request = command
        if let target {
            request.commandId = key
            request.expectedVersion = target.version
            path = "schedules/" + target.id + "/" + operation.path
        } else {
            request.requestId = key
            path = "schedules"
        }
        body = request
    }
    var redacted: Self {
        var copy = self
        copy.body = nil
        return copy
    }
    struct Check: Encodable { let operation: ScheduleOperation; let scheduleId: String? }
    var check: Check { Check(operation: operation, scheduleId: scheduleId) }
}

struct ScheduleReceipt: Decodable {
    let requestId, commandId: String?
    let scheduleId: String
    let version, status, nextFireAt, resourceState: String?
    let occurrenceId, taskId, runId: String?
    func matches(_ intent: ScheduleIntent) -> Bool {
        guard CloudWorkspace.validID(scheduleId), intent.scheduleId == nil || scheduleId == intent.scheduleId,
              intent.operation == .create ? (requestId == intent.id && commandId == nil) : (commandId == intent.id && requestId == nil)
        else { return false }
        if resourceState == "deleted" { return true }
        guard intent.operation != .delete, version.flatMap(UInt64.init) != nil, status != nil else { return false }
        return intent.operation != .runNow || occurrenceId.map(CloudWorkspace.validID) == true
    }
}

struct ScheduleResolution: Decodable {
    let resolution: String
    let receipt: ScheduleReceipt?
    func matches(_ intent: ScheduleIntent) -> Bool {
        (resolution == "closed" && receipt == nil) || (resolution == "applied" && receipt?.matches(intent) == true)
    }
}

/// Write ahead of the HTTP request. There is deliberately no automatic command replay.
struct ScheduleJournal {
    let directory: URL
    static func destroy(owner: String) throws {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                               appropriateFor: nil, create: false)
        let directory = base.appendingPathComponent("CloudSchedulePending", isDirectory: true)
            .appendingPathComponent(CloudWorkspace.digest(Data(owner.utf8)), isDirectory: true)
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }
    init(key: String, owner: String? = nil, root: URL? = nil) throws {
        let base = try root ?? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var parent = base.appendingPathComponent("CloudSchedulePending", isDirectory: true)
        if let owner { parent = parent.appendingPathComponent(CloudWorkspace.digest(Data(owner.utf8)), isDirectory: true) }
        var url = parent.appendingPathComponent(CloudWorkspace.digest(Data(key.utf8)), isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try url.setResourceValues(attributes)
        directory = url
    }
    func load() throws -> [ScheduleIntent] {
        try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }.map {
                let intent = try JSONDecoder().decode(ScheduleIntent.self, from: Data(contentsOf: $0))
                guard UUID(uuidString: intent.id) != nil, $0.deletingPathExtension().lastPathComponent == intent.id,
                      intent.scheduleId.map(CloudWorkspace.validID) ?? (intent.operation == .create) else {
                    throw RemoteAPIError.invalidConfiguration
                }
                return intent
            }
    }
    func save(_ intent: ScheduleIntent) throws {
        let disk = intent.body?.reauthorizationToken == nil ? intent : intent.redacted
        try JSONEncoder().encode(disk).write(to: directory.appendingPathComponent(intent.id + ".json"),
                                            options: [.atomic, .completeFileProtection])
    }
    func remove(_ intent: ScheduleIntent) throws {
        try FileManager.default.removeItem(at: directory.appendingPathComponent(intent.id + ".json"))
    }
    func clearPrivateData(deleted: Bool) throws {
        if deleted { try FileManager.default.removeItem(at: directory) }
        else { try load().forEach { try save($0.redacted) } }
    }
}

extension ScheduleOccurrence {
    static func reasonMessage(_ reason: String?, canOpen: Bool = false) -> String? {
        switch reason {
        case "MISSED": return L10n.text("cloud.schedule.missed")
        case "OVERLAP": return L10n.text("cloud.schedule.overlap")
        case "QUEUE_TIMEOUT": return L10n.text("cloud.schedule.queueTimeout")
        case "UPSTREAM_TIMEOUT": return L10n.text(canOpen ? "cloud.schedule.modelTimeoutDetails" : "cloud.schedule.modelTimeout")
        case "RUN_BUDGET_EXCEEDED": return L10n.text("cloud.schedule.runTimeout")
        case "RECOVERY_EXHAUSTED","RECOVERY_WINDOW_EXPIRED","RECOVERY_LIMIT_EXCEEDED": return L10n.text("cloud.schedule.recoveryFailed")
        case "QUEUE_FULL", "RESOURCE_BUDGET_EXCEEDED": return L10n.text("cloud.schedule.queueFull")
        case "RESULT_REVIEW_REQUIRED","EXTERNAL_RESULT_UNCONFIRMED","TOOL_OUTCOME_UNKNOWN": return L10n.text("cloud.schedule.review")
        case "MODEL_UNAVAILABLE": return L10n.text("cloud.schedule.configurationUnavailable")
        case "CATALOG_CHANGED","MODEL_CHANGED","MODEL_NOT_FOUND": return L10n.text("cloud.schedule.selectModel")
        case "OWNER_UNAVAILABLE","AUTHORIZATION_REQUIRED","AUTHORIZATION_CHANGED","REAUTHORIZATION_REQUIRED","IDENTITY_CHANGED",
             "CLOUD_UNAUTHORIZED","AUTHORIZATION_REVOKED","SCOPE_CHANGED": return L10n.text("cloud.schedule.reauthorize")
        case "INSUFFICIENT_CREDITS","FREE_QUOTA_EXCEEDED","MONTHLY_QUOTA_EXCEEDED","BILLING_CONTEXT_DENIED",
             "ENTERPRISE_MEMBER_QUOTA_EXCEEDED","ENTERPRISE_POOL_EXCEEDED","ENTERPRISE_CREDITS_EXPIRED",
             "UPSTREAM_BALANCE_INSUFFICIENT","CREDITS_INSUFFICIENT": return L10n.text("cloud.schedule.credits")
        default: return nil
        }
    }

    func statusText(now: Date?) -> String {
        if resultUnavailable == true { return L10n.text("cloud.schedule.resultDeleted") }
        if outcome == "skipped" || outcome == "rejected" {
            return Self.reasonMessage(reason) ?? (outcome == "skipped" ? L10n.text("cloud.schedule.skipped") : L10n.text("cloud.schedule.rejected"))
        }
        guard outcome == "accepted" else { return L10n.text("cloud.schedule.unknown") }
        switch runStatus {
        case "queued": return L10n.text("cloud.schedule.queued")
        case "preparing": return L10n.text("cloud.schedule.preparing")
        case "running": return L10n.text("cloud.schedule.running")
        case "waiting_user": return L10n.text("cloud.schedule.waiting")
        case "persisting": return L10n.text("cloud.schedule.persisting")
        case "cancelling": return L10n.text("cloud.schedule.stopping")
        case "reconciling":
            if runPhase == "retry_wait" {
                guard let retry = recovery?.retryAt, let date = ScheduleClock.parse(retry), let count = recovery?.retryCount,
                      now.map({ $0 < date }) == true else { return L10n.text("cloud.schedule.retryWait") }
                return L10n.text("cloud.schedule.retryAt", count, ScheduleClock.display(retry, zone: timeZone))
            }
            return L10n.text("cloud.schedule.checkingEffects")
        case "failed": return needsReview == true ? L10n.text("cloud.schedule.review") : (Self.reasonMessage(runReason, canOpen: canOpen) ?? L10n.text("cloud.schedule.runFailed"))
        case "cancelled": return L10n.text("cloud.schedule.cancelled")
        case "succeeded":
            if previewPending == true { return L10n.text("cloud.schedule.preparingPreview") }
            if artifactAvailable == true { return L10n.text("cloud.schedule.artifacts") }
            return scheduleTitle == nil ? L10n.text("cloud.schedule.success") : L10n.text("cloud.schedule.noText")
        default: return L10n.text("cloud.schedule.unknown")
        }
    }

    var openLabel: String {
        if runStatus == "waiting_user" { return L10n.text("cloud.schedule.answer") }
        if !terminal { return L10n.text("cloud.schedule.progress") }
        if artifactAvailable == true && visibleText == nil { return L10n.text("cloud.schedule.viewArtifacts") }
        return L10n.text("cloud.schedule.conversation")
    }
}

extension CloudTaskSnapshot {
    func scheduleEntryID(runID: String, entries: [ConversationEntry], assistantRows: [String: String]) -> String? {
        if let row = assistantRows[runID], let match = entries.last(where: { $0.rowIDs.contains(row) }) {
            return match.id
        }
        return entries.last(where: { entry in
            guard entry.runId == runID else { return false }
            switch entry {
            case .question: return true
            case .response(_, _, let sections, _): return !Self.turnDeliverables(in: sections).isEmpty
            case .user: return false
            }
        })?.id
    }
}
