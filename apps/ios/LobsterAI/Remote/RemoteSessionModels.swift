import CryptoKit
import Foundation

enum RemoteSessionTimeFormatter {
    static func string(from date: Date, now: Date = Date(), timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = timeZone
        formatter.dateFormat = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            ? "MM/dd HH:mm" : "yyyy/MM/dd HH:mm"
        return formatter.string(from: date)
    }
}

/// Recognize plan exhaustion without treating other providers' billing failures as ours.
enum RemoteCreditExhaustion {
    static func matches(_ text: String) -> Bool {
        let lines = text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let source = lines.first(where: { $0.hasPrefix("modelSource:") })
            .map { $0.dropFirst("modelSource:".count).trimmingCharacters(in: .whitespaces) }
        if let source = source {
            guard source == "lobsterai-plan" else { return false }
        } else {
            // Legacy payloads omit modelSource. Require our exact purchase link;
            // generic third-party credit errors must keep their diagnostics.
            guard text.contains("(https://lobsterai.youdao.com/portal#/pricing)") else { return false }
        }
        // Inspect user-facing errors, not arbitrary diagnostic fields or URLs.
        let messages = lines.prefix(1) + lines.filter { $0.hasPrefix("rawErrorPreview:") }
        let phrases = ["积分额度已用完", "免费额度已用完", "积分已用完", "积分已用尽",
                       "credits exhausted", "credits have been exhausted", "credits have been used up",
                       "credit quota exhausted"]
        return messages.contains { message in
            phrases.contains { message.lowercased().contains($0) }
        }
    }
}

/// History-only metadata discovered while browsing. A filtered/empty page must
/// not remove options needed to switch back to another Agent.
struct RemoteHistoryAgentFilters {
    private var namesByDevice: [String: [String: String]] = [:]

    mutating func observe(_ sessions: [RemoteSessionSummary]) {
        for session in sessions {
            guard let agent = session.agent else { continue }
            namesByDevice[session.deviceId, default: [:]][agent.agentId] = agent.name
        }
    }

    func names(on deviceId: String) -> [String: String] {
        namesByDevice[deviceId] ?? [:]
    }

    mutating func retainDevices(_ readableIds: Set<String>) {
        namesByDevice = namesByDevice.filter { readableIds.contains($0.key) }
    }

    mutating func removeDevice(_ deviceId: String) {
        namesByDevice.removeValue(forKey: deviceId)
    }

    mutating func removeAgents(_ agentIds: Set<String>, on deviceId: String) {
        guard !agentIds.isEmpty, var deviceNames = namesByDevice[deviceId] else { return }
        for agentId in agentIds {
            deviceNames.removeValue(forKey: agentId)
        }
        if deviceNames.isEmpty {
            namesByDevice.removeValue(forKey: deviceId)
        } else {
            namesByDevice[deviceId] = deviceNames
        }
    }

    mutating func retainAgents(_ allowedAgentIds: Set<String>, on deviceId: String) {
        guard var deviceNames = namesByDevice[deviceId] else { return }
        deviceNames = deviceNames.filter { allowedAgentIds.contains($0.key) }
        if deviceNames.isEmpty {
            namesByDevice.removeValue(forKey: deviceId)
        } else {
            namesByDevice[deviceId] = deviceNames
        }
    }
}

/// Aligns built-in main Agent display naming with the desktop client while
/// preserving custom Agent names and user-renamed main Agent names.
enum RemoteAgentPresentation {
    private static let builtInMainNames: Set<String> = [
        "main",
        "lobster",
        "lobsterai",
        "lobster ai",
        "主 agent",
        "主agent",
        "主助手",
        "main agent",
        "primary agent",
        "default agent",
    ]

    static func isMainAgent(agentId: String, kind: String? = nil) -> Bool {
        agentId == "main" || kind == "default"
    }

    static func displayName(agentId: String, name: String?, kind: String? = nil) -> String {
        let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let isMain = isMainAgent(agentId: agentId, kind: kind)
        if isMain {
            if trimmed.isEmpty || builtInMainNames.contains(trimmed.lowercased()) {
                return L10n.source("主 Agent")
            }
            return trimmed
        }
        return trimmed.isEmpty ? agentId : trimmed
    }
}

enum RemoteDrawerAgentAttribution {
    /// Matches a session summary to an Agent group in the drawer.
    ///
    /// Sessions with an explicit `agent.agentId` always match that Agent.
    /// Sessions with `agent == nil` (for example, conversations created on an
    /// unsynced/anonymous desktop Agent) are not attributed to the main/default
    /// Agent when multi-agent catalogs are active — they belong only to the
    /// unified "All" timeline so they cannot trigger a ghost badge on Main Agent.
    /// Legacy single-agent devices without multi-agent support still fall back to
    /// `defaultAgentId`.
    static func belongs(
        _ session: RemoteSessionSummary,
        to agentId: String,
        defaultAgentId: String,
        supportsMultiAgent: Bool
    ) -> Bool {
        if let sessionAgentId = session.agent?.agentId {
            return sessionAgentId == agentId
        }
        return !supportsMultiAgent && agentId == defaultAgentId
    }
}

enum RemoteDecimalString {
    static func normalized(_ value: String) -> String? {
        guard !value.isEmpty, value.unicodeScalars.allSatisfy({ CharacterSet.decimalDigits.contains($0) }) else {
            return nil
        }
        let trimmed = value.drop(while: { $0 == "0" })
        return trimmed.isEmpty ? "0" : String(trimmed)
    }

    static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult? {
        guard let left = normalized(lhs), let right = normalized(rhs) else { return nil }
        if left.count != right.count { return left.count < right.count ? .orderedAscending : .orderedDescending }
        if left == right { return .orderedSame }
        return left < right ? .orderedAscending : .orderedDescending
    }

    static func successor(of value: String) -> String? {
        guard var digits = normalized(value)?.compactMap({ $0.wholeNumberValue }) else { return nil }
        var index = digits.count - 1
        while digits[index] == 9 {
            digits[index] = 0
            if index == 0 { return "1" + digits.map(String.init).joined() }
            index -= 1
        }
        digits[index] += 1
        return digits.map(String.init).joined()
    }
}

struct RemoteCommonError: Codable, Equatable {
    let code: Int
    let reason: String
    let message: String
    let retryable: Bool
    let retryAfterMs: Int?
    let reasonDetail: String?
}

struct RemoteSessionRun: Codable, Equatable {
    let runId: String
    let status: String
    let statusVersion: String
    let startedAt: String?
    let finishedAt: String?
    let error: RemoteCommonError?

    // A model or permission update can advance the control version while
    // carrying an older execution state. Run versions are scoped to one run.
    func preservingProgress(from previous: Self?) -> Self {
        guard let previous, !runId.isEmpty, previous.runId == runId else { return self }
        if RemoteDecimalString.compare(statusVersion, previous.statusVersion) == .orderedAscending
            || (RemoteActivityPresentation.isTerminal(previous.status) && !RemoteActivityPresentation.isTerminal(status)) {
            return previous
        }
        return self
    }
}

struct RemoteAgentSummary: Codable, Equatable {
    let agentId: String
    let name: String
    let icon: String?
    let kind: String
    let version: String
    let state: String
}

struct RemoteAgentCatalog: Codable, Equatable {
    let deviceId: String
    let catalogVersion: String
    let defaultAgentId: String
    let syncStatus: String
    let syncedAt: String?
    let items: [RemoteAgentCatalogItem]
}

struct RemoteAgentCatalogItem: Codable, Equatable, Identifiable {
    let agentId: String
    let name: String
    let icon: String?
    let kind: String
    let version: String
    let enabled: Bool
    let defaultWorkspaceId: String?
    let workspaceAvailable: Bool
    let unavailableReason: String?
    let defaultModelLabel: String?
    let defaultInput: RemoteAgentDefaultInput?

    var id: String { agentId }
    var canCreate: Bool { enabled && workspaceAvailable && defaultWorkspaceId != nil }
}

struct RemoteAgentDefaultInput: Codable, Equatable {
    let modelRef: String?
    let modelVersion: String?
    let thinkingLevel: String?
}

struct RemoteInputModel: Codable, Equatable {
    let modelRef: String
    let version: String
    let source: String
    let displayName: String
    let providerLabel: String?
    let thinkingLevel: String?
}

/// Evidence belongs to the server snapshot it describes, independently of control readiness and pagination.
struct RemoteHistoryCoverage: Codable, Equatable {
    enum State: String, Codable { case unknown, syncing, paused, partial, blocked, verified }
    let state: State
    let readSeq: String?
    let verifiedThrough: String?
    let manifestVersion: String?
    let messages: String?
    let tools: String?
    let confirmedMessages: String?
    let confirmedTools: String?
    let desktopOnlyCount: String?
    let gapCount: String?
    let lastProgressAt: String?
    let reasonCode: String?
    let inventoryComplete: Bool?

    private func number(_ raw: String?) -> Int? {
        guard let raw, raw.utf8.count <= 10, let n = Int(raw),
              n >= 0, n <= Int(Int32.max), String(n) == raw else { return nil }
        return n
    }

    var isVerified: Bool {
        guard state == .verified, inventoryComplete == true,
              let sequence = readSeq, let read = Int64(sequence), read >= 0, String(read) == sequence,
              let version = manifestVersion, version.utf8.count == 64,
              version.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let through = verifiedThrough, let cutoff = Int64(through), cutoff >= 0, String(cutoff) == through,
              let total = number(messages), let toolTotal = number(tools),
              number(confirmedMessages) == total, number(confirmedTools) == toolTotal,
              number(gapCount) == 0, number(desktopOnlyCount) == 0 else { return false }
        return true
    }

    func requiresEarlierRead(appliedSeq: String, loaded: Int) -> Bool {
        guard isVerified, readSeq == appliedSeq, let total = number(messages) else { return false }
        return loaded < total
    }

    func progressDate(now: Date = Date()) -> Date? {
        guard state != .unknown, state != .verified, let raw = lastProgressAt,
              let updated = RemoteCommandDate.date(raw), updated <= now else { return nil }
        return updated
    }

    func status(offline: Bool) -> String? {
        switch state {
        case .unknown, .verified: return nil
        case .paused: return L10n.text("history.progress.paused")
        case .blocked: return L10n.text("history.progress.blocked")
        case .partial:
            if let count = number(desktopOnlyCount), count > 0, number(gapCount) == 0 {
                return L10n.text("history.progress.desktopOnly", count)
            }
            return L10n.text("history.progress.partial")
        case .syncing:
            if offline { return L10n.text("history.progress.paused") }
            if inventoryComplete == true, let done = number(confirmedMessages), let total = number(messages),
               total > 0, done <= total {
                return L10n.text("history.progress.messages", done, total)
            }
            return L10n.text("history.progress.preparing")
        }
    }

    func readingLabel(hasEarlierPage: Bool, loading: Bool, offline: Bool, currentRead: Bool,
                      appliedSeq: String, loaded: Int) -> String? {
        if loading { return L10n.text("history.progress.loading") }
        if let text = status(offline: offline) { return text }
        if hasEarlierPage { return nil }
        if currentRead, isVerified, readSeq == appliedSeq, let count = number(messages), loaded == count {
            return L10n.text("history.progress.beginning")
        }
        return L10n.text("history.progress.available")
    }
}

struct RemoteSessionSummary: Codable, Equatable, Identifiable {
    let sessionId: String
    let deviceId: String
    let deviceName: String
    let deviceHostName: String?
    let deviceInstanceLabel: String?
    let devicePlatform: String
    let deviceAppVersion: String
    let deviceMetadataVersion: String
    let title: String
    let origin: String
    let workspaceId: String?
    let preview: String
    let createdAt: String
    let updatedAt: String
    let localStatus: String
    let controlVersion: String
    let inputVersion: String?
    let inputModel: RemoteInputModel?
    var permissionPreset: RemotePermissionPreset? = nil
    let latestSeq: String
    let syncStatus: String
    let syncedAt: String?
    let run: RemoteSessionRun?
    let summaryTruncated: Bool?
    let agent: RemoteAgentSummary?
    let deletionGuard: RemoteSessionDeletionGuard?

    // Only a decoded, explicit null permits historical display fallback. This is
    // presentation evidence, never a synthetic Run or a command precondition.
    var hasExplicitNullRun: Bool = false
    private static let forkPrefix = "⑂·"
    private static let literalPrefix = "⑂="
    var isForked = false
    var displayTitle: String {
        title.isEmpty ? L10n.source("未命名会话") : title
    }
    var taskUsage: RemoteTaskUsage? = nil
    var historyCoverage: RemoteHistoryCoverage? = nil
    var lastReadRunId: String? = nil

    var id: String { sessionId }
    var statusPresentation: RemoteSessionStatusPresentation? {
        if let run {
            guard !run.runId.isEmpty, RemoteDecimalString.normalized(run.statusVersion) != nil else {
                return .run("unknown")
            }
            return .run(run.status)
        }
        return hasExplicitNullRun ? .historical(localStatus) : nil
    }
}

// Keep missing run distinct from explicit null through disk round-trips. Older
// caches omitted nil fields; they remain unknown until an authoritative refresh.
extension RemoteSessionSummary {
    private enum CodingKeys: String, CodingKey {
        case sessionId, deviceId, deviceName, deviceHostName, deviceInstanceLabel, devicePlatform, deviceAppVersion, deviceMetadataVersion, title, origin, workspaceId, preview, createdAt, updatedAt, localStatus, controlVersion, inputVersion, inputModel, permissionPreset, latestSeq, syncStatus, syncedAt, run, summaryTruncated, agent, deletionGuard, taskUsage, isForked, historyCoverage, lastReadRunId
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try values.decode(String.self, forKey: .sessionId)
        deviceId = try values.decode(String.self, forKey: .deviceId)
        deviceName = try values.decode(String.self, forKey: .deviceName)
        deviceHostName = try values.decodeIfPresent(String.self, forKey: .deviceHostName)
        deviceInstanceLabel = try values.decodeIfPresent(String.self, forKey: .deviceInstanceLabel)
        devicePlatform = try values.decode(String.self, forKey: .devicePlatform)
        deviceAppVersion = try values.decode(String.self, forKey: .deviceAppVersion)
        deviceMetadataVersion = try values.decode(String.self, forKey: .deviceMetadataVersion)
        let wireTitle = try values.decode(String.self, forKey: .title)
        if let cachedFork = try values.decodeIfPresent(Bool.self, forKey: .isForked) {
            // Disk summaries store the decoded title and flag separately.
            title = wireTitle
            isForked = cachedFork
        } else if wireTitle.unicodeScalars.starts(with: Self.forkPrefix.unicodeScalars) {
            title = String(wireTitle.unicodeScalars.dropFirst(Self.forkPrefix.unicodeScalars.count))
            isForked = true
        } else if wireTitle.unicodeScalars.starts(with: Self.literalPrefix.unicodeScalars) {
            title = String(wireTitle.unicodeScalars.dropFirst(Self.literalPrefix.unicodeScalars.count))
        } else {
            title = wireTitle
        }
        origin = try values.decode(String.self, forKey: .origin)
        workspaceId = try values.decodeIfPresent(String.self, forKey: .workspaceId)
        preview = try values.decode(String.self, forKey: .preview)
        createdAt = try values.decode(String.self, forKey: .createdAt)
        updatedAt = try values.decode(String.self, forKey: .updatedAt)
        localStatus = try values.decodeIfPresent(String.self, forKey: .localStatus) ?? ""
        controlVersion = try values.decode(String.self, forKey: .controlVersion)
        inputVersion = try values.decodeIfPresent(String.self, forKey: .inputVersion)
        inputModel = try values.decodeIfPresent(RemoteInputModel.self, forKey: .inputModel)
        permissionPreset = try? values.decodeIfPresent(RemotePermissionPreset.self, forKey: .permissionPreset)
        latestSeq = try values.decode(String.self, forKey: .latestSeq)
        syncStatus = try values.decode(String.self, forKey: .syncStatus)
        syncedAt = try values.decodeIfPresent(String.self, forKey: .syncedAt)
        run = try values.decodeIfPresent(RemoteSessionRun.self, forKey: .run)
        summaryTruncated = try values.decodeIfPresent(Bool.self, forKey: .summaryTruncated)
        agent = try values.decodeIfPresent(RemoteAgentSummary.self, forKey: .agent)
        deletionGuard = try values.decodeIfPresent(RemoteSessionDeletionGuard.self, forKey: .deletionGuard)
        taskUsage = (try? values.decodeIfPresent(RemoteTaskUsage.self, forKey: .taskUsage))?.validated
        lastReadRunId = try? values.decodeIfPresent(String.self, forKey: .lastReadRunId)
        historyCoverage = try? values.decodeIfPresent(RemoteHistoryCoverage.self, forKey: .historyCoverage)
        hasExplicitNullRun = try values.contains(.run) && values.decodeNil(forKey: .run)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(sessionId, forKey: .sessionId)
        try values.encode(deviceId, forKey: .deviceId)
        try values.encode(deviceName, forKey: .deviceName)
        try values.encodeIfPresent(deviceHostName, forKey: .deviceHostName)
        try values.encodeIfPresent(deviceInstanceLabel, forKey: .deviceInstanceLabel)
        try values.encode(devicePlatform, forKey: .devicePlatform)
        try values.encode(deviceAppVersion, forKey: .deviceAppVersion)
        try values.encode(deviceMetadataVersion, forKey: .deviceMetadataVersion)
        try values.encode(title, forKey: .title)
        try values.encode(origin, forKey: .origin)
        try values.encodeIfPresent(workspaceId, forKey: .workspaceId)
        try values.encode(preview, forKey: .preview)
        try values.encode(createdAt, forKey: .createdAt)
        try values.encode(updatedAt, forKey: .updatedAt)
        try values.encode(localStatus, forKey: .localStatus)
        try values.encode(controlVersion, forKey: .controlVersion)
        try values.encodeIfPresent(inputVersion, forKey: .inputVersion)
        try values.encodeIfPresent(inputModel, forKey: .inputModel)
        try values.encodeIfPresent(permissionPreset, forKey: .permissionPreset)
        try values.encode(latestSeq, forKey: .latestSeq)
        try values.encode(syncStatus, forKey: .syncStatus)
        try values.encodeIfPresent(syncedAt, forKey: .syncedAt)
        try values.encodeIfPresent(run, forKey: .run)
        try values.encodeIfPresent(summaryTruncated, forKey: .summaryTruncated)
        try values.encodeIfPresent(agent, forKey: .agent)
        try values.encodeIfPresent(deletionGuard, forKey: .deletionGuard)
        try values.encode(isForked, forKey: .isForked)
        try values.encodeIfPresent(taskUsage, forKey: .taskUsage)
        try values.encodeIfPresent(lastReadRunId, forKey: .lastReadRunId)
        try values.encodeIfPresent(historyCoverage, forKey: .historyCoverage)
        if run == nil, hasExplicitNullRun { try values.encodeNil(forKey: .run) }
    }
}

/// A presentation timeout only: never changes the remote run or marks it successful.
enum RemoteSessionLoadingPolicy {
    static let inactivityTimeout: TimeInterval = 10 * 60

    static func isLoading(status: String?, finishedAt: String?, updatedAt: Date?, now: Date) -> Bool {
        guard let status, ["starting", "queued", "running", "cancelling", "reconciling"].contains(status),
              finishedAt == nil, let updatedAt else { return false }
        let age = now.timeIntervalSince(updatedAt)
        // Reject malformed/far-future timestamps instead of spinning indefinitely.
        return age >= -60 && age < inactivityTimeout
    }
}

struct RemoteSessionStatusPresentation: Equatable {
    enum Tone { case neutral, active, success, warning }
    let title: String
    let tone: Tone

    static func run(_ status: String) -> Self {
        switch status {
        case "starting": return .init(title: "正在启动", tone: .neutral)
        case "running": return .init(title: "执行中", tone: .active)
        case "waiting_user": return .init(title: "待回答", tone: .neutral)
        case "waiting_approval", "waiting_local": return .init(title: "待确认", tone: .neutral)
        case "cancelling": return .init(title: "正在停止", tone: .neutral)
        case "reconciling": return .init(title: "等待电脑确认", tone: .neutral)
        case "succeeded": return .init(title: "已完成", tone: .success)
        case "failed", "timed_out": return .init(title: "执行失败", tone: .warning)
        case "cancelled": return .init(title: "已停止", tone: .neutral)
        case "interrupted": return .init(title: "已中断", tone: .neutral)
        default: return .init(title: "未知状态", tone: .neutral)
        }
    }

    static func historical(_ status: String) -> Self {
        switch status {
        case "completed": return .init(title: "已完成", tone: .success)
        case "error": return .init(title: "执行失败", tone: .warning)
        case "idle": return .init(title: "空闲", tone: .neutral)
        case "running": return .init(title: "状态待确认", tone: .neutral)
        default: return .init(title: "未知状态", tone: .neutral)
        }
    }
}

struct RemoteSessionDeletionGuard: Codable, Equatable {
    let version: String
    let runId: String?
}

/// The mobile deletion contract is independent of message projection versions.
/// A missing guard cannot be replaced by controlVersion or a locally invented version.
enum RemoteSessionDeletionAccess: String {
    case available
    case networkUnavailable = "network_unavailable"
    case serviceLoading = "service_loading"
    case serviceUnsupported = "service_unsupported"
    case serviceDisabled = "service_disabled"
    case deviceUnavailable = "device_unavailable"
    case deviceUnsupported = "device_unsupported"
    case controlDenied = "control_denied"
    case baselineUnavailable = "baseline_unavailable"

    static func evaluate(
        networkAvailable: Bool, capabilities: RemoteCapabilities?,
        device: RemoteDesktopDevice?, deletionGuard: RemoteSessionDeletionGuard?
    ) -> Self {
        guard networkAvailable else { return .networkUnavailable }
        guard let capabilities else { return .serviceLoading }
        guard capabilities.capabilities.contains("session_delete_v1") else { return .serviceUnsupported }
        guard capabilities.sessionDeletion?.available == true else { return .serviceDisabled }
        guard let device else { return .deviceUnavailable }
        guard device.capabilities.contains("session_delete_v1") else { return .deviceUnsupported }
        guard device.hasControlAccess else { return .controlDenied }
        guard deletionGuard != nil else { return .baselineUnavailable }
        // An offline computer may accept a queued deletion under the same contract.
        return .available
    }

    static func isRunActive(_ run: RemoteSessionRun?) -> Bool {
        guard let status = run?.status else { return false }
        return [
            "starting", "queued", "running", "cancelling", "reconciling",
            "waiting_user", "waiting_approval", "waiting_local"
        ].contains(status)
    }

    var unavailableMessage: String? {
        switch self {
        case .available: return nil
        case .networkUnavailable: return L10n.text("remote.deletion.network_unavailable")
        case .serviceLoading: return L10n.text("remote.deletion.service_loading")
        case .serviceUnsupported: return L10n.text("remote.deletion.service_unsupported")
        case .serviceDisabled: return L10n.text("remote.deletion.service_disabled")
        case .deviceUnavailable: return L10n.text("remote.deletion.device_unavailable")
        case .deviceUnsupported: return L10n.text("remote.deletion.device_unsupported")
        case .controlDenied: return L10n.text("remote.deletion.control_denied")
        case .baselineUnavailable: return L10n.text("remote.deletion.baseline_unavailable")
        }
    }
}

protocol TaskHistoryPage {
    associatedtype Item: Identifiable
    var items: [Item] { get }
    var nextCursor: String? { get }
}

extension TaskHistoryPage {
    /// Append one page on demand. On refresh, rebuild the visible depth before
    /// publishing so the scroll view never sees a temporary first-page-only list.
    static func readWindow<Failure: Error>(
        keeping existing: [Item], after cursor: String?,
        fetch: @escaping (String?, @escaping (Result<Self, Failure>) -> Void) -> Void,
        completion: @escaping (Result<(items: [Item], nextCursor: String?, lastPage: Self), Failure>) -> Void
    ) {
        var items = cursor == nil ? [] : existing
        var ids = Set(items.map(\.id))
        var cursors = Set([cursor].compactMap { $0 })
        var target = cursor == nil ? existing.count : existing.count + 1
        var needsOverlap = cursor == nil && !existing.isEmpty
        let oldIDs = needsOverlap ? Set(existing.map(\.id)) : []

        func read(_ requested: String?) {
            fetch(requested) { result in
                switch result {
                case .failure(let error):
                    completion(.failure(error))
                case .success(let page):
                    for item in page.items where ids.insert(item.id).inserted {
                        if needsOverlap, oldIDs.contains(item.id),
                           let previous = existing.firstIndex(where: { $0.id == item.id }) {
                            // New head records should not displace previously visible tail rows.
                            target += max(0, items.count - previous)
                            needsOverlap = false
                        }
                        items.append(item)
                    }
                    let next = page.nextCursor.flatMap { !$0.isEmpty && cursors.insert($0).inserted ? $0 : nil }
                    if let next, items.count < max(1, target) {
                        read(next)
                    } else {
                        completion(.success((items, next, page)))
                    }
                }
            }
        }
        read(cursor)
    }
}

struct RemoteSessionListResponse: Decodable, Equatable, TaskHistoryPage {
    let items: [RemoteSessionSummary]
    let nextCursor: String?
    let serverTime: String

    // A grant can be revoked while the catalog request is in flight.
    func authorized(for devices: [RemoteDesktopDevice]?) -> Self {
        guard let devices else { return self }
        let readable = Set(devices.filter(\.hasReadAccess).map(\.deviceId))
        return Self(items: items.filter { readable.contains($0.deviceId) }, nextCursor: nextCursor, serverTime: serverTime)
    }
}

// Quarantine malformed summaries individually. A signed continuation is still
// valid even when an entire page contains no displayable rows.
private struct RemoteSummaryRow: Decodable {
    let value: RemoteSessionSummary?

    init(from decoder: Decoder) throws {
        value = try? RemoteSessionSummary(from: decoder)
    }
}

extension RemoteSessionListResponse {
    private enum Keys: CodingKey { case items, nextCursor, serverTime }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        let rows = try container.decode([RemoteSummaryRow].self, forKey: .items)
        items = rows.compactMap(\.value).filter { !$0.deviceId.isEmpty && !$0.sessionId.isEmpty }
        nextCursor = try container.decodeIfPresent(String.self, forKey: .nextCursor)
        serverTime = try container.decode(String.self, forKey: .serverTime)
        if items.count != rows.count {
            RemoteSyncDiagnostics.record("catalog_skipped_rows count=\(rows.count - items.count)")
        }
    }
}

struct RemoteSessionDeletionRequest: Codable, Equatable {
    let requestId: String
    let deviceId: String
    let expectedControlVersion: String
    let expectedDeletionGuard: String
    let expectedRunId: String?
    let action: String
}

struct RemoteSessionDeletionConfirmation: Codable, Equatable {
    let token: String
    let observedGuard: RemoteSessionDeletionGuard
    let requiredAction: String
    let expiresAt: String
}

struct RemoteSessionDeletionOperation: Codable, Equatable {
    let operationId: String
    let sessionId: String
    let deviceId: String
    let deletionVersion: String
    let stateVersion: String
    let state: String
    let reason: String?
    let action: String
    let canWithdraw: Bool
    let canConfirm: Bool
    let confirmation: RemoteSessionDeletionConfirmation?
    let createdAt: String?
    let updatedAt: String?
    let completedAt: String?
    let retryAfterMs: Int?

    var isTerminal: Bool { ["completed", "cancelled", "failed", "expired"].contains(state) }

    var needsReview: Bool {
        (state == "needs_confirmation" || state == "blocked") && (canWithdraw || canConfirm)
    }

    var pollDelay: TimeInterval {
        let passive = state == "blocked" || state == "needs_confirmation"
        return max(passive ? 30 : 1, Double(retryAfterMs ?? 5_000) / 1_000)
    }

    func currentConfirmation(at now: Date) -> RemoteSessionDeletionConfirmation? {
        guard state == "needs_confirmation" || (state == "blocked" && reason == "AUTHORIZATION_CHANGED"),
              canConfirm, let confirmation, !confirmation.token.isEmpty,
              ["delete", "stop_and_delete"].contains(confirmation.requiredAction),
              let expiry = RemoteCommandDate.date(confirmation.expiresAt), expiry > now else { return nil }
        return confirmation
    }

    func matchesReview(_ displayed: Self) -> Bool {
        operationId == displayed.operationId && sessionId == displayed.sessionId
            && deviceId == displayed.deviceId && stateVersion == displayed.stateVersion
            && state == displayed.state && confirmation == displayed.confirmation
            && canConfirm == displayed.canConfirm && canWithdraw == displayed.canWithdraw
    }
}

struct RemoteSessionDeletionPage: Decodable, Equatable {
    let items: [RemoteSessionDeletionOperation]
    let nextCursor: String?
    let serverTime: String

    func nextUnseenCursor(_ visited: inout Set<String>) -> String? {
        // At most 200 outstanding deletions per owner, even with one item per page.
        guard visited.count < 199, let nextCursor, !nextCursor.isEmpty,
              visited.insert(nextCursor).inserted else { return nil }
        return nextCursor
    }
}

struct RemoteSessionDeletionConfirmationRequest: Encodable, Equatable {
    let confirmationId: String
    let expectedStateVersion: String
    let confirmationToken: String
    let action: String
}

struct RemoteSessionDeletionWithdrawalRequest: Encodable, Equatable {
    let withdrawalId: String
    let expectedStateVersion: String
}

struct RemotePendingSessionDeletion: Codable, Equatable {
    let sessionId: String
    let request: RemoteSessionDeletionRequest
    var operation: RemoteSessionDeletionOperation?
    let createdAt: Date
    var updatedAt: Date
}

struct RemoteReplyContentReference: Codable, Equatable {
    let contentId: String
    let version: String
    let sizeBytes: String
    let sha256: String
    let format: String
}

struct RemoteContentDisplay: Codable, Equatable {
    let kind: String?
    let status: String?
    let mediaType: String?
    let taskId: String?
    let upstreamTaskId: String?
    let pollCount: Int?
    let progress: Double?
    let isMediaStatusPolling: Bool?
    let mode: String?
    let startedAt: Double?
    let completedAt: Double?
}

struct RemoteContentBlock: Codable, Equatable, Identifiable {
    let blockId: String?
    let type: String
    let text: String?
    let contentRef: RemoteReplyContentReference?
    let toolCallId: String?
    let toolName: String?
    let display: RemoteContentDisplay?
    let artifactId: String?
    let artifactVersion: String?
    let assetId: String?
    let assetVersion: String?
    let referenceMode: String?
    let version: String?
    let intent: String?
    let name: String?
    let mimeType: String?
    let sizeBytes: String?
    let availability: String?
    let reason: String?

    static let directoryMIMEType = "inode/directory"

    var isDesktopQuote: Bool { type == "text" && blockId?.hasPrefix("quote_") == true }

    var isDirectoryAttachment: Bool {
        mimeType?.lowercased() == Self.directoryMIMEType
    }

    var canLoadAttachmentImage: Bool {
        type == "attachment" && availability == "ready" && mimeType?.hasPrefix("image/") == true &&
            assetId?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }

    var userAttachmentIconStyle: ConversationArtifactIconStyle? {
        if isDirectoryAttachment { return nil }
        return ConversationArtifactDescriptor.describe(fileName: name ?? "", mimeType: mimeType).iconStyle
    }

    var id: String {
        blockId ?? [type, toolCallId, artifactId, name, text].compactMap { $0 }.joined(separator: ":")
    }

    func appending(_ suffix: String) -> RemoteContentBlock {
        RemoteContentBlock(
            blockId: blockId, type: type, text: (text ?? "") + suffix,
            contentRef: contentRef, toolCallId: toolCallId, toolName: toolName,
            display: display, artifactId: artifactId, artifactVersion: artifactVersion,
            assetId: assetId, assetVersion: assetVersion, referenceMode: referenceMode,
            version: version, intent: intent, name: name, mimeType: mimeType,
            sizeBytes: sizeBytes, availability: availability, reason: reason
        )
    }
}

struct RemotePreviewBundle: Codable, Equatable {
    let sizeBytes: String
    let sha256: String
}

enum RemoteArtifactRepresentation: String {
    case content
    case htmlBundle = "preview-bundle"
    case compatible = "compatible-preview"
}

struct RemoteCompatiblePreview: Codable, Equatable {
    let mimeType, sizeBytes, sha256: String
}

struct RemotePreviewOnly: Codable, Equatable {
    let originalName, originalSha256: String
}

struct RemoteArtifactVersion: Codable, Equatable, Identifiable {
    let artifactVersion: String
    let assetId: String
    let assetVersion: String
    let fileName: String?
    let mimeType: String
    let sizeBytes: String
    let sha256: String
    let publishedAt: String

    var previewBundle: RemotePreviewBundle? = nil
    var previewKind: String? = nil
    var compatiblePreview: RemoteCompatiblePreview? = nil
    var previewOnly: RemotePreviewOnly? = nil
    var originalAvailable: Bool? = nil
    var messageId: String? = nil

    var isPreviewOnly: Bool { originalAvailable == false && previewOnly != nil }

    var compatibleVersion: RemoteArtifactVersion? {
        guard let copy = compatiblePreview, !isPreviewOnly else { return nil }
        let ext: String
        switch (mimeType.lowercased(), copy.mimeType.lowercased()) {
        case ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/pdf"),
             ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/pdf"),
             ("application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/pdf"):
            guard originalAvailable != false, let size = Int64(copy.sizeBytes), (1...30 * 1024 * 1024).contains(size),
                  copy.sha256.utf8.count == 64, copy.sha256.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
            ext = "pdf"
        case ("image/bmp", "image/png"), ("image/avif", "image/png"): ext = "png"
        case ("video/mp4", "video/mp4"), ("video/quicktime", "video/mp4"), ("video/webm", "video/mp4"): ext = "mp4"
        default: return nil
        }
        return RemoteArtifactVersion(artifactVersion: artifactVersion, assetId: assetId, assetVersion: assetVersion,
            fileName: ((fileName ?? "preview") as NSString).deletingPathExtension + "." + ext,
            mimeType: copy.mimeType, sizeBytes: copy.sizeBytes, sha256: copy.sha256, publishedAt: publishedAt)
    }

    var id: String { artifactVersion }

    var validatedSize: Int64? {
        guard let value = Int64(sizeBytes), value > 0 else { return nil }
        return value
    }

    var hasValidDigest: Bool {
        sha256.count == 64 && sha256.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0)
        }
    }
}

/// Only explicit public image blocks participate, in transcript order. File
/// paths, links and tool output are never gallery sources.
struct RemoteConversationImage: Identifiable, Equatable {
    let messageId: String
    let block: RemoteContentBlock

    var id: [String] { Self.key(block) }
    static func key(_ block: RemoteContentBlock) -> [String] {
        if block.type == "attachment" { return ["attachment", block.assetId ?? "", block.version ?? ""] }
        return ["artifact", block.artifactId ?? "", block.referenceMode == "pinned" ? block.artifactVersion ?? "" : "latest"]
    }

    static func pages(_ messages: [RemoteMessageItem], allowsAttachments: Bool, allowsArtifacts: Bool) -> [Self] {
        var seen = Set<[String]>()
        var pages: [Self] = []
        for item in messages {
            guard case .message(let message) = item, message.status == "complete" else { continue }
            for block in message.blocks where block.availability == "ready" {
                guard block.mimeType?.lowercased().hasPrefix("image/") == true else { continue }
                let eligible = (message.role == "user" && block.type == "attachment" && allowsAttachments)
                    || (message.role == "assistant" && block.type == "artifact" && allowsArtifacts)
                let key = Self.key(block)
                guard eligible, !key.contains(""), seen.insert(key).inserted else { continue }
                pages.append(Self(messageId: message.messageId, block: block))
            }
        }
        return pages
    }
}

struct ConversationArtifactPreviewItem: Identifiable, Equatable {
    let id = UUID()
    let url: URL
    let name: String
    let mimeType: String?
    let sizeBytes: Int64?

    var galleryKey: [String]?
    var videoHistoryKey: String?
    var previewKind: String?
    var isPreviewOnly = false
    var isDownloadOnly = false
    var representationName: String?
    var loadOriginal: ((@escaping (Result<URL, Error>) -> Void) -> Void)?

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }

    init(file: RemoteDownloadedArtifact) {
        let copy = file.loadOriginal == nil ? nil : file.version.compatibleVersion
        self.init(url: file.url, name: file.name, mimeType: copy?.mimeType ?? file.version.mimeType,
                  sizeBytes: copy?.validatedSize ?? file.version.validatedSize)
        representationName = copy?.fileName
        previewKind = file.version.previewKind
        isPreviewOnly = file.version.isPreviewOnly
        loadOriginal = file.loadOriginal
    }

    func prepareExport(_ completion: @escaping (Result<ConversationPreparedArtifactExport, Error>) -> Void) {
        let fileName = isPreviewOnly ? ConversationArtifactFileExporter.previewCopyName(name) : name
        let prepare: (URL) -> Void = { ConversationArtifactFileExporter.prepare(url: $0, name: fileName, completion: completion) }
        if let loadOriginal {
            loadOriginal { result in
                switch result {
                case .success(let original): prepare(original)
                case .failure(let error): completion(.failure(error))
                }
            }
        } else {
            prepare(url)
        }
    }

    init(url: URL, name: String, mimeType: String? = nil, sizeBytes: Int64? = nil, videoHistoryKey: String? = nil) {
        self.videoHistoryKey = videoHistoryKey
        self.url = url
        self.name = name
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
    }

    var descriptor: ConversationArtifactDescriptor {
        var result = ConversationArtifactDescriptor.describe(fileName: representationName ?? name,
                                                             mimeType: mimeType, previewKind: previewKind)
        if isDownloadOnly { result.previewMode = .exportOnly }
        return result
    }

    var resolvedFileSize: Int64? {
        if let sizeBytes, sizeBytes > 0 { return sizeBytes }
        if let value = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, value > 0 {
            return Int64(value)
        }
        return nil
    }
}

struct ConversationPreparedArtifactExport: Identifiable {
    let id = UUID()
    let url: URL
    let directory: URL
}

enum ConversationArtifactFileExporter {
    static func previewCopyName(_ name: String) -> String {
        let file = (name as NSString).lastPathComponent as NSString
        let ext = file.pathExtension
        let suffix = " (" + L10n.text("artifact.preview.copyOnly") + ")" + (ext.isEmpty ? "" : "." + ext)
        var remaining = 255 - suffix.utf8.count
        let stem = file.deletingPathExtension.prefix { character in
            remaining -= character.utf8.count
            return remaining >= 0
        }
        return String(stem) + suffix
    }

    static func prepare(
        url: URL,
        name: String,
        completion: @escaping (Result<ConversationPreparedArtifactExport, Error>) -> Void
    ) {
        let bundleEntry = RemoteHTMLPreview.isBundleEntry(url) && RemoteHTMLPreview.validEntryName(url.lastPathComponent)
        let source = bundleEntry ? url.deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(RemoteArtifactFileStore.previewArchiveFilename) : url
        let fileName = bundleEntry ? url.deletingPathExtension().lastPathComponent + ".zip" : (name as NSString).lastPathComponent
        let safeName = fileName.isEmpty || fileName == "." || fileName == ".." ? "artifact" : fileName
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let directory = FileManager.default.temporaryDirectory
                    .appendingPathComponent("artifact-export-\(UUID().uuidString)", isDirectory: true)
                StorageMaintenance.shared.protect(directory)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let destination = directory.appendingPathComponent(safeName)
                do {
                    try FileManager.default.copyItem(at: source, to: destination)
                } catch {
                    try? FileManager.default.removeItem(at: directory)
                    throw error
                }
                DispatchQueue.main.async {
                    completion(.success(ConversationPreparedArtifactExport(url: destination, directory: directory)))
                }
            } catch {
                DispatchQueue.main.async {
                    completion(.failure(error))
                }
            }
        }
    }
}

enum RemoteArtifactPurpose { case content, preview, export }

/// Keep the downloaded bytes paired with the version that supplied them.
struct RemoteDownloadedArtifact {
    var loadOriginal: ((@escaping (Result<URL, Error>) -> Void) -> Void)?
    let url: URL
    let name: String
    let version: RemoteArtifactVersion

    init(url: URL, version: RemoteArtifactVersion, artifactName: String, pinnedName: String? = nil) {
        self.url = url
        self.version = version
        self.name = version.fileName ?? pinnedName ?? artifactName
    }
}

struct RemoteArtifact: Codable, Equatable, Identifiable {
    let artifactId: String
    let sessionId: String
    let name: String
    let revision: String
    let latestVersion: String?
    let lastCaptureSequence: String?
    let availability: String
    let syncState: String
    let reason: String?
    let latest: RemoteArtifactVersion?
    let pendingArtifactVersion: String?
    let selectedVersion: RemoteArtifactVersion?
    let updatedAt: String
    var localArtifactId: String? = nil

    var id: String { artifactId }

    func selected(requestedVersion: String?) -> RemoteArtifactVersion? {
        if let requestedVersion = requestedVersion {
            guard selectedVersion?.artifactVersion == requestedVersion else { return nil }
            return selectedVersion
        }
        return latest
    }

    /// Resolves the live session manifest corresponding to a message artifact block.
    /// Matches server `artifactId` first, then falls back to `localArtifactId` for
    /// unpublished placeholders emitted before desktop persisted the server UUID.
    static func matchingManifest(
        for block: RemoteContentBlock,
        sessionId: String,
        in manifests: [RemoteArtifact]
    ) -> RemoteArtifact? {
        guard let blockId = block.artifactId, !blockId.isEmpty else { return nil }
        if let direct = manifests.first(where: { $0.sessionId == sessionId && $0.artifactId == blockId }) {
            return direct
        }
        guard block.availability != "ready" else { return nil }
        return manifests.first(where: { $0.sessionId == sessionId && $0.localArtifactId == blockId })
    }

    /// Whether a live server manifest can promote an unpublished placeholder block
    /// to ready/openable before desktop's second `message.upsert` arrives.
    func canPromotePlaceholder(_ block: RemoteContentBlock, inMessageIDs messageIDs: Set<String>) -> Bool {
        let normalizedReason = block.reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isPendingOrEmptyReason = normalizedReason == nil
            || normalizedReason == ""
            || normalizedReason == "upload_pending"
            || normalizedReason == "sync_pending"
        guard block.availability != "ready",
              isPendingOrEmptyReason,
              availability == "ready",
              let latest = latest,
              let latestMessageId = latest.messageId,
              !latestMessageId.isEmpty,
              messageIDs.contains(latestMessageId) else {
            return false
        }
        return true
    }
}

struct RemoteArtifactPage: Codable, Equatable {
    let items: [RemoteArtifact]
    let nextCursor: String?
    let snapshotRevision: String
}

struct RemoteArtifactChanged: Codable, Equatable {
    let sessionId: String
    let artifactId: String
    let revision: String
    let latestVersion: String?
    let syncState: String
}

enum RemoteArtifactTransferState: Equatable {
    case downloading(receivedBytes: Int64, totalBytes: Int64)
    case ready(URL)
    case failed(String)
}

enum ConversationAttachmentLayout {
    // Group by preview eligibility so images keep their slots as downloads finish out of order.
    static func groups<Item>(_ files: [Item], isImage: (Item) -> Bool) -> [ArraySlice<Item>] {
        var remaining = files[...]
        var groups: [ArraySlice<Item>] = []
        while let first = remaining.first {
            let group = isImage(first) ? remaining.prefix(while: isImage) : remaining.prefix(1)
            groups.append(group)
            remaining = remaining.dropFirst(group.count)
        }
        return groups
    }

    static func columns(for count: Int) -> Int {
        count == 2 || count == 4 ? 2 : 3
    }
}

struct RemoteMessage: Codable, Equatable, Identifiable {
    let messageId: String
    let ordinal: String
    let revision: String
    let runId: String?
    let commandId: String?
    let role: String
    let status: String
    let createdAt: String
    let projectionVersion: Int?
    let displayOrdinal: String?
    let blocks: [RemoteContentBlock]
    let contentState: String
    let contentUnavailableReason: String?
    let preview: String
    let originalContentBytes: String?
    let inputModel: RemoteInputModel?

    var turnUsage: RemoteTurnUsage? = nil

    var id: String { messageId }
    var effectiveDisplayOrdinal: String { displayOrdinal ?? ordinal }

    var userAttachmentGroups: [ArraySlice<RemoteContentBlock>] {
        let attachments = blocks.filter { $0.type == "attachment" || $0.type == "artifact" }
        return ConversationAttachmentLayout.groups(attachments, isImage: \.canLoadAttachmentImage)
    }

    func applying(delta: RemoteMessageDelta, blocks: [RemoteContentBlock]) -> RemoteMessage {
        RemoteMessage(
            messageId: messageId, ordinal: ordinal, revision: delta.revision,
            runId: runId, commandId: commandId, role: role,
            status: delta.status ?? status, createdAt: createdAt,
            projectionVersion: projectionVersion,
            displayOrdinal: delta.displayOrdinal ?? displayOrdinal,
            blocks: blocks, contentState: contentState,
            contentUnavailableReason: contentUnavailableReason,
            preview: delta.preview ?? preview,
            originalContentBytes: delta.originalContentBytes ?? originalContentBytes,
            inputModel: inputModel, turnUsage: turnUsage
        )
    }
}

struct RemoteModelInputCapabilities: Codable, Equatable {
    let text: Bool
    let image: Bool
    let toolCalling: Bool
}

struct RemoteModelThinking: Codable, Equatable {
    let options: [String]
    let `default`: String?

    var enabledOptions: [String] { options.filter { $0 != "off" } }
    var supportsToggle: Bool { options.contains("off") && !enabledOptions.isEmpty }

    func effectiveLevel(selected: String?) -> String? {
        let value = selected ?? `default`
        return value.flatMap { options.contains($0) ? $0 : nil } ?? options.first
    }

    var preferredEnabledLevel: String? {
        if let value = `default`, value != "off", enabledOptions.contains(value) { return value }
        return enabledOptions.first
    }
}

enum RemoteModelSource: String, Codable {
    case subscription
    case custom
}

struct RemoteModelCatalogItem: Codable, Equatable, Identifiable {
    let modelRef: String
    let version: String
    let source: RemoteModelSource
    let displayName: String
    let providerLabel: String?
    let available: Bool
    let unavailableReason: String?
    let inputCapabilities: RemoteModelInputCapabilities
    let thinking: RemoteModelThinking
    // Optional presentation metadata; selection and execution still use modelRef/version.
    var modelId: String? = nil

    var id: String { modelRef + "@" + version }

    // Permission-denied plan models remain discoverable without becoming selectable.
    // Other failures (unsupported runtime, missing configuration, etc.) stay hidden.
    var isSubscriptionLocked: Bool {
        source == .subscription && !available && unavailableReason == "PERMISSION_DENIED"
    }

    var isVisibleInPicker: Bool { available || isSubscriptionLocked }
}

struct RemoteModelCatalog: Codable, Equatable {
    let deviceId: String
    let catalogVersion: String
    let lastPublicationId: String?
    let syncStatus: String
    let syncedAt: String?
    let items: [RemoteModelCatalogItem]
    let serverTime: String

    func hasSameContent(as other: RemoteModelCatalog) -> Bool {
        deviceId == other.deviceId
            && catalogVersion == other.catalogVersion
            && lastPublicationId == other.lastPublicationId
            && syncStatus == other.syncStatus
            && items == other.items
    }
}

/// Tracks only submitted model drafts. Later edits invalidate the submission so
/// an old command can never consume a new selection, even when its value matches.
struct RemoteSessionModelDraftSubmissions {
    private struct Submission {
        let preparationId: String
        let inputVersion: String
        let modelRef: String
        let thinkingLevel: String?
        var commandId: String?
        var applied = false
    }

    private var submissions: [String: Submission] = [:]

    mutating func selectionChanged(sessionId: String) {
        submissions.removeValue(forKey: sessionId)
    }

    mutating func begin(_ request: RemoteInputPreparationRequest) {
        guard request.purpose == "send_message", let sessionId = request.sessionId,
              let version = request.expectedInputVersion,
              request.input.model.mode == .selected,
              let modelRef = request.input.model.modelRef else { return }
        submissions[sessionId] = Submission(
            preparationId: request.preparationId, inputVersion: version,
            modelRef: modelRef, thinkingLevel: request.input.options.thinkingLevel
        )
    }

    mutating func bind(preparationId: String, commandId: String) {
        guard let sessionId = submissions.first(where: { $0.value.preparationId == preparationId })?.key else { return }
        submissions[sessionId]?.commandId = commandId
    }

    mutating func observe(commandId: String, status: RemoteLocalCommandStatus) {
        guard let sessionId = submissions.first(where: { $0.value.commandId == commandId })?.key else { return }
        if status == .applied {
            submissions[sessionId]?.applied = true
        } else if status == .rejected || status == .expired {
            submissions.removeValue(forKey: sessionId)
        }
    }

    mutating func consumeIfSynced(
        sessionId: String, inputVersion: String?, inputModel: RemoteInputModel?,
        userCommandIds: Set<String>
    ) -> Bool {
        guard let submission = submissions[sessionId], let commandId = submission.commandId,
              submission.applied || userCommandIds.contains(commandId),
              let version = inputVersion, let model = inputModel else { return false }
        let order = RemoteDecimalString.compare(version, submission.inputVersion)
        // A newer selection can already have arrived from the desktop. Follow it,
        // but do not fall back to a stale pre-send snapshot while awaiting sync.
        guard order == .orderedDescending || (order == .orderedSame
            && model.modelRef == submission.modelRef
            && (model.thinkingLevel ?? "") == (submission.thinkingLevel ?? "")) else { return false }
        submissions.removeValue(forKey: sessionId)
        return true
    }
}

/// Ephemeral presentation state owned by one conversation screen; never persisted or sent.
struct RemoteLocalModelChanges {
    struct Selection: Equatable {
        let modelRef: String
        let source: String
        let name: String

        func matches(_ other: Selection) -> Bool {
            modelRef == other.modelRef && source == other.source
        }
    }

    struct Notice: Identifiable {
        let id: UUID
        let previous: Selection
        let next: Selection
        let afterOrdinal: String
        let latestUserID: String?
    }

    private(set) var notices: [Notice] = []
    private var pendingID: UUID?

    private func pendingNotice(latestUserID: String?) -> Notice? {
        guard let last = notices.last, last.id == pendingID, last.latestUserID == latestUserID else { return nil }
        return last
    }

    /// Before the next send, the cache still belongs to the first model in a series of edits.
    func cachedModelRequiringConfirmation(
        previous: Selection, next: Selection, latestUserID: String?, hasEarlierMessages: Bool
    ) -> Selection? {
        guard latestUserID != nil || hasEarlierMessages, !previous.matches(next) else { return nil }
        let cached = pendingNotice(latestUserID: latestUserID)?.previous ?? previous
        return cached.matches(next) ? nil : cached
    }

    mutating func record(previous: Selection, next: Selection, afterOrdinal: String, latestUserID: String?) -> UUID? {
        guard !previous.matches(next) else { return nil }
        var original = previous
        var anchor = afterOrdinal
        if let last = pendingNotice(latestUserID: latestUserID) {
            original = last.previous
            anchor = last.afterOrdinal
            notices.removeLast()
        }
        pendingID = nil
        guard !original.matches(next) else { return nil }
        let notice = Notice(id: UUID(), previous: original, next: next,
                            afterOrdinal: anchor, latestUserID: latestUserID)
        notices.append(notice)
        pendingID = notice.id
        return notice.id
    }

    mutating func seal() { pendingID = nil }
}

enum RemoteInputModelSelection {
    struct CreateResolution: Equatable {
        enum Source: Equatable {
            case explicit
            case inheritAgent
            case fallback
        }

        let model: RemoteModelCatalogItem
        let source: Source
        let thinkingLevel: String?
    }

    enum CreateModelPresentation: Equatable {
        case model(CreateResolution)
        case loading
        case selectModel
        case unavailable

        var resolution: CreateResolution? {
            if case .model(let resolution) = self { return resolution }
            return nil
        }

        var isLoading: Bool { self == .loading }
    }

    static func catalogModels(
        modelCatalog: RemoteModelCatalog?,
        inputCapabilities: RemoteInputCapabilities?
    ) -> [RemoteModelCatalogItem] {
        if let catalog = modelCatalog, catalog.syncStatus == "ready" || !catalog.items.isEmpty {
            return catalog.items
        }
        return inputCapabilities?.models ?? []
    }

    static func createModelPresentation(
        supportsInputV2: Bool,
        isLoadingInputCapabilities: Bool,
        isAwaitingBootstrap: Bool,
        isNetworkAvailable: Bool,
        deviceAdvertisesInputV2: Bool,
        hasInputCapabilities: Bool,
        hasInputMetadataError: Bool,
        isLoadingModels: Bool,
        isLoadingAgents: Bool,
        selectedKey: String,
        hasReadyAgentCatalog: Bool,
        resolution: CreateResolution?
    ) -> CreateModelPresentation {
        if supportsInputV2 {
            let awaitingAgentDefault = selectedKey == "__inherit_agent__"
                && !hasReadyAgentCatalog
                && isLoadingAgents
            if awaitingAgentDefault {
                return .loading
            }
            if let resolution {
                return .model(resolution)
            }
            if isLoadingModels {
                return .loading
            }
            return .selectModel
        }
        if isLoadingInputCapabilities {
            return .loading
        }
        if !hasInputCapabilities && !hasInputMetadataError
            && isNetworkAvailable && isAwaitingBootstrap && deviceAdvertisesInputV2 {
            return .loading
        }
        return .unavailable
    }

    static func fastFallbackModel(in models: [RemoteModelCatalogItem]) -> RemoteModelCatalogItem? {
        let subscriptionAvailable = models.filter { $0.available && $0.source == .subscription }
        if let preset = subscriptionAvailable.first(where: { $0.modelId == "yd-fast" }) {
            return preset
        }
        return subscriptionAvailable.first {
            let name = $0.displayName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return name == "快速" || name == "fast"
        }
    }

    private static func exactAgentDefaultModel(
        agentDefault: RemoteAgentDefaultInput?,
        models: [RemoteModelCatalogItem]
    ) -> RemoteModelCatalogItem? {
        guard let modelRef = agentDefault?.modelRef, !modelRef.isEmpty,
              let version = agentDefault?.modelVersion, !version.isEmpty else { return nil }
        return models.first {
            $0.modelRef == modelRef && $0.version == version && $0.available
        }
    }

    private static func resolvedAgentDefaultModel(
        agentDefault: RemoteAgentDefaultInput?,
        models: [RemoteModelCatalogItem]
    ) -> RemoteModelCatalogItem? {
        if let exact = exactAgentDefaultModel(agentDefault: agentDefault, models: models) {
            return exact
        }
        guard let modelRef = agentDefault?.modelRef, !modelRef.isEmpty else { return nil }
        let version = agentDefault?.modelVersion
        return models.first {
            guard $0.modelRef == modelRef && $0.available else { return false }
            guard let version, !version.isEmpty else { return true }
            if let order = RemoteDecimalString.compare($0.version, version) {
                return order != .orderedAscending
            }
            return $0.version == version
        }
    }

    private static func validatedThinkingLevel(
        _ raw: String?, for model: RemoteModelCatalogItem
    ) -> String? {
        guard let level = raw, !level.isEmpty, model.thinking.options.contains(level) else {
            return nil
        }
        return level
    }

    static func resolveCreateModel(
        selectedKey: String,
        agentDefault: RemoteAgentDefaultInput?,
        mainAgentDefault: RemoteAgentDefaultInput? = nil,
        models: [RemoteModelCatalogItem]
    ) -> CreateResolution? {
        if selectedKey != "__inherit_agent__" {
            guard let model = models.first(where: { $0.id == selectedKey && $0.available }) else {
                return nil
            }
            return CreateResolution(model: model, source: .explicit, thinkingLevel: nil)
        }
        if let exact = exactAgentDefaultModel(agentDefault: agentDefault, models: models) {
            return CreateResolution(
                model: exact,
                source: .inheritAgent,
                thinkingLevel: validatedThinkingLevel(agentDefault?.thinkingLevel, for: exact)
            )
        }
        if let updated = resolvedAgentDefaultModel(agentDefault: agentDefault, models: models) {
            return CreateResolution(
                model: updated,
                source: .fallback,
                thinkingLevel: validatedThinkingLevel(agentDefault?.thinkingLevel, for: updated)
            )
        }
        if let main = resolvedAgentDefaultModel(agentDefault: mainAgentDefault, models: models) {
            return CreateResolution(
                model: main,
                source: .fallback,
                thinkingLevel: validatedThinkingLevel(mainAgentDefault?.thinkingLevel, for: main)
            )
        }
        if let fast = fastFallbackModel(in: models) {
            return CreateResolution(model: fast, source: .fallback, thinkingLevel: nil)
        }
        return nil
    }

    static func effectiveCreateModel(
        selectedKey: String,
        agentDefault: RemoteAgentDefaultInput?,
        mainAgentDefault: RemoteAgentDefaultInput? = nil,
        models: [RemoteModelCatalogItem]
    ) -> RemoteModelCatalogItem? {
        resolveCreateModel(
            selectedKey: selectedKey,
            agentDefault: agentDefault,
            mainAgentDefault: mainAgentDefault,
            models: models
        )?.model
    }

    static func createPreparation(
        resolution: CreateResolution,
        selectedThinking: String?,
        models: [RemoteModelCatalogItem]
    ) throws -> (model: RemotePreparationModel, thinking: String?) {
        switch resolution.source {
        case .inheritAgent:
            return try preparation(
                selectedKey: "__inherit_agent__", create: true, thinking: nil, models: models
            )
        case .fallback:
            return try preparation(
                selectedKey: resolution.model.id, create: true,
                thinking: resolution.thinkingLevel, models: models
            )
        case .explicit:
            return try preparation(
                selectedKey: resolution.model.id, create: true,
                thinking: selectedThinking, models: models
            )
        }
    }

    static func effectiveSessionModel(
        selectedKey: String,
        sessionModel: RemoteInputModel?,
        models: [RemoteModelCatalogItem]
    ) -> RemoteModelCatalogItem? {
        if selectedKey != "__keep_session__" {
            return models.first { $0.id == selectedKey && $0.available }
        }
        guard let sessionModel else { return nil }
        return models.first {
            $0.modelRef == sessionModel.modelRef
                && $0.source.rawValue == sessionModel.source
                && RemoteDecimalString.compare($0.version, sessionModel.version) != .orderedAscending
                && $0.available
        }
    }

    /// Current catalog capabilities may advance for keep_session. Explicit choices
    /// remain pinned; never substitute another model after a catalog refresh.
    static func preparation(
        selectedKey: String, create: Bool, thinking: String?, models: [RemoteModelCatalogItem]
    ) throws -> (model: RemotePreparationModel, thinking: String?) {
        if selectedKey == "__inherit_agent__", create {
            return (RemotePreparationModel(mode: .inheritAgent), nil)
        }
        if selectedKey == "__keep_session__", !create {
            return (RemotePreparationModel(mode: .keepSession), nil)
        }
        guard let model = models.first(where: { $0.id == selectedKey && $0.available }) else {
            throw RemoteInputSelectionError.modelUnavailable
        }
        let level = thinking.flatMap { $0.isEmpty ? nil : $0 }
        if let level, !model.thinking.options.contains(level) {
            throw RemoteInputSelectionError.thinkingUnavailable
        }
        return (RemotePreparationModel(mode: .selected, modelRef: model.modelRef,
                                       expectedVersion: model.version), level)
    }
}

enum RemoteInputSelectionError: LocalizedError {
    case modelUnavailable, thinkingUnavailable
    var errorDescription: String? {
        L10n.text(self == .modelUnavailable ? "remote.model.selection_changed" : "remote.model.thinking_changed")
    }
}

enum RemoteCatalogConflict: Equatable {
    case agent, model

    static func resolve(code: Int?, reason: String?) -> Self? {
        switch code {
        case 47028, 47029: return .agent
        case 47042: return .model
        default:
            switch reason {
            case "AGENT_VERSION_CONFLICT", "AGENT_UNAVAILABLE": return .agent
            case "MODEL_VERSION_CONFLICT", "MODEL_UNAVAILABLE": return .model
            default: return nil
            }
        }
    }

    static func resolve(_ error: Error) -> Self? {
        guard case let RemoteAPIError.server(status, code, _, details) = error,
              (400..<500).contains(status), status != 408, status != 429 else { return nil }
        return resolve(code: code, reason: details?.reason)
    }

    var message: String {
        RemoteInputPreparationFailure.message(for: self == .agent ? "AGENT_UNAVAILABLE" : "MODEL_UNAVAILABLE")
    }
}

enum RemoteInputPreparationFailure {
    static let versionConflict = "INPUT_VERSION_CONFLICT"

    static func message(for reason: String?) -> String {
        switch reason {
        case "AGENT_VERSION_CONFLICT", "AGENT_UNAVAILABLE":
            return L10n.source("当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。")
        case "MODEL_VERSION_CONFLICT", "MODEL_UNAVAILABLE":
            return L10n.source("所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。")
        case "INPUT_UNSUPPORTED":
            return L10n.source("当前模型或输入格式不受支持，请更换模型或移除附件后重试。")
        case "ASSET_NOT_READY":
            return L10n.source("附件尚未准备完成，请确认电脑在线后重试。")
        case "ASSET_UNAVAILABLE":
            return L10n.source("电脑端未能读取或验证附件，请确认电脑在线后重试。")
        case "ATTACHMENT_INVALID":
            return L10n.source("附件格式或内容无法处理，请更换附件后重试。")
        case "WORKSPACE_UNAVAILABLE":
            return L10n.source("电脑上的工作区当前不可用，请回电脑检查后重试。")
        case versionConflict:
            return L10n.source("会话内容已更新，正在同步最新状态，请稍后重试。")
        case "PREPARATION_FAILED":
            return L10n.source("电脑端准备输入失败，请检查电脑状态后重试。")
        case .some(let value) where !value.isEmpty:
            return L10n.source("输入准备失败，请重试。")
        default:
            return L10n.source("输入准备失败，请重试。")
        }
    }
}

struct RemoteInputPurposeCapability: Codable, Equatable {
    let supported: Bool
    let available: Bool
}

struct RemoteInputPurposes: Codable, Equatable {
    let createSession: RemoteInputPurposeCapability
    let sendMessage: RemoteInputPurposeCapability

    private enum CodingKeys: String, CodingKey {
        case createSession = "create_session"
        case sendMessage = "send_message"
    }
}

struct RemoteInputFeatures: Codable, Equatable {
    let textInput: Bool
    let fileUpload: Bool
    let agentSelection: Bool
    let modelSelection: Bool
    let workspaceSelection: Bool
    let expertSuiteSelection: Bool
    let generationModelSelection: Bool
}

struct RemoteInputAttachmentLimits: Codable, Equatable {
    let maxCount: Int?
    let partBytes: String?
    let maxFileBytes: String?
    let maxTotalUploadBytes: String?
    let supportedImageMimeTypes: [String]?
    let maxImageFrameBytes: String?
    let imageFrameEncoding: String?
}

struct RemoteInputLimits: Codable, Equatable {
    let maxTextBytes: Int
    let maxAttachments: Int
    let preparationLifetimeSeconds: Int
    let readyLifetimeSeconds: Int
    let claimLeaseSeconds: Int
    let attachments: RemoteInputAttachmentLimits?
}

struct RemoteInputCapabilities: Codable, Equatable {
    let deviceId: String
    let inputSchemaVersions: [Int]
    let modelCatalogVersion: String
    let capabilities: [String]
    let purposes: RemoteInputPurposes
    let features: RemoteInputFeatures
    let limits: RemoteInputLimits
    let models: [RemoteModelCatalogItem]
    let serverTime: String

    func hasSameContent(as other: RemoteInputCapabilities) -> Bool {
        deviceId == other.deviceId
            && inputSchemaVersions == other.inputSchemaVersions
            && modelCatalogVersion == other.modelCatalogVersion
            && capabilities == other.capabilities
            && purposes == other.purposes
            && features == other.features
            && limits == other.limits
            && models == other.models
    }
}

enum RemoteInputModelMode: String, Codable {
    case selected
    case inheritAgent = "inherit_agent"
    case keepSession = "keep_session"
}

struct RemotePreparationModel: Codable, Equatable {
    let mode: RemoteInputModelMode
    let modelRef: String?
    let expectedVersion: String?

    init(mode: RemoteInputModelMode, modelRef: String? = nil, expectedVersion: String? = nil) {
        self.mode = mode
        self.modelRef = modelRef
        self.expectedVersion = expectedVersion
    }
}

struct RemotePreparationAgent: Codable, Equatable {
    let agentId: String
    let expectedVersion: String
}

struct RemotePreparationOptions: Codable, Equatable {
    let thinkingLevel: String?
}

enum RemotePreparationAttachmentIntent: String, Codable {
    case file
    case image
}

struct RemotePreparationAttachment: Codable, Equatable {
    let kind: String
    let assetId: String
    let version: String
    let intent: RemotePreparationAttachmentIntent

    init(assetId: String, version: String, intent: RemotePreparationAttachmentIntent) {
        self.kind = "uploaded_asset"
        self.assetId = assetId
        self.version = version
        self.intent = intent
    }
}

struct RemotePreparationInput: Codable, Equatable {
    let text: String
    let agent: RemotePreparationAgent?
    let model: RemotePreparationModel
    let options: RemotePreparationOptions
    let attachments: [RemotePreparationAttachment]
}

struct RemoteFilePolicyFeatures: Codable, Equatable {
    var htmlPreviewBundle: Bool? = nil
    let inputUpload: Bool
    let desktopInputSync: Bool
    let artifactPublish: Bool
    let artifactDownload: Bool
}

struct RemoteFilePolicyType: Codable, Equatable {
    let category: String
    let extensions: [String]
    let maxFileBytes: String
    let inputAllowed: Bool
    let artifactAutoSync: Bool

    func permitsMobileDraft(extension ext: String, mime: String) -> Bool {
        let ext = ext.lowercased()
        guard inputAllowed, !ext.isEmpty, !["html", "htm"].contains(ext),
              extensions.contains(where: { $0.lowercased() == ext }) else { return false }
        guard ext == "zip" else { return true }
        return ["application/zip", "application/octet-stream", "application/x-zip", "application/x-zip-compressed"]
            .contains(mime.lowercased())
    }
}

struct RemoteFilePolicyLimits: Codable, Equatable {
    let partBytes: String
    let maxInputCount: Int
    let maxInputBytes: String
    let maxImageBytes: String
    let maxImageFrameBytes: String
    let maxTaskArtifactCount: Int
    let maxTaskArtifactBytes: String
    let maxAccountStoredBytes: String
    let maxAccountAssetCount: Int
    let maxUnboundBytes: String
    let dailyUploadBytes: String
    let dailyDownloadBytes: String
}

struct RemoteFilePolicyUsage: Codable, Equatable {
    let storedBytes: String
    let reservedBytes: String
    let unboundBytes: String?
    let assetCount: Int?
    let uploadRemainingBytes: String
    let downloadRemainingBytes: String
}

struct RemoteFilePolicy: Codable, Equatable {
    let policyVersion: String
    let features: RemoteFilePolicyFeatures
    let types: [RemoteFilePolicyType]
    let limits: RemoteFilePolicyLimits
    let usage: RemoteFilePolicyUsage
    let resetAt: String
    let serverTime: String

    func hasSameContent(as other: RemoteFilePolicy) -> Bool {
        policyVersion == other.policyVersion
            && features == other.features
            && types == other.types
            && limits == other.limits
            && usage == other.usage
            && resetAt == other.resetAt
    }
}

struct RemoteInputAssetCreateRequest: Codable, Equatable {
    let uploadRequestId: String
    let source: String
    let draftId: String
    let fileName: String
    let mimeType: String
    let sizeBytes: String
    let sha256: String

    init(uploadRequestId: String, draftId: String, fileName: String,
         mimeType: String, sizeBytes: String, sha256: String) {
        self.uploadRequestId = uploadRequestId
        self.source = "mobile_draft"
        self.draftId = draftId
        self.fileName = fileName
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
        self.sha256 = sha256
    }
}

struct RemoteInputAssetReceipt: Codable, Equatable {
    let assetId: String
    let version: String
    let fileName: String
    let mimeType: String
    let sizeBytes: String
    let sha256: String
    let status: String
    let statusVersion: String
    let expiresAt: String
    let serverTime: String
    let partBytes: String
    let partCount: Int
    let completedParts: [Int]

    func recordingCompletedPart(_ partNo: Int) -> RemoteInputAssetReceipt {
        RemoteInputAssetReceipt(
            assetId: assetId, version: version, fileName: fileName, mimeType: mimeType,
            sizeBytes: sizeBytes, sha256: sha256, status: status,
            statusVersion: statusVersion, expiresAt: expiresAt, serverTime: serverTime,
            partBytes: partBytes, partCount: partCount,
            completedParts: Array(Set(completedParts + [partNo])).sorted()
        )
    }
}

/// Authoritative metadata returned when an input asset is read through a real message context.
struct RemoteInputAssetMetadata: Codable, Equatable {
    let assetId: String
    let version: String
    let fileName: String
    let mimeType: String
    let sizeBytes: String
    let sha256: String
    let status: String
    let statusVersion: String
    let expiresAt: String
    let serverTime: String

    var validatedSize: Int64? {
        guard let value = Int64(sizeBytes), value > 0 else { return nil }
        return value
    }

    var hasValidDigest: Bool {
        sha256.count == 64 && sha256.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0)
        }
    }
}

struct RemoteInputAssetPartReceipt: Codable, Equatable {
    let assetId: String
    let partNo: Int
    let status: String
    let sha256: String
    let sizeBytes: String
}

struct RemoteInputAssetCompleteRequest: Codable, Equatable {
    let sha256: String
}

struct RemoteUploadAttachment: Equatable {
    let fileName: String
    let mimeType: String
    let intent: RemotePreparationAttachmentIntent
    let sizeBytes: Int64
    let sha256: String
    private let storage: Storage

    private enum Storage: Equatable {
        case data(Data)
        case stagedFile(URL)
    }

    init(fileName: String, mimeType: String, data: Data, intent: RemotePreparationAttachmentIntent) {
        self.fileName = fileName
        self.mimeType = mimeType
        self.intent = intent
        self.sizeBytes = Int64(data.count)
        self.sha256 = Self.hash(data)
        self.storage = .data(data)
    }

    static func stage(fileName: String, mimeType: String, data: Data,
                      intent: RemotePreparationAttachmentIntent) throws -> RemoteUploadAttachment {
        guard !data.isEmpty else { throw RemoteUploadAttachmentError.unreadable }
        let url = try temporaryURL(pathExtension: (fileName as NSString).pathExtension)
        do {
            try data.write(to: url, options: .atomic)
            try protectTemporaryFile(at: url)
        }
        catch {
            try? FileManager.default.removeItem(at: url)
            throw RemoteUploadAttachmentError.unreadable
        }
        return RemoteUploadAttachment(
            fileName: fileName, mimeType: mimeType, intent: intent,
            sizeBytes: Int64(data.count), sha256: hash(data), storage: .stagedFile(url)
        )
    }

    static func stage(fileName: String, mimeType: String, sourceURL: URL,
                      intent: RemotePreparationAttachmentIntent) throws -> RemoteUploadAttachment {
        let accessed = sourceURL.startAccessingSecurityScopedResource()
        defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }
        let url = try temporaryURL(pathExtension: sourceURL.pathExtension)
        do {
            try FileManager.default.copyItem(at: sourceURL, to: url)
            try protectTemporaryFile(at: url)
            let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            guard values.isRegularFile == true, let size = values.fileSize, size > 0 else {
                throw RemoteUploadAttachmentError.unreadable
            }
            return RemoteUploadAttachment(
                fileName: fileName, mimeType: mimeType, intent: intent,
                sizeBytes: Int64(size), sha256: try hash(fileURL: url), storage: .stagedFile(url)
            )
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw RemoteUploadAttachmentError.unreadable
        }
    }

    func read(offset: Int64, count: Int) throws -> Data {
        guard offset >= 0, count >= 0, offset <= sizeBytes else {
            throw RemoteUploadAttachmentError.unreadable
        }
        switch storage {
        case .data(let data):
            let start = Int(offset)
            let end = min(data.count, start + count)
            return data.subdata(in: start..<end)
        case .stagedFile(let url):
            let handle = try FileHandle(forReadingFrom: url)
            defer { handle.closeFile() }
            handle.seek(toFileOffset: UInt64(offset))
            return handle.readData(ofLength: count)
        }
    }

    func cleanup() {
        if case .stagedFile(let url) = storage { try? FileManager.default.removeItem(at: url) }
    }

    var stagedFilePath: String? {
        if case .stagedFile(let url) = storage { return url.path }
        return nil
    }

    func stagedForRecovery() throws -> RemoteUploadAttachment {
        switch storage {
        case .stagedFile:
            return self
        case .data(let data):
            return try Self.stage(
                fileName: fileName, mimeType: mimeType, data: data, intent: intent
            )
        }
    }

    static func recover(
        fileName: String, mimeType: String, intent: RemotePreparationAttachmentIntent,
        sizeBytes: Int64, sha256: String, stagedFilePath: String
    ) throws -> RemoteUploadAttachment {
        let url = URL(fileURLWithPath: stagedFilePath)
        let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        guard values.isRegularFile == true, Int64(values.fileSize ?? -1) == sizeBytes,
              try hash(fileURL: url) == sha256 else {
            throw RemoteUploadAttachmentError.unreadable
        }
        try protectTemporaryFile(at: url)
        return RemoteUploadAttachment(
            fileName: fileName, mimeType: mimeType, intent: intent,
            sizeBytes: sizeBytes, sha256: sha256, storage: .stagedFile(url)
        )
    }

    private init(fileName: String, mimeType: String, intent: RemotePreparationAttachmentIntent,
                 sizeBytes: Int64, sha256: String, storage: Storage) {
        self.fileName = fileName
        self.mimeType = mimeType
        self.intent = intent
        self.sizeBytes = sizeBytes
        self.sha256 = sha256
        self.storage = storage
    }

    private static func temporaryURL(pathExtension: String) throws -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let directory = base
            .appendingPathComponent("LobsterAI", isDirectory: true)
            .appendingPathComponent("Remote", isDirectory: true)
            .appendingPathComponent("InputStaging", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var resourceValues = URLResourceValues()
        resourceValues.isExcludedFromBackup = true
        var protectedDirectory = directory
        try? protectedDirectory.setResourceValues(resourceValues)
        let suffix = pathExtension.isEmpty ? "" : ".\(pathExtension.lowercased())"
        return directory.appendingPathComponent(UUID().uuidString.lowercased() + suffix)
    }

    private static func hash(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func protectTemporaryFile(at url: URL) throws {
        #if os(iOS)
        try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path
        )
        #endif
    }

    private static func hash(fileURL: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { handle.closeFile() }
        var hasher = SHA256()
        while true {
            let chunk = autoreleasepool { handle.readData(ofLength: 256 * 1_024) }
            if chunk.isEmpty { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

enum RemoteUploadAttachmentError: LocalizedError {
    case unreadable
    var errorDescription: String? { L10n.source("无法读取所选附件，请重新选择。") }
}

enum RemoteArtifactFileError: LocalizedError, Equatable {
    case invalidMetadata
    case invalidResponse
    case insufficientDisk
    case checksumMismatch
    case unavailable

    var errorDescription: String? {
        switch self {
        case .invalidMetadata, .invalidResponse: return L10n.source("文件信息校验失败，请刷新后重试。")
        case .insufficientDisk: return L10n.source("设备可用空间不足，无法下载该文件。")
        case .checksumMismatch: return L10n.source("文件完整性校验失败，请重新下载。")
        case .unavailable: return L10n.source("文件暂时无法保存，请稍后重试。")
        }
    }
}

struct RemoteArtifactFileMetadata: Codable, Equatable {
    let namespace: String
    let sessionId: String
    let artifactId: String
    let artifactVersion: String
    let fileName: String
    let mimeType: String
    let sizeBytes: Int64
    let sha256: String
    var etag: String?
    var downloadedBytes: Int64
    var complete: Bool
}

/// Protected, owner-scoped storage for immutable artifact versions and resumable parts.
final class RemoteArtifactFileStore {
    static let previewArchiveFilename = "content.zip"
    static let shared = RemoteArtifactFileStore()

    private let rootURL: URL
    private let fileManager: FileManager
    private let availableCapacity: ((URL) -> Int64?)?

    init(
        rootURL: URL? = nil, fileManager: FileManager = .default,
        availableCapacity: ((URL) -> Int64?)? = nil
    ) {
        self.fileManager = fileManager
        self.availableCapacity = availableCapacity
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        self.rootURL = rootURL ?? base
            .appendingPathComponent("LobsterAI", isDirectory: true)
            .appendingPathComponent("Remote", isDirectory: true)
            .appendingPathComponent("ArtifactCache", isDirectory: true)
    }

    func prepare(
        scope: RemoteOwnerScope, sessionId: String, artifact: RemoteArtifact,
        version: RemoteArtifactVersion, representation: RemoteArtifactRepresentation = .content
    ) throws -> (
        metadata: RemoteArtifactFileMetadata, cachedURL: URL?, partURL: URL, finalURL: URL
    ) {
        guard artifact.sessionId == sessionId, !artifact.artifactId.isEmpty,
              !version.artifactVersion.isEmpty, let size = version.validatedSize,
              version.hasValidDigest else { throw RemoteArtifactFileError.invalidMetadata }
        let directory = versionDirectory(
            scope: scope, sessionId: sessionId, artifactId: artifact.artifactId,
            version: representation == .content ? version.artifactVersion : version.artifactVersion + "/" + representation.rawValue
        )
        StorageMaintenance.shared.protect(directory)
        try createProtectedDirectory(directory)
        let metadataURL = directory.appendingPathComponent("metadata.json")
        let partURL = directory.appendingPathComponent("content.part")
        let finalURL = directory.appendingPathComponent(
            representation == .htmlBundle ? Self.previewArchiveFilename : "content" + safeExtension(fileName: version.fileName ?? artifact.name)
        )
        let expected = RemoteArtifactFileMetadata(
            namespace: scope.namespaceKey, sessionId: sessionId,
            artifactId: artifact.artifactId, artifactVersion: version.artifactVersion,
            fileName: safeFileName(version.fileName ?? artifact.name), mimeType: version.mimeType,
            sizeBytes: size, sha256: version.sha256.lowercased(), etag: nil,
            downloadedBytes: 0, complete: false
        )
        if let data = try? Data(contentsOf: metadataURL),
           var stored = try? JSONDecoder().decode(RemoteArtifactFileMetadata.self, from: data),
           sameIdentity(stored, expected) {
            if stored.complete,
               fileManager.fileExists(atPath: finalURL.path),
               fileSize(finalURL) == size {
                return (stored, finalURL, partURL, finalURL)
            }
            let bytes = fileSize(partURL) ?? 0
            // A missing or finished-but-uncommitted part cannot accept the next Range.
            if bytes > 0, bytes < size {
                stored.downloadedBytes = bytes
                stored.complete = false
                try write(stored, to: metadataURL)
                return (stored, nil, partURL, finalURL)
            }
        }
        try? fileManager.removeItem(at: directory)
        try createProtectedDirectory(directory)
        fileManager.createFile(atPath: partURL.path, contents: nil)
        try protect(partURL)
        try write(expected, to: metadataURL)
        return (expected, nil, partURL, finalURL)
    }

    func append(
        _ data: Data, etag: String, metadata: inout RemoteArtifactFileMetadata,
        partURL: URL, scope: RemoteOwnerScope
    ) throws {
        guard metadata.namespace == scope.namespaceKey,
              metadata.downloadedBytes >= 0,
              metadata.downloadedBytes + Int64(data.count) <= metadata.sizeBytes,
              metadata.etag == nil || metadata.etag == etag else {
            throw RemoteArtifactFileError.invalidResponse
        }
        guard hasDiskCapacity(for: Int64(data.count), at: partURL) else {
            throw RemoteArtifactFileError.insufficientDisk
        }
        let handle = try FileHandle(forWritingTo: partURL)
        defer { handle.closeFile() }
        handle.seekToEndOfFile()
        handle.write(data)
        metadata.etag = etag
        metadata.downloadedBytes += Int64(data.count)
        try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
    }

    func finish(
        metadata: inout RemoteArtifactFileMetadata, partURL: URL, finalURL: URL
    ) throws -> URL {
        guard metadata.downloadedBytes == metadata.sizeBytes,
              fileSize(partURL) == metadata.sizeBytes else {
            throw RemoteArtifactFileError.invalidResponse
        }
        let digest = try Self.hash(partURL)
        guard digest == metadata.sha256.lowercased() else {
            try? fileManager.removeItem(at: partURL)
            metadata.downloadedBytes = 0
            metadata.etag = nil
            try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
            throw RemoteArtifactFileError.checksumMismatch
        }
        try? fileManager.removeItem(at: finalURL)
        try fileManager.moveItem(at: partURL, to: finalURL)
        try protect(finalURL)
        metadata.complete = true
        try write(metadata, to: finalURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
        return finalURL
    }

    func resetPartial(metadata: inout RemoteArtifactFileMetadata, partURL: URL) throws {
        try? fileManager.removeItem(at: partURL)
        fileManager.createFile(atPath: partURL.path, contents: nil)
        try protect(partURL)
        metadata.etag = nil
        metadata.downloadedBytes = 0
        metadata.complete = false
        try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
    }

    func clear(scope: RemoteOwnerScope) {
        try? fileManager.removeItem(at: ownerDirectory(scope))
    }

    func clear(scope: RemoteOwnerScope, sessionId: String) {
        try? fileManager.removeItem(at: sessionDirectory(scope, sessionId: sessionId))
    }

    /// Reuses the same StorageMaintenance-governed 4-level ArtifactCache layout for Cloud
    /// deliverables so reopening a previously downloaded Cloud artifact is instantaneous.
    func cachedCloudArtifactURL(
        namespace: String, taskId: String, artifactId: String, version: String,
        fileName: String, sizeBytes: Int64, sha256: String
    ) -> URL? {
        guard !namespace.isEmpty, !taskId.isEmpty, !artifactId.isEmpty, !version.isEmpty,
              sizeBytes >= 0, sha256.count == 64 else { return nil }
        let directory = cloudVersionDirectory(
            namespace: namespace, taskId: taskId, artifactId: artifactId, version: version
        )
        let metadataURL = directory.appendingPathComponent("metadata.json")
        let finalURL = directory.appendingPathComponent("content" + safeExtension(fileName: fileName))
        guard let data = try? Data(contentsOf: metadataURL),
              let stored = try? JSONDecoder().decode(RemoteArtifactFileMetadata.self, from: data),
              stored.complete,
              stored.namespace == namespace,
              stored.sessionId == taskId,
              stored.artifactId == artifactId,
              stored.artifactVersion == version,
              stored.sizeBytes == sizeBytes,
              stored.sha256 == sha256.lowercased(),
              fileManager.fileExists(atPath: finalURL.path),
              fileSize(finalURL) == sizeBytes else { return nil }
        StorageMaintenance.shared.protect(directory)
        return finalURL
    }

    func prepareCloudArtifact(
        namespace: String, taskId: String, artifactId: String, version: String,
        fileName: String, mimeType: String, sizeBytes: Int64, sha256: String
    ) throws -> (cachedURL: URL?, partURL: URL, finalURL: URL, metadataURL: URL, metadata: RemoteArtifactFileMetadata) {
        guard !namespace.isEmpty, !taskId.isEmpty, !artifactId.isEmpty, !version.isEmpty,
              sizeBytes >= 0, sha256.count == 64 else { throw RemoteArtifactFileError.invalidMetadata }
        let directory = cloudVersionDirectory(
            namespace: namespace, taskId: taskId, artifactId: artifactId, version: version
        )
        StorageMaintenance.shared.protect(directory)
        try createProtectedDirectory(directory)
        let metadataURL = directory.appendingPathComponent("metadata.json")
        let partURL = directory.appendingPathComponent("content.part")
        let finalURL = directory.appendingPathComponent("content" + safeExtension(fileName: fileName))
        let expected = RemoteArtifactFileMetadata(
            namespace: namespace, sessionId: taskId,
            artifactId: artifactId, artifactVersion: version,
            fileName: safeFileName(fileName), mimeType: mimeType,
            sizeBytes: sizeBytes, sha256: sha256.lowercased(), etag: nil,
            downloadedBytes: 0, complete: false
        )
        if let data = try? Data(contentsOf: metadataURL),
           var stored = try? JSONDecoder().decode(RemoteArtifactFileMetadata.self, from: data),
           sameIdentity(stored, expected) {
            if stored.complete,
               fileManager.fileExists(atPath: finalURL.path),
               fileSize(finalURL) == sizeBytes {
                return (finalURL, partURL, finalURL, metadataURL, stored)
            }
            let bytes = fileSize(partURL) ?? 0
            if bytes >= 0, bytes <= sizeBytes {
                stored.downloadedBytes = bytes
                stored.complete = false
                try write(stored, to: metadataURL)
                return (nil, partURL, finalURL, metadataURL, stored)
            }
        }
        try? fileManager.removeItem(at: directory)
        try createProtectedDirectory(directory)
        fileManager.createFile(atPath: partURL.path, contents: nil)
        try protect(partURL)
        try write(expected, to: metadataURL)
        return (nil, partURL, finalURL, metadataURL, expected)
    }

    func finishCloudArtifact(
        metadata: inout RemoteArtifactFileMetadata, partURL: URL, finalURL: URL, metadataURL: URL
    ) throws -> URL {
        guard fileSize(partURL) == metadata.sizeBytes else {
            throw RemoteArtifactFileError.invalidResponse
        }
        let digest = try Self.hash(partURL)
        guard digest == metadata.sha256.lowercased() else {
            try? fileManager.removeItem(at: partURL)
            metadata.downloadedBytes = 0
            metadata.complete = false
            try write(metadata, to: metadataURL)
            throw RemoteArtifactFileError.checksumMismatch
        }
        try? fileManager.removeItem(at: finalURL)
        try fileManager.moveItem(at: partURL, to: finalURL)
        try protect(finalURL)
        metadata.downloadedBytes = metadata.sizeBytes
        metadata.complete = true
        try write(metadata, to: metadataURL)
        return finalURL
    }

    func clearCloudTask(namespace: String, taskId: String) {
        let dir = rootURL
            .appendingPathComponent(Self.digest("cloud:" + namespace), isDirectory: true)
            .appendingPathComponent(Self.digest(taskId), isDirectory: true)
        try? fileManager.removeItem(at: dir)
    }

    func owns(_ url: URL) -> Bool {
        let rootPath = rootURL.standardizedFileURL.path
        let candidatePath = url.standardizedFileURL.path
        return candidatePath == rootPath || candidatePath.hasPrefix(rootPath + "/")
    }

    private func cloudVersionDirectory(
        namespace: String, taskId: String, artifactId: String, version: String
    ) -> URL {
        rootURL
            .appendingPathComponent(Self.digest("cloud:" + namespace), isDirectory: true)
            .appendingPathComponent(Self.digest(taskId), isDirectory: true)
            .appendingPathComponent(Self.digest(artifactId), isDirectory: true)
            .appendingPathComponent(Self.digest(version), isDirectory: true)
    }

    private func versionDirectory(
        scope: RemoteOwnerScope, sessionId: String, artifactId: String, version: String
    ) -> URL {
        sessionDirectory(scope, sessionId: sessionId)
            .appendingPathComponent(Self.digest(artifactId), isDirectory: true)
            .appendingPathComponent(Self.digest(version), isDirectory: true)
    }

    private func ownerDirectory(_ scope: RemoteOwnerScope) -> URL {
        rootURL.appendingPathComponent(Self.digest(scope.namespaceKey), isDirectory: true)
    }

    private func sessionDirectory(_ scope: RemoteOwnerScope, sessionId: String) -> URL {
        ownerDirectory(scope).appendingPathComponent(Self.digest(sessionId), isDirectory: true)
    }

    private func createProtectedDirectory(_ url: URL) throws {
        try fileManager.createDirectory(
            at: url, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var mutableURL = url
        try? mutableURL.setResourceValues(values)
    }

    private func write(_ metadata: RemoteArtifactFileMetadata, to url: URL) throws {
        try JSONEncoder().encode(metadata).write(to: url, options: .atomic)
        try protect(url)
    }

    private func protect(_ url: URL) throws {
        #if os(iOS)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path
        )
        #endif
    }

    private func sameIdentity(
        _ lhs: RemoteArtifactFileMetadata, _ rhs: RemoteArtifactFileMetadata
    ) -> Bool {
        lhs.namespace == rhs.namespace && lhs.sessionId == rhs.sessionId
            && lhs.artifactId == rhs.artifactId
            && lhs.artifactVersion == rhs.artifactVersion
            && lhs.fileName == rhs.fileName && lhs.mimeType == rhs.mimeType
            && lhs.sizeBytes == rhs.sizeBytes && lhs.sha256 == rhs.sha256
    }

    private func fileSize(_ url: URL) -> Int64? {
        guard let number = try? fileManager.attributesOfItem(atPath: url.path)[.size] as? NSNumber else {
            return nil
        }
        return number.int64Value
    }

    private func hasDiskCapacity(for bytes: Int64, at url: URL) -> Bool {
        if let availableCapacity {
            guard let available = availableCapacity(url) else { return true }
            return available >= bytes + 8 * 1_024 * 1_024
        }
        guard let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityKey]),
              let available = values.volumeAvailableCapacity else { return true }
        return Int64(available) >= bytes + 8 * 1_024 * 1_024
    }

    private func safeExtension(fileName: String) -> String {
        let value = (fileName as NSString).pathExtension.lowercased()
        guard !value.isEmpty, value.count <= 16,
              value.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) }) else { return "" }
        return ".\(value)"
    }

    private func safeFileName(_ value: String) -> String {
        let name = (value as NSString).lastPathComponent
            .replacingOccurrences(of: "\0", with: "")
        return String(name.prefix(255)).isEmpty ? L10n.source("文件") : String(name.prefix(255))
    }

    private static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func hash(_ url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { handle.closeFile() }
        var hasher = SHA256()
        while true {
            let data = autoreleasepool { handle.readData(ofLength: 256 * 1_024) }
            if data.isEmpty { break }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

struct RemoteInputAttachmentFileMetadata: Codable, Equatable {
    let namespace: String
    let sessionId: String
    let messageId: String
    let assetId: String
    let version: String
    let fileName: String
    let mimeType: String
    let sizeBytes: Int64
    let sha256: String
    var etag: String?
    var downloadedBytes: Int64
    var complete: Bool
}

/// Protected, owner-scoped storage for historical input attachments and resumable parts.
final class RemoteInputAttachmentFileStore {
    static let shared = RemoteInputAttachmentFileStore()

    private let rootURL: URL
    private let fileManager: FileManager
    private let availableCapacity: ((URL) -> Int64?)?

    init(
        rootURL: URL? = nil, fileManager: FileManager = .default,
        availableCapacity: ((URL) -> Int64?)? = nil
    ) {
        self.fileManager = fileManager
        self.availableCapacity = availableCapacity
        let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        self.rootURL = rootURL ?? base
            .appendingPathComponent("LobsterAI", isDirectory: true)
            .appendingPathComponent("Remote", isDirectory: true)
            .appendingPathComponent("InputAttachmentCache", isDirectory: true)
    }

    func prepare(
        scope: RemoteOwnerScope, sessionId: String, messageId: String,
        block: RemoteContentBlock, asset: RemoteInputAssetMetadata
    ) throws -> (
        metadata: RemoteInputAttachmentFileMetadata, cachedURL: URL?,
        partURL: URL, finalURL: URL
    ) {
        guard block.type == "attachment", block.availability == "ready",
              block.assetId == asset.assetId, block.version == asset.version,
              block.name == asset.fileName, block.mimeType == asset.mimeType,
              block.sizeBytes == asset.sizeBytes, asset.status == "ready",
              !sessionId.isEmpty, !messageId.isEmpty,
              let size = asset.validatedSize, asset.hasValidDigest else {
            throw RemoteArtifactFileError.invalidMetadata
        }
        let directory = versionDirectory(
            scope: scope, sessionId: sessionId, messageId: messageId,
            assetId: asset.assetId, version: asset.version
        )
        StorageMaintenance.shared.protect(directory)
        try createProtectedDirectory(directory)
        let metadataURL = directory.appendingPathComponent("metadata.json")
        let partURL = directory.appendingPathComponent("content.part")
        let finalURL = directory.appendingPathComponent(
            "content" + safeExtension(fileName: asset.fileName)
        )
        let expected = RemoteInputAttachmentFileMetadata(
            namespace: scope.namespaceKey, sessionId: sessionId, messageId: messageId,
            assetId: asset.assetId, version: asset.version,
            fileName: safeFileName(asset.fileName), mimeType: asset.mimeType,
            sizeBytes: size, sha256: asset.sha256.lowercased(), etag: nil,
            downloadedBytes: 0, complete: false
        )
        if let data = try? Data(contentsOf: metadataURL),
           var stored = try? JSONDecoder().decode(RemoteInputAttachmentFileMetadata.self, from: data),
           sameIdentity(stored, expected) {
            if stored.complete, fileManager.fileExists(atPath: finalURL.path),
               fileSize(finalURL) == size {
                return (stored, finalURL, partURL, finalURL)
            }
            let bytes = fileSize(partURL) ?? 0
            if bytes >= 0, bytes <= size {
                stored.downloadedBytes = bytes
                stored.complete = false
                try write(stored, to: metadataURL)
                return (stored, nil, partURL, finalURL)
            }
        }
        try? fileManager.removeItem(at: directory)
        try createProtectedDirectory(directory)
        fileManager.createFile(atPath: partURL.path, contents: nil)
        try protect(partURL)
        try write(expected, to: metadataURL)
        return (expected, nil, partURL, finalURL)
    }

    func append(
        _ data: Data, etag: String, metadata: inout RemoteInputAttachmentFileMetadata,
        partURL: URL, scope: RemoteOwnerScope
    ) throws {
        guard metadata.namespace == scope.namespaceKey,
              metadata.downloadedBytes >= 0,
              metadata.downloadedBytes + Int64(data.count) <= metadata.sizeBytes,
              metadata.etag == nil || metadata.etag == etag else {
            throw RemoteArtifactFileError.invalidResponse
        }
        guard hasDiskCapacity(for: Int64(data.count), at: partURL) else {
            throw RemoteArtifactFileError.insufficientDisk
        }
        let handle = try FileHandle(forWritingTo: partURL)
        defer { handle.closeFile() }
        handle.seekToEndOfFile()
        handle.write(data)
        metadata.etag = etag
        metadata.downloadedBytes += Int64(data.count)
        try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
    }

    func finish(
        metadata: inout RemoteInputAttachmentFileMetadata,
        partURL: URL, finalURL: URL
    ) throws -> URL {
        guard metadata.downloadedBytes == metadata.sizeBytes,
              fileSize(partURL) == metadata.sizeBytes else {
            throw RemoteArtifactFileError.invalidResponse
        }
        guard try Self.hash(partURL) == metadata.sha256.lowercased() else {
            try? fileManager.removeItem(at: partURL)
            metadata.downloadedBytes = 0
            metadata.etag = nil
            try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
            throw RemoteArtifactFileError.checksumMismatch
        }
        try? fileManager.removeItem(at: finalURL)
        try fileManager.moveItem(at: partURL, to: finalURL)
        try protect(finalURL)
        metadata.complete = true
        try write(metadata, to: finalURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
        return finalURL
    }

    func resetPartial(metadata: inout RemoteInputAttachmentFileMetadata, partURL: URL) throws {
        try? fileManager.removeItem(at: partURL)
        fileManager.createFile(atPath: partURL.path, contents: nil)
        try protect(partURL)
        metadata.etag = nil
        metadata.downloadedBytes = 0
        metadata.complete = false
        try write(metadata, to: partURL.deletingLastPathComponent().appendingPathComponent("metadata.json"))
    }

    func clear(scope: RemoteOwnerScope) {
        try? fileManager.removeItem(at: ownerDirectory(scope))
    }

    func clear(scope: RemoteOwnerScope, sessionId: String) {
        try? fileManager.removeItem(at: sessionDirectory(scope, sessionId: sessionId))
    }

    private func versionDirectory(
        scope: RemoteOwnerScope, sessionId: String, messageId: String,
        assetId: String, version: String
    ) -> URL {
        sessionDirectory(scope, sessionId: sessionId)
            .appendingPathComponent(Self.digest(messageId), isDirectory: true)
            .appendingPathComponent(Self.digest(assetId), isDirectory: true)
            .appendingPathComponent(Self.digest(version), isDirectory: true)
    }

    private func ownerDirectory(_ scope: RemoteOwnerScope) -> URL {
        rootURL.appendingPathComponent(Self.digest(scope.namespaceKey), isDirectory: true)
    }

    private func sessionDirectory(_ scope: RemoteOwnerScope, sessionId: String) -> URL {
        ownerDirectory(scope).appendingPathComponent(Self.digest(sessionId), isDirectory: true)
    }

    private func createProtectedDirectory(_ url: URL) throws {
        try fileManager.createDirectory(
            at: url, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
        )
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var mutableURL = url
        try? mutableURL.setResourceValues(values)
    }

    private func write(_ metadata: RemoteInputAttachmentFileMetadata, to url: URL) throws {
        try JSONEncoder().encode(metadata).write(to: url, options: .atomic)
        try protect(url)
    }

    private func protect(_ url: URL) throws {
        #if os(iOS)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path
        )
        #endif
    }

    private func sameIdentity(
        _ lhs: RemoteInputAttachmentFileMetadata, _ rhs: RemoteInputAttachmentFileMetadata
    ) -> Bool {
        lhs.namespace == rhs.namespace && lhs.sessionId == rhs.sessionId
            && lhs.messageId == rhs.messageId && lhs.assetId == rhs.assetId
            && lhs.version == rhs.version && lhs.fileName == rhs.fileName
            && lhs.mimeType == rhs.mimeType && lhs.sizeBytes == rhs.sizeBytes
            && lhs.sha256 == rhs.sha256
    }

    private func fileSize(_ url: URL) -> Int64? {
        guard let number = try? fileManager.attributesOfItem(atPath: url.path)[.size] as? NSNumber else {
            return nil
        }
        return number.int64Value
    }

    private func hasDiskCapacity(for bytes: Int64, at url: URL) -> Bool {
        if let availableCapacity {
            guard let available = availableCapacity(url) else { return true }
            return available >= bytes + 8 * 1_024 * 1_024
        }
        guard let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityKey]),
              let available = values.volumeAvailableCapacity else { return true }
        return Int64(available) >= bytes + 8 * 1_024 * 1_024
    }

    private func safeExtension(fileName: String) -> String {
        let value = (fileName as NSString).pathExtension.lowercased()
        guard !value.isEmpty, value.count <= 16,
              value.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) }) else { return "" }
        return ".\(value)"
    }

    private func safeFileName(_ value: String) -> String {
        let name = (value as NSString).lastPathComponent.replacingOccurrences(of: "\0", with: "")
        return String(name.prefix(255)).isEmpty ? L10n.source("文件") : String(name.prefix(255))
    }

    private static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func hash(_ url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { handle.closeFile() }
        var hasher = SHA256()
        while true {
            let data = autoreleasepool { handle.readData(ofLength: 256 * 1_024) }
            if data.isEmpty { break }
            hasher.update(data: data)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

struct RemoteInputPreparationRequest: Codable, Equatable {
    let preparationId: String
    let inputSchemaVersion: Int
    let purpose: String
    let draftId: String
    let sessionId: String?
    let expectedControlVersion: String?
    let expectedInputVersion: String?
    let input: RemotePreparationInput
}

/// Main-thread lifecycle for one preparation. A poll includes persisting its receipt.
/// Finishing invalidates every queued network/storage callback before command submission.
struct RemoteInputPreparationLifecycle {
    private(set) var generation = 0
    private(set) var activeId: String?
    private var pollInFlight = false
    private var startedAt: TimeInterval = 0
    private var deadline: TimeInterval = 0

    mutating func begin(_ id: String, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Int {
        invalidate()
        activeId = id
        startedAt = now
        deadline = now + 30
        return generation
    }

    // Use server-relative validity to avoid device clock skew. A slow desktop
    // may renew its claim, but must not extend this foreground wait indefinitely.
    mutating func updateDeadline(
        _ receipt: RemoteInputPreparationReceipt, generation: Int,
        now: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) {
        guard isCurrent(generation), receipt.preparationId == activeId,
              !receipt.isTerminalFailure, receipt.status != "bound",
              let expiry = RemoteCommandDate.date(receipt.expiresAt),
              let serverTime = RemoteCommandDate.date(receipt.serverTime) else { return }
        let remaining = expiry.timeIntervalSince(serverTime)
        guard remaining > 0 else { return }
        deadline = max(deadline, min(startedAt + 120, now + remaining))
    }

    func remainingWait(
        _ generation: Int, now: TimeInterval = ProcessInfo.processInfo.systemUptime
    ) -> TimeInterval {
        guard isCurrent(generation) else { return 0 }
        return max(0, deadline - now)
    }

    func isCurrent(_ generation: Int) -> Bool {
        self.generation == generation && activeId != nil
    }

    mutating func beginPoll(_ generation: Int) -> Bool {
        guard isCurrent(generation), !pollInFlight else { return false }
        pollInFlight = true
        return true
    }

    mutating func endPoll(_ generation: Int) {
        guard isCurrent(generation) else { return }
        pollInFlight = false
    }

    @discardableResult
    mutating func finish(_ generation: Int) -> Bool {
        guard isCurrent(generation) else { return false }
        invalidate()
        return true
    }

    mutating func invalidate() {
        generation += 1
        activeId = nil
        pollInFlight = false
    }
}

struct RemoteInputPreparationReceipt: Codable, Equatable {
    let preparationId: String
    let status: String
    let statusVersion: String
    let inputDigest: String?
    let expiresAt: String
    let readyExpiresAt: String?
    let boundCommandId: String?
    let claimUntil: String?
    let grantVersion: String?
    let reason: String?
    let serverTime: String

    var isTerminalFailure: Bool {
        ["failed", "cancelled", "expired", "invalidated"].contains(status)
    }
}

struct RemoteInputRecoveryAttachment: Codable, Equatable {
    let uploadRequestId: String
    let fileName: String
    let mimeType: String
    let intent: RemotePreparationAttachmentIntent
    let sizeBytes: String
    let sha256: String
    let stagedFilePath: String
    var policyVersion: String?
    var asset: RemoteInputAssetReceipt?

    init(uploadRequestId: String = UUID().uuidString.lowercased(), attachment: RemoteUploadAttachment) throws {
        guard let stagedFilePath = attachment.stagedFilePath else {
            throw RemoteUploadAttachmentError.unreadable
        }
        self.uploadRequestId = uploadRequestId
        self.fileName = attachment.fileName
        self.mimeType = attachment.mimeType
        self.intent = attachment.intent
        self.sizeBytes = String(attachment.sizeBytes)
        self.sha256 = attachment.sha256
        self.stagedFilePath = stagedFilePath
        self.policyVersion = nil
        self.asset = nil
    }

    func attachment() throws -> RemoteUploadAttachment {
        guard let size = Int64(sizeBytes) else { throw RemoteUploadAttachmentError.unreadable }
        return try RemoteUploadAttachment.recover(
            fileName: fileName, mimeType: mimeType, intent: intent,
            sizeBytes: size, sha256: sha256, stagedFilePath: stagedFilePath
        )
    }

    func cleanup() {
        try? FileManager.default.removeItem(atPath: stagedFilePath)
    }
}

struct RemoteInputRecoveryRecord: Codable, Equatable, Identifiable {
    let draftId: String
    let deviceId: String
    let sessionKey: String
    var request: RemoteInputPreparationRequest
    var attachments: [RemoteInputRecoveryAttachment]
    var preparation: RemoteInputPreparationReceipt?
    var command: RemoteCommandRequest?
    var initialPermissionPreset: RemotePermissionPreset? = nil
    // Optional for records already stored by earlier builds.
    var draftOnly: Bool? = nil
    var updatedAt: Date

    var id: String { draftId }
    var isCreateSession: Bool { request.purpose == "create_session" }
    var commandId: String? { command?.commandId }

    func rejectedDraft() -> Self {
        var draft = self
        draft.draftOnly = true
        draft.command = nil
        draft.preparation = nil
        draft.updatedAt = Date()
        return draft
    }

    func matchesComposer(deviceId: String, sessionId: String?) -> Bool {
        draftOnly == true && self.deviceId == deviceId && request.sessionId == sessionId
            && sessionKey == (sessionId ?? "__new__") && isCreateSession == (sessionId == nil)
    }

    func canRestoreDraft(text: String, hasAttachments: Bool) -> Bool {
        draftOnly == true && !hasAttachments && (text.isEmpty || text == request.input.text)
    }

    func cleanupFiles() {
        attachments.forEach { $0.cleanup() }
    }
}

struct RemoteCancelInputPreparationRequest: Encodable {
    let expectedStatusVersion: String?
}

struct RemoteMessageReference: Codable, Equatable, Identifiable {
    let type: String
    let messageId: String
    let ordinal: String
    let displayOrdinal: String?
    let revision: String
    let preview: String

    var id: String { messageId }
    var effectiveDisplayOrdinal: String { displayOrdinal ?? ordinal }
}

enum RemoteMessageItem: Codable, Equatable, Identifiable {
    case message(RemoteMessage)
    case reference(RemoteMessageReference)

    var id: String {
        switch self {
        case .message(let value): return value.messageId
        case .reference(let value): return value.messageId
        }
    }

    var ordinal: String {
        switch self {
        case .message(let value): return value.ordinal
        case .reference(let value): return value.ordinal
        }
    }

    var revision: String {
        switch self {
        case .message(let value): return value.revision
        case .reference(let value): return value.revision
        }
    }

    var displayOrdinal: String {
        switch self {
        case .message(let value): return value.effectiveDisplayOrdinal
        case .reference(let value): return value.effectiveDisplayOrdinal
        }
    }

    init(from decoder: Decoder) throws {
        let probe = try decoder.container(keyedBy: CodingKeys.self)
        if try probe.decodeIfPresent(String.self, forKey: .type) == "reference" {
            self = .reference(try RemoteMessageReference(from: decoder))
        } else {
            self = .message(try RemoteMessage(from: decoder))
        }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .message(let value): try value.encode(to: encoder)
        case .reference(let value): try value.encode(to: encoder)
        }
    }

    private enum CodingKeys: String, CodingKey { case type }
}

enum RemoteConversationVisibility {
    static func isVisible(_ item: RemoteMessageItem) -> Bool {
        guard case .message(let message) = item else { return true }
        if !message.blocks.isEmpty && message.blocks.allSatisfy({ $0.type == "tool" }) {
            return false
        }
        let isLegacyPlaceholder = !message.blocks.isEmpty && message.blocks.allSatisfy { block in
            (block.type == "text" || block.type == "markdown")
                && block.text?.trimmingCharacters(in: .whitespacesAndNewlines) == "请升级 App 查看完整内容"
        }
        return !isLegacyPlaceholder
    }
}

// Display-only cleanup: artifact metadata remains the source of file access.
// Never remove unmatched paths, errors, tool output, or fenced code examples.
enum RemoteGeneratedImagePresentation {
    static func text(_ source: String, type: String, artifacts: [RemoteContentBlock]) -> String {
        guard ["notice", "text", "markdown"].contains(type) else { return source }
        let names = Set(artifacts.compactMap { block -> String? in
            guard block.type == "artifact", block.artifactId != nil,
                  let name = block.name,
                  ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"].contains(
                    (name as NSString).pathExtension.lowercased()) else { return nil }
            return name
        })
        guard !names.isEmpty else { return source }
        func matches(_ raw: String) -> Bool {
            var path = raw.trimmingCharacters(in: .whitespaces)
            if path.hasPrefix("`"), path.hasSuffix("`") { path = String(path.dropFirst().dropLast()) }
            if path.hasPrefix("file://") { path = String(path.dropFirst(7)) }
            path = (path.removingPercentEncoding ?? path).replacingOccurrences(of: "\\", with: "/")
            guard path.hasPrefix("/") || path.range(of: #"^[A-Za-z]:/"#, options: .regularExpression) != nil else { return false }
            return names.contains((path as NSString).lastPathComponent)
        }
        if type == "notice" {
            // The runtime's file-only completion notice is redundant with the card.
            // Additional prose (including a failure explanation) must remain visible.
            let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let regex = try? NSRegularExpression(pattern: #"^\[([^\]\n]+)\]\((file://[^\n()]+)\)$"#),
                  let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
                  let labelRange = Range(match.range(at: 1), in: trimmed),
                  names.contains(String(trimmed[labelRange])),
                  let range = Range(match.range(at: 2), in: trimmed), matches(String(trimmed[range])) else { return source }
            return ""
        }
        var fence: (character: Character, count: Int)?
        let lines = source.components(separatedBy: "\n").filter { line in
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let first = trimmed.first, first == "`" || first == "~" {
                let count = trimmed.prefix(while: { $0 == first }).count
                if count >= 3 {
                    if let active = fence {
                        if first == active.character, count >= active.count,
                           trimmed.dropFirst(count).trimmingCharacters(in: .whitespaces).isEmpty { fence = nil }
                    } else { fence = (first, count) }
                    return true
                }
            }
            guard fence == nil, !line.hasPrefix("    "), !line.hasPrefix("\t"),
                  trimmed.hasPrefix("MEDIA:") else { return true }
            return !matches(String(trimmed.dropFirst(6)))
        }
        guard lines.count != source.components(separatedBy: "\n").count else { return source }
        return lines.joined(separator: "\n")
    }
}

enum RemoteConversationArtifacts {
    static func cards(
        _ blocks: [RemoteContentBlock], sessionId: String, messageIDs: Set<String>, manifests: [RemoteArtifact]
    ) -> [RemoteContentBlock] {
        guard blocks.count > 1, !manifests.isEmpty else { return blocks }
        let published = Dictionary(
            blocks.filter { $0.availability == "ready" }.map { ($0.artifactId ?? $0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        // Replace a promotable placeholder in place so a late publication keeps the image order.
        var seen = Set<String>()
        return blocks.compactMap { block in
            var card = block
            if block.availability != "ready",
               let manifest = RemoteArtifact.matchingManifest(for: block, sessionId: sessionId, in: manifests),
               manifest.canPromotePlaceholder(block, inMessageIDs: messageIDs),
               let direct = published[manifest.artifactId],
               direct.referenceMode != "pinned" || direct.artifactVersion == manifest.latest?.artifactVersion {
                card = direct
            }
            return seen.insert(card.artifactId ?? card.id).inserted ? card : nil
        }
    }

    // Older desktops may publish the file after the final text, without a
    // second message upsert. Only an explicit server binding can place it.
    static func manifestsByMessage(_ manifests: [RemoteArtifact], sessionId: String) -> [String: [RemoteArtifact]] {
        func validVersion(_ value: String) -> Bool {
            guard let version = Int64(value), version > 0 else { return false }
            return value == String(version)
        }
        var result: [String: [RemoteArtifact]] = [:]
        for manifest in manifests where manifest.sessionId == sessionId {
            guard manifest.availability == "ready", manifest.syncState == "synced",
                  manifest.pendingArtifactVersion == nil, !manifest.artifactId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  let version = manifest.latest, version.originalAvailable != false,
                  let messageId = version.messageId, !messageId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  manifest.latestVersion == version.artifactVersion,
                  validVersion(version.artifactVersion), validVersion(version.assetVersion),
                  !version.assetId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  version.validatedSize != nil, version.hasValidDigest else { continue }
            result[messageId, default: []].append(manifest)
        }
        return result
    }

    static func statusText(availability: String?, reason: String?) -> String? {
        let state = availability?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if state == "ready" || state == "deleted" { return nil }
        if state == "missing" { return L10n.text("artifact.status.missing") }
        if let issue = RemoteMarkdownArtifactLinkContext.Availability.deliveryIssue(reason) { return issue.linkFeedback }
        switch reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "file_type_not_allowed", "unsupported_type", "unsupported_file_type":
            return L10n.text("remote.delivery.unsupported")
        case "file_content_invalid": return L10n.text("remote.delivery.invalidContent")
        case "final_snapshot_unavailable": return L10n.text("remote.delivery.snapshotUnavailable")
        case "source_deleted", "file_missing": return L10n.text("artifact.status.missing")
        case "policy_denied", "permission_denied": return L10n.text("remote.delivery.denied")
        case "upload_failed", "storage_unavailable": return L10n.text("artifact.status.syncUnavailable")
        default: return nil
        }
    }

    static func isRetryableSnapshot(_ block: RemoteContentBlock) -> Bool {
        let issue = RemoteMarkdownArtifactLinkContext.Availability.deliveryIssue(block.reason)
        let missingSnapshot = block.reason?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "final_snapshot_unavailable"
        return block.type == "artifact" && block.availability == "desktop_only"
            && (missingSnapshot || issue == .transferBusy || issue == .syncUnavailable)
            && (block.referenceMode == nil || block.referenceMode == "latest")
            && block.artifactVersion == nil && block.assetId == nil && block.assetVersion == nil
            && block.artifactId?.isEmpty == false
    }

    // The desktop may later recover a temporary snapshot failure. Only a
    // unique, downloadable publication for the original message can resolve it.
    static func recoveredSnapshot(_ block: RemoteContentBlock, messageID: String,
                                  manifestsByMessage: [String: [RemoteArtifact]]) -> RemoteArtifact? {
        guard isRetryableSnapshot(block), let id = block.artifactId,
              let candidates = manifestsByMessage[messageID] else { return nil }
        let matches = candidates.filter { $0.artifactId == id || $0.localArtifactId == id }
        return matches.count == 1 ? matches.first : nil
    }

    private static func card(_ manifest: RemoteArtifact, version: RemoteArtifactVersion, mode: String) -> RemoteContentBlock {
        RemoteContentBlock(
            blockId: nil, type: "artifact", text: nil, contentRef: nil, toolCallId: nil,
            toolName: nil, display: nil, artifactId: manifest.id, artifactVersion: version.artifactVersion,
            assetId: version.assetId, assetVersion: version.assetVersion, referenceMode: mode,
            version: nil, intent: nil, name: version.fileName ?? manifest.name, mimeType: version.mimeType,
            sizeBytes: version.sizeBytes, availability: "ready", reason: nil
        )
    }

    static func blocks(
        in items: [RemoteMessageItem], manifestsByMessage: [String: [RemoteArtifact]] = [:]
    ) -> [RemoteContentBlock] {
        var seen = Set<String>()
        var blocks = items.flatMap { item -> [RemoteContentBlock] in
            guard case .message(let message) = item, message.role != "user" else { return [] }
            return message.blocks.compactMap { block in
                guard block.type == "artifact" else { return nil }
                var result = block
                if message.role == "assistant", message.status == "complete", message.contentState == "complete",
                   let manifest = recoveredSnapshot(block, messageID: message.id, manifestsByMessage: manifestsByMessage),
                   let version = manifest.latest {
                    result = card(manifest, version: version, mode: "latest")
                }
                return seen.insert(result.artifactId ?? result.id).inserted ? result : nil
            }
        }
        // Explicit blocks, including failures and pins, own the entire turn.
        guard blocks.isEmpty, !manifestsByMessage.isEmpty else { return blocks }
        for case .message(let message) in items where message.role == "assistant" {
            for manifest in manifestsByMessage[message.id] ?? [] {
                guard let version = manifest.latest,
                      seen.insert(manifest.artifactId).inserted else { continue }
                blocks.append(card(manifest, version: version, mode: "pinned"))
            }
        }
        return blocks
    }
}

/// Visual icon category mirrored 1:1 from desktop `src/renderer/components/icons/fileTypes/index.tsx`.
enum ConversationArtifactIconStyle: String, Equatable {
    case html
    case markdown
    case word
    case excel
    case ppt
    case pdf
    case archive
    case javascript
    case typescript
    case python
    case code
    case text
    case audio
    case video
    case image
    case generic

    var accentLightHex: UInt {
        switch self {
        case .html: return 0x4176E6
        case .markdown: return 0x3B5168
        case .word: return 0x2F6CE0
        case .excel: return 0x1F9D55
        case .ppt: return 0xDF6D26
        case .pdf: return 0xD9383A
        case .archive: return 0xC88A1E
        case .javascript: return 0xE5BE20
        case .typescript: return 0x3178C6
        case .python: return 0x3776AB
        case .code: return 0x6E5CE6
        case .text: return 0x7A869A
        case .audio: return 0xDB3A7C
        case .video: return 0x7C5CE6
        case .image: return 0x7C5CFF
        case .generic: return 0x8C96A6
        }
    }

    var accentDarkHex: UInt {
        switch self {
        case .html: return 0x6094FF
        case .markdown: return 0x6D88A6
        case .word: return 0x5B92FF
        case .excel: return 0x2EC26F
        case .ppt: return 0xF58942
        case .pdf: return 0xF0585A
        case .archive: return 0xE5A93B
        case .javascript: return 0xF2D24B
        case .typescript: return 0x539BF0
        case .python: return 0x569CD6
        case .code: return 0x8F7FF5
        case .text: return 0x94A3B8
        case .audio: return 0xF45D9B
        case .video: return 0x9B82F5
        case .image: return 0x9A80FF
        case .generic: return 0x9AA5B8
        }
    }

    var usesDarkGlyphMark: Bool {
        self == .javascript
    }

    var usesMutedFold: Bool {
        self == .text || self == .generic
    }
}

/// Strategy for in-app previewing a downloaded deliverable on iOS.
enum ConversationArtifactPreviewMode: Equatable {
    case markdown
    case html
    case image
    case code(language: String)
    case quickLook
    case exportOnly
}

/// Unified descriptor matching desktop `previewCardPolicy.ts` and `fileTypes/index.tsx`.
struct ConversationArtifactDescriptor: Equatable {
    let fileName: String
    let fileExtension: String
    let iconStyle: ConversationArtifactIconStyle
    let kindLocalizationKey: String
    var previewMode: ConversationArtifactPreviewMode
    let isRichFinishedDeliverable: Bool
    let isAuxiliaryFile: Bool

    var kindLabel: String {
        L10n.text(kindLocalizationKey)
    }

    /// Concise Codex/desktop-inspired subtitle, e.g. "电子表格 · 18 KB" or "文档 · PDF · 1.2 MB".
    func subtitle(sizeBytes: Int64? = nil, statusText: String? = nil) -> String {
        var parts: [String] = [kindLabel]
        if let statusText, !statusText.isEmpty {
            parts.append(statusText)
            return parts.joined(separator: " · ")
        }
        if let sizeBytes, sizeBytes > 0 {
            parts.append(ByteCountFormatter.string(fromByteCount: sizeBytes, countStyle: .file))
        }
        return parts.joined(separator: " · ")
    }

    static let maxInlineImageBytes: Int64 = 10 * 1_024 * 1_024

    static func isInlinePreviewableImage(
        fileName: String, mimeType: String? = nil, sizeBytes: Int64? = nil
    ) -> Bool {
        if let sizeBytes, sizeBytes > maxInlineImageBytes { return false }
        let ext = ((fileName as NSString).lastPathComponent as NSString).pathExtension.lowercased()
        let supportedExts: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif"]
        if supportedExts.contains(ext) { return true }
        if let mime = mimeType?.lowercased(), mime.hasPrefix("image/"),
           !mime.contains("svg"), !mime.contains("tiff"), !mime.contains("icon") {
            return true
        }
        return false
    }

    static func describe(fileName: String, mimeType: String?, previewKind: String?) -> ConversationArtifactDescriptor {
        let inferred = describe(fileName: fileName, mimeType: mimeType)
        guard previewKind == "text" || previewKind == "code" else { return inferred }
        // The server can return its default "text" kind for legacy binary files.
        let mime = mimeType?.lowercased() ?? ""
        let textMIME = mime.hasPrefix("text/") || ["application/json", "application/yaml", "application/xml", "application/javascript"].contains(mime)
        guard textMIME else { return inferred }
        if case .code = inferred.previewMode { return inferred }
        let isText = previewKind == "text"
        return .init(fileName: inferred.fileName, fileExtension: inferred.fileExtension,
                     iconStyle: isText ? .text : .code, kindLocalizationKey: isText ? "artifact.kind.text" : "artifact.kind.code",
                     previewMode: .code(language: isText ? "text" : inferred.fileExtension),
                     isRichFinishedDeliverable: false, isAuxiliaryFile: true)
    }

    static func describe(fileName rawName: String, mimeType: String? = nil) -> ConversationArtifactDescriptor {
        let baseName = (rawName as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowerBase = baseName.lowercased()
        let ext = (baseName as NSString).pathExtension.lowercased()
        let mime = mimeType?.lowercased() ?? ""

        let knownCodeNames: Set<String> = ["dockerfile", "makefile", "gnumakefile", "gemfile", "rakefile", "podfile"]
        let knownMarkdownNames: Set<String> = ["readme", "changelog", "contributing"]

        if knownCodeNames.contains(lowerBase) {
            return ConversationArtifactDescriptor(
                fileName: baseName, fileExtension: ext, iconStyle: .code,
                kindLocalizationKey: "artifact.kind.code",
                previewMode: .code(language: lowerBase == "dockerfile" ? "dockerfile" : "makefile"),
                isRichFinishedDeliverable: false, isAuxiliaryFile: true
            )
        }
        if knownMarkdownNames.contains(lowerBase) {
            return ConversationArtifactDescriptor(
                fileName: baseName, fileExtension: ext, iconStyle: .markdown,
                kindLocalizationKey: "artifact.kind.document",
                previewMode: .markdown,
                isRichFinishedDeliverable: false, isAuxiliaryFile: true
            )
        }

        switch ext {
        case "html", "htm":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .html,
                         kindLocalizationKey: "artifact.kind.webPage", previewMode: .html,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "md", "markdown", "mdx":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .markdown,
                         kindLocalizationKey: "artifact.kind.document", previewMode: .markdown,
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "doc", "docx":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .word,
                         kindLocalizationKey: "artifact.kind.document", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "xls", "xlsx", "csv", "tsv":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .excel,
                         kindLocalizationKey: "artifact.kind.spreadsheet", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "ppt", "pptx":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .ppt,
                         kindLocalizationKey: "artifact.kind.presentation", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "pdf":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .pdf,
                         kindLocalizationKey: "artifact.kind.document", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "rtf", "odt", "pages", "numbers", "key":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .generic,
                         kindLocalizationKey: "artifact.kind.document", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .archive,
                         kindLocalizationKey: "artifact.kind.archive", previewMode: .exportOnly,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "js", "mjs", "cjs", "jsx":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .javascript,
                         kindLocalizationKey: "artifact.kind.code", previewMode: .code(language: "javascript"),
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "ts", "mts", "cts", "tsx":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .typescript,
                         kindLocalizationKey: "artifact.kind.code", previewMode: .code(language: "typescript"),
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "py", "pyi", "pyw":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .python,
                         kindLocalizationKey: "artifact.kind.code", previewMode: .code(language: "python"),
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "java", "go", "rs", "c", "cpp", "cc", "cxx", "h", "hpp", "cs",
             "css", "scss", "sass", "less", "xml", "plist",
             "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd",
             "rb", "php", "swift", "kt", "kts", "lua", "r", "scala", "dart",
             "sql", "graphql", "gql", "proto", "vue", "svelte", "astro",
             "tf", "hcl", "cmake", "gradle", "groovy", "zig", "m", "mm":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .code,
                         kindLocalizationKey: "artifact.kind.code", previewMode: .code(language: ext),
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "txt", "log", "json", "jsonc", "json5",
             "yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "env",
             "gitignore", "gitattributes", "dockerignore", "editorconfig", "npmrc",
             "lock", "diff", "patch", "srt", "vtt":
            let lang: String = {
                switch ext {
                case "json", "jsonc", "json5": return "json"
                case "yaml", "yml": return "yaml"
                case "ini", "cfg", "conf", "toml", "properties": return "ini"
                case "diff", "patch": return "diff"
                default: return "text"
                }
            }()
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .text,
                         kindLocalizationKey: "artifact.kind.text", previewMode: .code(language: lang),
                         isRichFinishedDeliverable: false, isAuxiliaryFile: true)
        case "mp3", "wav", "flac", "ogg", "aac", "m4a", "wma":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .audio,
                         kindLocalizationKey: "artifact.kind.audio", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "mp4", "avi", "mov", "mkv", "wmv", "flv", "webm", "m4v":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .video,
                         kindLocalizationKey: "artifact.kind.video", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "tiff", "tif":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .image,
                         kindLocalizationKey: "artifact.kind.image", previewMode: .image,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        case "svg", "ico", "avif":
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .image,
                         kindLocalizationKey: "artifact.kind.image", previewMode: .quickLook,
                         isRichFinishedDeliverable: true, isAuxiliaryFile: false)
        default:
            if mime.hasPrefix("image/") {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .image,
                             kindLocalizationKey: "artifact.kind.image",
                             previewMode: mime.contains("svg") ? .quickLook : .image,
                             isRichFinishedDeliverable: true, isAuxiliaryFile: false)
            }
            if mime.hasPrefix("video/") {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .video,
                             kindLocalizationKey: "artifact.kind.video", previewMode: .quickLook,
                             isRichFinishedDeliverable: true, isAuxiliaryFile: false)
            }
            if mime.hasPrefix("audio/") {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .audio,
                             kindLocalizationKey: "artifact.kind.audio", previewMode: .quickLook,
                             isRichFinishedDeliverable: true, isAuxiliaryFile: false)
            }
            if mime == "text/html" {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .html,
                             kindLocalizationKey: "artifact.kind.webPage", previewMode: .html,
                             isRichFinishedDeliverable: true, isAuxiliaryFile: false)
            }
            if mime == "text/markdown" {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .markdown,
                             kindLocalizationKey: "artifact.kind.document", previewMode: .markdown,
                             isRichFinishedDeliverable: false, isAuxiliaryFile: true)
            }
            if mime.hasPrefix("text/") || mime == "application/json" {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .text,
                             kindLocalizationKey: "artifact.kind.text",
                             previewMode: .code(language: mime == "application/json" ? "json" : "text"),
                             isRichFinishedDeliverable: false, isAuxiliaryFile: true)
            }
            if mime == "application/pdf" {
                return .init(fileName: baseName, fileExtension: ext, iconStyle: .pdf,
                             kindLocalizationKey: "artifact.kind.document", previewMode: .quickLook,
                             isRichFinishedDeliverable: true, isAuxiliaryFile: false)
            }
            return .init(fileName: baseName, fileExtension: ext, iconStyle: .generic,
                         kindLocalizationKey: "artifact.kind.file", previewMode: .quickLook,
                         isRichFinishedDeliverable: false, isAuxiliaryFile: false)
        }
    }
}

/// Mobile adaptation of desktop `partitionTurnFileArtifactsForDisplay` (`turnFileDeliverables.ts`):
/// separates inline-previewable images, final user-facing deliverables, and intermediate
/// process/working files (drafts, logs, helper scripts) while never hiding a turn's sole file.
enum ConversationArtifactPartitioner {
    static let collapsedPrimaryCardCount = 3
    static let collapsedInlineImageCount = 4

    struct Partition<Item> {
        let inlineImages: [Item]
        let primaryFiles: [Item]
        let processFiles: [Item]
    }

    private static let htmlEntryNames: Set<String> = ["index.html", "index.htm"]
    private static let processStemPatterns: [NSRegularExpression] = [
        try! NSRegularExpression(
            pattern: #"(?:^|[-_\s.])(?:readme|changelog|todo|notes?|memo|plan|outline|draft|scratch|progress|wip|tmp|temp|intermediate|storyboard|prompts?|worklog|devlog|debug|logs?)(?:$|[-_\s.\d])"#,
            options: [.caseInsensitive]
        ),
        try! NSRegularExpression(
            pattern: #"(?:项目记录|工作记录|执行记录|任务记录|开发记录|修改记录|操作记录|过程记录|草稿|大纲|提纲|备忘|日志|暂存|中间稿|初稿)"#
        )
    ]

    static func partition<Item>(
        _ items: [Item],
        trailingReplyTexts: [String],
        id: (Item) -> String,
        fileName: (Item) -> String,
        mimeType: (Item) -> String?,
        sizeBytes: (Item) -> Int64?,
        isReadyForInlineImage: (Item) -> Bool
    ) -> Partition<Item> {
        var inlineImages: [Item] = []
        var fileItems: [Item] = []

        for item in items {
            let name = fileName(item)
            let mime = mimeType(item)
            if isReadyForInlineImage(item),
               ConversationArtifactDescriptor.isInlinePreviewableImage(
                   fileName: name, mimeType: mime, sizeBytes: sizeBytes(item)
               ) {
                inlineImages.append(item)
            } else {
                fileItems.append(item)
            }
        }

        if fileItems.count <= 1 {
            return Partition(inlineImages: inlineImages, primaryFiles: fileItems, processFiles: [])
        }

        let normalizedReply = trailingReplyTexts
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
            .replacingOccurrences(of: "\\", with: "/")
            .lowercased()

        let descriptors = Dictionary(uniqueKeysWithValues: fileItems.map { item in
            (id(item), ConversationArtifactDescriptor.describe(fileName: fileName(item), mimeType: mimeType(item)))
        })

        let referencedIDs: Set<String> = {
            guard !normalizedReply.isEmpty else { return [] }
            var matched = Set<String>()
            for item in fileItems {
                let base = (fileName(item) as NSString).lastPathComponent
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                guard base.count >= 4, base.contains(".") else { continue }
                let escaped = NSRegularExpression.escapedPattern(for: base)
                let encoded = base.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)?.lowercased() ?? base
                let encodedEscaped = NSRegularExpression.escapedPattern(for: encoded)
                let pattern = "(?:^|[^a-z0-9_-])(?:\(escaped)|\(encodedEscaped))(?:$|[^a-z0-9_-])"
                if normalizedReply.range(of: pattern, options: .regularExpression) != nil {
                    matched.insert(id(item))
                }
            }
            return matched
        }()

        var demotedIDs = Set<String>()
        var primary = fileItems

        func applyDemotion(_ predicate: (Item) -> Bool) {
            let toDemote = primary.filter(predicate)
            guard !toDemote.isEmpty, toDemote.count < primary.count else { return }
            for item in toDemote { demotedIDs.insert(id(item)) }
            primary.removeAll { demotedIDs.contains(id($0)) }
        }

        // Layer A: When the trailing reply explicitly references a strict subset of files,
        // treat those as the intended deliverables.
        if primary.count > 1, !referencedIDs.isEmpty {
            let referencedCount = primary.filter { referencedIDs.contains(id($0)) }.count
            if referencedCount > 0, referencedCount < primary.count {
                applyDemotion { !referencedIDs.contains(id($0)) }
            }
        }

        // Layer B: Consolidate multiple HTML files when an index.html entry page exists.
        if primary.count > 1 {
            let htmlCandidates = primary.filter { descriptors[id($0)]?.iconStyle == .html }
            let hasEntry = htmlCandidates.contains {
                htmlEntryNames.contains((fileName($0) as NSString).lastPathComponent.lowercased())
            }
            if htmlCandidates.count > 1, hasEntry {
                applyDemotion { item in
                    descriptors[id(item)]?.iconStyle == .html
                        && !htmlEntryNames.contains((fileName(item) as NSString).lastPathComponent.lowercased())
                        && !referencedIDs.contains(id(item))
                }
            }
        }

        // Layer C: Demote obvious working logs / notes / outlines / drafts whenever another
        // non-process deliverable survives.
        if primary.count > 1 {
            let hasNonProcessRich = primary.contains { item in
                descriptors[id(item)]?.isRichFinishedDeliverable == true && !isProcessNamedFile(fileName(item))
            }
            applyDemotion { item in
                isProcessNamedFile(fileName(item))
                    && (hasNonProcessRich || !referencedIDs.contains(id(item)))
            }
        }

        // Layer D: When finished rich deliverables (Office / PDF / HTML / media / archive) exist,
        // demote unlinked auxiliary Markdown / Text / Code files.
        if primary.count > 1, primary.contains(where: { descriptors[id($0)]?.isRichFinishedDeliverable == true }) {
            applyDemotion { item in
                descriptors[id(item)]?.isAuxiliaryFile == true && !referencedIDs.contains(id(item))
            }
        }

        let processFiles = fileItems.filter { demotedIDs.contains(id($0)) }
        return Partition(inlineImages: inlineImages, primaryFiles: primary, processFiles: processFiles)
    }

    static func isProcessNamedFile(_ fileName: String) -> Bool {
        let base = (fileName as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty else { return false }
        let stem = (base as NSString).deletingPathExtension
        let target = stem.isEmpty ? base : stem
        let range = NSRange(target.startIndex..., in: target)
        return processStemPatterns.contains { $0.firstMatch(in: target, range: range) != nil }
    }
}

struct RemoteToolState: Codable, Equatable, Identifiable {
    let toolCallId: String
    let runId: String?
    let revision: String
    let name: String
    let status: String
    let summary: String
    let startedAt: String?
    let finishedAt: String?
    let error: RemoteCommonError?
    let summaryTruncated: Bool?

    var id: String { toolCallId }
}

enum RemoteDetailSynchronizationState {
    case initial, syncing, waitingForProjection, repairingDisplay, verifyingState, ready, interrupted

    static func afterReadFailure(code: Int?, reason: String? = nil,
                                 reasonDetail: String? = nil) -> RemoteDetailSynchronizationState {
        guard code == 47014 else { return .interrupted }
        // Unknown/legacy reasons still retry the original read, but cannot assert
        // that a first import is underway or that task execution has succeeded.
        guard reason == "SYNC_IN_PROGRESS" else { return .verifyingState }
        switch reasonDetail {
        case "INITIAL_IMPORT": return .waitingForProjection
        case "DISPLAY_REPAIR_DEFERRED": return .repairingDisplay
        default: return .verifyingState
        }
    }

    var isWaitingForRead: Bool {
        self == .waitingForProjection || self == .repairingDisplay || self == .verifyingState
    }

    var pausesLiveActivity: Bool { self == .repairingDisplay || self == .verifyingState }

    var usesWaitDeadline: Bool { self == .waitingForProjection || self == .verifyingState }

    func waitingMessage(noProgressSeconds: TimeInterval, networkAvailable: Bool = true,
                        desktopOffline: Bool = false) -> String? {
        guard networkAvailable, !desktopOffline, usesWaitDeadline,
              noProgressSeconds >= RemoteActivityPresentation.syncWarningDelay else { return nil }
        return "任务状态暂未更新，请稍后查看。"
    }
}

struct RemoteConversationStatusNotice: Equatable {
    let title: String
    let detail: String?
    var isInformational = false
    var terminalRunID: String? = nil

    var stoppedTurnUsage: RemoteTurnUsage? = nil

    /// Only the response immediately before this notice can use it as its result.
    func concludes(_ response: [RemoteMessageItem], latestUser: RemoteMessage?) -> Bool {
        guard let terminalRunID else { return false }
        for case .message(let message) in response {
            if let runID = message.runId { return runID == terminalRunID }
        }
        // Older projections can carry the run ID on the user message alone.
        guard let latestUser, latestUser.runId == terminalRunID, let first = response.first else { return false }
        return RemoteDecimalString.compare(first.displayOrdinal, latestUser.effectiveDisplayOrdinal) == .orderedDescending
    }
}

enum RemoteResponseActivityDateParser {
    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private static let standard = ISO8601DateFormatter()

    // A message's timestamp is immutable, and the same messages are measured
    // repeatedly as SwiftUI lays out a conversation during navigation.
    private static let parsedDates: NSCache<NSString, NSDate> = {
        let cache = NSCache<NSString, NSDate>()
        cache.countLimit = 2048
        return cache
    }()

    static func date(from value: String) -> Date? {
        let key = value as NSString
        if let cached = parsedDates.object(forKey: key) { return cached as Date }
        guard let date = fractional.date(from: value) ?? standard.date(from: value) else { return nil }
        parsedDates.setObject(date as NSDate, forKey: key)
        return date
    }
}

/// One recovery deadline per detail lifetime. Hints coalesce; a read response
/// may replace the deadline with its retry delay. Confined to the main thread.
struct RemotePartialReadBackoff {
    private var lastVersion: [String]?
    private var multiplier = 1

    mutating func delay(version: [String], retryAfterMs: Int?, activeInterval: TimeInterval? = nil) -> TimeInterval {
        multiplier = lastVersion == version ? min(64, multiplier * 2) : 1
        lastVersion = version
        let floor = max(1, Double(retryAfterMs ?? 2_000) / 1_000)
        let local = min(10, floor) * Double(multiplier)
        return max(floor, min(activeInterval ?? 60, local))
    }
}

final class RemoteDetailRefreshScheduler {
    struct Key: Equatable {
        let sessionId: String
        let generation: Int
    }
    typealias Schedule = (TimeInterval, @escaping () -> Void) -> (() -> Void)
    private let now: () -> TimeInterval
    private let schedule: Schedule
    private let refresh: (Key) -> Void
    private var pending: (key: Key, deadline: TimeInterval, routineOnly: Bool)?
    private var cancelWork: (() -> Void)?
    private var revision = 0

    init(
        now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
        schedule: @escaping Schedule = { delay, work in
            let timer = Timer(timeInterval: delay, repeats: false) { _ in work() }
            RunLoop.main.add(timer, forMode: .common)
            return { timer.invalidate() }
        },
        refresh: @escaping (Key) -> Void
    ) {
        self.now = now
        self.schedule = schedule
        self.refresh = refresh
    }

    deinit { cancelWork?() }

    func request(for key: Key, after delay: TimeInterval, replacingDeadline: Bool = false,
                 routine: Bool = false) {
        let deadline = now() + delay
        // A catalog change or partial read still needs a snapshot after the run ends,
        // even when it shares an earlier timer with the running-task poll.
        let routineOnly = routine && (pending?.key != key || pending?.routineOnly == true)
        if !replacingDeadline, let pending, pending.key == key, pending.deadline <= deadline {
            self.pending?.routineOnly = routineOnly
            return
        }
        cancel()
        pending = (key, deadline, routineOnly)
        let expectedRevision = revision
        cancelWork = schedule(delay) { [weak self] in
            guard let self, self.revision == expectedRevision, self.pending?.key == key else { return }
            self.pending = nil
            self.cancelWork = nil
            self.refresh(key)
        }
    }

    func cancelRoutinePoll() {
        if pending?.routineOnly == true { cancel() }
    }

    func cancel() {
        revision &+= 1
        cancelWork?()
        cancelWork = nil
        pending = nil
    }
}

/// Tracks background refresh separately from the user's ability to send.
/// The desktop can publish input changes independently of messages and runs.
struct RemoteInputVersionConflict {
    let sessionId: String
    let deviceId: String
    let inputVersion: String
    let controlVersion: String
    private var retryIndex = 0
    private static let retryDelays: [TimeInterval] = [1, 3, 6, 10]

    init(sessionId: String, deviceId: String, inputVersion: String, controlVersion: String) {
        self.sessionId = sessionId
        self.deviceId = deviceId
        self.inputVersion = inputVersion
        self.controlVersion = controlVersion
    }

    func resolved(by session: RemoteSessionSummary) -> Bool {
        guard session.sessionId == sessionId, session.deviceId == deviceId,
              let input = RemoteDecimalString.compare(session.inputVersion ?? "0", inputVersion),
              let control = RemoteDecimalString.compare(session.controlVersion, controlVersion),
              input != .orderedAscending, control != .orderedAscending else { return false }
        return input == .orderedDescending || control == .orderedDescending
    }

    var needsManualRetry: Bool { retryIndex > Self.retryDelays.count }

    mutating func nextRetryDelay() -> TimeInterval? {
        guard !needsManualRetry else { return nil }
        defer { retryIndex += 1 }
        return retryIndex < Self.retryDelays.count ? Self.retryDelays[retryIndex] : nil
    }

    mutating func restart() { retryIndex = 0 }
}

/// Bounded read-only repair. A terminal run can be published before its
/// assistant message or artifact manifest. Never synthesize a reply from tools.
struct RemoteTerminalDelivery {
    private static let delays: [TimeInterval] = [2, 6, 15, 40]
    private(set) var attempts = 0
    var nextDelay: TimeInterval? { attempts < Self.delays.count ? Self.delays[attempts] : nil }
    // One final foreground read after two minutes for a file published late
    // without a change event. Do not extend the whole-reply waiting budget.
    var nextManifestDelay: TimeInterval? { attempts == Self.delays.count ? 60 : nextDelay }
    mutating func didRequest() { attempts += 1 }

    static func needsReply(_ cache: RemoteSessionCache) -> Bool {
        guard cache.session.run?.status == "succeeded" else { return false }
        // Content references load independently and still gate the actual read receipt.
        return !RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true,
            partial: false, contentIsLoaded: { _ in true })
    }

    static func needsManifest(_ cache: RemoteSessionCache, artifacts: [RemoteArtifact]) -> Bool {
        guard let run = cache.session.run, run.status == "succeeded" else { return false }
        return cache.messages.contains { item in
            guard case .message(let reply) = item, reply.role == "assistant", reply.runId == run.runId,
                  reply.status == "complete", reply.contentState == "complete" else { return false }
            return reply.blocks.contains { block in
                if RemoteConversationArtifacts.isRetryableSnapshot(block) {
                    let index = RemoteConversationArtifacts.manifestsByMessage(artifacts, sessionId: cache.session.sessionId)
                    return RemoteConversationArtifacts.recoveredSnapshot(
                        block, messageID: reply.messageId, manifestsByMessage: index) == nil
                }
                guard block.type == "artifact", block.artifactId?.isEmpty == false,
                      block.availability != "ready",
                      ["", "upload_pending", "sync_pending"].contains(block.reason?.lowercased() ?? "") else { return false }
                let manifest = RemoteArtifact.matchingManifest(for: block, sessionId: cache.session.sessionId, in: artifacts)
                return manifest?.canPromotePlaceholder(block, inMessageIDs: [reply.messageId]) != true
            }
        }
    }
}

enum RemoteResponseFolding {
    // Never hide a pending decision, unresolved reference, failed response,
    // or a deliverable. Keep the two newest assistant turns expanded.
    static func canFold(_ items: [RemoteMessageItem], newerReplies: Int) -> Bool {
        guard newerReplies >= 2 else { return false }
        var size = 0
        for item in items {
            guard case .message(let message) = item, message.role == "assistant", message.status == "complete",
                  message.contentState == "complete", !message.blocks.isEmpty else { return false }
            for block in message.blocks {
                guard ["text", "markdown", "thinking"].contains(block.type), block.contentRef == nil else { return false }
                size += block.text?.utf8.count ?? 0
            }
        }
        return size >= 2400
    }
}

enum RemoteDetailRefreshPolicy {
    /// A completed tool step can precede the answer, even after a terminal run event.
    /// Only a current full snapshot ending in a visible reply can retire the fallback.
    static func canCancelRoutinePoll(after snapshot: RemoteSessionCache) -> Bool {
        guard let run = snapshot.session.run, run.status == "succeeded",
              snapshot.lastAppliedSeq == snapshot.session.latestSeq,
              case .message(let reply)? = snapshot.messages.last,
              reply.role == "assistant", reply.runId == run.runId,
              reply.status == "complete", reply.contentState == "complete",
              let last = reply.blocks.last, ["text", "markdown"].contains(last.type),
              last.contentRef == nil, last.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        else { return false }
        return RemoteConversationVisibility.isVisible(.message(reply))
    }

    /// Keep recovery aligned with the activity the user can still see, including
    /// newly created tasks awaiting first projection and desktop-originated streams.
    static func interval(
        run: RemoteSessionRun?,
        messages: [RemoteMessageItem],
        awaitingProjection: Bool = false
    ) -> TimeInterval? {
        if awaitingProjection { return 3 }
        if let interval = RemoteRunControlResolver.refreshInterval(status: run?.status) { return interval }
        if run?.status == "starting" { return 6 }
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: messages)
        return messages.contains { item in
            guard case .message(let message) = item, message.role != "user" else { return false }
            return RemoteActivityPresentation.showsStreamingIndicator(
                for: message, run: run, latestUser: latestUser
            )
        } ? 6 : nil
    }

    static func catalogIsAhead(_ summary: RemoteSessionSummary, of cache: RemoteSessionCache) -> Bool {
        guard summary.sessionId == cache.session.sessionId,
              summary.deviceId == cache.session.deviceId else { return false }
        if RemoteDecimalString.compare(summary.latestSeq, cache.lastAppliedSeq) == .orderedDescending
            || RemoteDecimalString.compare(summary.inputVersion ?? "0", cache.session.inputVersion ?? "0") == .orderedDescending
            || RemoteDecimalString.compare(summary.controlVersion, cache.session.controlVersion) == .orderedDescending {
            return true
        }
        if summary.latestSeq == cache.lastAppliedSeq, summary.historyCoverage != cache.session.historyCoverage,
           summary.historyCoverage != nil { return true }
        guard RemoteDecimalString.compare(summary.controlVersion, cache.session.controlVersion) == .orderedSame,
              let run = summary.run else { return false }
        guard let current = cache.session.run else {
            return RemoteDecimalString.compare(summary.latestSeq, cache.lastAppliedSeq) != .orderedAscending
        }
        guard run.runId == current.runId else { return false }
        return RemoteDecimalString.compare(run.statusVersion, current.statusVersion) == .orderedDescending
    }

    /// Ends the temporary post-command 6-second refresh boost as soon as the turn has
    /// reached a terminal state with no active streaming output or unresolved command.
    static func shouldClearRefreshBoost(
        run: RemoteSessionRun?,
        messages: [RemoteMessageItem],
        awaitingProjection: Bool,
        hasPendingRunCommand: Bool
    ) -> Bool {
        guard !awaitingProjection, !hasPendingRunCommand,
              let status = run?.status,
              ["succeeded", "failed", "cancelled", "interrupted"].contains(status) else {
            return false
        }
        return interval(run: run, messages: messages, awaitingProjection: false) == nil
    }
}

/// Keeps a submitted turn visible while its command, run and messages arrive
/// independently. Updates to the preceding turn are not an acknowledgement.
struct RemoteOptimisticContinuation: Equatable {
    let id: UUID
    let sessionId: String
    let text: String
    let attachmentCount: Int
    var commandId: String?
    var runId: String? = nil
    let baselineUserMessageIds: Set<String>
    let baselineResponseMessageIds: Set<String>
    let baselineRunId: String?
    var baselineDisplayOrdinal: String? = nil

    /// Resolves the authoritative runId from either the command receipt or any
    /// newly projected message carrying this continuation's commandId.
    func effectiveRunId(in messages: [RemoteMessageItem]) -> String? {
        if let runId { return runId }
        guard let commandId else { return nil }
        return messages.compactMap { item -> String? in
            guard case .message(let message) = item,
                  !baselineUserMessageIds.contains(message.messageId),
                  !baselineResponseMessageIds.contains(message.messageId),
                  message.commandId == commandId else { return nil }
            return message.runId
        }.first
    }

    private func authoritativeResponse(
        in messages: [RemoteMessageItem],
        visibleOnly: Bool = false
    ) -> RemoteMessage? {
        let resolvedRunId = effectiveRunId(in: messages)
        return messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role != "user",
                  !visibleOnly || RemoteConversationVisibility.isVisible(item),
                  !isPreviousResponse(message) else { return nil }
            if let commandId, let projectedCommandId = message.commandId {
                return commandId == projectedCommandId ? message : nil
            }
            if let resolvedRunId, let projectedRunId = message.runId {
                return resolvedRunId == projectedRunId ? message : nil
            }
            return nil
        }.min {
            RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending
        }
    }

    func projectedUser(in messages: [RemoteMessageItem]) -> RemoteMessage? {
        let candidates = messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "user",
                  !baselineUserMessageIds.contains(message.messageId) else { return nil }
            return message
        }
        // Prefer authoritative identity over an earlier legacy text match.
        if let commandId, let user = candidates.first(where: { $0.commandId == commandId }) { return user }
        let resolvedRunId = effectiveRunId(in: messages)
        let compatible = candidates.filter { message in
            if let commandId, let projected = message.commandId, commandId != projected { return false }
            if let resolvedRunId, let projected = message.runId, resolvedRunId != projected { return false }
            return true
        }
        if let resolvedRunId, let user = compatible.first(where: { $0.runId == resolvedRunId }) { return user }
        let legacyMatches = compatible.filter { message in
            // A new run may be projected before its receipt. Legacy desktops can
            // omit commandId; use exact text only when no known identity conflicts.
            guard message.commandId == nil,
                  message.runId == nil || message.runId != baselineRunId else { return false }
            if let baselineDisplayOrdinal,
               RemoteDecimalString.compare(message.effectiveDisplayOrdinal, baselineDisplayOrdinal) != .orderedDescending {
                return false
            }
            let projectedText = message.blocks.filter { ["text", "markdown"].contains($0.type) }
                .compactMap(\.text).joined(separator: "\n\n")
            let visibleText = projectedText.isEmpty ? message.preview : projectedText
            return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && visibleText.trimmingCharacters(in: .whitespacesAndNewlines)
                    == text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if legacyMatches.count == 1 { return legacyMatches.first }
        // When our response is already authoritatively identified (by commandId
        // or runId), allow a unique unlinked post-baseline user message immediately
        // preceding that response (covers attachment-only / contentRef / normalized text).
        if let response = authoritativeResponse(in: messages) {
            let unlinkedBeforeResponse = compatible.filter { message in
                guard message.commandId == nil, message.runId == nil else { return false }
                if let baselineDisplayOrdinal,
                   RemoteDecimalString.compare(message.effectiveDisplayOrdinal, baselineDisplayOrdinal) != .orderedDescending {
                    return false
                }
                return RemoteDecimalString.compare(message.effectiveDisplayOrdinal, response.effectiveDisplayOrdinal) == .orderedAscending
            }
            if let nearest = unlinkedBeforeResponse.max(by: {
                RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending
            }) {
                let hasInterveningUser = candidates.contains { other in
                    other.messageId != nearest.messageId
                        && RemoteDecimalString.compare(other.effectiveDisplayOrdinal, nearest.effectiveDisplayOrdinal) == .orderedDescending
                        && RemoteDecimalString.compare(other.effectiveDisplayOrdinal, response.effectiveDisplayOrdinal) == .orderedAscending
                }
                if !hasInterveningUser { return nearest }
            }
        }
        return nil
    }

    func isPreviousResponse(_ message: RemoteMessage) -> Bool {
        message.role != "user" && (baselineResponseMessageIds.contains(message.messageId)
            || (baselineRunId != nil && message.runId == baselineRunId && message.runId != runId))
    }

    func hasResponse(in messages: [RemoteMessageItem]) -> Bool {
        let user = projectedUser(in: messages)
        let expectedRunId = effectiveRunId(in: messages) ?? user?.runId
        return messages.contains { item in
            guard case .message(let message) = item, message.role != "user",
                  !isPreviousResponse(message) else { return false }
            if let commandId, let projectedCommandId = message.commandId {
                return commandId == projectedCommandId
            }
            if let expectedRunId, let projectedRunId = message.runId {
                return expectedRunId == projectedRunId
            }
            guard let user, message.commandId == nil, message.runId == nil else { return false }
            guard RemoteDecimalString.compare(message.effectiveDisplayOrdinal, user.effectiveDisplayOrdinal) == .orderedDescending
            else { return false }
            // Unlinked replies belong only to the interval before the next user
            // turn, which may have been submitted from another device.
            return !messages.contains { item in
                guard case .message(let nextUser) = item, nextUser.role == "user" else { return false }
                return RemoteDecimalString.compare(nextUser.effectiveDisplayOrdinal, user.effectiveDisplayOrdinal) == .orderedDescending
                    && RemoteDecimalString.compare(nextUser.effectiveDisplayOrdinal, message.effectiveDisplayOrdinal) == .orderedAscending
            }
        }
    }

    // The server's user row supplies the turn boundary for anonymous fragments.
    // Only defer new fragments for display; the sync cache retains every revision.
    private func deferredUntilUser(_ message: RemoteMessage) -> Bool {
        guard message.role != "user", message.runId == nil, message.commandId == nil,
              !baselineResponseMessageIds.contains(message.messageId) else { return false }
        guard let baselineDisplayOrdinal else { return true }
        return RemoteDecimalString.compare(message.effectiveDisplayOrdinal, baselineDisplayOrdinal) == .orderedDescending
    }

    func deferredUntilUser(_ item: RemoteMessageItem) -> Bool {
        guard case .message(let message) = item else { return false }
        return deferredUntilUser(message)
    }

    func messagesForDisplay(_ messages: [RemoteMessageItem]) -> [RemoteMessageItem] {
        guard projectedUser(in: messages) == nil else { return messages }
        return messages.filter { !deferredUntilUser($0) }
    }

    /// Identifies the first visible projected response message belonging to this
    /// continuation while its user message is still unprojected, so the optimistic
    /// user bubble renders immediately above that response instead of underneath it.
    func placementResponseMessageID(in messages: [RemoteMessageItem]) -> String? {
        guard projectedUser(in: messages) == nil else { return nil }
        if let linked = authoritativeResponse(in: messages, visibleOnly: true) { return linked.messageId }
        guard effectiveRunId(in: messages) == nil else { return nil }
        let nonBaselineUsers = messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "user",
                  !baselineUserMessageIds.contains(message.messageId) else { return nil }
            return message
        }
        let orphanResponses = messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role != "user",
                  RemoteConversationVisibility.isVisible(item),
                  !isPreviousResponse(message), !deferredUntilUser(message) else { return nil }
            if let commandId, let projectedCommandId = message.commandId, commandId != projectedCommandId {
                return nil
            }
            if let baselineDisplayOrdinal,
               RemoteDecimalString.compare(message.effectiveDisplayOrdinal, baselineDisplayOrdinal) != .orderedDescending {
                return nil
            }
            if let responseRunId = message.runId,
               nonBaselineUsers.contains(where: { $0.runId == responseRunId }) {
                return nil
            }
            let precededByNewUser = nonBaselineUsers.contains { user in
                if let baselineDisplayOrdinal,
                   RemoteDecimalString.compare(user.effectiveDisplayOrdinal, baselineDisplayOrdinal) != .orderedDescending {
                    return false
                }
                return RemoteDecimalString.compare(user.effectiveDisplayOrdinal, message.effectiveDisplayOrdinal) != .orderedDescending
            }
            return precededByNewUser ? nil : message
        }
        return orphanResponses.min {
            RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending
        }?.messageId
    }

    func hasTerminalRun(_ run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        RemoteActivityPresentation.hasTerminalRun(commandId: commandId,
            runId: effectiveRunId(in: messages) ?? projectedUser(in: messages)?.runId, run: run, messages: messages)
    }

    func awaitsRunProjection(_ run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        guard let run else { return true }
        if let expectedRunId = effectiveRunId(in: messages) ?? projectedUser(in: messages)?.runId {
            return expectedRunId != run.runId
        }
        // A new run may precede both the receipt and user-message projection.
        // The placeholder can remain, but must not hide that run's status.
        return run.runId == baselineRunId
    }

    func canRetire(run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        // The response/terminal event can precede the user message. Keep the
        // local user bubble until it has a replacement, even after completion.
        projectedUser(in: messages) != nil && (hasResponse(in: messages) || hasTerminalRun(run, messages: messages))
    }
}

/// Stable display identity is independent of streaming text and window position.
struct RemoteResponseBlock: Identifiable {
    let block: RemoteContentBlock
    let messageId: String
    var id: String { messageId + ":" + (block.blockId ?? block.toolCallId.map { block.type + ":" + $0 } ?? block.id) }
}

struct RemoteResponseSection: Identifiable {
    // nil denotes a consecutive run of activity; a message retains its normal renderer.
    let message: RemoteMessageItem?
    var blocks: [RemoteResponseBlock]
    var isActivity: Bool { message == nil }
    var id: String { (isActivity ? "activity:" : "message:") + (blocks.first?.id ?? message?.id ?? "") }
}

enum RemoteResponseLayout {
    static let liveWindowSteps = 5

    static func sections(_ items: [RemoteMessageItem]) -> [RemoteResponseSection] {
        let inputIds = Set(items.flatMap { item -> [String] in
            guard case .message(let message) = item else { return [] }
            return message.blocks.filter { $0.type == "tool_input" }.compactMap(\.toolCallId)
        })
        var result = [RemoteResponseSection]()
        for item in items {
            if case .message(let message) = item, message.blocks.isEmpty,
               message.contentState == "complete", message.status != "error",
               message.preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
            guard case .message(let message) = item, !message.blocks.isEmpty,
                  message.contentState != "desktop_only" else {
                // Older desktop versions sent raw tool output in the preview.
                if case .message(let fallback) = item, fallback.role == "tool" { continue }
                result.append(RemoteResponseSection(message: item, blocks: []))
                continue
            }
            for block in message.blocks {
                if ["artifact", "attachment", "tool"].contains(block.type) { continue }
                // Empty streamed text is not a reply boundary. It must not split
                // one activity run into many individually visible steps.
                if ["text", "markdown"].contains(block.type), block.contentRef == nil,
                   block.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false { continue }
                if ["text", "markdown"].contains(block.type),
                   block.text?.trimmingCharacters(in: .whitespacesAndNewlines) == "请升级 App 查看完整内容" { continue }
                if block.type == "tool_output", let id = block.toolCallId, inputIds.contains(id) { continue }
                let activity = ["thinking", "tool_input", "tool_output"].contains(block.type)
                let processNotice = isProcessNotice(block)
                let row = RemoteResponseBlock(block: block, messageId: message.messageId)
                if let last = result.last, last.isActivity == activity,
                   activity || (last.message?.id == item.id
                                && last.blocks.last.map { isProcessNotice($0.block) } == processNotice) {
                    result[result.count - 1].blocks.append(row)
                } else {
                    result.append(RemoteResponseSection(message: activity ? nil : item, blocks: [row]))
                }
            }
        }
        return result
    }

    struct ProcessPresentation {
        let folded: [RemoteResponseSection]
        let visible: [RemoteResponseSection]

        var trailingAnswerID: String? {
            for section in visible.reversed() {
                guard isAnswerSection(section) else { break }
                guard case .message(let message) = section.message else { continue }
                if section.blocks.isEmpty, message.status != "error",
                   !message.preview.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return section.id }
                if section.blocks.contains(where: { ["text", "markdown"].contains($0.block.type) }) { return section.id }
            }
            return nil
        }
    }

    /// Reconnect and auto-compaction notices are mid-turn process details and
    /// fold with the steps around them, matching desktop getTurnAnswerStartIndex.
    static func isProcessNotice(_ block: RemoteContentBlock) -> Bool {
        guard block.type == "notice" else { return false }
        if block.display?.kind == "model_reconnect" { return true }
        if block.display?.kind == "context_compaction" {
            return block.display?.mode != "manual"
        }
        return false
    }

    static func isAnswerSection(_ section: RemoteResponseSection) -> Bool {
        if section.isActivity {
            return !section.blocks.isEmpty && section.blocks.allSatisfy { $0.block.type == "error" }
        }
        if section.blocks.isEmpty { return true }
        return section.blocks.contains { !isProcessNotice($0.block) }
    }

    /// Mirror desktop getTurnAnswerStartIndex: the trailing run of answer sections
    /// (plain reply text, errors, and non-process notices).
    static func answerStartIndex(in sections: [RemoteResponseSection]) -> Int {
        var index = sections.count
        while index > 0 && isAnswerSection(sections[index - 1]) {
            index -= 1
        }
        return index
    }

    /// A terminal notice can be the only result when execution ends at a tool.
    /// Keep the transcript in order inside the disclosure and surface any errors
    /// or pending user actions alongside the trailing answer.
    static func processPresentation(
        in sections: [RemoteResponseSection], isInProgress: Bool, tools: [RemoteToolState],
        hasTerminalNotice: Bool = false
    ) -> ProcessPresentation {
        let answerStart = answerStartIndex(in: sections)
        guard !isInProgress, answerStart > 0,
              answerStart < sections.count || hasTerminalNotice
                || sections.contains(where: { $0.blocks.contains { $0.block.type == "error" } }) else {
            return ProcessPresentation(folded: [], visible: sections)
        }
        var folded = [RemoteResponseSection]()
        var visible = [RemoteResponseSection]()
        for (index, section) in sections.enumerated() {
            guard index < answerStart else {
                visible.append(section)
                continue
            }
            if section.blocks.isEmpty {
                // Desktop-only previews have no blocks but retain their message renderer.
                if case .message(let message) = section.message, message.status != "error" {
                    folded.append(section)
                } else {
                    visible.append(section)
                }
                continue
            }
            let attention = section.blocks.filter { $0.block.type == "error" || requiresUserAction($0.block, tools: tools) }
            let attentionIds = Set(attention.map(\.id))
            let ordinary = section.blocks.filter { !attentionIds.contains($0.id) }
            if !ordinary.isEmpty {
                folded.append(RemoteResponseSection(message: section.message, blocks: ordinary))
            }
            if !attention.isEmpty {
                visible.append(RemoteResponseSection(message: section.message, blocks: attention))
            }
        }
        return ProcessPresentation(folded: folded, visible: visible)
    }

    /// Mirror desktop shouldFoldActivityGroup: a settled activity run only folds
    /// behind a summary header when it contains at least two non-thinking steps.
    /// Runs with only thinking or a single tool step render directly without
    /// double-folding.
    static func shouldFoldActivityGroup(_ blocks: [RemoteContentBlock]) -> Bool {
        var seenToolCallIDs = Set<String>()
        var toolStepCount = 0
        for block in blocks where block.type != "thinking" {
            if let id = block.toolCallId, !seenToolCallIDs.insert(id).inserted {
                continue
            }
            toolStepCount += 1
            if toolStepCount > 1 { return true }
        }
        return false
    }

    static func requiresUserAction(_ block: RemoteContentBlock, tools: [RemoteToolState]) -> Bool {
        guard let id = block.toolCallId, let tool = tools.first(where: { $0.toolCallId == id }) else { return false }
        return ["waiting_user", "waiting_approval"].contains(tool.status)
    }

    static func needsAttention(_ block: RemoteContentBlock, tools: [RemoteToolState]) -> Bool {
        if block.display?.kind == "error" { return true }
        guard let id = block.toolCallId, let tool = tools.first(where: { $0.toolCallId == id }) else { return false }
        return ["failed", "cancelled", "waiting_user", "waiting_approval"].contains(tool.status)
    }

    /// Mirror desktop isTransientActivityItem: only plan updates and background
    /// command output waits drop out once settled. Settled thoughts stay visible
    /// in the live window as compact one-line disclosures.
    static func isTransient(_ block: RemoteContentBlock) -> Bool {
        guard block.type == "tool_input" || block.type == "tool_output" else { return false }
        let name = String((block.toolName ?? "").lowercased().filter { !$0.isWhitespace && $0 != "_" })
        if ["todowrite", "updateplan", "progresscard"].contains(name) { return true }
        if name == "process", let data = block.text?.data(using: .utf8),
           let input = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            let action = (input["action"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            return ["poll", "log", "list"].contains(action)
        }
        return false
    }

    struct Window {
        let recent: Set<Int>
        let earlier: Set<Int>
        let earlierStepCount: Int
    }

    /// Mirror desktop getLiveActivityWindow: keeps the latest work steps along
    /// with the thoughts that drove them, while older work folds behind one
    /// "earlier steps" line. Settled transient waits/plan updates drop out
    /// unless they are the live tail; pending user actions always stay visible.
    static func window(_ blocks: [RemoteContentBlock], tools: [RemoteToolState], limit: Int = liveWindowSteps) -> Window {
        guard !blocks.isEmpty else { return Window(recent: [], earlier: [], earlierStepCount: 0) }
        let workSteps = blocks.indices.filter { !isTransient(blocks[$0]) && blocks[$0].type != "thinking" }
        let earlierStepCount = max(0, workSteps.count - max(1, limit))
        var windowStart = 0
        if earlierStepCount > 0 {
            windowStart = workSteps[earlierStepCount]
            // Keep thoughts that directly led into the first visible step attached to it.
            while windowStart > 0 && blocks[windowStart - 1].type == "thinking" {
                windowStart -= 1
            }
        }
        let lastIndex = blocks.indices.last
        var recent = Set<Int>()
        for index in windowStart..<blocks.count {
            if !isTransient(blocks[index]) || index == lastIndex || requiresUserAction(blocks[index], tools: tools) {
                recent.insert(index)
            }
        }
        for index in 0..<windowStart where requiresUserAction(blocks[index], tools: tools) {
            recent.insert(index)
        }
        let earlier: Set<Int> = earlierStepCount > 0
            ? Set(0..<windowStart).subtracting(recent)
            : []
        return Window(
            recent: recent,
            earlier: earlier,
            earlierStepCount: workSteps.filter { earlier.contains($0) }.count
        )
    }
}

enum RemoteActivityPresentation {
    static let syncWarningDelay: TimeInterval = 90
    /// Desktop folds notices that precede later work into the process, while
    /// keeping trailing notices with the answer. Errors remain visible on mobile.
    static func activityBlockIndices(in blocks: [RemoteContentBlock]) -> Set<Int> {
        let workTypes = ["thinking", "tool_input", "tool_output"]
        guard let lastWorkIndex = blocks.lastIndex(where: { workTypes.contains($0.type) }) else {
            return []
        }
        return Set(blocks.indices.filter { index in
            workTypes.contains(blocks[index].type)
                || (blocks[index].type == "notice" && index < lastWorkIndex)
        })
    }

    /// Match desktop getTurnStartTimestamp/getTurnEndTimestamp: message timestamps,
    /// including the preceding user message, rather than remote run lifecycle times.
    static func turnInterval(
        response: [RemoteMessageItem], messages: [RemoteMessageItem], tools: [RemoteToolState]
    ) -> DateInterval? {
        guard let first = response.min(by: {
            RemoteDecimalString.compare($0.displayOrdinal, $1.displayOrdinal) == .orderedAscending
        }) else { return nil }
        let user = messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "user",
                  RemoteDecimalString.compare(message.effectiveDisplayOrdinal, first.displayOrdinal) == .orderedAscending
            else { return nil }
            return message
        }.max {
            RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending
        }
        let replies = response.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item else { return nil }
            return message
        }
        var timestamps = replies.map(\.createdAt)
        if let user = user { timestamps.append(user.createdAt) }
        // Tool timestamps are projected from the original tool-use/result messages.
        let toolIds = Set(replies.flatMap(\.blocks).compactMap(\.toolCallId))
        for tool in tools where toolIds.contains(tool.toolCallId) {
            if let start = tool.startedAt { timestamps.append(start) }
            if let end = tool.finishedAt { timestamps.append(end) }
        }
        let dates = timestamps.compactMap(RemoteResponseActivityDateParser.date(from:))
            .filter { $0.timeIntervalSince1970 > 0 }
        guard let start = dates.min(), let end = dates.max() else { return nil }
        return DateInterval(start: start, end: end)
    }

    enum TurnDurationFormat: Equatable {
        case seconds(Int64)
        case minutes(Int64, Int64)
        case hours(Int64, Int64)
    }

    /// Mirror desktop formatTurnDuration / coworkTurnProcessDuration:
    /// floor to whole seconds, switch to hours+minutes at >= 3600s,
    /// minutes+seconds at >= 60s, and seconds below 60s.
    static func turnDurationFormat(for duration: TimeInterval) -> TurnDurationFormat {
        let totalSeconds = max(0, Int64(floor(duration)))
        let hours = totalSeconds / 3_600
        let minutes = (totalSeconds % 3_600) / 60
        let seconds = totalSeconds % 60
        if hours > 0 { return .hours(hours, minutes) }
        if minutes > 0 { return .minutes(minutes, seconds) }
        return .seconds(seconds)
    }

    static func formatTurnDuration(_ duration: TimeInterval) -> String {
        switch turnDurationFormat(for: duration) {
        case .hours(let hours, let minutes):
            return L10n.text("remote.process.duration.hours", hours, minutes)
        case .minutes(let minutes, let seconds):
            return L10n.text("remote.process.duration.minutes", minutes, seconds)
        case .seconds(let seconds):
            return L10n.text("remote.process.duration.seconds", seconds)
        }
    }

    static func completedProcessTitle(duration: TimeInterval?, includesProcessLabel: Bool = false) -> String {
        guard let duration, duration.isFinite, duration >= 1 else {
            return L10n.source("执行过程")
        }
        if includesProcessLabel {
            return L10n.text("remote.process.duration.labeledTitle", formatTurnDuration(duration))
        }
        return L10n.text("remote.process.duration.title", formatTurnDuration(duration))
    }

    static func latestUserMessage(in messages: [RemoteMessageItem]) -> RemoteMessage? {
        messages.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "user" else { return nil }
            return message
        }.max { RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending }
    }

    /// A newer user turn proves that an earlier response is historical, even if
    /// its last message delta still says streaming. Do not mutate persisted content.
    static func isSuperseded(_ message: RemoteMessage, latestUser: RemoteMessage?) -> Bool {
        guard let latestUser, message.role != "user",
              message.runId == nil || latestUser.runId == nil || message.runId != latestUser.runId else { return false }
        return RemoteDecimalString.compare(message.effectiveDisplayOrdinal, latestUser.effectiveDisplayOrdinal) == .orderedAscending
    }

    static func hasTerminalRun(commandId: String?, runId: String?,
                               run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        guard let run, isTerminal(run.status) else { return false }
        let correlatedRunId = runId ?? messages.compactMap { item -> String? in
            guard let commandId, case .message(let message) = item,
                  message.role == "user", message.commandId == commandId else { return nil }
            return message.runId
        }.first
        return correlatedRunId == run.runId
    }

    static func inputAwaitsRunProjection(commandId: String, runId: String?,
                                        run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        guard let run else { return true }
        let expectedRunId = runId ?? messages.compactMap { item -> String? in
            guard case .message(let message) = item, message.role == "user",
                  message.commandId == commandId else { return nil }
            return message.runId
        }.first
        return expectedRunId != run.runId
    }

    /// On a newly created session there is no prior turn's run to confuse with the
    /// first projected run. Only treat a projected run as pending when a known
    /// command runId explicitly disagrees with it.
    static func createAwaitsRunProjection(commandId: String?, runId: String?,
                                          run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> Bool {
        guard let commandId, let run else { return true }
        let expectedRunId = runId ?? messages.compactMap { item -> String? in
            guard case .message(let message) = item, message.role == "user",
                  message.commandId == commandId else { return nil }
            return message.runId
        }.first
        guard let expectedRunId else { return false }
        return expectedRunId != run.runId
    }

    static func createDeliveryLabel(commandId: String?, status: RemoteLocalCommandStatus?, runId: String?,
                                    run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> String? {
        guard let commandId, status != .rejected, status != .expired,
              createAwaitsRunProjection(commandId: commandId, runId: runId, run: run, messages: messages)
        else { return nil }
        let projectedInput = messages.contains {
            guard case .message(let message) = $0 else { return false }
            return message.role == "user" && message.commandId == commandId
        }
        if status == .received || status == .applied || projectedInput {
            return L10n.source("电脑已接收，正在同步进度")
        }
        if status == .reconciling { return L10n.source("正在核对任务状态") }
        return status == .accepted ? L10n.source("已提交，等待电脑接收") : L10n.source("正在创建会话…")
    }

    /// A terminal run can arrive without a projected error message. Keep its
    /// failure visible, but do not duplicate an error already rendered for this run.
    static func runFailureNotice(
        run: RemoteSessionRun?, messages: [RemoteMessageItem], localStatus: String? = nil
    ) -> RemoteConversationStatusNotice? {
        // Startup can fail before a run or any message is projected. The session
        // summary still carries the failure, so an empty detail is not success.
        if run == nil, localStatus == "error", messages.isEmpty {
            return RemoteConversationStatusNotice(
                title: "执行失败", detail: "尚未获取错误详情，请在电脑查看。"
            )
        }
        guard let run = run, ["failed", "timed_out", "interrupted"].contains(run.status) else { return nil }
        guard !hasVisibleRunError(run: run, messages: messages) else { return nil }
        let interrupted = run.status == "interrupted"
        let detail = run.error?.message.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = interrupted ? nil : "尚未获取错误详情，请在电脑查看。"
        return RemoteConversationStatusNotice(
            title: interrupted ? "已中断" : "执行失败",
            detail: detail.flatMap { $0.isEmpty ? nil : $0 } ?? fallback,
            terminalRunID: run.runId
        )
    }

    private static func stoppedTurnUsage(_ run: RemoteSessionRun?, messages: [RemoteMessageItem]) -> RemoteTurnUsage? {
        guard let run, let user = latestUserMessage(in: messages), user.runId == run.runId else { return nil }
        return user.turnUsage
    }

    private static func hasVisibleRunError(run: RemoteSessionRun, messages: [RemoteMessageItem]) -> Bool {
        messages.contains { item in
            guard case .message(let message) = item,
                  message.runId == run.runId, message.role != "user",
                  message.contentState != "desktop_only",
                  RemoteConversationVisibility.isVisible(item) else { return false }
            return message.blocks.contains { $0.type == "error" }
        }
    }

    /// One presentation slot for the latest turn. Never persist these notices
    /// as assistant messages or infer control permissions from their text.
    static func conversationStatusNotice(
        session: RemoteSessionSummary, messages: [RemoteMessageItem],
        approvals: [RemoteApproval], questions: [RemoteQuestion],
        tools: [RemoteToolState] = [],
        hasPendingInput: Bool = false, hasInterruptionNotice: Bool = false
    ) -> RemoteConversationStatusNotice? {
        guard !hasPendingInput else { return nil }
        if let notice = runFailureNotice(run: session.run, messages: messages, localStatus: session.localStatus) {
            return notice
        }
        // Missing run evidence during initial loading is not an unknown run.
        guard let status = session.statusPresentation else { return nil }
        switch status.title {
        case "已停止":
            if let run = session.run, hasVisibleRunError(run: run, messages: messages) { return nil }
            return .init(title: "本次任务已停止", detail: "已生成的内容已保留。", isInformational: true,
                         terminalRunID: session.run?.runId, stoppedTurnUsage: stoppedTurnUsage(session.run, messages: messages))
        case "待确认", "待回答":
            guard let run = session.run else { return nil }
            let hasAction = approvals.contains { $0.runId == run.runId && $0.isPendingForDisplay }
                || questions.contains { $0.runId == run.runId && $0.isPendingForDisplay }
            guard !hasAction else { return nil }
            let hasActiveAskTool = tools.contains { tool in
                tool.runId == run.runId
                    && ["pending", "queued", "starting", "running", "waiting_user"].contains(tool.status)
                    && ["askuser", "askuserquestion"].contains(normalized(tool.name))
            }
            if run.status == "waiting_local" && hasActiveAskTool {
                return .init(title: "电脑端有待回答的问题",
                             detail: "请在电脑端查看并回复。",
                             isInformational: true)
            }
            return .init(title: "任务正在等待确认",
                         detail: run.status == "waiting_local"
                            ? "请在电脑端查看并处理确认事项。"
                            : "正在获取确认内容，请稍候；也可在电脑端查看。",
                         isInformational: true)
        case "未知状态", "状态待确认":
            guard !hasInterruptionNotice else { return nil }
            if let run = session.run {
                guard !hasVisibleRunError(run: run, messages: messages),
                      !approvals.contains(where: { $0.runId == run.runId && $0.isPendingForDisplay }),
                      !questions.contains(where: { $0.runId == run.runId && $0.isPendingForDisplay }) else { return nil }
            }
            return .init(title: "暂时无法确认任务状态", detail: "请稍后查看，或在电脑端确认任务进展。")
        default:
            return nil
        }
    }

    static func awaitsUpdate(hasPendingInput: Bool, runStatus: String?, hasStreaming: Bool) -> Bool {
        if hasPendingInput { return true } // A continuation can precede projection of its new run.
        if let runStatus, isTerminal(runStatus) { return false }
        return ["starting", "queued", "running", "reconciling"].contains(runStatus ?? "") || hasStreaming
    }

    // A presentation timeout never changes command/run state or triggers a resend.
    static func interruptionMessage(networkAvailable: Bool, syncInterrupted: Bool,
                                    runStatus: String?, noProgressSeconds: TimeInterval,
                                    isCreatingSession: Bool = false, desktopOffline: Bool = false) -> String? {
        if !networkAvailable { return "连接中断，任务状态暂未更新。" }
        // Presence changes presentation only; the remote run can still be running.
        if desktopOffline { return "电脑离线" }
        // No remote message stream exists until creation is acknowledged. Submission
        // failures/timeouts belong to the create operation, not the message renderer.
        if isCreatingSession { return nil }
        // A transient error/initial import is retried silently. Warn only when
        // synchronization or run state also indicates a problem: long thinking
        // and tool calls can legitimately produce no projected progress.
        guard noProgressSeconds >= syncWarningDelay else { return nil }
        if syncInterrupted { return "消息同步中断，任务状态暂未更新。" }
        if runStatus == "reconciling" { return "任务状态暂未更新，请稍后查看。" }
        return nil
    }

    // A restored message may still carry the last streaming delta after the run ended.
    static func canAnimateReply(_ message: RemoteMessage, run: RemoteSessionRun?) -> Bool {
        guard let run, !isTerminal(run.status), message.role != "user" else { return false }
        return message.runId == run.runId || message.runId == nil
    }

    static func showsStreamingIndicator(
        for message: RemoteMessage, run: RemoteSessionRun?, latestUser: RemoteMessage? = nil,
        continuation: RemoteOptimisticContinuation? = nil
    ) -> Bool {
        guard message.status == "streaming", !isSuperseded(message, latestUser: latestUser),
              continuation?.isPreviousResponse(message) != true else { return false }
        guard let run = run, message.runId == run.runId else { return true }
        return !isTerminal(run.status)
    }

    static func isActive(messages: [RemoteMessage], run: RemoteSessionRun?, latestUser: RemoteMessage? = nil,
                         continuation: RemoteOptimisticContinuation? = nil) -> Bool {
        let current = messages.filter {
            !isSuperseded($0, latestUser: latestUser) && continuation?.isPreviousResponse($0) != true
        }
        if current.contains(where: { showsStreamingIndicator(for: $0, run: run) }) { return true }
        let runIds = Set(current.compactMap(\.runId))
        guard let run = run, runIds.contains(run.runId) else { return false }
        return !isTerminal(run.status)
    }

    static func summary(blocks: [RemoteContentBlock], tools: [RemoteToolState]) -> String {
        var seenToolCallIds = Set<String>()
        var commands = 0
        var reads = 0
        var edits = 0
        var modifiedFiles = Set<String>()
        var failedEdits = 0
        var incompleteEdits = 0
        var otherTools = 0

        for block in blocks where block.type == "tool_input" || block.type == "tool_output" {
            if RemoteResponseLayout.isTransient(block) { continue }
            let identity = block.toolCallId ?? block.id
            guard seenToolCallIds.insert(identity).inserted else { continue }
            let state = block.toolCallId.flatMap { toolCallId in
                tools.first { $0.toolCallId == toolCallId }
            }
            let pairedOutput = block.type == "tool_input"
                ? block.toolCallId.flatMap { id in blocks.first { $0.type == "tool_output" && $0.toolCallId == id } }
                : nil
            switch normalized(block.toolName ?? state?.name ?? "") {
            case "exec", "bash", "shell":
                commands += 1
            case "read", "readfile":
                reads += 1
            case "write", "writefile", "edit", "editfile", "multiedit", "applypatch":
                if isFailedTool(block: block, output: pairedOutput, tool: state) {
                    failedEdits += 1
                } else if isIncompleteTool(block: block, tool: state) {
                    incompleteEdits += 1
                } else if let path = filePath(from: block.text ?? "") {
                    modifiedFiles.insert(normalizedFilePath(path))
                } else {
                    edits += 1
                }
            default:
                otherTools += 1
            }
        }

        func segment(_ count: Int, oneKey: String, oneResolved: String, manyKey: String, manyResolved: String, fallback: String) -> String {
            let key = count == 1 ? oneKey : manyKey
            let resolved = count == 1 ? oneResolved : manyResolved
            return fallbackIfUnresolved(resolved, key: key, fallback: fallback, count)
        }

        var parts = [String]()
        if commands > 0 {
            parts.append(segment(
                commands,
                oneKey: "remote.activity.segment.command", oneResolved: L10n.text("remote.activity.segment.command", commands),
                manyKey: "remote.activity.segment.commands", manyResolved: L10n.text("remote.activity.segment.commands", commands),
                fallback: "运行了 %lld 个命令"
            ))
        }
        if reads > 0 {
            parts.append(segment(
                reads,
                oneKey: "remote.activity.segment.fileRead", oneResolved: L10n.text("remote.activity.segment.fileRead", reads),
                manyKey: "remote.activity.segment.filesRead", manyResolved: L10n.text("remote.activity.segment.filesRead", reads),
                fallback: "读取了 %lld 个文件"
            ))
        }
        if edits > 0 {
            parts.append(segment(
                edits,
                oneKey: "remote.activity.segment.edit", oneResolved: L10n.text("remote.activity.segment.edit", edits),
                manyKey: "remote.activity.segment.edits", manyResolved: L10n.text("remote.activity.segment.edits", edits),
                fallback: "进行了 %lld 次编辑"
            ))
        }
        if !modifiedFiles.isEmpty {
            parts.append(segment(
                modifiedFiles.count,
                oneKey: "remote.activity.segment.fileModified", oneResolved: L10n.text("remote.activity.segment.fileModified", modifiedFiles.count),
                manyKey: "remote.activity.segment.filesModified", manyResolved: L10n.text("remote.activity.segment.filesModified", modifiedFiles.count),
                fallback: "已修改 %lld 个文件"
            ))
        }
        if failedEdits > 0 {
            parts.append(segment(
                failedEdits,
                oneKey: "remote.activity.segment.editFailed", oneResolved: L10n.text("remote.activity.segment.editFailed", failedEdits),
                manyKey: "remote.activity.segment.editsFailed", manyResolved: L10n.text("remote.activity.segment.editsFailed", failedEdits),
                fallback: "有 %lld 次修改失败"
            ))
        }
        if incompleteEdits > 0 {
            parts.append(fallbackIfUnresolved(
                L10n.text("remote.activity.segment.incompleteEdit"),
                key: "remote.activity.segment.incompleteEdit",
                fallback: "有文件修改未完成"
            ))
        }
        if otherTools > 0 {
            parts.append(segment(
                otherTools,
                oneKey: "remote.activity.segment.tool", oneResolved: L10n.text("remote.activity.segment.tool", otherTools),
                manyKey: "remote.activity.segment.tools", manyResolved: L10n.text("remote.activity.segment.tools", otherTools),
                fallback: "调用了 %lld 次工具"
            ))
        }
        guard !parts.isEmpty else { return L10n.source("深度思考") }
        let separator = fallbackIfUnresolved(
            L10n.text("remote.activity.segment.separator"),
            key: "remote.activity.segment.separator",
            fallback: "、"
        )
        let joined = parts.joined(separator: separator)
        guard let first = joined.first else { return joined }
        return first.uppercased() + joined.dropFirst()
    }

    private static func fallbackIfUnresolved(
        _ resolved: String,
        key: String,
        fallback: String,
        _ args: CVarArg...
    ) -> String {
        guard resolved == key else { return resolved }
        guard !args.isEmpty else { return fallback }
        return String(format: fallback, locale: L10n.locale, arguments: args)
    }

    /// Desktop names a single concrete step even when surrounded by thoughts.
    /// Plan updates/output polling do not inflate the work-category summary.
    static func groupHeader(blocks: [RemoteContentBlock], tools: [RemoteToolState]) -> String {
        var seen = Set<String>()
        let allSteps = blocks.filter { block in
            guard ["tool_input", "tool_output"].contains(block.type) else { return false }
            return seen.insert(block.toolCallId ?? block.id).inserted
        }
        let work = allSteps.filter { !RemoteResponseLayout.isTransient($0) }
        let steps = work.isEmpty ? Array(allSteps.suffix(1)) : work
        if steps.count == 1, let step = steps.first {
            let state = step.toolCallId.flatMap { id in tools.first(where: { $0.toolCallId == id }) }
            let pairedOutput = step.type == "tool_input"
                ? step.toolCallId.flatMap { id in blocks.first { $0.type == "tool_output" && $0.toolCallId == id } }
                : nil
            let name = step.toolName ?? state?.name
            return toolLabel(
                toolName: name,
                text: step.text ?? "",
                isActive: false,
                isFailed: isFailedTool(block: step, output: pairedOutput, tool: state),
                isIncomplete: isIncompleteTool(block: step, tool: state)
            )
        }
        return summary(blocks: blocks, tools: tools)
    }

    /// Mirror desktop ActivityGroupBlock hasFileError: mark folded summary icon
    /// with error tint when any file-edit step in the group failed.
    static func groupHasEditError(blocks: [RemoteContentBlock], tools: [RemoteToolState]) -> Bool {
        blocks.contains { block in
            guard block.type == "tool_input" || block.type == "tool_output" else { return false }
            let state = block.toolCallId.flatMap { id in tools.first(where: { $0.toolCallId == id }) }
            let pairedOutput = block.type == "tool_input"
                ? block.toolCallId.flatMap { id in blocks.first { $0.type == "tool_output" && $0.toolCallId == id } }
                : nil
            let name = block.toolName ?? state?.name
            return stepKind(toolName: name, display: block.display) == .edit
                && isFailedTool(block: block, output: pairedOutput, tool: state)
        }
    }

    /// Semantic categories mirror desktop ActivityStepKind; unknown tools remain readable.
    enum StepKind: CaseIterable {
        case command, read, edit, search, web, media, agent, todo, schedule, tool, thinking
    }

    static func stepKind(toolName: String?, display: RemoteContentDisplay? = nil) -> StepKind {
        let name = normalized(toolName ?? "")
        switch name {
        case "cloudexec", "exec", "bash", "shell", "process": return .command
        case "read", "readfile": return .read
        case "write", "writefile", "edit", "editfile", "multiedit", "applypatch": return .edit
        case "glob", "grep", "find", "ls", "search", "searchfiles", "filesearch", "listdir",
             "memorysearch", "memoryget": return .search
        case "cloudsearch", "cloudwebfetch", "websearch", "searchweb", "webfetch", "fetch", "fetchurl", "fetchpage", "browser", "agentbrowser": return .web
        case "lobsteraivideogenerate", "lobsteraiimagegenerate", "image", "viewimage": return .media
        case "sessionsspawn", "sessionsyield", "sessionssend", "sessionsread", "sessionshistory", "sessionslist", "sessionsresume": return .agent
        case "progresscard", "updateplan", "todowrite": return .todo
        case "cron": return .schedule
        default: break
        }
        // Desktop classifies MCP search actions as web search, not every tool containing “search”.
        if isWebSearch(toolName) { return .web }
        switch display?.kind {
        case "media": return .media
        case "subagent": return .agent
        case "diff": return .edit
        case "todo": return .todo
        default: return .tool
        }
    }

    static func groupKind(blocks: [RemoteContentBlock], tools: [RemoteToolState]) -> StepKind {
        let steps = blocks.filter { ["tool_input", "tool_output"].contains($0.type) }
        let work = steps.filter { !RemoteResponseLayout.isTransient($0) }
        let kinds = (work.isEmpty ? steps : work).map { block in
            stepKind(toolName: block.toolName ?? tools.first { $0.toolCallId == block.toolCallId }?.name,
                     display: block.display)
        }
        return [.command, .read, .edit].first { kinds.contains($0) } ?? kinds.first ?? .thinking
    }

    /// Strip a leading `<signature>...</signature>` block emitted by some reasoning
    /// models before extracting user-facing preview text.
    static func stripLeadingThinkingSignature(_ text: String) -> String {
        let opening = "<signature>"
        guard text.hasPrefix(opening) else { return text }
        let closing = "</signature>"
        let searchStart = text.index(text.startIndex, offsetBy: opening.count)
        guard let endRange = text.range(of: closing, range: searchStart..<text.endIndex) else {
            return ""
        }
        var remainder = text[endRange.upperBound...]
        while remainder.first == "\r" || remainder.first == "\n" {
            remainder = remainder.dropFirst()
        }
        return String(remainder)
    }

    /// Mirror desktop getThinkingFirstLineSummary: single-line preview for a
    /// settled, collapsed thinking row (first non-empty line with signatures,
    /// bold markers, and heading prefixes stripped).
    static func thinkingFirstLineSummary(_ content: String, maxChars: Int = 160) -> String? {
        let cleaned = stripLeadingThinkingSignature(content)
        guard !cleaned.isEmpty else { return nil }
        for rawLine in cleaned.components(separatedBy: .newlines) {
            var line = rawLine.replacingOccurrences(of: "**", with: "")
            let hashes = line.prefix(while: { $0 == "#" }).count
            if (1...6).contains(hashes), line.dropFirst(hashes).first?.isWhitespace == true {
                line = String(line.dropFirst(hashes))
            }
            line = line.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            if !line.isEmpty {
                return preview(line, limit: maxChars)
            }
        }
        return nil
    }

    /// Mirror desktop getActivityLiveDetail for streaming reasoning: collapsed
    /// tail of reasoning text, prefixed with an ellipsis when trimmed.
    static func liveThinkingTail(_ content: String, maxChars: Int = 220) -> String? {
        let cleaned = stripLeadingThinkingSignature(content)
        let collapsed = cleaned.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !collapsed.isEmpty else { return nil }
        return collapsed.count <= maxChars ? collapsed : "…" + String(collapsed.suffix(maxChars))
    }

    /// Mirror desktop getActivityLiveDetail for a running shell/command step:
    /// the latest non-empty line printed to its output.
    static func liveCommandOutputLine(toolName: String?, output: String, maxChars: Int = 220) -> String? {
        guard ["exec", "bash", "shell"].contains(normalized(toolName ?? "")) else { return nil }
        let lines = output.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        for raw in lines.reversed() {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return preview(trimmed, limit: maxChars)
            }
        }
        return nil
    }

    /// Mirror desktop getActivityLiveStatusText + isStatusRepeatingStepLine:
    /// describes what the running tail step is doing without repeating the step
    /// line sitting immediately above the status indicator.
    static func liveStatusLabel(
        sections: [RemoteResponseSection], tools: [RemoteToolState], allBlocks: [RemoteContentBlock] = []
    ) -> String {
        guard let lastSection = sections.last else { return L10n.text("remote.activity.thinking") }
        guard lastSection.isActivity else {
            if lastSection.blocks.contains(where: { ["text", "markdown"].contains($0.block.type) }) {
                return L10n.text("remote.activity.status.replying")
            }
            return L10n.text("remote.activity.status.processing")
        }
        guard let tail = lastSection.blocks.last?.block else {
            return L10n.text("remote.activity.status.processing")
        }
        if tail.type == "thinking" {
            return L10n.text("remote.activity.thinking")
        }
        let toolState = tail.toolCallId.flatMap { id in tools.first(where: { $0.toolCallId == id }) }
        let pairedOutput = tail.type == "tool_input"
            ? allBlocks.first(where: { $0.type == "tool_output" && $0.toolCallId == tail.toolCallId })
            : nil
        guard isToolActive(block: tail, output: pairedOutput, tool: toolState, responseIsActive: true) else {
            return L10n.text("remote.activity.status.processing")
        }
        let effectiveName = tail.toolName ?? toolState?.name
        let inputText = tail.type == "tool_input" ? (tail.text ?? "") : ""
        return liveToolStatusLabel(toolName: effectiveName, inputText: inputText)
    }

    /// Shared live status phrase for a running tool (used by both Remote and Cloud).
    static func liveToolStatusLabel(
        toolName: String?,
        inputText: String = "",
        stepLineLabel: String? = nil,
        deduplicateWithStepLine: Bool = true
    ) -> String {
        let name = normalized(toolName ?? "")
        let rawStatus: String
        switch name {
        case "lobsteraivideogenerate":
            rawStatus = L10n.source("视频生成中...")
        case "lobsteraiimagegenerate":
            rawStatus = L10n.source("图片生成中...")
        case "exec", "bash", "shell":
            rawStatus = L10n.source("正在运行命令")
        case "process":
            let dict = jsonDictionary(from: inputText)
            let action = (dict["action"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
            rawStatus = (action.isEmpty || ["poll", "log", "list"].contains(action))
                ? L10n.source("正在等待命令输出")
                : L10n.source("正在操作后台命令")
        case "read", "readfile":
            let path = filePath(from: inputText)
            rawStatus = isSkillInstructionPath(path)
                ? L10n.text("remote.activity.status.readingSkill")
                : L10n.source("正在读取文件")
        case "write", "writefile":
            rawStatus = L10n.source("正在写入文件")
        case "edit", "editfile", "multiedit", "applypatch":
            rawStatus = L10n.source("正在修改文件")
        case "glob", "grep", "find", "ls", "search", "searchfiles", "filesearch", "listdir":
            rawStatus = L10n.text("remote.activity.status.searchingFiles")
        case "webfetch", "fetch", "fetchurl", "fetchpage":
            rawStatus = L10n.source("正在读取网页")
        case "browser", "agentbrowser":
            rawStatus = L10n.text("remote.activity.status.browser")
        case "memorysearch", "memoryget":
            rawStatus = L10n.text("remote.activity.status.memory")
        case "progresscard", "updateplan", "todowrite":
            rawStatus = L10n.source("正在更新任务清单")
        case "askuser", "askuserquestion", "btw":
            rawStatus = L10n.text("remote.activity.status.asking")
        case "cron":
            rawStatus = L10n.text("remote.activity.status.cron")
        case "sessionsspawn":
            rawStatus = L10n.source("正在启动子 Agent")
        case "sessionsyield":
            rawStatus = L10n.source("正在等待子 Agent 完成")
        case "sessionssend", "sessionsread", "sessionshistory", "sessionslist", "sessionsresume":
            rawStatus = L10n.text("remote.activity.status.subagentIo")
        case "message", "sendmessage":
            rawStatus = L10n.text("remote.activity.status.messaging")
        case "image", "viewimage":
            rawStatus = L10n.source("正在查看图片")
        default:
            rawStatus = isWebSearch(toolName)
                ? L10n.text("remote.activity.status.searchingWeb")
                : L10n.text("remote.activity.status.tool")
        }
        if deduplicateWithStepLine, !["lobsteraivideogenerate", "lobsteraiimagegenerate"].contains(name) {
            let activeLine = stepLineLabel ?? toolLabel(toolName: toolName, text: inputText, isActive: true)
            if rawStatus == activeLine {
                return L10n.text("remote.activity.status.processing")
            }
        }
        return rawStatus
    }

    /// Glanceable semantic subtitle for an active tool in the top header pill (Layer 1 status).
    static func activeToolHeaderLabel(
        blocks: [RemoteContentBlock],
        tools: [RemoteToolState]
    ) -> String? {
        for block in blocks.reversed() where block.type == "tool_input" {
            let tool = block.toolCallId.flatMap { id in tools.first(where: { $0.toolCallId == id }) }
            let pairedOutput = block.toolCallId.flatMap { id in
                blocks.first(where: { $0.type == "tool_output" && $0.toolCallId == id })
            }
            guard isToolActive(block: block, output: pairedOutput, tool: tool, responseIsActive: true) else {
                continue
            }
            let effectiveName = block.toolName ?? tool?.name
            return liveToolStatusLabel(
                toolName: effectiveName,
                inputText: block.text ?? "",
                deduplicateWithStepLine: false
            )
        }
        if let activeTool = tools.last(where: { ["pending", "queued", "starting", "running"].contains($0.status) }) {
            return liveToolStatusLabel(
                toolName: activeTool.name,
                deduplicateWithStepLine: false
            )
        }
        return nil
    }

    /// Actionable waiting reason for the top header pill when a run pauses for user input or approval.
    static func waitingHeaderLabel(
        runStatus: String?,
        tools: [RemoteToolState]
    ) -> String? {
        if runStatus == "waiting_user" || tools.contains(where: { $0.status == "waiting_user" }) {
            return L10n.source("待回答")
        }
        if runStatus == "waiting_approval" || runStatus == "waiting_local"
            || tools.contains(where: { $0.status == "waiting_approval" }) {
            return L10n.source("等待确认")
        }
        return nil
    }

    // Desktop-aligned `ActivityIndicator` timing constants (`AssistantTurnBlock.tsx`).
    static let thinkingPhaseInterval: TimeInterval = 2.2
    static let longWaitHintDelay: TimeInterval = 30.0
    static let runStartWaitGracePeriod: TimeInterval = 2.0

    /// Pipe-separated thinking phase words rotated while waiting for the model's first output.
    static func thinkingPhaseLabels(
        raw: String = L10n.text("remote.activity.thinkingPhases"),
        fallback: String = L10n.text("remote.activity.thinking")
    ) -> [String] {
        let trimmedRaw = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedRaw.isEmpty, trimmedRaw != "remote.activity.thinkingPhases" else {
            return [fallback]
        }
        let phases = trimmedRaw
            .split(separator: "|")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return phases.isEmpty ? [fallback] : phases
    }

    /// Mirrors desktop `ActivityIndicator` priority: explicit override → delayed start wait →
    /// live running step → 30s silent long-wait reassurance → rotating thinking phases → working.
    static func resolvedIndicatorLabel(
        statusOverride: String? = nil,
        liveStatusLabel: String? = nil,
        hasContent: Bool = false,
        awaitingRunStart: Bool = false,
        awaitingRunStartLabel: String = L10n.text("remote.activity.waitEngineReady"),
        elapsedSinceStart: TimeInterval = 0,
        silenceDuration: TimeInterval = 0,
        phaseElapsed: TimeInterval = 0,
        enablesLongWaitHint: Bool = true,
        allowsPhaseRotation: Bool = true,
        thinkingPhases: [String] = thinkingPhaseLabels(),
        workingLabel: String = L10n.text("remote.activity.status.processing"),
        longWaitLabel: String = L10n.text("remote.activity.waitingLong")
    ) -> String {
        if let statusOverride, !statusOverride.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return statusOverride
        }
        if awaitingRunStart && elapsedSinceStart >= runStartWaitGracePeriod {
            return awaitingRunStartLabel
        }
        if let liveStatusLabel, !liveStatusLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return liveStatusLabel
        }
        if enablesLongWaitHint && silenceDuration >= longWaitHintDelay {
            return longWaitLabel
        }
        if !hasContent {
            let phases = thinkingPhases.isEmpty ? [L10n.text("remote.activity.thinking")] : thinkingPhases
            guard allowsPhaseRotation, phases.count > 1, phaseElapsed >= thinkingPhaseInterval else {
                return phases[0]
            }
            let index = Int(floor(phaseElapsed / thinkingPhaseInterval)) % phases.count
            return phases[index]
        }
        return workingLabel
    }

    static func isFailedTool(
        block: RemoteContentBlock, output: RemoteContentBlock?, tool: RemoteToolState?
    ) -> Bool {
        if let status = tool?.status, status == "failed" || status == "cancelled" { return true }
        if block.display?.kind == "error" || output?.type == "error" || output?.display?.kind == "error" { return true }
        return false
    }

    static func isIncompleteTool(block: RemoteContentBlock, tool: RemoteToolState?) -> Bool {
        if let status = tool?.status {
            return ["pending", "queued", "starting", "running", "waiting_user", "waiting_approval"].contains(status)
        }
        if let status = block.display?.status {
            return ["running", "incomplete", "interrupted"].contains(status)
        }
        return false
    }

    /// Context compaction notices can legitimately have no text in the v4 projection.
    static func noticeText(_ text: String, display: RemoteContentDisplay?) -> String {
        guard display?.kind == "context_compaction" else { return text }
        if display?.mode == "manual", !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        switch display?.status {
        case "running": return L10n.text("remote.activity.compaction.running")
        case "retrying": return L10n.text("remote.activity.compaction.retrying")
        case "failed": return L10n.text("remote.activity.compaction.failed")
        case "completed": return L10n.text("remote.activity.compaction.completed")
        default: return text.isEmpty ? L10n.text("remote.activity.compaction.notice") : text
        }
    }

    static func header(
        blocks: [RemoteContentBlock], messages: [RemoteMessage], tools: [RemoteToolState],
        isActive: Bool, fallback: String
    ) -> String {
        guard isActive, let latest = blocks.last else { return fallback }
        if latest.type == "thinking" {
            let isStreaming = messages.contains { message in
                message.status == "streaming" && message.blocks.contains { $0.id == latest.id }
            }
            return isStreaming ? L10n.source("思考中…") : fallback
        }
        guard let toolCallId = latest.toolCallId,
              let tool = tools.first(where: { $0.toolCallId == toolCallId }),
              !["succeeded", "failed", "cancelled"].contains(tool.status) else { return fallback }
        let inputText = blocks.first {
            $0.type == "tool_input" && $0.toolCallId == toolCallId
        }?.text ?? ""
        return currentAction(
            toolName: latest.toolName ?? tool.name,
            text: latest.type == "tool_input" ? (latest.text ?? "") : inputText
        )
    }

    private static func currentAction(toolName: String?, text: String) -> String {
        toolLabel(toolName: toolName, text: text, isActive: true)
    }

    /// Tool projections may lag behind the run or be absent from older history.
    /// A finished/superseded response must never regain a live step indicator.
    static func isToolActive(
        block: RemoteContentBlock, output: RemoteContentBlock?, tool: RemoteToolState?,
        responseIsActive: Bool
    ) -> Bool {
        guard responseIsActive else { return false }
        if let status = tool?.status {
            return ["pending", "queued", "starting", "running", "waiting_user", "waiting_approval"].contains(status)
        }
        return block.type == "tool_input" && output == nil
    }

    /// Match desktop activity labels; raw commands belong in the expanded detail.
    static func toolLabel(
        toolName: String?, text: String, isActive: Bool,
        isFailed: Bool = false, isIncomplete: Bool = false
    ) -> String {
        let name = normalized(toolName ?? "")
        let dictionary = jsonDictionary(from: text)
        func value(_ keys: [String]) -> String? {
            keys.compactMap { dictionary[$0] as? String }
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .first { !$0.isEmpty }
        }
        func fileAction(_ specific: String, _ generic: String) -> String {
            let path = value(["file_path", "path", "filePath", "target_file", "targetFile"])
                ?? value(["content"]).map { preview($0.components(separatedBy: "\n")[0], limit: 120) }
            guard let path = path else {
                return generic
            }
            let file = basename(path).components(separatedBy: "\n")[0].trimmingCharacters(in: .whitespacesAndNewlines)
            return file.isEmpty ? generic : String(format: specific, preview(file, limit: 96))
        }
        if isWebSearch(toolName), let query = webSearchQuery(from: dictionary) {
            return isActive ? L10n.source("正在搜索「%@」", query) : L10n.source("搜索了「%@」", query)
        }
        switch name {
        case "exec", "bash", "shell":
            if let description = value(["description"]) {
                let label = description.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                return preview(label, limit: 80)
            }
            return isActive ? L10n.source("正在运行命令") : L10n.source("运行了命令")
        case "read", "readfile":
            return fileAction(isActive ? L10n.source("正在读取 %@") : L10n.source("读取了 %@"),
                              isActive ? L10n.source("正在读取文件") : L10n.source("读取了文件"))
        case "write", "writefile":
            if !isActive {
                if isFailed {
                    return fileAction(
                        fallbackIfUnresolved(L10n.text("remote.activity.failed.edit"), key: "remote.activity.failed.edit", fallback: "修改失败：%@"),
                        fallbackIfUnresolved(L10n.text("remote.activity.failed.editGeneric"), key: "remote.activity.failed.editGeneric", fallback: "文件修改失败")
                    )
                }
                if isIncomplete {
                    return fileAction(
                        fallbackIfUnresolved(L10n.text("remote.activity.incomplete.edit"), key: "remote.activity.incomplete.edit", fallback: "尚未完成修改 %@"),
                        fallbackIfUnresolved(L10n.text("remote.activity.incomplete.editGeneric"), key: "remote.activity.incomplete.editGeneric", fallback: "有文件修改未完成")
                    )
                }
            }
            return fileAction(
                isActive ? L10n.source("正在写入 %@") : fallbackIfUnresolved(L10n.text("remote.activity.done.write"), key: "remote.activity.done.write", fallback: "已写入 %@"),
                isActive ? L10n.source("正在写入文件") : fallbackIfUnresolved(L10n.text("remote.activity.done.writeGeneric"), key: "remote.activity.done.writeGeneric", fallback: "已写入文件")
            )
        case "edit", "editfile", "multiedit", "applypatch":
            if !isActive {
                if isFailed {
                    return fileAction(
                        fallbackIfUnresolved(L10n.text("remote.activity.failed.edit"), key: "remote.activity.failed.edit", fallback: "修改失败：%@"),
                        fallbackIfUnresolved(L10n.text("remote.activity.failed.editGeneric"), key: "remote.activity.failed.editGeneric", fallback: "文件修改失败")
                    )
                }
                if isIncomplete {
                    return fileAction(
                        fallbackIfUnresolved(L10n.text("remote.activity.incomplete.edit"), key: "remote.activity.incomplete.edit", fallback: "尚未完成修改 %@"),
                        fallbackIfUnresolved(L10n.text("remote.activity.incomplete.editGeneric"), key: "remote.activity.incomplete.editGeneric", fallback: "有文件修改未完成")
                    )
                }
            }
            return fileAction(
                isActive ? L10n.source("正在修改 %@") : fallbackIfUnresolved(L10n.text("remote.activity.done.edit"), key: "remote.activity.done.edit", fallback: "已修改 %@"),
                isActive ? L10n.source("正在修改文件") : fallbackIfUnresolved(L10n.text("remote.activity.done.editGeneric"), key: "remote.activity.done.editGeneric", fallback: "已修改文件")
            )
        case "progresscard", "updateplan", "todowrite":
            if isActive { return L10n.source("正在更新任务清单") }
            let isTodo = name == "todowrite"
            let steps = (dictionary[isTodo ? "todos" : "plan"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }
                .filter { step in
                    isTodo || ["step", "content", "title"].contains { key in
                        guard let text = step[key] as? String else { return false }
                        return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    }
                }
            guard !steps.isEmpty else { return L10n.source("更新了任务进度") }
            let completed = steps.filter {
                ($0["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "completed"
            }.count
            return L10n.source("更新了任务进度 %lld/%lld", completed, steps.count)
        case "process":
            if ["poll", "log", "list"].contains(value(["action"])?.lowercased() ?? "") {
                return isActive ? L10n.source("正在等待命令输出") : L10n.source("查看了命令输出")
            }
            return isActive ? L10n.source("正在操作后台命令") : L10n.source("操作了后台命令")
        case "image", "viewimage":
            let paths: [String]
            if let values = dictionary["paths"] as? [Any] {
                paths = values.compactMap { $0 as? String }.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            } else {
                paths = value(["path", "file_path", "filePath", "url"]).map { [$0] } ?? []
            }
            if paths.count > 1 {
                return isActive ? L10n.source("正在查看 %lld 张图片", paths.count) : L10n.source("查看了 %lld 张图片", paths.count)
            }
            if let path = paths.first {
                return isActive ? L10n.source("正在查看图片 %@", basename(path)) : L10n.source("查看了图片 %@", basename(path))
            }
            return isActive ? L10n.source("正在查看图片") : L10n.source("查看了图片")
        case "lobsteraivideogenerate", "lobsteraiimagegenerate":
            let video = name == "lobsteraivideogenerate"
            if !isActive { return video ? L10n.source("生成了视频") : L10n.source("生成了图片") }
            if value(["action"]) == "status", dictionary["taskId"] is String {
                return video ? L10n.source("视频生成中...") : L10n.source("图片生成中...")
            }
        case "webfetch", "fetch", "fetchurl", "fetchpage":
            guard let url = value(["url"]) else {
                return isActive ? L10n.source("正在读取网页") : L10n.source("读取了网页")
            }
            let target: String
            if let components = URLComponents(string: url), let scheme = components.scheme,
               let host = components.host, !host.isEmpty {
                let port = components.port
                let isDefaultPort = (scheme.lowercased() == "https" && port == 443)
                    || (scheme.lowercased() == "http" && port == 80)
                target = host.lowercased() + (isDefaultPort ? "" : port.map { ":\($0)" } ?? "")
            } else {
                // Match desktop's bounded fallback for incomplete or non-URL input.
                target = url.count > 40 ? String(url.prefix(37)) + "..." : url
            }
            return isActive ? L10n.source("正在读取网页 %@", target) : L10n.source("读取了网页 %@", target)
        case "sessionsyield":
            return isActive ? L10n.source("正在等待子 Agent 完成") : L10n.source("等待子 Agent 完成")
        case "sessionsspawn":
            return isActive ? L10n.source("正在启动子 Agent") : L10n.source("启动了子 Agent")
        default: break
        }
        let displayName = toolDisplayName(toolName)
        return isActive ? L10n.source("正在使用 %@", displayName) : L10n.source("使用了 %@", displayName)
    }

    private static func jsonDictionary(from text: String) -> [String: Any] {
        text.data(using: .utf8).flatMap {
            (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any]
        } ?? [:]
    }

    private static func filePath(from text: String) -> String? {
        let dictionary = jsonDictionary(from: text)
        return ["file_path", "path", "filePath", "target_file", "targetFile"]
            .compactMap { dictionary[$0] as? String }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
    }

    private static func normalizedFilePath(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "/")
            .lowercased()
    }

    private static func isSkillInstructionPath(_ path: String?) -> Bool {
        guard let path else { return false }
        let normalized = path.replacingOccurrences(of: "\\", with: "/").lowercased()
        return normalized.hasPrefix("skills/") || normalized.contains("/skills/")
    }

    private static func webSearchQuery(from dictionary: [String: Any]) -> String? {
        if let single = ["query", "q", "searchQuery", "keyword", "keywords"]
            .compactMap({ dictionary[$0] as? String })
            .map({ $0.trimmingCharacters(in: .whitespacesAndNewlines) })
            .first(where: { !$0.isEmpty }) {
            return preview(single.split(whereSeparator: \.isWhitespace).joined(separator: " "), limit: 40)
        }
        if let rawQueries = dictionary["queries"] as? [Any] {
            let queries = rawQueries.compactMap { item -> String? in
                guard let text = item as? String else { return nil }
                let collapsed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                return collapsed.isEmpty ? nil : collapsed
            }
            if !queries.isEmpty {
                return preview(queries.joined(separator: " / "), limit: 40)
            }
        }
        return nil
    }

    private static func isWebSearch(_ toolName: String?) -> Bool {
        guard let toolName = toolName else { return false }
        return ["websearch", "searchweb"].contains(normalized(toolName))
            || (toolName.contains("__") && normalized(toolName.components(separatedBy: "__").last ?? "").contains("search"))
    }

    private static func toolDisplayName(_ toolName: String?) -> String {
        guard let toolName = toolName, !toolName.isEmpty else { return "Tool" }
        if normalized(toolName) == "cron" { return "Cron" }
        guard toolName.contains("__") else { return toolName }
        let action = toolName.components(separatedBy: "__").last ?? ""
        let display = action.replacingOccurrences(of: "[_-]+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return display.isEmpty ? toolName : display
    }

    private static func basename(_ value: String) -> String {
        value.replacingOccurrences(of: "\\", with: "/").components(separatedBy: "/").last ?? value
    }

    private static func preview(_ value: String, limit: Int) -> String {
        value.count > limit ? String(value.prefix(limit - 3)) + "..." : value
    }

    private static func normalized(_ value: String) -> String {
        String(value.lowercased().filter { !$0.isWhitespace && $0 != "_" })
    }

    static func isTerminal(_ status: String) -> Bool {
        ["succeeded", "failed", "timed_out", "cancelled", "interrupted"].contains(status)
    }
}

enum RemoteApprovalResolutionPhase: Equatable, Codable {
    case idle
    case submitting
    case unknown
    case finished
    case unsupported(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        switch value {
        case "idle": self = .idle
        case "submitting": self = .submitting
        case "unknown": self = .unknown
        case "finished": self = .finished
        default: self = .unsupported(value)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .idle: try container.encode("idle")
        case .submitting: try container.encode("submitting")
        case .unknown: try container.encode("unknown")
        case .finished: try container.encode("finished")
        case .unsupported(let value): try container.encode(value)
        }
    }
}

enum RemoteApprovalResolutionSource: Equatable, Codable {
    case desktop
    case mobile
    case system
    case unknown
    case unsupported(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer().decode(String.self)
        switch value {
        case "desktop": self = .desktop
        case "mobile": self = .mobile
        case "system": self = .system
        case "unknown": self = .unknown
        default: self = .unsupported(value)
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .desktop: try container.encode("desktop")
        case .mobile: try container.encode("mobile")
        case .system: try container.encode("system")
        case .unknown: try container.encode("unknown")
        case .unsupported(let value): try container.encode(value)
        }
    }
}

struct RemoteApprovalResolution: Codable, Equatable {
    static let allowsOmittedNilFieldsKey = CodingUserInfoKey(
        rawValue: "org.lobsterai.remote.approvalResolution.allowsOmittedNilFields"
    )!
    static let legacyCache = allowsOmittedNilFieldsKey

    let phase: RemoteApprovalResolutionPhase
    let source: RemoteApprovalResolutionSource?
    let confirmedDecision: RemoteApprovalDecision?
    let confirmedAt: String?

    private enum CodingKeys: String, CodingKey {
        case phase, source, confirmedDecision, confirmedAt
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        // Older local encoders omitted nil optionals. The wire protocol requires explicit nulls.
        let allowsOmittedNilFields = (decoder.userInfo[Self.allowsOmittedNilFieldsKey] as? Bool) == true
        if !allowsOmittedNilFields {
            for key in [CodingKeys.phase, .source, .confirmedDecision, .confirmedAt] where !values.contains(key) {
                throw DecodingError.keyNotFound(
                    key,
                    DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Missing approval resolution field")
                )
            }
        }
        phase = try values.decode(RemoteApprovalResolutionPhase.self, forKey: .phase)
        source = try values.decodeIfPresent(RemoteApprovalResolutionSource.self, forKey: .source)
        confirmedDecision = try values.decodeIfPresent(RemoteApprovalDecision.self, forKey: .confirmedDecision)
        confirmedAt = try values.decodeIfPresent(String.self, forKey: .confirmedAt)
        guard (confirmedDecision == nil) == (confirmedAt == nil),
              confirmedAt == nil || RemoteCommandDate.date(confirmedAt!) != nil else {
            throw DecodingError.dataCorruptedError(
                forKey: .confirmedAt, in: values,
                debugDescription: "confirmedDecision and a valid confirmedAt must both be null or both be present"
            )
        }
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(phase, forKey: .phase)
        if let source { try values.encode(source, forKey: .source) } else { try values.encodeNil(forKey: .source) }
        if let confirmedDecision { try values.encode(confirmedDecision, forKey: .confirmedDecision) } else { try values.encodeNil(forKey: .confirmedDecision) }
        if let confirmedAt { try values.encode(confirmedAt, forKey: .confirmedAt) } else { try values.encodeNil(forKey: .confirmedAt) }
    }
}

struct RemoteApproval: Codable, Equatable, Identifiable {
    let approvalId: String
    let runId: String
    let approvalVersion: String
    let title: String
    let summary: String
    let operationDigest: String
    let remoteAllowed: Bool
    let requiresLocalAction: Bool
    let expiresAt: String?
    let status: String
    let resolvedAt: String?
    let summaryTruncated: Bool?
    let resolution: RemoteApprovalResolution?

    var id: String { approvalId }

    var isPendingForDisplay: Bool {
        status == "pending" && resolution?.phase != .finished
    }

    func isPendingForDisplay(currentRun: RemoteSessionRun?) -> Bool {
        isPendingForDisplay && RemotePendingDecisionVisibility.isOwnedByLiveRun(runId, currentRun: currentRun)
    }
}

/// Approvals and questions belong to one run. Once that run is terminal or a newer
/// run has replaced it, the desktop can no longer be waiting on them, even if the
/// decision's own terminal projection never arrived (e.g. phase stays `unknown`).
/// Presentation-only: never infer a decision result or command outcome from this.
enum RemotePendingDecisionVisibility {
    static func isOwnedByLiveRun(_ runId: String, currentRun: RemoteSessionRun?) -> Bool {
        guard let currentRun else { return true }
        guard currentRun.runId == runId else { return false }
        return !["succeeded", "failed", "cancelled", "interrupted"].contains(currentRun.status)
    }
}

enum RemoteQuestionAction: String, Codable {
    case answer
    case cancel
}

struct RemoteQuestionOption: Codable, Equatable, Identifiable {
    let label: String
    let description: String?

    var id: String { label }
}

struct RemoteQuestionItem: Codable, Equatable, Identifiable {
    let questionId: String
    let header: String
    let question: String
    let options: [RemoteQuestionOption]
    let multiSelect: Bool
    let isOther: Bool
    let allowSkip: Bool

    var id: String { questionId }

    func accepts(_ values: [String]) -> Bool {
        guard allowSkip || !values.isEmpty,
              multiSelect || values.count <= 1,
              Set(values).count == values.count,
              values.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf8.count <= 4_000 })
        else { return false }
        let labels = Set(options.map(\.label))
        return values.filter { !labels.contains($0) }.count <= (isOther ? 1 : 0)
    }
}

struct RemoteQuestionResolution: Codable, Equatable {
    let phase: RemoteApprovalResolutionPhase
    let source: RemoteApprovalResolutionSource?
    let answeredAt: String?
    let answers: [String: [String]]?
}

struct RemoteQuestion: Codable, Equatable, Identifiable {
    let questionId: String
    let runId: String
    let questionVersion: String
    let operationDigest: String
    let title: String
    let status: String
    let expiresAt: String
    let remoteAllowed: Bool
    let requiresLocalAction: Bool
    let allowCancel: Bool
    let questions: [RemoteQuestionItem]
    let resolution: RemoteQuestionResolution

    var id: String { questionId }
    var isPendingForDisplay: Bool {
        status == "pending" && resolution.phase != .finished
    }

    func isPendingForDisplay(currentRun: RemoteSessionRun?) -> Bool {
        isPendingForDisplay && RemotePendingDecisionVisibility.isOwnedByLiveRun(runId, currentRun: currentRun)
    }

    var isValidForRemoteResponse: Bool {
        guard (1...4).contains(questions.count),
              Set(questions.map(\.questionId)).count == questions.count,
              RemoteDecimalString.normalized(questionVersion) != nil,
              operationDigest.count == 64,
              operationDigest.unicodeScalars.allSatisfy({
                  CharacterSet(charactersIn: "0123456789abcdef").contains($0)
              }),
              RemoteCommandDate.date(expiresAt) != nil else { return false }
        return questions.allSatisfy { item in
            let labels = item.options.map(\.label)
            return !item.questionId.isEmpty
                && Set(labels).count == labels.count
                && labels.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                && (!item.options.isEmpty || item.isOther || item.allowSkip)
        }
    }

    func accepts(action: RemoteQuestionAction, answers: [String: [String]]) -> Bool {
        guard isValidForRemoteResponse else { return false }
        if action == .cancel { return allowCancel && answers.isEmpty }
        guard Set(answers.keys) == Set(questions.map(\.questionId)) else { return false }
        return questions.allSatisfy { item in
            guard let values = answers[item.questionId] else { return false }
            return item.accepts(values)
        }
    }
}

enum RemoteQuestionResponseState: Equatable {
    case ready, expired, desktopOnly, phoneOffline, desktopOffline, syncing, unsupported, verifying, stopping

    static func resolve(
        question: RemoteQuestion, now: Date, networkAvailable: Bool,
        controlReady: Bool, currentRunId: String?, device: RemoteDesktopDevice?,
        serverSupportsAnswers: Bool?, hasPendingAnswer: Bool, isSubmittingCommand: Bool
    ) -> Self {
        // A submitted answer may still win after the deadline. Never invite a second response.
        if hasPendingAnswer || question.resolution.phase == .submitting || question.resolution.phase == .unknown {
            return .verifying
        }
        guard let deadline = RemoteCommandDate.date(question.expiresAt) else { return .unsupported }
        if now >= deadline { return .expired }
        if question.requiresLocalAction || !question.remoteAllowed { return .desktopOnly }
        if !networkAvailable { return .phoneOffline }
        if device?.isOnline == false { return .desktopOffline }
        guard controlReady, let device, let serverSupportsAnswers,
              question.runId == currentRunId, !isSubmittingCommand else { return .syncing }
        guard serverSupportsAnswers, device.isReadyForControl,
              device.capabilities.contains("question_response_v1"),
              question.status == "pending", question.resolution.phase == .idle,
              question.isValidForRemoteResponse else { return .unsupported }
        return .ready
    }
}

struct RemoteQuestionPage: Decodable, Equatable {
    let items: [RemoteQuestion]
    let nextCursor: String?
    let readSeq: String
}

enum RemoteQuestionMerge {
    static func merge(_ current: [RemoteQuestion], incoming: [RemoteQuestion]) -> [RemoteQuestion] {
        var values = Dictionary(uniqueKeysWithValues: current.map { ($0.questionId, $0) })
        for candidate in incoming {
            guard let existing = values[candidate.questionId] else {
                values[candidate.questionId] = candidate
                continue
            }
            guard let comparison = RemoteDecimalString.compare(
                existing.questionVersion, candidate.questionVersion
            ), comparison == .orderedAscending,
               immutableBinding(of: existing) == immutableBinding(of: candidate),
               existing.status == "pending" || candidate.status != "pending" else { continue }

            if existing.status != "pending" {
                guard existing.status == candidate.status,
                      existing.resolution.answeredAt == candidate.resolution.answeredAt,
                      existing.resolution.answers == candidate.resolution.answers else { continue }
            }
            values[candidate.questionId] = candidate
        }
        return values.values.sorted { $0.questionId < $1.questionId }
    }

    private static func immutableBinding(of question: RemoteQuestion) -> ImmutableBinding {
        ImmutableBinding(
            runId: question.runId, digest: question.operationDigest,
            title: question.title, expiresAt: question.expiresAt,
            allowCancel: question.allowCancel, questions: question.questions
        )
    }

    private struct ImmutableBinding: Equatable {
        let runId: String
        let digest: String
        let title: String
        let expiresAt: String
        let allowCancel: Bool
        let questions: [RemoteQuestionItem]
    }
}

/// Structured presentation for desktop paid media generation confirmations (image/video)
/// delivered over `question_response_v1`.
struct RemoteMediaConfirmationPresentation: Equatable {
    enum Kind: Equatable {
        case image
        case video
    }

    struct SpecChip: Equatable, Identifiable {
        let label: String
        let value: String

        var id: String { label.isEmpty ? value : "\(label):\(value)" }
    }

    static let imageQuestionId = "media_confirm_image"
    static let videoQuestionId = "media_confirm_video"

    let kind: Kind
    let itemQuestionId: String
    let title: String
    let repricedNotice: String?
    let bodyText: String?
    let promptText: String?
    let specs: [SpecChip]
    let costText: String?
    let acceptLabel: String
    let turnGrantLabel: String?
    let turnGrantHint: String?
    let allowCancel: Bool

    init?(question: RemoteQuestion) {
        guard question.questions.count == 1,
              let item = question.questions.first,
              let acceptOption = item.options.first else { return nil }
        let kind: Kind
        switch item.questionId {
        case Self.imageQuestionId:
            kind = .image
        case Self.videoQuestionId:
            kind = .video
        default:
            return nil
        }

        let acceptLabel = acceptOption.label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !acceptLabel.isEmpty else { return nil }

        let trimmedTitle = question.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedTitle = trimmedTitle.isEmpty
            ? (kind == .image
                ? L10n.text("conversation.mediaConfirm.imageTitle")
                : L10n.text("conversation.mediaConfirm.videoTitle"))
            : trimmedTitle

        let trimmedHeader = item.header.trimmingCharacters(in: .whitespacesAndNewlines)
        let repricedNotice = trimmedHeader.isEmpty ? nil : trimmedHeader

        let turnOption = item.options.count > 1 ? item.options[1] : nil
        let turnLabel = turnOption?.label.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedTurnLabel = (turnLabel?.isEmpty == false) ? turnLabel : nil
        let rawTurnHint = turnOption?.description?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedTurnHint = (rawTurnHint?.isEmpty == false) ? rawTurnHint : nil

        let paragraphs = item.question
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }

        var bodyText: String?
        var promptText: String?
        var specs: [SpecChip] = []
        var costText: String?

        switch kind {
        case .image:
            if paragraphs.count >= 2 {
                bodyText = paragraphs.dropLast().joined(separator: "\n\n")
                costText = paragraphs.last
            } else {
                bodyText = paragraphs.first
            }
        case .video:
            var remaining: [String] = []
            var index = 0
            while index < paragraphs.count {
                let paragraph = paragraphs[index]
                if let promptStart = Self.stripPromptPrefix(from: paragraph) {
                    let tail = paragraphs[(index + 1)...]
                    let combined = ([promptStart] + tail)
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                        .joined(separator: "\n\n")
                    if !combined.isEmpty {
                        promptText = combined
                    }
                    break
                }
                if specs.isEmpty, let parsedSpecs = Self.parseSpecBlock(paragraph) {
                    specs = parsedSpecs
                } else {
                    remaining.append(paragraph)
                }
                index += 1
            }
            if !specs.isEmpty || promptText != nil {
                costText = remaining.first
                if remaining.count > 1 {
                    bodyText = remaining.dropFirst().joined(separator: "\n\n")
                }
            } else if remaining.count >= 2 {
                bodyText = remaining.dropLast().joined(separator: "\n\n")
                costText = remaining.last
            } else {
                bodyText = remaining.first
            }
        }

        self.kind = kind
        self.itemQuestionId = item.questionId
        self.title = resolvedTitle
        self.repricedNotice = repricedNotice
        self.bodyText = bodyText
        self.promptText = promptText
        self.specs = specs
        self.costText = costText
        self.acceptLabel = acceptLabel
        self.turnGrantLabel = resolvedTurnLabel
        self.turnGrantHint = resolvedTurnHint
        self.allowCancel = question.allowCancel
    }

    private static let promptPrefixes = ["生成描述：", "生成描述:", "Description:", "Description："]
    private static let specLabels: Set<String> = [
        "模型", "清晰度", "时长", "画面比例", "含音频", "参考素材",
        "model", "resolution", "duration", "aspect ratio", "with audio", "references",
    ]

    private static func stripPromptPrefix(from paragraph: String) -> String? {
        for prefix in promptPrefixes {
            if paragraph.count >= prefix.count,
               paragraph.prefix(prefix.count).caseInsensitiveCompare(prefix) == .orderedSame {
                return String(paragraph.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return nil
    }

    private static func parseSpecBlock(_ paragraph: String) -> [SpecChip]? {
        let lines = paragraph
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !lines.isEmpty else { return nil }
        var chips: [SpecChip] = []
        for line in lines {
            if let chip = parseSpecLine(line) {
                chips.append(chip)
            } else {
                return nil
            }
        }
        return chips.isEmpty ? nil : chips
    }

    private static func parseSpecLine(_ line: String) -> SpecChip? {
        if specLabels.contains(line.lowercased()) {
            return SpecChip(label: "", value: line)
        }
        let separators = ["：", ": "]
        for separator in separators {
            if let range = line.range(of: separator) {
                let label = String(line[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
                let value = String(line[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !label.isEmpty, !value.isEmpty, specLabels.contains(label.lowercased()) {
                    return SpecChip(label: label, value: value)
                }
            }
        }
        return nil
    }
}

/// Step-by-step interactive state for answering a `RemoteQuestion` form one question at a time.
struct RemoteQuestionFlowState: Equatable {
    enum PrimaryAction: Equatable {
        case next(targetIndex: Int)
        case jumpToUnanswered(targetIndex: Int)
        case submit
    }

    enum SecondaryAction: Equatable {
        case skip
        case cancel
    }

    var questionId: String? = nil
    var currentIndex: Int = 0
    var selected: [String: Set<String>] = [:]
    var otherText: [String: String] = [:]

    mutating func sync(with question: RemoteQuestion?) {
        guard let question else {
            if questionId != nil || currentIndex != 0 || !selected.isEmpty || !otherText.isEmpty {
                questionId = nil
                currentIndex = 0
                selected = [:]
                otherText = [:]
            }
            return
        }
        if questionId != question.questionId {
            questionId = question.questionId
            currentIndex = 0
            selected = [:]
            otherText = [:]
        } else {
            currentIndex = clampedIndex(in: question)
        }
    }

    func clampedIndex(in question: RemoteQuestion) -> Int {
        guard !question.questions.isEmpty else { return 0 }
        return min(max(0, currentIndex), question.questions.count - 1)
    }

    func currentItem(in question: RemoteQuestion) -> RemoteQuestionItem? {
        guard !question.questions.isEmpty else { return nil }
        return question.questions[clampedIndex(in: question)]
    }

    func canStepPrevious(in question: RemoteQuestion) -> Bool {
        clampedIndex(in: question) > 0
    }

    func canStepNext(in question: RemoteQuestion) -> Bool {
        !question.questions.isEmpty && clampedIndex(in: question) < question.questions.count - 1
    }

    func isSelected(_ label: String, for item: RemoteQuestionItem) -> Bool {
        selected[item.questionId]?.contains(label) == true
    }

    func otherInput(for item: RemoteQuestionItem) -> String {
        otherText[item.questionId] ?? ""
    }

    mutating func toggleOption(_ label: String, for item: RemoteQuestionItem) {
        var values = selected[item.questionId] ?? []
        if values.contains(label) {
            values.remove(label)
        } else if item.multiSelect {
            values.insert(label)
        } else {
            values = [label]
            otherText[item.questionId] = ""
        }
        selected[item.questionId] = values
    }

    mutating func setOtherText(_ value: String, for item: RemoteQuestionItem) {
        otherText[item.questionId] = value
        if !item.multiSelect && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            selected[item.questionId] = []
        }
    }

    mutating func clearAnswer(for item: RemoteQuestionItem) {
        selected[item.questionId] = []
        otherText[item.questionId] = ""
    }

    func values(for item: RemoteQuestionItem) -> [String] {
        let trimmedOther = item.isOther
            ? (otherText[item.questionId] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            : ""
        var result = item.options.map(\.label).filter { selected[item.questionId]?.contains($0) == true }
        if !item.multiSelect {
            if !trimmedOther.isEmpty { return [trimmedOther] }
            return Array(result.prefix(1))
        }
        if !trimmedOther.isEmpty && !result.contains(trimmedOther) {
            result.append(trimmedOther)
        }
        return result
    }

    func answers(for question: RemoteQuestion) -> [String: [String]] {
        Dictionary(uniqueKeysWithValues: question.questions.map { ($0.questionId, values(for: $0)) })
    }

    func isItemAnswered(_ item: RemoteQuestionItem) -> Bool {
        !values(for: item).isEmpty
    }

    func isItemValid(_ item: RemoteQuestionItem) -> Bool {
        item.accepts(values(for: item))
    }

    func firstInvalidIndex(in question: RemoteQuestion) -> Int? {
        question.questions.firstIndex { !isItemValid($0) }
    }

    func primaryAction(for question: RemoteQuestion) -> PrimaryAction {
        let index = clampedIndex(in: question)
        let total = question.questions.count
        if total > 0 && index < total - 1 {
            return .next(targetIndex: index + 1)
        }
        if let item = currentItem(in: question),
           isItemValid(item),
           let missing = firstInvalidIndex(in: question),
           missing != index {
            return .jumpToUnanswered(targetIndex: missing)
        }
        return .submit
    }

    func isPrimaryActionEnabled(for question: RemoteQuestion) -> Bool {
        guard let item = currentItem(in: question) else { return false }
        switch primaryAction(for: question) {
        case .next:
            guard isItemValid(item) else { return false }
            if item.allowSkip && !isItemAnswered(item) {
                return item.options.isEmpty && !item.isOther
            }
            return true
        case .jumpToUnanswered:
            return true
        case .submit:
            return question.accepts(action: .answer, answers: answers(for: question))
        }
    }

    func secondaryAction(for question: RemoteQuestion) -> SecondaryAction? {
        guard let item = currentItem(in: question) else {
            return question.allowCancel ? .cancel : nil
        }
        if item.allowSkip { return .skip }
        if question.allowCancel { return .cancel }
        return nil
    }
}

enum RemoteApprovalControlPolicy {
    static func canRespond(
        to approval: RemoteApproval,
        serverCapabilities: [String],
        desktopCapabilities: [String],
        sessionControlEnabled: Bool,
        remoteApprovalEnabled: Bool,
        deviceReadyForControl: Bool,
        currentRunId: String?,
        hasPendingLocalCommand: Bool,
        now: Date = Date()
    ) -> Bool {
        guard serverCapabilities.contains("approval_dual_control_v1"),
              desktopCapabilities.contains("approval_dual_control_v1"),
              desktopCapabilities.contains("approval.respond"),
              sessionControlEnabled, remoteApprovalEnabled, deviceReadyForControl,
              approval.status == "pending", approval.resolution?.phase == .idle,
              approval.remoteAllowed, !approval.requiresLocalAction, approval.summaryTruncated != true,
              approval.runId == currentRunId,
              !hasPendingLocalCommand,
              let expiresAt = approval.expiresAt.flatMap(RemoteCommandDate.date),
              expiresAt > now else { return false }
        return true
    }
}

struct RemoteMessagePage: Decodable, Equatable {
    var orderChanged: Bool? = nil
    let items: [RemoteMessageItem]
    let beforeCursor: String?
    let readSeq: String
    let tools: [RemoteToolState]
    let toolsNextCursor: String?
}

struct RemoteMessageTombstone: Codable, Equatable {
    let messageId: String
    let revision: String
    let deletedAt: String
}

struct RemoteMessageDetail: Decodable, Equatable {
    let message: RemoteMessage?
    let tools: [RemoteToolState]
    let toolsNextCursor: String?
    let tombstone: RemoteMessageTombstone?
    let readSeq: String
}

struct RemoteReplyContentVersion: Decodable, Equatable {
    let contentId: String
    let version: String
    let messageId: String
    let blockId: String
    let sizeBytes: String
    let sha256: String
    let format: String
    let chunkCount: Int
}

struct RemoteReplyContentChunkPage: Decodable, Equatable {
    struct Item: Decodable, Equatable {
        let index: Int
        let text: String
        let sha256: String
        let sizeBytes: String
    }

    let contentId: String
    let version: String
    let sha256: String
    let items: [Item]
    let nextCursor: String?
}

enum RemoteReplyContentLoadState: Equatable {
    case loading(String)
    case loaded(String)
    case failed(String)
}

// Main-thread coordinator for sync-in-progress (47014) and HTTP 429. Only snapshot reads wait; socket events,
// command polling and access/deletion handling continue on their existing paths.
final class RemoteSnapshotRetryCoordinator {
    struct Key: Equatable {
        let sessionId: String
        let generation: Int
    }

    struct Intent: Equatable {
        var resubscribe = true
        var preservingHistory = true
        var silent = false

        mutating func merge(_ other: Self) {
            resubscribe = resubscribe || other.resubscribe
            preservingHistory = preservingHistory && other.preservingHistory
            silent = silent && other.silent
        }
    }

    typealias Schedule = (TimeInterval, @escaping () -> Void) -> Void
    private struct Pending {
        let key: Key
        var intent: Intent
    }
    private let schedule: Schedule
    private let retry: (Key, Intent) -> Void
    private var pending: Pending?
    private var rateLimitAttempts: (key: Key, count: Int)?
    private var revision = 0

    init(
        schedule: @escaping Schedule = { delay, work in
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        },
        retry: @escaping (Key, Intent) -> Void
    ) {
        self.schedule = schedule
        self.retry = retry
    }

    func isWaiting(for key: Key) -> Bool { pending?.key == key }

    @discardableResult
    func coalesceIfWaiting(for key: Key, intent: Intent) -> Bool {
        guard pending?.key == key else { return false }
        pending?.intent.merge(intent)
        return true
    }

    func resetRateLimitBudget() {
        rateLimitAttempts = nil
    }

    func waitForRateLimit(for key: Key, retryAfterMs: Int?, intent: Intent) -> Bool {
        if coalesceIfWaiting(for: key, intent: intent) { return true }
        let attempt = rateLimitAttempts.flatMap { $0.key == key ? $0.count : nil } ?? 0
        let delays = [2_000, 4_000, 8_000]
        guard attempt < delays.count else { return false }
        let delay = max(retryAfterMs ?? 0, delays[attempt])
        wait(for: key, retryAfterMs: delay, intent: intent)
        rateLimitAttempts = (key, attempt + 1)
        return true
    }

    func wait(for key: Key, retryAfterMs: Int?, intent: Intent) {
        // Repeated hints neither bypass the deadline nor push it further out.
        guard !coalesceIfWaiting(for: key, intent: intent) else { return }
        cancel()
        pending = Pending(key: key, intent: intent)
        let expectedRevision = revision
        // Respect long server delays too; the previous five-second cap retried early.
        let delay = max(0.5, Double(retryAfterMs ?? 1_000) / 1_000)
        schedule(delay) { [weak self] in
            guard let self = self, self.revision == expectedRevision,
                  let pending = self.pending else { return }
            self.pending = nil
            self.retry(pending.key, pending.intent)
        }
    }

    func cancel() {
        revision &+= 1
        pending = nil
        resetRateLimitBudget()
    }
}

/// SQLite already commits the signed cursor and rows together. Save only a
/// fingerprint of that position after commit, never a second cursor or raw IDs.
/// An interrupted write or an evicted row makes the next check start at the head.
struct RemoteHistoryRecheck {
    static let pageBudget = 3
    let readSeq: String
    let grant: RemoteDeviceGrant
    private let key: String
    private let binding: String
    private let deviceId: String
    private let sessionId: String

    init?(scope: RemoteOwnerScope, grant: RemoteDeviceGrant?, snapshot: RemoteSessionSnapshot,
          projection: RemoteProjectionVersion) {
        let session = snapshot.session
        guard session.historyCoverage?.isVerified != true,
              snapshot.messages.beforeCursor?.isEmpty == false, !snapshot.messages.items.isEmpty,
              session.latestSeq == snapshot.snapshotSeq, RemoteDecimalString.normalized(snapshot.snapshotSeq) != nil,
              let grant, !grant.grantId.isEmpty, grant.status == "active", grant.permissions.contains("sessions:read")
        else { return nil }
        self.grant = grant
        readSeq = snapshot.snapshotSeq
        deviceId = session.deviceId
        sessionId = session.sessionId
        key = "remote.history.check." + Self.digest([AppConfiguration.environment.rawValue, scope.namespaceKey, deviceId, sessionId])
        let identity = [key, grant.grantId, Self.digest(grant.permissions.sorted()), String(projection.rawValue),
                        readSeq, session.workspaceId ?? "", session.controlVersion, session.deviceMetadataVersion, session.updatedAt,
                        session.historyCoverage?.manifestVersion ?? ""]
        binding = Self.digest(identity + Self.rows(snapshot.messages.items))
    }

    private static func digest(_ parts: [String]) -> String {
        let canonical = parts.map { "\($0.utf8.count):\($0)" }.joined()
        return Data(SHA256.hash(data: Data(canonical.utf8))).base64EncodedString()
    }

    private static func rows(_ messages: [RemoteMessageItem]) -> [String] {
        messages.flatMap { [$0.id, $0.revision, $0.displayOrdinal] }
    }

    private func position(_ cache: RemoteSessionCache) -> String? {
        guard cache.session.sessionId == sessionId, cache.session.deviceId == deviceId,
              cache.lastAppliedSeq == readSeq, let cursor = cache.messagesBeforeCursor, !cursor.isEmpty,
              !cache.messages.isEmpty else { return nil }
        let deleted = cache.messageTombstones.keys.sorted().flatMap { [$0, cache.messageTombstones[$0] ?? ""] }
        return Self.digest([binding, cursor, Self.digest(Self.rows(cache.messages)), Self.digest(deleted)])
    }

    func canResume(_ cache: RemoteSessionCache, defaults: UserDefaults = .standard) -> Bool {
        guard let saved = defaults.string(forKey: key), let actual = position(cache) else { return false }
        return saved == actual
    }

    func recordCommittedPage(_ cache: RemoteSessionCache, pageSeq: String, defaults: UserDefaults = .standard) {
        if pageSeq == readSeq, let fingerprint = position(cache) {
            defaults.set(fingerprint, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }
}

/// Direct acknowledgements and later reconciliation can report the same command.
/// Share the read decision within a detail without ever resubmitting the task.
struct RemoteMessageRefreshGate {
    enum Plan { case none, delayed, immediateAndDelayed }
    private var generation: Int?
    private var applied = Set<String>()

    mutating func plan(
        _ command: RemotePendingCommand, sessionId: String, deviceId: String?, generation: Int,
        projected: Bool, readPending: Bool
    ) -> Plan {
        guard command.response != nil, command.request.type == .sendMessage,
              command.request.sessionId == sessionId, command.request.deviceId == deviceId else { return .none }
        if self.generation != generation {
            self.generation = generation
            applied.removeAll()
        }
        guard !applied.contains(command.commandId) else { return .none }
        guard command.status == .applied else { return .delayed }
        applied.insert(command.commandId)
        return projected || readPending ? .delayed : .immediateAndDelayed
    }
}

// History may wait on a slow network while a foreground read proceeds.
// Only committing a page needs exclusive access to the current detail.
struct RemoteHistoryPageGate {
    private(set) var active: UUID?
    private(set) var isCommitting = false

    mutating func start() -> UUID {
        let request = UUID()
        active = request
        return request
    }

    mutating func beginCommit() { isCommitting = true }

    mutating func finish() {
        active = nil
        isCommitting = false
    }
}

/// Tracks an automatic history traversal independently of the number of rendered
/// rows. A page can contain only hidden tools or fragments of the same response.
struct RemoteHistoryPagination {
    static func prefetch(_ messages: [RemoteMessageItem], repairing: Bool) -> Bool {
        if repairing { return true }
        var turns = 0
        for item in messages.reversed() {
            guard case .message(let message) = item, message.role == "user" else { continue }
            turns += 1
            if turns == 3 { return false }
        }
        return true
    }

    private var visited = Set<String>()
    private(set) var isBlocked = false
    private(set) var failures = 0
    private var retryAt: TimeInterval = 0
    private var cursorResets = 0

    mutating func requestCursorReset() -> Bool {
        cursorResets += 1
        guard cursorResets <= 3 else { isBlocked = true; return false }
        return true
    }

    func retryRemaining(now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> TimeInterval {
        max(0, retryAt - now)
    }

    mutating func reset(preservingRecoveryBudget: Bool = false) {
        let previousResets = cursorResets
        self = Self()
        if preservingRecoveryBudget { cursorResets = previousResets }
    }

    mutating func resumeManually() {
        // Retain consumed cursors across ordinary pull-to-refresh gestures.
        failures = 0
        retryAt = 0
        isBlocked = false
    }

    mutating func rejectsPage(cursor: String, next: String?) -> Bool {
        guard let next, !next.isEmpty, next == cursor || visited.contains(next) else { return false }
        isBlocked = true
        return true
    }

    mutating func didLoad(cursor: String, next: String?) -> Bool {
        failures = 0
        cursorResets = 0
        retryAt = 0
        visited.insert(cursor)
        guard let next, !next.isEmpty else { return false }
        if visited.contains(next) {
            isBlocked = true
            return false
        }
        return true
    }

    /// Bounded retries for transport/storage errors; a manual retry starts afresh.
    mutating func retryDelay(now: TimeInterval = ProcessInfo.processInfo.systemUptime,
                             minimum: TimeInterval = 0) -> TimeInterval? {
        failures += 1
        guard failures <= 3 else { isBlocked = true; return nil }
        let delay = max(minimum, pow(2, Double(failures)))
        retryAt = now + delay
        return delay
    }
}

struct RemoteSessionReadRequestGate {
    struct Token: Equatable {
        fileprivate let generation: Int
    }

    private var generation = 0

    var token: Token { Token(generation: generation) }

    mutating func invalidate() {
        generation &+= 1
    }

    func isCurrent(_ token: Token) -> Bool {
        token.generation == generation
    }
}

struct RemoteReplyContentRequestGate {
    struct Token: Equatable {
        fileprivate let sessionId: String
        fileprivate let contentId: String
        fileprivate let generation: Int
    }

    private struct Key: Hashable {
        let sessionId: String
        let contentId: String
    }

    private var generations: [Key: Int] = [:]

    mutating func begin(sessionId: String, contentId: String) -> Token {
        let key = Key(sessionId: sessionId, contentId: contentId)
        let generation = (generations[key] ?? 0) + 1
        generations[key] = generation
        return Token(sessionId: sessionId, contentId: contentId, generation: generation)
    }

    func isCurrent(_ token: Token) -> Bool {
        generations[Key(sessionId: token.sessionId, contentId: token.contentId)] == token.generation
    }

    mutating func cancelAll() {
        generations = [:]
    }
}

enum RemoteReplyContentValidator {
    struct Limits: Equatable {
        static let hardMaximumContentBytes = 16 * 1_024 * 1_024
        static let hardMaximumChunkBytes = 32 * 1_024
        static let hardMaximumItemsPerPage = 4
        static let hardMaximumChunkCount = 1_024

        let contentBytes: Int
        let chunkBytes: Int
        let itemsPerPage: Int
        let chunkCount: Int

        init(server: RemoteLimits?) {
            contentBytes = Self.stricter(
                server?.maxReplyContentBytes, than: Self.hardMaximumContentBytes
            )
            chunkBytes = Self.stricter(
                server?.replyContentChunkBytes, than: Self.hardMaximumChunkBytes
            )
            itemsPerPage = Self.hardMaximumItemsPerPage
            chunkCount = Self.hardMaximumChunkCount
        }

        private static func stricter(_ advertised: Int?, than hardMaximum: Int) -> Int {
            guard let advertised, advertised >= 0 else { return hardMaximum }
            return min(advertised, hardMaximum)
        }
    }

    static func validatesReference(_ reference: RemoteReplyContentReference, limits: Limits) -> Bool {
        validIdentifier(reference.contentId)
            && canonicalDecimal(reference.version, minimum: 1, maximum: nil) != nil
            && canonicalDecimal(reference.sizeBytes, minimum: 0, maximum: limits.contentBytes) != nil
            && validSHA256(reference.sha256)
            && ["text", "markdown", "json"].contains(reference.format)
    }

    static func validatesMetadata(
        _ metadata: RemoteReplyContentVersion,
        reference: RemoteReplyContentReference,
        messageId: String,
        blockId: String,
        limits: Limits
    ) -> Bool {
        guard validatesReference(reference, limits: limits),
              validIdentifier(messageId), validIdentifier(blockId),
              metadata.contentId == reference.contentId,
              metadata.version == reference.version,
              metadata.messageId == messageId,
              metadata.blockId == blockId,
              metadata.sizeBytes == reference.sizeBytes,
              metadata.sha256 == reference.sha256,
              metadata.format == reference.format,
              metadata.chunkCount >= 1, metadata.chunkCount <= limits.chunkCount,
              let size = canonicalDecimal(
                metadata.sizeBytes, minimum: 0, maximum: limits.contentBytes
              ) else { return false }
        if size == 0 { return metadata.chunkCount == 1 }
        return size <= metadata.chunkCount * limits.chunkBytes
    }

    static func validatesPage(
        _ page: RemoteReplyContentChunkPage,
        reference: RemoteReplyContentReference,
        limits: Limits
    ) -> Bool {
        page.contentId == reference.contentId
            && page.version == reference.version
            && page.sha256 == reference.sha256
            && page.items.count <= limits.itemsPerPage
    }

    static func validates(
        item: RemoteReplyContentChunkPage.Item,
        chunkCount: Int,
        limits: Limits
    ) -> Bool {
        item.index >= 0 && item.index < chunkCount
            && canonicalDecimal(item.sizeBytes, minimum: 0, maximum: limits.chunkBytes) != nil
            && validSHA256(item.sha256)
            && validates(text: item.text, sizeBytes: item.sizeBytes, sha256: item.sha256)
    }

    static func validates(text: String, sizeBytes: String, sha256: String) -> Bool {
        let data = Data(text.utf8)
        guard canonicalDecimal(sizeBytes, minimum: 0, maximum: nil) == data.count,
              validSHA256(sha256) else { return false }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return digest == sha256
    }

    static func canonicalDecimal(
        _ value: String, minimum: Int, maximum: Int?
    ) -> Int? {
        guard !value.isEmpty, value.allSatisfy({ $0.isASCII && $0.isNumber }),
              value == "0" || value.first != "0",
              let parsed = Int(value), parsed >= minimum,
              maximum.map({ parsed <= $0 }) ?? true else { return nil }
        return parsed
    }

    static func validIdentifier(_ value: String) -> Bool {
        (1...64).contains(value.utf8.count) && value.utf8.allSatisfy {
            ($0 >= 48 && $0 <= 57) || ($0 >= 65 && $0 <= 90)
                || ($0 >= 97 && $0 <= 122) || $0 == 45 || $0 == 95
        }
    }

    static func validSHA256(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy {
            ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102)
        }
    }
}

struct RemoteReplyContentAssembly {
    enum Progress: Equatable {
        case more(cursor: String, partial: String)
        case complete(String)
    }

    private let reference: RemoteReplyContentReference
    private let metadata: RemoteReplyContentVersion
    private let limits: RemoteReplyContentValidator.Limits
    private var chunks: [Int: String] = [:]
    private var seenCursors = Set<String>()
    private var accumulatedBytes = 0

    init(
        reference: RemoteReplyContentReference,
        metadata: RemoteReplyContentVersion,
        limits: RemoteReplyContentValidator.Limits
    ) {
        self.reference = reference
        self.metadata = metadata
        self.limits = limits
    }

    mutating func apply(_ page: RemoteReplyContentChunkPage) -> Progress? {
        guard RemoteReplyContentValidator.validatesPage(
            page, reference: reference, limits: limits
        ), let expectedBytes = RemoteReplyContentValidator.canonicalDecimal(
            metadata.sizeBytes, minimum: 0, maximum: limits.contentBytes
        ) else { return nil }

        for item in page.items {
            guard RemoteReplyContentValidator.validates(
                item: item, chunkCount: metadata.chunkCount, limits: limits
            ), chunks[item.index] == nil || chunks[item.index] == item.text else { return nil }
            if chunks[item.index] == nil { accumulatedBytes += item.text.utf8.count }
            guard accumulatedBytes <= expectedBytes else { return nil }
            chunks[item.index] = item.text
        }

        var contiguousParts: [String] = []
        for index in 0..<metadata.chunkCount {
            guard let value = chunks[index] else { break }
            contiguousParts.append(value)
        }
        let partial = contiguousParts.joined()
        if let cursor = page.nextCursor, !cursor.isEmpty {
            guard !seenCursors.contains(cursor), seenCursors.count < metadata.chunkCount else {
                return nil
            }
            seenCursors.insert(cursor)
            return .more(cursor: cursor, partial: partial)
        }
        guard chunks.count == metadata.chunkCount, accumulatedBytes == expectedBytes,
              (0..<metadata.chunkCount).allSatisfy({ chunks[$0] != nil }),
              RemoteReplyContentValidator.validates(
                text: partial, sizeBytes: reference.sizeBytes, sha256: reference.sha256
              ) else { return nil }
        return .complete(partial)
    }
}

struct RemoteToolPage: Decodable, Equatable {
    let items: [RemoteToolState]
    let nextCursor: String?
    let readSeq: String
}

struct RemoteApprovalPage: Decodable, Equatable {
    let items: [RemoteApproval]
    let nextCursor: String?
    let readSeq: String
}

struct RemoteSessionSnapshot: Decodable, Equatable {
    struct Messages: Decodable, Equatable {
        let items: [RemoteMessageItem]
        let beforeCursor: String?
    }

    let session: RemoteSessionSummary
    let snapshotSeq: String
    let messages: Messages
    let tools: [RemoteToolState]
    let toolsNextCursor: String?
    let pendingApprovals: [RemoteApproval]
    let approvalsNextCursor: String?
    let pendingQuestions: [RemoteQuestion]?
    let questionsNextCursor: String?
    let serverTime: String
}

struct RemoteSessionReadView: Decodable, Equatable {
    struct Identity: Decodable, Equatable {
        let sessionId: String
        let deviceId: String
    }

    struct Items<Value: Decodable & Equatable>: Decodable, Equatable {
        let items: [Value]
        let nextCursor: String?
    }

    struct Decisions: Decodable, Equatable {
        let state: String
        var approvals: [RemoteApproval]
        let questions: [RemoteQuestion]
        var approvalsNextCursor: String?
        let questionsNextCursor: String?
    }

    let viewVersion: String
    let identity: Identity
    let session: RemoteSessionSummary?
    let sessionState: String
    let control: Control
    let messages: RemoteSessionSnapshot.Messages
    let tools: Items<RemoteToolState>
    var decisions: Decisions
    let displayState: String
    let readSeq: String
    let readerGeneration: String
    let activeSnapshotVersion: String
    let controlCheckpointVersion: String
    let serverTime: String

    struct Control: Decodable, Equatable {
        let state: String
        let reason: String?
        let retryAfterMs: Int?
    }

    var decisionsReady: Bool {
        session != nil && control.state == "ready" && decisions.state == "complete"
    }

    var approvalsReady: Bool {
        decisionsReady && sessionState == "complete" && (displayState == "complete" || displayState == "partial")
    }

    var isComplete: Bool {
        sessionState == "complete" && decisionsReady && displayState == "complete"
    }

    var sessionForMerge: RemoteSessionSummary? {
        guard var session else { return nil }
        // Partial views may carry an incomplete summary. Only a complete summary
        // can establish that there is no Run; leave the actual control fields intact.
        if sessionState != "complete" { session.hasExplicitNullRun = false }
        return session
    }

    var completeSnapshot: RemoteSessionSnapshot? {
        guard isComplete, let session else { return nil }
        return RemoteSessionSnapshot(
            session: session, snapshotSeq: readSeq, messages: messages,
            tools: tools.items, toolsNextCursor: tools.nextCursor,
            pendingApprovals: decisions.approvals,
            approvalsNextCursor: decisions.approvalsNextCursor,
            pendingQuestions: decisions.questions,
            questionsNextCursor: decisions.questionsNextCursor,
            serverTime: serverTime
        )
    }
}

struct RemoteSessionEvent: Codable, Equatable {
    struct Payload: Codable, Equatable {
        let session: RemoteSessionSummary?
        let message: RemoteMessage?
        let messageId: String?
        let revision: String?
        let tool: RemoteToolState?
        let run: RemoteSessionRun?
        let approval: RemoteApproval?
        let question: RemoteQuestion?
        let controlVersion: String?
        let deletedAt: String?
        let reason: String?
        let blockId: String?
        let baseRevision: String?
        let operation: String?
        let offsetBytes: String?
        let text: String?
        let preview: String?
        let status: String?
        let displayOrdinal: String?
        let originalContentBytes: String?
        let artifactId: String?
        let latestVersion: String?
        let syncState: String?
    }

    let protocolVersion: Int
    let type: String
    let eventId: String
    let sessionId: String
    let deviceId: String
    let seq: String
    let occurredAt: String
    let eventType: String
    let payload: Payload
}

struct RemoteMessageDelta: Equatable {
    let messageId: String
    let blockId: String
    let baseRevision: String
    let revision: String
    let operation: String
    let offsetBytes: String
    let text: String
    let preview: String?
    let status: String?
    let displayOrdinal: String?
    let originalContentBytes: String?
}

struct RemoteSessionEventPage: Decodable, Equatable {
    let items: [RemoteSessionEvent]
    let nextAfterSeq: String
    let latestSeq: String
    let hasMore: Bool
}

struct RemoteSessionCache: Equatable {
    var session: RemoteSessionSummary
    var messages: [RemoteMessageItem]
    var tools: [RemoteToolState]
    var approvals: [RemoteApproval]
    var questions: [RemoteQuestion] = []
    var messageTombstones: [String: String]
    var messagesBeforeCursor: String?
    var toolsNextCursor: String?
    var approvalsNextCursor: String?
    var questionsNextCursor: String? = nil
    var lastAppliedSeq: String
    var cacheGeneration: Int
    /// Process-local fence against writes from a cache cleared by the user.
    var storageEpoch: Int = 0

    // Legacy snapshots and read views share the same per-session event sequence,
    // including when a new snapshot replaces an old pagination baseline.
    static func acceptsRead(_ seq: String, after applied: String?) -> Bool {
        guard !seq.isEmpty, seq.utf8.allSatisfy({ (48...57).contains($0) }) else { return false }
        guard let applied else { return true }
        return RemoteDecimalString.compare(seq, applied) != .orderedAscending
    }

    /// Projects a full snapshot into the exact in-memory cache shape that `RemoteStore`
    /// would persist so identical background reconciles can short-circuit cleanly.
    static func projectedSnapshot(
        _ snapshot: RemoteSessionSnapshot,
        preservingHistoryFrom previous: RemoteSessionCache?,
        storageEpoch: Int
    ) -> RemoteSessionCache {
        var cache = RemoteSessionCache(
            session: previous.map { $0.session.merged(with: snapshot.session) } ?? snapshot.session,
            messages: RemoteSessionMerge.messages([], incoming: snapshot.messages.items),
            tools: snapshot.tools,
            approvals: RemoteSessionMerge.approvals(previous?.approvals ?? [], incoming: snapshot.pendingApprovals),
            questions: snapshot.pendingQuestions ?? [],
            messageTombstones: [:],
            messagesBeforeCursor: snapshot.messages.beforeCursor,
            toolsNextCursor: snapshot.toolsNextCursor,
            approvalsNextCursor: snapshot.approvalsNextCursor,
            questionsNextCursor: snapshot.questionsNextCursor,
            lastAppliedSeq: snapshot.snapshotSeq,
            cacheGeneration: previous?.cacheGeneration ?? 1,
            storageEpoch: storageEpoch
        )
        if let previous, previous.storageEpoch == storageEpoch {
            cache.retainEarlierHistory(from: previous)
        }
        return cache
    }

    /// Compares all rendered/control/sync state while ignoring storage bookkeeping
    /// (`cacheGeneration`, `storageEpoch`) and non-displayed `session.syncedAt`.
    func hasSameContent(as other: RemoteSessionCache) -> Bool {
        session.hasSameContent(as: other.session)
            && messages == other.messages
            && tools == other.tools
            && approvals == other.approvals
            && questions == other.questions
            && messageTombstones == other.messageTombstones
            && messagesBeforeCursor == other.messagesBeforeCursor
            && toolsNextCursor == other.toolsNextCursor
            && approvalsNextCursor == other.approvalsNextCursor
            && questionsNextCursor == other.questionsNextCursor
            && lastAppliedSeq == other.lastAppliedSeq
    }
}

enum RemoteSessionDesktopUnavailableReason: Equatable {
    case offline
    case remoteDisabled
    case retired

    func presented(connectionStatus: String?) -> Self? {
        // A retained 47001 must not bypass presence confirmation or invent an offline device.
        self == .offline && connectionStatus != "offline" ? nil : self
    }

    static func resolve(
        device: RemoteDesktopDevice?,
        connectionStatus: String?,
        errorCode: Int? = nil
    ) -> RemoteSessionDesktopUnavailableReason? {
        if errorCode == 47009 || errorCode == 47011 {
            return nil
        }
        if let device {
            if device.connectionBlockReason == "DEVICE_RETIRED" {
                return .retired
            }
            if !device.remoteEnabled || device.connectionBlockReason == "REMOTE_DISABLED" {
                return .remoteDisabled
            }
            // An old read failure cannot override the current state of this exact desktop.
            // Preserve explicit retirement and remote-control blocks above.
            return device.connectionStatus == "offline" ? .offline : nil
        }
        if connectionStatus == "online" || connectionStatus == "unknown" { return nil }
        if connectionStatus == "offline" || errorCode == 47001 {
            return .offline
        }
        return nil
    }
}

enum RemoteSessionCacheFreshness {
    /// Returns whether a locally cached session detail can be presented immediately
    /// without risking a visible stale-to-fresh jump while the authoritative snapshot loads.
    static func canDisplayImmediately(
        cache: RemoteSessionCache,
        session: RemoteSessionSummary,
        isNetworkAvailable: Bool,
        isDesktopOffline: Bool = false
    ) -> Bool {
        if !isNetworkAvailable { return true }
        let isEmpty = cache.messages.isEmpty
            && cache.tools.isEmpty
            && cache.approvals.isEmpty
            && cache.questions.isEmpty
        if isEmpty { return false }
        if isDesktopOffline { return true }
        return RemoteDecimalString.compare(cache.lastAppliedSeq, session.latestSeq) != .orderedAscending
    }
}

extension RemoteSessionCache {
    /// The old cursor may describe an exhausted page before a backfill. Keep
    /// the local rows in place while validating the fresh window once per resume.
    func historyBaseline(revalidating: Bool, freshCursor: String?, coverage: RemoteHistoryCoverage?) -> Self {
        guard revalidating, freshCursor?.isEmpty == false, coverage?.isVerified != true else { return self }
        var baseline = self
        baseline.messagesBeforeCursor = freshCursor
        return baseline
    }

    /// A latest-page refresh is authoritative inside its window, but does not
    /// delete history preceding that window. A disjoint window retains the new
    /// cursor so automatic pagination repairs the gap before declaring completion.
    mutating func retainEarlierHistory(from previous: RemoteSessionCache) {
        guard session.sessionId == previous.session.sessionId,
              session.deviceId == previous.session.deviceId,
              messagesBeforeCursor?.isEmpty == false,
              RemoteDecimalString.compare(lastAppliedSeq, previous.lastAppliedSeq) != .orderedAscending else { return }
        // The signed page cursor orders ties by ID, independently of the conversation's visual role order.
        func precedes(_ left: RemoteMessageItem, _ right: RemoteMessageItem) -> Bool {
            let order = RemoteDecimalString.compare(left.displayOrdinal, right.displayOrdinal)
            return order == .orderedAscending || (order == .orderedSame && left.id < right.id)
        }
        guard let boundary = messages.min(by: precedes) else {
            // An empty sparse page with a cursor is not an authoritative empty
            // conversation. Keep displaying history while traversing that cursor.
            messages = previous.messages
            tools = RemoteSessionMerge.tools(previous.tools, incoming: tools)
            messageTombstones = previous.messageTombstones
            return
        }
        let overlaps = previous.messages.contains(where: { $0.id == boundary.id })
        let incomingIDs = Set(messages.map(\.id))
        let retained = previous.messages.filter {
            incomingIDs.contains($0.id) || precedes($0, boundary)
        }
        messageTombstones = previous.messageTombstones
        let incoming = messages.filter { item in
            guard let deletedRevision = messageTombstones[item.id] else { return true }
            return RemoteDecimalString.compare(item.revision, deletedRevision) == .orderedDescending
        }
        for item in incoming where messageTombstones[item.id] != nil {
            messageTombstones.removeValue(forKey: item.id)
        }
        messages = RemoteSessionMerge.messages(
            retained,
            incoming: incoming,
            preferIncomingOnSameRevision: true
        )
        tools = RemoteSessionMerge.tools(previous.tools, incoming: tools)
        // A nil cursor only described what was available at the time. Once new history is confirmed,
        // walk from the fresh window to fill holes between previously loaded pages.
        let missingEarlier = session.historyCoverage?.requiresEarlierRead(appliedSeq: lastAppliedSeq, loaded: messages.count) == true
        let changed = previous.session.historyCoverage?.manifestVersion != session.historyCoverage?.manifestVersion
        // Legacy servers have no inventory. New sequence numbers can represent
        // late inserts before an already exhausted window, even with an overlap.
        let legacyAdvance = session.historyCoverage?.isVerified != true
            && previous.messagesBeforeCursor == nil
            && RemoteDecimalString.compare(lastAppliedSeq, previous.lastAppliedSeq) == .orderedDescending
        if overlaps && !legacyAdvance && !(missingEarlier && (changed || previous.messagesBeforeCursor == nil)) {
            messagesBeforeCursor = previous.messagesBeforeCursor
        }
    }
}

enum RemoteSessionMerge {
    static func messages(
        _ current: [RemoteMessageItem],
        incoming: [RemoteMessageItem],
        preferIncomingOnSameRevision: Bool = false
    ) -> [RemoteMessageItem] {
        // Preserve the ordered runs for Swift's adaptive sort. Iterating a dictionary
        // would shuffle the entire loaded history even for a one-message delta.
        var positions: [String: Int] = [:]
        var rows: [RemoteMessageItem] = []
        positions.reserveCapacity(current.count + incoming.count)
        rows.reserveCapacity(current.count + incoming.count)
        for candidate in [current, incoming].joined() {
            guard let position = positions[candidate.id] else {
                positions[candidate.id] = rows.count
                rows.append(candidate)
                continue
            }
            let existing = rows[position]
            guard let comparison = RemoteDecimalString.compare(existing.revision, candidate.revision) else { continue }
            if comparison == .orderedAscending ||
                (comparison == .orderedSame && isFull(candidate) && (!isFull(existing) || preferIncomingOnSameRevision)) ||
                (comparison == .orderedSame && !isFull(candidate) && !isFull(existing) && preferIncomingOnSameRevision) {
                rows[position] = candidate
            }
        }
        rows.sort(by: comesBefore)
        return rows
    }

    /// Strict total order for conversation messages:
    /// 1. `displayOrdinal` (numeric decimal)
    /// 2. `ordinal` (numeric decimal)
    /// 3. `roleRank` (`user` before non-user on identical ordinals)
    /// 4. `id` (deterministic tie-breaker)
    static func comesBefore(_ lhs: RemoteMessageItem, _ rhs: RemoteMessageItem) -> Bool {
        if let displayOrder = RemoteDecimalString.compare(lhs.displayOrdinal, rhs.displayOrdinal) {
            if displayOrder != .orderedSame { return displayOrder == .orderedAscending }
        } else {
            let lhsValid = RemoteDecimalString.normalized(lhs.displayOrdinal) != nil
            let rhsValid = RemoteDecimalString.normalized(rhs.displayOrdinal) != nil
            if lhsValid != rhsValid { return lhsValid }
            if lhs.displayOrdinal != rhs.displayOrdinal { return lhs.displayOrdinal < rhs.displayOrdinal }
        }
        if let ordinalOrder = RemoteDecimalString.compare(lhs.ordinal, rhs.ordinal) {
            if ordinalOrder != .orderedSame { return ordinalOrder == .orderedAscending }
        } else {
            let lhsValid = RemoteDecimalString.normalized(lhs.ordinal) != nil
            let rhsValid = RemoteDecimalString.normalized(rhs.ordinal) != nil
            if lhsValid != rhsValid { return lhsValid }
            if lhs.ordinal != rhs.ordinal { return lhs.ordinal < rhs.ordinal }
        }
        let lhsRank = roleRank(lhs)
        let rhsRank = roleRank(rhs)
        if lhsRank != rhsRank { return lhsRank < rhsRank }
        return lhs.id < rhs.id
    }

    private static func roleRank(_ item: RemoteMessageItem) -> Int {
        guard case .message(let message) = item, message.role == "user" else { return 1 }
        return 0
    }

    static func tools(_ current: [RemoteToolState], incoming: [RemoteToolState]) -> [RemoteToolState] {
        merge(current, incoming, id: { $0.toolCallId }, revision: { $0.revision })
            .sorted { $0.toolCallId < $1.toolCallId }
    }

    static func approvals(
        _ current: [RemoteApproval], incoming: [RemoteApproval], replacingPending: Bool = false
    ) -> [RemoteApproval] {
        let incomingIDs = Set(incoming.map(\.approvalId))
        let retained = replacingPending
            ? current.filter { !$0.isPendingForDisplay || incomingIDs.contains($0.approvalId) }
            : current
        var values = Dictionary(uniqueKeysWithValues: retained.map { ($0.approvalId, $0) })
        for candidate in incoming {
            guard let existing = values[candidate.approvalId] else {
                values[candidate.approvalId] = candidate
                continue
            }
            guard existing.status == "pending" || candidate.status != "pending",
                  let comparison = RemoteDecimalString.compare(
                    existing.approvalVersion, candidate.approvalVersion
                  ), comparison == .orderedAscending else { continue }
            if let confirmed = existing.resolution?.confirmedDecision,
               let nextConfirmed = candidate.resolution?.confirmedDecision,
               confirmed != nextConfirmed { continue }
            values[candidate.approvalId] = candidate
        }
        return values.values.sorted { $0.approvalId < $1.approvalId }
    }

    private static func isFull(_ item: RemoteMessageItem) -> Bool {
        if case .message = item { return true }
        return false
    }

    private static func merge<Value>(
        _ current: [Value], _ incoming: [Value],
        id: (Value) -> String, revision: (Value) -> String
    ) -> [Value] {
        var values = Dictionary(uniqueKeysWithValues: current.map { (id($0), $0) })
        for candidate in incoming {
            guard let existing = values[id(candidate)] else {
                values[id(candidate)] = candidate
                continue
            }
            if RemoteDecimalString.compare(revision(existing), revision(candidate)) == .orderedAscending {
                values[id(candidate)] = candidate
            }
        }
        return Array(values.values)
    }
}

enum RemoteSessionEventAction: Equatable {
    case applied(RemoteSessionCache)
    case needsMessage(messageId: String, revision: String)
    case rebuild
    case deleted
    case invalid
}

enum RemoteSessionEventReducer {
    static func reduce(_ event: RemoteSessionEvent, into cache: RemoteSessionCache) -> RemoteSessionEventAction {
        guard event.protocolVersion == 1, event.type == "session.event", event.sessionId == cache.session.sessionId,
              RemoteDecimalString.compare(event.seq, cache.lastAppliedSeq) == .orderedDescending else {
            return .invalid
        }
        guard RemoteDecimalString.successor(of: cache.lastAppliedSeq) == RemoteDecimalString.normalized(event.seq) else {
            return .invalid
        }
        var updated = cache
        switch event.eventType {
        case "session.upsert":
            guard let session = event.payload.session else { return .invalid }
            updated.session = cache.session.merged(with: session)
        case "message.upsert":
            guard let message = event.payload.message else { return .invalid }
            if let tombstone = updated.messageTombstones[message.messageId],
               RemoteDecimalString.compare(tombstone, message.revision) != .orderedAscending {
                break
            }
            updated.messageTombstones.removeValue(forKey: message.messageId)
            updated.messages = RemoteSessionMerge.messages(updated.messages, incoming: [.message(message)])
        case "message.ref":
            guard let id = event.payload.messageId, let revision = event.payload.revision else { return .invalid }
            return .needsMessage(messageId: id, revision: revision)
        case "message.delta":
            guard let delta = delta(from: event.payload) else { return .invalid }
            if let tombstone = updated.messageTombstones[delta.messageId],
               RemoteDecimalString.compare(tombstone, delta.revision) != .orderedAscending {
                break
            }
            guard let itemIndex = updated.messages.firstIndex(where: { $0.id == delta.messageId }),
                  case .message(let message) = updated.messages[itemIndex] else {
                return .needsMessage(messageId: delta.messageId, revision: delta.revision)
            }
            guard RemoteDecimalString.compare(message.revision, delta.revision) == .orderedAscending else {
                break
            }
            guard message.revision == delta.baseRevision, delta.operation == "append",
                  let blockIndex = message.blocks.firstIndex(where: { $0.blockId == delta.blockId }),
                  message.blocks[blockIndex].contentRef == nil,
                  let expectedOffset = Int(delta.offsetBytes), expectedOffset >= 0,
                  (message.blocks[blockIndex].text?.utf8.count ?? 0) == expectedOffset else {
                return .needsMessage(messageId: delta.messageId, revision: delta.revision)
            }
            var blocks = message.blocks
            blocks[blockIndex] = blocks[blockIndex].appending(delta.text)
            let nextMessage = message.applying(delta: delta, blocks: blocks)
            updated.messages.remove(at: itemIndex)
            updated.messages = RemoteSessionMerge.messages(
                updated.messages, incoming: [.message(nextMessage)]
            )
        case "message.deleted":
            guard let id = event.payload.messageId, let revision = event.payload.revision else { return .invalid }
            if let existingTombstone = updated.messageTombstones[id],
               RemoteDecimalString.compare(existingTombstone, revision) == .orderedDescending {
                break
            }
            if let existing = updated.messages.first(where: { $0.id == id }),
               RemoteDecimalString.compare(existing.revision, revision) == .orderedDescending {
                break
            }
            updated.messages.removeAll { $0.id == id }
            updated.messageTombstones[id] = revision
        case "tool.upsert":
            guard let tool = event.payload.tool else { return .invalid }
            updated.tools = RemoteSessionMerge.tools(updated.tools, incoming: [tool])
        case "approval.updated":
            guard let approval = event.payload.approval else { return .invalid }
            updated.approvals = RemoteSessionMerge.approvals(updated.approvals, incoming: [approval])
        case "question.updated":
            guard let question = event.payload.question else { return .invalid }
            updated.questions = RemoteQuestionMerge.merge(updated.questions, incoming: [question])
        case "run.updated":
            guard let run = event.payload.run, let controlVersion = event.payload.controlVersion else { return .invalid }
            let controlComparison = RemoteDecimalString.compare(updated.session.controlVersion, controlVersion)
            let sameRunNewer = controlComparison == .orderedSame
                && updated.session.run?.runId == run.runId
                && RemoteDecimalString.compare(updated.session.run?.statusVersion ?? "0", run.statusVersion) == .orderedAscending
            if controlComparison == .orderedAscending || sameRunNewer {
                updated.session = updated.session.replacing(
                    run: run.preservingProgress(from: updated.session.run), controlVersion: controlVersion)
            }
        case "artifact.changed":
            // In-progress uploads (pending/uploading/validating/failed) can emit
            // artifact.changed before any latestVersion has been published.
            guard event.payload.artifactId != nil, event.payload.revision != nil,
                  event.payload.syncState != nil else {
                return .invalid
            }
        case "session.deleted": return .deleted
        case "session.reset": return .rebuild
        default: return .rebuild
        }
        updated.lastAppliedSeq = event.seq
        return .applied(updated)
    }

    private static func delta(from payload: RemoteSessionEvent.Payload) -> RemoteMessageDelta? {
        guard let messageId = payload.messageId, let blockId = payload.blockId,
              let baseRevision = payload.baseRevision, let revision = payload.revision,
              let operation = payload.operation, let offsetBytes = payload.offsetBytes,
              let text = payload.text else { return nil }
        return RemoteMessageDelta(
            messageId: messageId, blockId: blockId, baseRevision: baseRevision,
            revision: revision, operation: operation, offsetBytes: offsetBytes,
            text: text, preview: payload.preview, status: payload.status,
            displayOrdinal: payload.displayOrdinal,
            originalContentBytes: payload.originalContentBytes
        )
    }
}

enum RemoteRecentSessionPolicy {
    static let limit = 5
    static let drawerTimelineLimit = 25

    /// A server cursor can point past a short or deduplicated page.
    static func hasMoreSessions(
        _ sessions: [RemoteSessionSummary], deviceId: String?, nextCursor: String? = nil,
        limit: Int = RemoteRecentSessionPolicy.limit
    ) -> Bool {
        guard let deviceId = deviceId else { return false }
        if let nextCursor, !nextCursor.isEmpty { return true }
        let count = Set(sessions.filter { $0.deviceId == deviceId }.map(\.sessionId)).count
        return count > limit
    }

    /// Preserve the server/cache order and include every agent on the selected computer.
    static func visibleSessions(
        _ sessions: [RemoteSessionSummary], deviceId: String?,
        readableDeviceIds: Set<String>? = nil,
        limit: Int = RemoteRecentSessionPolicy.limit
    ) -> [RemoteSessionSummary] {
        guard let deviceId = deviceId,
              readableDeviceIds.map({ $0.contains(deviceId) }) != false else { return [] }
        var seen = Set<String>()
        var visible: [RemoteSessionSummary] = []
        visible.reserveCapacity(limit)
        for session in sessions where session.deviceId == deviceId {
            guard seen.insert(session.sessionId).inserted else { continue }
            visible.append(session)
            if visible.count == limit { break }
        }
        return visible
    }

    /// Preserve server/cache order across all readable computers when the drawer is in unified mode.
    static func visibleSessionsAcrossDevices(
        _ sessions: [RemoteSessionSummary],
        readableDeviceIds: Set<String>? = nil,
        limit: Int = RemoteRecentSessionPolicy.limit
    ) -> [RemoteSessionSummary] {
        guard limit > 0 else { return [] }
        var seen = Set<String>()
        var visible: [RemoteSessionSummary] = []
        visible.reserveCapacity(limit)
        for session in sessions {
            if let readableDeviceIds, !readableDeviceIds.contains(session.deviceId) { continue }
            guard seen.insert(session.sessionId).inserted else { continue }
            visible.append(session)
            if visible.count == limit { break }
        }
        return visible
    }
}

enum RemoteCatalogPaginationPolicy {
    /// Retained rows don't get another onAppear when their page becomes active.
    static func shouldResume(
        visibleSessionIDs: Set<String>, orderedSessionIDs: [String], isLoadingRowVisible: Bool
    ) -> Bool {
        isLoadingRowVisible || !visibleSessionIDs.isDisjoint(with: orderedSessionIDs.suffix(3))
    }
}

enum RemoteSessionCatalogPublicationPolicy {
    static func shouldDefer(activeSessionId: String?, navigationSessionId: String?, isCatalogVisible: Bool = false) -> Bool {
        !isCatalogVisible && (activeSessionId != nil || navigationSessionId != nil)
    }
}

enum RemoteSessionDeviceFilters {
    static func options(devices: [RemoteDesktopDevice], sessions: [RemoteSessionSummary]) -> [(String, String)] {
        var names: [String: String] = [:]
        for device in devices where device.hasReadAccess {
            names[device.deviceId] = device.displayName
        }
        for session in sessions where names[session.deviceId] == nil {
            names[session.deviceId] = session.deviceHostName ?? session.deviceName
        }
        return names.sorted { $0.value.localizedStandardCompare($1.value) == .orderedAscending }
    }
}

extension RemoteSessionSummary {
    func merged(with incoming: RemoteSessionSummary) -> RemoteSessionSummary {
        guard sessionId == incoming.sessionId, deviceId == incoming.deviceId else { return self }
        // A late reply can advance the event sequence without changing controlVersion.
        let controlOrder = RemoteDecimalString.compare(controlVersion, incoming.controlVersion)
        let olderPage = RemoteDecimalString.compare(latestSeq, incoming.latestSeq) == .orderedDescending
        let content = controlOrder == .orderedDescending || (controlOrder == .orderedSame && olderPage) ? self : incoming
        let device = RemoteDecimalString.compare(deviceMetadataVersion, incoming.deviceMetadataVersion) == .orderedDescending ? self : incoming
        let input: RemoteSessionSummary
        switch (inputVersion, incoming.inputVersion) {
        case (nil, nil): input = incoming
        case (nil, _): input = incoming
        case (_, nil): input = self
        case (let current?, let next?):
            input = RemoteDecimalString.compare(current, next) == .orderedDescending ? self : incoming
        }
        let latestSeq = olderPage ? self.latestSeq : incoming.latestSeq
        var history = latestSeq == incoming.latestSeq ? incoming.historyCoverage : historyCoverage
        if self.latestSeq == incoming.latestSeq, let current = historyCoverage, let next = incoming.historyCoverage,
           let before = current.lastProgressAt.flatMap(RemoteCommandDate.date),
           let after = next.lastProgressAt.flatMap(RemoteCommandDate.date), before > after {
            history = current
        }
        return RemoteSessionSummary(
            sessionId: content.sessionId, deviceId: content.deviceId, deviceName: device.deviceName,
            deviceHostName: device.deviceHostName, deviceInstanceLabel: device.deviceInstanceLabel,
            devicePlatform: device.devicePlatform, deviceAppVersion: device.deviceAppVersion,
            deviceMetadataVersion: device.deviceMetadataVersion, title: content.title, origin: content.origin,
            workspaceId: content.workspaceId, preview: content.preview, createdAt: content.createdAt,
            updatedAt: content.updatedAt, localStatus: content.localStatus,
            controlVersion: content.controlVersion, inputVersion: input.inputVersion,
            inputModel: input.inputModel, permissionPreset: content.permissionPreset, latestSeq: latestSeq,
            syncStatus: content.syncStatus, syncedAt: content.syncedAt,
            run: content.run?.preservingProgress(from: run),
            summaryTruncated: content.summaryTruncated,
            agent: RemoteAgentSummary.newer(agent, incoming: incoming.agent),
            deletionGuard: content.deletionGuard, hasExplicitNullRun: content.hasExplicitNullRun,
            isForked: content.isForked, taskUsage: RemoteTaskUsage.newer(taskUsage, incoming.taskUsage),
            historyCoverage: history
        )
    }

    func replacing(run: RemoteSessionRun, controlVersion: String) -> RemoteSessionSummary {
        RemoteSessionSummary(
            sessionId: sessionId, deviceId: deviceId, deviceName: deviceName,
            deviceHostName: deviceHostName, deviceInstanceLabel: deviceInstanceLabel,
            devicePlatform: devicePlatform, deviceAppVersion: deviceAppVersion,
            deviceMetadataVersion: deviceMetadataVersion, title: title, origin: origin,
            workspaceId: workspaceId, preview: preview, createdAt: createdAt, updatedAt: updatedAt,
            localStatus: localStatus, controlVersion: controlVersion, inputVersion: inputVersion,
            inputModel: inputModel, permissionPreset: permissionPreset, latestSeq: latestSeq,
            syncStatus: syncStatus, syncedAt: syncedAt, run: run, summaryTruncated: summaryTruncated,
            agent: agent, deletionGuard: deletionGuard, hasExplicitNullRun: false, isForked: isForked,
            taskUsage: taskUsage, historyCoverage: historyCoverage
        )
    }

    /// Compares all user-visible and control fields while ignoring non-displayed `syncedAt`.
    func hasSameContent(as other: RemoteSessionSummary) -> Bool {
        sessionId == other.sessionId
            && deviceId == other.deviceId
            && deviceName == other.deviceName
            && deviceHostName == other.deviceHostName
            && deviceInstanceLabel == other.deviceInstanceLabel
            && devicePlatform == other.devicePlatform
            && deviceAppVersion == other.deviceAppVersion
            && deviceMetadataVersion == other.deviceMetadataVersion
            && isForked == other.isForked
            && title == other.title
            && origin == other.origin
            && workspaceId == other.workspaceId
            && preview == other.preview
            && createdAt == other.createdAt
            && updatedAt == other.updatedAt
            && localStatus == other.localStatus
            && controlVersion == other.controlVersion
            && inputVersion == other.inputVersion
            && inputModel == other.inputModel
            && permissionPreset == other.permissionPreset
            && latestSeq == other.latestSeq
            && syncStatus == other.syncStatus
            && run == other.run
            && summaryTruncated == other.summaryTruncated
            && agent == other.agent
            && deletionGuard == other.deletionGuard
            && hasExplicitNullRun == other.hasExplicitNullRun
            && taskUsage == other.taskUsage
            && historyCoverage == other.historyCoverage
    }
}

extension RemoteAgentSummary {
    /// Display only: a present null icon is authoritative, not missing metadata.
    /// Callers scope summaries to the same device; ties prefer the catalog.
    static func displayIcon(agentId: String, catalog: RemoteAgentCatalogItem?, summaries: [Self]) -> String? {
        let item = catalog.flatMap { $0.agentId == agentId ? $0 : nil }
        var selectedVersion = item?.version
        var selectedIcon = item?.icon
        for summary in summaries where summary.agentId == agentId {
            if let version = selectedVersion,
               RemoteDecimalString.compare(summary.version, version) != .orderedDescending { continue }
            selectedVersion = summary.version
            selectedIcon = summary.icon
        }
        return selectedIcon
    }

    static func newer(_ current: Self?, incoming: Self?) -> Self? {
        guard let incoming = incoming else { return current }
        guard let current = current else { return incoming }
        guard current.agentId == incoming.agentId else { return current }
        return RemoteDecimalString.compare(current.version, incoming.version) == .orderedAscending
            ? incoming : current
    }

    static func latest(agentId: String, in summaries: [Self]) -> Self? {
        var selected: Self?
        for summary in summaries where summary.agentId == agentId {
            selected = newer(selected, incoming: summary)
        }
        return selected
    }
}

extension RemoteMessage {
    private enum CodingKeys: String, CodingKey { case messageId, ordinal, revision, runId, commandId, role, status, createdAt, projectionVersion, displayOrdinal, blocks, contentState, contentUnavailableReason, preview, originalContentBytes, inputModel, turnUsage }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        messageId = try values.decode(String.self, forKey: .messageId)
        ordinal = try values.decode(String.self, forKey: .ordinal)
        revision = try values.decode(String.self, forKey: .revision)
        runId = try values.decodeIfPresent(String.self, forKey: .runId)
        commandId = try values.decodeIfPresent(String.self, forKey: .commandId)
        role = try values.decode(String.self, forKey: .role)
        status = try values.decode(String.self, forKey: .status)
        createdAt = try values.decode(String.self, forKey: .createdAt)
        projectionVersion = try values.decodeIfPresent(Int.self, forKey: .projectionVersion)
        displayOrdinal = try values.decodeIfPresent(String.self, forKey: .displayOrdinal)
        blocks = try values.decode([RemoteContentBlock].self, forKey: .blocks)
        contentState = try values.decode(String.self, forKey: .contentState)
        contentUnavailableReason = try values.decodeIfPresent(String.self, forKey: .contentUnavailableReason)
        preview = try values.decode(String.self, forKey: .preview)
        originalContentBytes = try values.decodeIfPresent(String.self, forKey: .originalContentBytes)
        inputModel = try values.decodeIfPresent(RemoteInputModel.self, forKey: .inputModel)
        turnUsage = role == "user" ? (try? values.decodeIfPresent(RemoteTurnUsage.self, forKey: .turnUsage))?.validated : nil
    }
    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(messageId, forKey: .messageId)
        try values.encode(ordinal, forKey: .ordinal)
        try values.encode(revision, forKey: .revision)
        try values.encodeIfPresent(runId, forKey: .runId)
        try values.encodeIfPresent(commandId, forKey: .commandId)
        try values.encode(role, forKey: .role)
        try values.encode(status, forKey: .status)
        try values.encode(createdAt, forKey: .createdAt)
        try values.encodeIfPresent(projectionVersion, forKey: .projectionVersion)
        try values.encodeIfPresent(displayOrdinal, forKey: .displayOrdinal)
        try values.encode(blocks, forKey: .blocks)
        try values.encode(contentState, forKey: .contentState)
        try values.encodeIfPresent(contentUnavailableReason, forKey: .contentUnavailableReason)
        try values.encode(preview, forKey: .preview)
        try values.encodeIfPresent(originalContentBytes, forKey: .originalContentBytes)
        try values.encodeIfPresent(inputModel, forKey: .inputModel)
        try values.encodeIfPresent(turnUsage, forKey: .turnUsage)
    }
}

/// A reference could be a missing user boundary: stop attribution there until
/// existing history/reference loading resolves it. Never borrow the nearest fee.
enum RemoteTurnUsagePlacement {
    static func byAssistantID(_ items: [RemoteMessageItem]) -> [String: RemoteTurnUsage] {
        var output: [String: RemoteTurnUsage] = [:]
        var user: RemoteMessage?
        var lastAssistant: String?
        func flush() {
            if let usage = user?.turnUsage, let id = lastAssistant { output[id] = usage }
        }
        for item in items.sorted(by: { RemoteDecimalString.compare($0.displayOrdinal, $1.displayOrdinal) == .orderedAscending }) {
            guard case .message(let message) = item else {
                // No inference across an unresolved boundary.
                user = nil; lastAssistant = nil; continue
            }
            if message.role == "user" {
                flush(); user = message; lastAssistant = nil
            } else if message.role == "assistant", user != nil,
                      message.blocks.isEmpty || message.blocks.contains(where: { ["text", "markdown", "error", "artifact", "attachment"].contains($0.type) }) {
                lastAssistant = message.messageId
            }
        }
        flush()
        return output
    }
}

extension RemoteAgentSummary {
    var isMainAgent: Bool {
        RemoteAgentPresentation.isMainAgent(agentId: agentId, kind: kind)
    }

    var displayName: String {
        RemoteAgentPresentation.displayName(agentId: agentId, name: name, kind: kind)
    }
}

extension RemoteAgentCatalogItem {
    var isMainAgent: Bool {
        RemoteAgentPresentation.isMainAgent(agentId: agentId, kind: kind)
    }

    var displayName: String {
        RemoteAgentPresentation.displayName(agentId: agentId, name: name, kind: kind)
    }
}

/// Structured availability classification for creating new tasks with a desktop Agent.
enum RemoteAgentCreateAvailability: Equatable {
    case available
    case disabled
    case workspaceUnavailable
    case missingWorkspace
    case localOnlyOnDesktop
    case deletedOnDesktop
    case notInCatalog
    case unavailable(String?)

    var canCreate: Bool { self == .available }

    var isHistoryOnly: Bool {
        switch self {
        case .localOnlyOnDesktop, .deletedOnDesktop, .notInCatalog:
            return true
        case .available, .disabled, .workspaceUnavailable, .missingWorkspace, .unavailable:
            return false
        }
    }

    static func resolve(
        catalog: RemoteAgentCatalog?,
        agentId: String,
        summaries: [RemoteAgentSummary] = []
    ) -> RemoteAgentCreateAvailability {
        guard let catalog, catalog.syncStatus == "ready" else { return .available }
        if let item = catalog.items.first(where: { $0.agentId == agentId }) {
            return resolve(catalogItem: item)
        }
        let latest = RemoteAgentSummary.latest(agentId: agentId, in: summaries)
        if latest?.state == "deleted" { return .deletedOnDesktop }
        if latest?.kind == "anonymous" { return .localOnlyOnDesktop }
        return .notInCatalog
    }

    static func resolve(catalogItem item: RemoteAgentCatalogItem) -> RemoteAgentCreateAvailability {
        if item.canCreate { return .available }
        if !item.enabled || item.unavailableReason == "AGENT_DISABLED" { return .disabled }
        if !item.workspaceAvailable || item.unavailableReason == "WORKSPACE_UNAVAILABLE" { return .workspaceUnavailable }
        if item.defaultWorkspaceId == nil { return .missingWorkspace }
        return .unavailable(item.unavailableReason)
    }

    var shortStatusLabel: String? {
        switch self {
        case .available: return nil
        case .disabled: return L10n.text("agentAvailability.short.disabled")
        case .workspaceUnavailable: return L10n.text("agentAvailability.short.workspaceUnavailable")
        case .missingWorkspace: return L10n.text("agentAvailability.short.missingWorkspace")
        case .localOnlyOnDesktop: return L10n.text("agentAvailability.short.localOnly")
        case .deletedOnDesktop: return L10n.text("agentAvailability.short.deleted")
        case .notInCatalog: return L10n.text("agentAvailability.short.notSynced")
        case .unavailable: return L10n.text("agentAvailability.short.unavailable")
        }
    }

    var bannerMessage: String? {
        switch self {
        case .available: return nil
        case .disabled: return L10n.text("agentAvailability.banner.disabled")
        case .workspaceUnavailable: return L10n.text("agentAvailability.banner.workspaceUnavailable")
        case .missingWorkspace: return L10n.text("agentAvailability.banner.missingWorkspace")
        case .localOnlyOnDesktop: return L10n.text("agentAvailability.banner.localOnly")
        case .deletedOnDesktop: return L10n.text("agentAvailability.banner.deleted")
        case .notInCatalog: return L10n.text("agentAvailability.banner.notSynced")
        case .unavailable: return L10n.text("agentSpace.cannotCreate")
        }
    }
}

// MARK: - Command Danger Analysis (Desktop Parity)

/// Syntax-aware shell and embedded-script danger analyzer mirroring desktop
/// `src/common/commandDanger.ts` so mobile approval cards surface the exact same
/// risk level, reason explanation, triggering snippet, and line highlight.
enum RemoteCommandDanger {
    enum Level: String, Equatable {
        case safe
        case caution
        case destructive
    }

    enum Reason: String, Equatable, CaseIterable {
        case recursiveDelete = "recursive-delete"
        case gitForcePush = "git-force-push"
        case gitResetHard = "git-reset-hard"
        case diskOverwrite = "disk-overwrite"
        case diskFormat = "disk-format"
        case fileDelete = "file-delete"
        case gitPush = "git-push"
        case processKill = "process-kill"
        case permissionChange = "permission-change"
        case privilegeEscalation = "privilege-escalation"

        var priority: Int {
            switch self {
            case .recursiveDelete: return 100
            case .gitForcePush: return 95
            case .gitResetHard: return 90
            case .diskOverwrite: return 85
            case .diskFormat: return 80
            case .privilegeEscalation: return 55
            case .fileDelete: return 50
            case .gitPush: return 45
            case .processKill: return 40
            case .permissionChange: return 35
            }
        }

        var level: Level {
            switch self {
            case .recursiveDelete, .gitForcePush, .gitResetHard, .diskOverwrite, .diskFormat:
                return .destructive
            case .fileDelete, .gitPush, .processKill, .permissionChange, .privilegeEscalation:
                return .caution
            }
        }
    }

    struct Analysis: Equatable {
        let level: Level
        let reason: Reason?
        let matchedSnippet: String
        let matchedLineNumber: Int
        let isEmbeddedInScript: Bool

        static let safe = Analysis(
            level: .safe,
            reason: nil,
            matchedSnippet: "",
            matchedLineNumber: 0,
            isEmbeddedInScript: false
        )
    }

    private struct Candidate {
        let reason: Reason
        let matchedSnippet: String
        let matchedLineNumber: Int
        let fromEmbedded: Bool
    }

    private struct ShellToken {
        let value: String
        let raw: String
        let quoted: Bool
        let startLine: Int
    }

    private struct ShellSegment {
        let tokens: [ShellToken]
        let raw: String
        let startLine: Int
    }

    private struct HeredocSpec {
        let delimiter: String
        let stripTabs: Bool
        let ownerCommand: String
    }

    private struct HeredocBlock {
        let ownerCommand: String
        let body: String
        let bodyStartLine: Int
    }

    private static let deleteCommandVerbs: Set<String> = [
        "rm", "rmdir", "rd", "unlink", "del", "erase", "remove-item", "trash",
    ]
    private static let killCommandVerbs: Set<String> = [
        "kill", "killall", "pkill", "taskkill", "stop-process",
    ]
    private static let ownershipCommandVerbs: Set<String> = [
        "chown", "chgrp", "icacls", "takeown",
    ]
    private static let privilegeCommandVerbs: Set<String> = ["sudo", "doas"]
    private static let shellInterpreters: Set<String> = [
        "sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell",
    ]
    private static let jsInterpreters: Set<String> = [
        "node", "deno", "bun", "tsx", "ts-node",
    ]
    private static let boilerplateShellCommands: Set<String> = [
        "cd", "pushd", "popd", "export", "set", "unset", "true", "false", "pwd", "umask",
    ]
    private static let outputFilterCommands: Set<String> = [
        "tail", "head", "cat", "tee", "grep", "egrep", "fgrep", "rg", "wc", "sort", "uniq", "cut", "tr", "less", "more",
    ]
    private static let wrapperCommands: Set<String> = [
        "command", "builtin", "nohup", "time", "exec",
    ]
    private static let systemPathPrefixes: [String] = [
        "/etc", "/usr", "/system", "/bin", "/sbin", "/var",
        "/library", "/opt", "/boot", "/root", "/dev", "/proc", "/sys",
    ]

    static func analyze(_ command: String) -> Analysis {
        guard !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return .safe
        }
        var candidates: [Candidate] = []
        let segments = collectShellCandidates(command, baseLineOffset: 1, fromEmbedded: false, into: &candidates)
        guard let best = pickBestCandidate(candidates) else {
            return .safe
        }
        let substantiveCount = segments.filter(isSubstantiveSegment).count
        let embedded = best.fromEmbedded || substantiveCount >= 2
        return Analysis(
            level: best.reason.level,
            reason: best.reason,
            matchedSnippet: best.matchedSnippet,
            matchedLineNumber: best.matchedLineNumber,
            isEmbeddedInScript: embedded
        )
    }

    private static func normalizeNewlines(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
    }

    private static func normalizeCommandName(_ raw: String) -> String {
        let trimmed = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "'\""))
        let lastComponent = trimmed.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? trimmed
        let lower = lastComponent.lowercased()
        return lower.hasSuffix(".exe") ? String(lower.dropLast(4)) : lower
    }

    private static func isPythonInterpreter(_ cmdName: String) -> Bool {
        matchesRegex(cmdName, #"^python(?:\d+(?:\.\d+)*)?$"#)
    }

    private static func isEnvAssignment(_ text: String) -> Bool {
        matchesRegex(text, #"^[A-Za-z_][A-Za-z0-9_]*="#)
    }

    private static func isSystemOrDirectoryTarget(_ target: String) -> Bool {
        let trimmed = target
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "'\""))
        if trimmed.isEmpty || trimmed == "/" || trimmed.hasSuffix("/") || trimmed.hasSuffix("\\") {
            return true
        }
        let lower = trimmed.lowercased()
        return systemPathPrefixes.contains { prefix in
            lower == prefix || lower.hasPrefix(prefix + "/")
        }
    }

    private static func isBenignOwnerOnlyShellChmod(_ args: [ShellToken]) -> Bool {
        var mode: String?
        var targets: [String] = []
        var afterDoubleDash = false
        for token in args {
            let val = token.value
            if !afterDoubleDash && val == "--" {
                afterDoubleDash = true
                continue
            }
            if !afterDoubleDash && val.hasPrefix("-") {
                if val == "--recursive" || matchesRegex(val, #"^-[a-zA-Z]*R[a-zA-Z]*$"#) || val.hasPrefix("--reference") {
                    return false
                }
                continue
            }
            if mode == nil {
                mode = val
            } else {
                targets.append(val)
            }
        }
        guard let mode, matchesRegex(mode, #"^0?600$"#), !targets.isEmpty else {
            return false
        }
        return targets.allSatisfy { !isSystemOrDirectoryTarget($0) }
    }

    private static func isBenignOwnerOnlyCodeChmod(_ modeExpr: String, pathExpr: String? = nil) -> Bool {
        let normalized = modeExpr
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "'\""))
        guard matchesRegex(normalized, #"^0o?600$"#, caseInsensitive: true) || normalized == "600" else {
            return false
        }
        if let pathExpr {
            let trimmed = pathExpr.trimmingCharacters(in: .whitespacesAndNewlines)
            if let quoted = firstRegexCapture(trimmed, #"^(['"])([^'"]*)\1$"#, group: 2),
               isSystemOrDirectoryTarget(quoted) {
                return false
            }
        }
        return true
    }

    private static func clipSnippet(_ snippet: String, maxLen: Int = 180) -> String {
        let normalized = snippet.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard normalized.count > maxLen else { return normalized }
        return String(normalized.prefix(maxLen - 1)).trimmingCharacters(in: .whitespaces) + "…"
    }

    private static func pickBestCandidate(_ candidates: [Candidate]) -> Candidate? {
        var best: Candidate?
        for candidate in candidates {
            if best == nil || candidate.reason.priority > best!.reason.priority {
                best = candidate
            }
        }
        return best
    }

    private static func extractCommandSubstitutions(_ text: String) -> [String] {
        let chars = Array(normalizeNewlines(text))
        var results: [String] = []
        var i = 0
        var inSingle = false
        var inDouble = false

        while i < chars.count {
            let ch = chars[i]
            if inSingle {
                if ch == "'" { inSingle = false }
                i += 1
                continue
            }
            if ch == "\\" && i + 1 < chars.count {
                i += 2
                continue
            }
            if !inDouble && ch == "'" {
                inSingle = true
                i += 1
                continue
            }
            if ch == "\"" {
                inDouble.toggle()
                i += 1
                continue
            }
            if ch == "$", i + 1 < chars.count, chars[i + 1] == "(",
               (i + 2 >= chars.count || chars[i + 2] != "(") {
                var depth = 1
                var j = i + 2
                var innerSingle = false
                var innerDouble = false
                while j < chars.count && depth > 0 {
                    let c = chars[j]
                    if innerSingle {
                        if c == "'" { innerSingle = false }
                    } else if c == "\\" && j + 1 < chars.count {
                        j += 1
                    } else if !innerDouble && c == "'" {
                        innerSingle = true
                    } else if c == "\"" {
                        innerDouble.toggle()
                    } else if !innerDouble {
                        if c == "(" { depth += 1 }
                        else if c == ")" { depth -= 1 }
                    }
                    j += 1
                }
                if depth == 0 {
                    results.append(String(chars[(i + 2)..<(j - 1)]))
                    i = j
                    continue
                }
            }
            if ch == "`" {
                var j = i + 1
                while j < chars.count {
                    if chars[j] == "\\" && j + 1 < chars.count {
                        j += 2
                        continue
                    }
                    if chars[j] == "`" { break }
                    j += 1
                }
                if j < chars.count && chars[j] == "`" {
                    results.append(String(chars[(i + 1)..<j]))
                    i = j + 1
                    continue
                }
            }
            i += 1
        }
        return results
    }

    private static func parseShellScript(_ command: String) -> (segments: [ShellSegment], heredocs: [HeredocBlock]) {
        let chars = Array(normalizeNewlines(command))
        var segments: [ShellSegment] = []
        var heredocs: [HeredocBlock] = []
        var pendingHeredocs: [HeredocSpec] = []

        var i = 0
        var line = 1
        var currentTokens: [ShellToken] = []
        var segStartPos = 0
        var segStartLine = 1

        func flushSegment(_ endPos: Int) {
            if !currentTokens.isEmpty {
                let raw = String(chars[segStartPos..<endPos]).trimmingCharacters(in: .whitespacesAndNewlines)
                segments.append(ShellSegment(tokens: currentTokens, raw: raw, startLine: segStartLine))
                currentTokens = []
            }
        }

        func resolveCurrentOwner() -> String {
            for tok in currentTokens {
                if isEnvAssignment(tok.value) { continue }
                let name = normalizeCommandName(tok.value)
                if wrapperCommands.contains(name) || name == "env" || name == "sudo" || name == "doas" {
                    continue
                }
                return name
            }
            return ""
        }

        func consumePendingHeredocs() {
            while !pendingHeredocs.isEmpty && i < chars.count {
                let spec = pendingHeredocs.removeFirst()
                let bodyStartLine = line
                var bodyLines: [String] = []
                while i < chars.count {
                    var nl = i
                    while nl < chars.count && chars[nl] != "\n" { nl += 1 }
                    let lineText = String(chars[i..<nl])
                    i = nl < chars.count ? nl + 1 : chars.count
                    line += 1
                    let stripped = spec.stripTabs
                        ? String(lineText.drop(while: { $0 == "\t" }))
                        : lineText
                    let trimmedEnd = stripped.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
                    if trimmedEnd == spec.delimiter {
                        break
                    }
                    bodyLines.append(lineText)
                }
                heredocs.append(HeredocBlock(
                    ownerCommand: spec.ownerCommand,
                    body: bodyLines.joined(separator: "\n"),
                    bodyStartLine: bodyStartLine
                ))
            }
        }

        while i < chars.count {
            let ch = chars[i]
            if ch == " " || ch == "\t" {
                i += 1
                continue
            }
            if ch == "\\" && i + 1 < chars.count && chars[i + 1] == "\n" {
                i += 2
                line += 1
                continue
            }
            if ch == "\n" {
                flushSegment(i)
                i += 1
                line += 1
                segStartPos = i
                segStartLine = line
                if !pendingHeredocs.isEmpty {
                    consumePendingHeredocs()
                    segStartPos = i
                    segStartLine = line
                }
                continue
            }
            if ch == "#" {
                flushSegment(i)
                while i < chars.count && chars[i] != "\n" { i += 1 }
                continue
            }
            if ch == ";" || ch == "(" || ch == ")" {
                flushSegment(i)
                i += 1
                segStartPos = i
                segStartLine = line
                continue
            }
            if (ch == "&" && i + 1 < chars.count && chars[i + 1] == "&")
                || (ch == "|" && i + 1 < chars.count && chars[i + 1] == "|") {
                flushSegment(i)
                i += 2
                segStartPos = i
                segStartLine = line
                continue
            }
            if ch == "|" || (ch == "&" && (i == 0 || chars[i - 1] != ">") && (i + 1 >= chars.count || chars[i + 1] != ">")) {
                flushSegment(i)
                i += 1
                segStartPos = i
                segStartLine = line
                continue
            }
            if ch == "<", i + 1 < chars.count, chars[i + 1] == "<",
               (i + 2 >= chars.count || chars[i + 2] != "<") {
                let stripTabs = i + 2 < chars.count && chars[i + 2] == "-"
                var j = i + (stripTabs ? 3 : 2)
                while j < chars.count && (chars[j] == " " || chars[j] == "\t") { j += 1 }
                var lineEnd = j
                while lineEnd < chars.count && chars[lineEnd] != "\n" { lineEnd += 1 }
                let restOfLine = String(chars[j..<lineEnd])
                if let match = firstRegexMatch(restOfLine, #"^(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))"#) {
                    let delim = match.capture(1) ?? match.capture(2) ?? match.capture(3) ?? ""
                    if !delim.isEmpty {
                        pendingHeredocs.append(HeredocSpec(
                            delimiter: delim,
                            stripTabs: stripTabs,
                            ownerCommand: resolveCurrentOwner()
                        ))
                        i = j + match.fullMatch.count
                        continue
                    }
                }
            }

            if currentTokens.isEmpty {
                segStartPos = i
                segStartLine = line
            }
            let tokenStart = i
            let tokenStartLine = line
            var value = ""
            var quoted = false

            while i < chars.count {
                let c = chars[i]
                if c == " " || c == "\t" || c == "\n" || c == ";" || c == "|" || c == "(" || c == ")" {
                    break
                }
                if c == "&" && (i == 0 || chars[i - 1] != ">") && (i + 1 >= chars.count || chars[i + 1] != ">") {
                    break
                }
                if c == "<" && i + 1 < chars.count && chars[i + 1] == "<" && (i + 2 >= chars.count || chars[i + 2] != "<") {
                    break
                }
                if c == "'" {
                    quoted = true
                    i += 1
                    while i < chars.count && chars[i] != "'" {
                        if chars[i] == "\n" { line += 1 }
                        value.append(chars[i])
                        i += 1
                    }
                    if i < chars.count && chars[i] == "'" { i += 1 }
                    continue
                }
                if c == "\"" {
                    quoted = true
                    i += 1
                    while i < chars.count && chars[i] != "\"" {
                        if chars[i] == "\\" && i + 1 < chars.count
                            && (chars[i + 1] == "\"" || chars[i + 1] == "\\" || chars[i + 1] == "$" || chars[i + 1] == "`") {
                            value.append(chars[i + 1])
                            i += 2
                        } else if chars[i] == "\\" && i + 1 < chars.count && chars[i + 1] == "\n" {
                            line += 1
                            i += 2
                        } else {
                            if chars[i] == "\n" { line += 1 }
                            value.append(chars[i])
                            i += 1
                        }
                    }
                    if i < chars.count && chars[i] == "\"" { i += 1 }
                    continue
                }
                if c == "\\" && i + 1 < chars.count {
                    if chars[i + 1] == "\n" {
                        line += 1
                        i += 2
                    } else {
                        value.append(chars[i + 1])
                        i += 2
                    }
                    continue
                }
                value.append(c)
                i += 1
            }

            let raw = String(chars[tokenStart..<i])
            if !raw.isEmpty {
                currentTokens.append(ShellToken(value: value, raw: raw, quoted: quoted, startLine: tokenStartLine))
            }
        }

        flushSegment(i)
        return (segments, heredocs)
    }

    private static func stripLeadingShellWrappers(
        _ tokens: [ShellToken]
    ) -> (commandName: String, args: [ShellToken], hasPrivilegePrefix: Bool) {
        var idx = 0
        var hasPrivilegePrefix = false

        while idx < tokens.count {
            let tok = tokens[idx]
            if !tok.quoted && isEnvAssignment(tok.value) {
                idx += 1
                continue
            }
            let name = normalizeCommandName(tok.value)
            if privilegeCommandVerbs.contains(name) {
                hasPrivilegePrefix = true
                idx += 1
                while idx < tokens.count && tokens[idx].value.hasPrefix("-") {
                    let flag = tokens[idx].value
                    idx += 1
                    if (flag == "-u" || flag == "-g" || flag == "-C" || flag == "-p") && idx < tokens.count {
                        idx += 1
                    }
                }
                continue
            }
            if name == "env" {
                idx += 1
                while idx < tokens.count && (tokens[idx].value.hasPrefix("-") || isEnvAssignment(tokens[idx].value)) {
                    idx += 1
                }
                continue
            }
            if name == "timeout" || name == "nice" {
                idx += 1
                while idx < tokens.count && tokens[idx].value.hasPrefix("-") {
                    idx += 1
                }
                if name == "timeout", idx < tokens.count,
                   let first = tokens[idx].value.first, first.isNumber {
                    idx += 1
                }
                continue
            }
            if wrapperCommands.contains(name) {
                idx += 1
                continue
            }
            return (name, Array(tokens[(idx + 1)...]), hasPrivilegePrefix)
        }
        return ("", [], hasPrivilegePrefix)
    }

    private static func isSubstantiveSegment(_ segment: ShellSegment) -> Bool {
        let stripped = stripLeadingShellWrappers(segment.tokens)
        if stripped.hasPrivilegePrefix { return true }
        if stripped.commandName.isEmpty { return false }
        if boilerplateShellCommands.contains(stripped.commandName) { return false }
        if outputFilterCommands.contains(stripped.commandName) && segment.tokens.count <= 4 {
            return false
        }
        return true
    }

    private static func extractInlineFlagToken(_ args: [ShellToken], flags: Set<String>) -> ShellToken? {
        for i in 0..<args.count {
            if flags.contains(args[i].value.lowercased()) && i + 1 < args.count {
                return args[i + 1]
            }
        }
        return nil
    }

    private static func findGitSubcommand(_ args: [ShellToken]) -> (subcommand: String, subArgs: [ShellToken])? {
        var i = 0
        while i < args.count {
            let val = args[i].value
            if val == "-C" || val == "-c" || val == "--git-dir" || val == "--work-tree" {
                i += 2
                continue
            }
            if val.hasPrefix("-") {
                i += 1
                continue
            }
            return (val.lowercased(), Array(args[(i + 1)...]))
        }
        return nil
    }

    private struct StringSpan {
        let start: Int
        let end: Int
        let value: String
        let lineOffset: Int
    }

    private static func preprocessPythonCode(
        _ code: String
    ) -> (maskedCode: String, shellExecCalls: [(command: String, lineOffset: Int)]) {
        let normalized = normalizeNewlines(code)
        let chars = Array(normalized)
        var masked = chars
        var spans: [StringSpan] = []
        var i = 0
        var lineOffset = 0

        while i < chars.count {
            let ch = chars[i]
            if ch == "\n" {
                lineOffset += 1
                i += 1
                continue
            }
            if ch == "#" {
                while i < chars.count && chars[i] != "\n" {
                    masked[i] = " "
                    i += 1
                }
                continue
            }
            if ch == "'" || ch == "\"" {
                let start = i
                let startLine = lineOffset
                let isTriple = i + 2 < chars.count && chars[i + 1] == ch && chars[i + 2] == ch
                i += isTriple ? 3 : 1
                var val = ""
                while i < chars.count {
                    if chars[i] == "\\" && i + 1 < chars.count {
                        if chars[i + 1] == "\n" { lineOffset += 1 }
                        val.append(chars[i + 1])
                        i += 2
                        continue
                    }
                    if isTriple && i + 2 < chars.count && chars[i] == ch && chars[i + 1] == ch && chars[i + 2] == ch {
                        i += 3
                        break
                    }
                    if !isTriple && (chars[i] == ch || chars[i] == "\n") {
                        if chars[i] == "\n" { lineOffset += 1 }
                        i += 1
                        break
                    }
                    if chars[i] == "\n" { lineOffset += 1 }
                    val.append(chars[i])
                    i += 1
                }
                let end = i
                spans.append(StringSpan(start: start, end: end, value: val, lineOffset: startLine))
                for k in start..<end where masked[k] != "\n" {
                    masked[k] = " "
                }
                continue
            }
            i += 1
        }

        let maskedJoined = String(masked)
        var shellExecCalls: [(command: String, lineOffset: Int)] = []
        for match in allRegexMatches(maskedJoined, #"\b(?:os\.(?:system|popen)|subprocess\.(?:run|call|check_call|check_output|Popen))\s*\("#) {
            let callArgStart = match.charEnd
            var depth = 1
            var p = callArgStart
            while p < masked.count && depth > 0 {
                if masked[p] == "(" { depth += 1 }
                else if masked[p] == ")" { depth -= 1 }
                p += 1
            }
            let callEnd = p
            let innerSpans = spans.filter { $0.start >= callArgStart && $0.end <= callEnd }
            guard let firstSpan = innerSpans.first else { continue }
            let argPrefix = String(chars[callArgStart..<firstSpan.start]).trimmingCharacters(in: .whitespacesAndNewlines)
            if argPrefix.hasPrefix("[") {
                let closeBracket = chars[callArgStart..<min(callEnd, chars.count)].firstIndex(of: "]")
                let listSpans = closeBracket.map { cb in innerSpans.filter { $0.end <= cb } } ?? innerSpans
                if let firstListSpan = listSpans.first {
                    let joined = listSpans.map { span -> String in
                        if span.value.contains(where: \.isWhitespace) {
                            let escaped = span.value
                                .replacingOccurrences(of: "\\", with: "\\\\")
                                .replacingOccurrences(of: "\"", with: "\\\"")
                            return "\"\(escaped)\""
                        }
                        return span.value
                    }.joined(separator: " ")
                    shellExecCalls.append((joined, firstListSpan.lineOffset))
                }
            } else if argPrefix.isEmpty || argPrefix == "f" || argPrefix == "r" {
                shellExecCalls.append((firstSpan.value, firstSpan.lineOffset))
            }
        }
        return (maskedJoined, shellExecCalls)
    }

    private static func scanPythonCode(
        _ code: String,
        baseLineNumber: Int,
        fromEmbedded: Bool,
        into out: inout [Candidate]
    ) {
        let normalized = normalizeNewlines(code)
        let (maskedCode, shellExecCalls) = preprocessPythonCode(normalized)
        let originalLines = normalized.components(separatedBy: "\n")
        let maskedLines = maskedCode.components(separatedBy: "\n")

        for call in shellExecCalls {
            var nested: [Candidate] = []
            _ = collectShellCandidates(call.command, baseLineOffset: baseLineNumber + call.lineOffset, fromEmbedded: true, into: &nested)
            let origLine = call.lineOffset < originalLines.count
                ? originalLines[call.lineOffset].trimmingCharacters(in: .whitespacesAndNewlines)
                : ""
            for item in nested {
                out.append(Candidate(
                    reason: item.reason,
                    matchedSnippet: clipSnippet(origLine.isEmpty ? item.matchedSnippet : origLine),
                    matchedLineNumber: baseLineNumber + call.lineOffset,
                    fromEmbedded: true
                ))
            }
        }

        for idx in 0..<maskedLines.count {
            let maskedLine = maskedLines[idx]
            let origLine = idx < originalLines.count ? originalLines[idx] : ""
            let lineNum = baseLineNumber + idx

            if matchesRegex(maskedLine, #"\b(?:shutil\.)?rmtree\s*\("#) {
                out.append(Candidate(reason: .recursiveDelete, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
                continue
            }
            if matchesRegex(maskedLine, #"\bos\.(?:remove|unlink|rmdir)\s*\("#)
                || matchesRegex(maskedLine, #"\.\s*(?:unlink|rmdir)\s*\("#)
                || matchesRegex(maskedLine, #"\bsend2trash\s*\("#) {
                out.append(Candidate(reason: .fileDelete, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\bos\.(?:kill|killpg)\s*\("#) {
                out.append(Candidate(reason: .processKill, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\bos\.(?:chown|lchown)\s*\("#) {
                out.append(Candidate(reason: .permissionChange, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\b(?:os\.)?chmod\s*\("#) || matchesRegex(maskedLine, #"\.\s*chmod\s*\("#) {
                var benign = false
                if let argsStr = firstRegexCapture(origLine, #"(?:\bos\.|\.)?chmod\s*\(([^)]*)\)"#, group: 1) {
                    let parts = argsStr.components(separatedBy: ",")
                    if parts.count >= 2 {
                        benign = isBenignOwnerOnlyCodeChmod(parts[1], pathExpr: parts[0])
                    } else if parts.count == 1 {
                        benign = isBenignOwnerOnlyCodeChmod(parts[0])
                    }
                }
                if !benign {
                    out.append(Candidate(reason: .permissionChange, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
                }
            }
        }
    }

    private static func preprocessJsCode(
        _ code: String
    ) -> (maskedCode: String, shellExecCalls: [(command: String, lineOffset: Int)]) {
        let normalized = normalizeNewlines(code)
        let chars = Array(normalized)
        var masked = chars
        var spans: [StringSpan] = []
        var i = 0
        var lineOffset = 0

        while i < chars.count {
            let ch = chars[i]
            if ch == "\n" {
                lineOffset += 1
                i += 1
                continue
            }
            if ch == "/" && i + 1 < chars.count && chars[i + 1] == "/" {
                while i < chars.count && chars[i] != "\n" {
                    masked[i] = " "
                    i += 1
                }
                continue
            }
            if ch == "/" && i + 1 < chars.count && chars[i + 1] == "*" {
                masked[i] = " "
                masked[i + 1] = " "
                i += 2
                while i < chars.count && !(chars[i] == "*" && i + 1 < chars.count && chars[i + 1] == "/") {
                    if chars[i] == "\n" { lineOffset += 1 }
                    else { masked[i] = " " }
                    i += 1
                }
                if i + 1 < chars.count {
                    masked[i] = " "
                    masked[i + 1] = " "
                    i += 2
                }
                continue
            }
            if ch == "'" || ch == "\"" || ch == "`" {
                let start = i
                let startLine = lineOffset
                i += 1
                var val = ""
                while i < chars.count {
                    if chars[i] == "\\" && i + 1 < chars.count {
                        if chars[i + 1] == "\n" { lineOffset += 1 }
                        val.append(chars[i + 1])
                        i += 2
                        continue
                    }
                    if chars[i] == ch {
                        i += 1
                        break
                    }
                    if chars[i] == "\n" { lineOffset += 1 }
                    val.append(chars[i])
                    i += 1
                }
                let end = i
                spans.append(StringSpan(start: start, end: end, value: val, lineOffset: startLine))
                for k in start..<end where masked[k] != "\n" {
                    masked[k] = " "
                }
                continue
            }
            i += 1
        }

        let maskedJoined = String(masked)
        var shellExecCalls: [(command: String, lineOffset: Int)] = []
        for match in allRegexMatches(maskedJoined, #"\b(?:execSync|exec)\s*\("#) {
            let callArgStart = match.charEnd
            if let nextSpan = spans.first(where: { span in
                span.start >= callArgStart
                    && String(chars[callArgStart..<span.start]).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }) {
                shellExecCalls.append((nextSpan.value, nextSpan.lineOffset))
            }
        }
        return (maskedJoined, shellExecCalls)
    }

    private static func scanJsCode(
        _ code: String,
        baseLineNumber: Int,
        fromEmbedded: Bool,
        into out: inout [Candidate]
    ) {
        let normalized = normalizeNewlines(code)
        let (maskedCode, shellExecCalls) = preprocessJsCode(normalized)
        let originalLines = normalized.components(separatedBy: "\n")
        let maskedLines = maskedCode.components(separatedBy: "\n")

        for call in shellExecCalls {
            var nested: [Candidate] = []
            _ = collectShellCandidates(call.command, baseLineOffset: baseLineNumber + call.lineOffset, fromEmbedded: true, into: &nested)
            let origLine = call.lineOffset < originalLines.count
                ? originalLines[call.lineOffset].trimmingCharacters(in: .whitespacesAndNewlines)
                : ""
            for item in nested {
                out.append(Candidate(
                    reason: item.reason,
                    matchedSnippet: clipSnippet(origLine.isEmpty ? item.matchedSnippet : origLine),
                    matchedLineNumber: baseLineNumber + call.lineOffset,
                    fromEmbedded: true
                ))
            }
        }

        for idx in 0..<maskedLines.count {
            let maskedLine = maskedLines[idx]
            let origLine = idx < originalLines.count ? originalLines[idx] : ""
            let lineNum = baseLineNumber + idx

            if matchesRegex(maskedLine, #"\b(?:rmSync|rm)\s*\([^)]*recursive\s*:\s*true"#) {
                out.append(Candidate(reason: .recursiveDelete, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
                continue
            }
            if matchesRegex(maskedLine, #"\b(?:unlinkSync|unlink|rmSync|rmdirSync|rmdir)\s*\("#) {
                out.append(Candidate(reason: .fileDelete, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\bprocess\.kill\s*\("#) {
                out.append(Candidate(reason: .processKill, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\b(?:chownSync|chown|lchownSync|lchown)\s*\("#) {
                out.append(Candidate(reason: .permissionChange, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
            }
            if matchesRegex(maskedLine, #"\b(?:chmodSync|chmod)\s*\("#) {
                var benign = false
                if let argsStr = firstRegexCapture(origLine, #"\b(?:chmodSync|chmod)\s*\(([^)]*)\)"#, group: 1) {
                    let parts = argsStr.components(separatedBy: ",")
                    if parts.count >= 2 {
                        benign = isBenignOwnerOnlyCodeChmod(parts[1], pathExpr: parts[0])
                    }
                }
                if !benign {
                    out.append(Candidate(reason: .permissionChange, matchedSnippet: clipSnippet(origLine), matchedLineNumber: lineNum, fromEmbedded: fromEmbedded))
                }
            }
        }
    }

    private static func collectSegmentCandidates(
        _ segment: ShellSegment,
        baseLineOffset: Int,
        fromEmbedded: Bool,
        into out: inout [Candidate]
    ) {
        let lineNumber = baseLineOffset + segment.startLine - 1
        let snippet = clipSnippet(segment.raw)

        for sub in extractCommandSubstitutions(segment.raw) {
            _ = collectShellCandidates(sub, baseLineOffset: lineNumber, fromEmbedded: true, into: &out)
        }

        let stripped = stripLeadingShellWrappers(segment.tokens)
        let commandName = stripped.commandName
        let args = stripped.args

        if stripped.hasPrivilegePrefix {
            out.append(Candidate(reason: .privilegeEscalation, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
        }
        guard !commandName.isEmpty else { return }

        if isPythonInterpreter(commandName) {
            if let inlineToken = extractInlineFlagToken(args, flags: ["-c"]) {
                scanPythonCode(inlineToken.value, baseLineNumber: baseLineOffset + inlineToken.startLine - 1, fromEmbedded: true, into: &out)
            }
            return
        }
        if jsInterpreters.contains(commandName) {
            if let inlineToken = extractInlineFlagToken(args, flags: ["-e", "--eval"]) {
                scanJsCode(inlineToken.value, baseLineNumber: baseLineOffset + inlineToken.startLine - 1, fromEmbedded: true, into: &out)
            }
            return
        }
        if shellInterpreters.contains(commandName) {
            if let inlineToken = extractInlineFlagToken(args, flags: ["-c", "-command"]) {
                _ = collectShellCandidates(inlineToken.value, baseLineOffset: baseLineOffset + inlineToken.startLine - 1, fromEmbedded: true, into: &out)
            }
            return
        }

        if commandName == "rm" {
            let isRecursive = args.contains { tok in
                tok.value == "--recursive" || matchesRegex(tok.value, #"^-[a-zA-Z]*[rR][a-zA-Z]*$"#)
            }
            out.append(Candidate(reason: isRecursive ? .recursiveDelete : .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }
        if commandName == "remove-item" {
            let isRecursive = args.contains { matchesRegex($0.value, #"^-r(?:ecurse)?$"#, caseInsensitive: true) }
            out.append(Candidate(reason: isRecursive ? .recursiveDelete : .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }
        if commandName == "rmdir" || commandName == "rd" {
            let isRecursive = args.contains { matchesRegex($0.value, #"^/s$"#, caseInsensitive: true) }
            out.append(Candidate(reason: isRecursive ? .recursiveDelete : .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }
        if deleteCommandVerbs.contains(commandName) {
            out.append(Candidate(reason: .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }

        if commandName == "git" {
            if let gitSub = findGitSubcommand(args) {
                if gitSub.subcommand == "push" {
                    let isForce = gitSub.subArgs.contains { tok in
                        tok.value == "-f"
                            || tok.value == "--force"
                            || tok.value.hasPrefix("--force-with-lease")
                            || tok.value == "--force-if-includes"
                    }
                    out.append(Candidate(reason: isForce ? .gitForcePush : .gitPush, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
                } else if gitSub.subcommand == "reset", gitSub.subArgs.contains(where: { $0.value == "--hard" }) {
                    out.append(Candidate(reason: .gitResetHard, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
                } else if gitSub.subcommand == "clean" {
                    out.append(Candidate(reason: .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
                }
            }
            return
        }

        if commandName == "dd" {
            let hasOperand = args.contains { tok in
                matchesRegex(tok.value, #"^(?:if|of|bs|ibs|obs|count|seek|skip|conv|status)="#, caseInsensitive: true)
                    || tok.value.hasPrefix("/dev/")
            }
            if hasOperand {
                out.append(Candidate(reason: .diskOverwrite, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            }
            return
        }

        if commandName == "mkfs" || commandName.hasPrefix("mkfs.") {
            out.append(Candidate(reason: .diskFormat, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }

        if commandName == "find" {
            if args.contains(where: { $0.value == "-delete" }) {
                out.append(Candidate(reason: .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
                return
            }
            for idx in 0..<max(0, args.count - 1) {
                if args[idx].value == "-exec" || args[idx].value == "-execdir" {
                    let execCmd = normalizeCommandName(args[idx + 1].value)
                    if deleteCommandVerbs.contains(execCmd) {
                        out.append(Candidate(reason: .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
                        return
                    }
                }
            }
            return
        }

        if commandName == "osascript" && matchesRegex(segment.raw, #"\bdelete\b"#, caseInsensitive: true) {
            out.append(Candidate(reason: .fileDelete, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }

        if killCommandVerbs.contains(commandName) {
            out.append(Candidate(reason: .processKill, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }

        if ownershipCommandVerbs.contains(commandName) {
            out.append(Candidate(reason: .permissionChange, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
            return
        }

        if commandName == "chmod" && !isBenignOwnerOnlyShellChmod(args) {
            out.append(Candidate(reason: .permissionChange, matchedSnippet: snippet, matchedLineNumber: lineNumber, fromEmbedded: fromEmbedded))
        }
    }

    @discardableResult
    private static func collectShellCandidates(
        _ command: String,
        baseLineOffset: Int,
        fromEmbedded: Bool,
        into out: inout [Candidate]
    ) -> [ShellSegment] {
        let parsed = parseShellScript(command)
        for segment in parsed.segments {
            collectSegmentCandidates(segment, baseLineOffset: baseLineOffset, fromEmbedded: fromEmbedded, into: &out)
        }
        for doc in parsed.heredocs {
            let docStartLine = baseLineOffset + doc.bodyStartLine - 1
            if isPythonInterpreter(doc.ownerCommand) {
                scanPythonCode(doc.body, baseLineNumber: docStartLine, fromEmbedded: true, into: &out)
            } else if jsInterpreters.contains(doc.ownerCommand) {
                scanJsCode(doc.body, baseLineNumber: docStartLine, fromEmbedded: true, into: &out)
            } else if shellInterpreters.contains(doc.ownerCommand) {
                _ = collectShellCandidates(doc.body, baseLineOffset: docStartLine, fromEmbedded: true, into: &out)
            }
        }
        return parsed.segments
    }

    // MARK: Regex Helpers (iOS 15 safe)

    private struct RegexMatchResult {
        let fullMatch: String
        let charEnd: Int
        let captures: [String?]

        func capture(_ index: Int) -> String? {
            index < captures.count ? captures[index] : nil
        }
    }

    private static func matchesRegex(_ text: String, _ pattern: String, caseInsensitive: Bool = false) -> Bool {
        firstRegexMatch(text, pattern, caseInsensitive: caseInsensitive) != nil
    }

    private static func firstRegexCapture(
        _ text: String,
        _ pattern: String,
        group: Int,
        caseInsensitive: Bool = false
    ) -> String? {
        firstRegexMatch(text, pattern, caseInsensitive: caseInsensitive)?.capture(group)
    }

    private static func firstRegexMatch(
        _ text: String,
        _ pattern: String,
        caseInsensitive: Bool = false
    ) -> RegexMatchResult? {
        allRegexMatches(text, pattern, caseInsensitive: caseInsensitive, limit: 1).first
    }

    private static func allRegexMatches(
        _ text: String,
        _ pattern: String,
        caseInsensitive: Bool = false,
        limit: Int = Int.max
    ) -> [RegexMatchResult] {
        let options: NSRegularExpression.Options = caseInsensitive ? [.caseInsensitive] : []
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options) else { return [] }
        let nsText = text as NSString
        let matches = regex.matches(in: text, range: NSRange(location: 0, length: nsText.length))
        var results: [RegexMatchResult] = []
        results.reserveCapacity(min(matches.count, limit))
        for match in matches.prefix(limit) {
            guard let fullRange = Range(match.range, in: text) else { continue }
            let charEnd = text.distance(from: text.startIndex, to: fullRange.upperBound)
            var captures: [String?] = []
            captures.reserveCapacity(match.numberOfRanges)
            for idx in 0..<match.numberOfRanges {
                let r = match.range(at: idx)
                if r.location != NSNotFound, let swiftRange = Range(r, in: text) {
                    captures.append(String(text[swiftRange]))
                } else {
                    captures.append(nil)
                }
            }
            results.append(RegexMatchResult(
                fullMatch: String(text[fullRange]),
                charEnd: charEnd,
                captures: captures
            ))
        }
        return results
    }
}

// MARK: - Approval Presentation Model (Desktop CoworkPermissionModal Parity)

/// Structured view model turning a wire `RemoteApproval` (`title` + `summary`)
/// into the same plain-language confirmation breakdown rendered by desktop
/// `CoworkPermissionModal` (risk icon/level, explanatory subtitle, optional
/// matched agent operation note, target path/host metadata, monospace command or
/// diff block with triggered-line highlight, and fixed risk warning banner).
struct RemoteApprovalPresentation: Equatable {
    struct MetadataItem: Equatable, Identifiable {
        let id: String
        let icon: String
        let label: String
        let value: String
        let isMonospaced: Bool
    }

    let headerBadgeTitle: String
    let title: String
    let subtitle: String
    let modelNoteLabel: String?
    let modelNote: String?
    let metadataItems: [MetadataItem]
    let commandLabel: String?
    let command: String?
    let isDiffPreview: Bool
    let detailBody: String?
    let dangerLevel: RemoteCommandDanger.Level
    let dangerReasonText: String?
    let dangerHeadline: String?
    let dangerDetailText: String?
    let triggeredSnippet: String?
    let triggeredLineNumber: Int
    let showTriggeredSnippet: Bool
    let isSandboxEscalation: Bool
    let isSummaryTruncated: Bool

    var commandLines: [String] {
        guard let command, !command.isEmpty else { return [] }
        return command
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")
    }

    var isMultiLineCommand: Bool {
        commandLines.count > 1
    }

    var canExpandCommand: Bool {
        guard let command, !command.isEmpty else { return false }
        return commandLines.count > 6 || command.count > 360
    }

    static func build(
        approval: RemoteApproval,
        messages: [RemoteMessageItem] = [],
        tools: [RemoteToolState] = []
    ) -> RemoteApprovalPresentation {
        let normalizedSummary = approval.summary
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let rawTitle = approval.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackTitle = rawTitle.isEmpty ? L10n.text("conversation.approval.headerTitle") : rawTitle
        let truncated = approval.summaryTruncated == true

        if let parsed = parseNativeScript(normalizedSummary) {
            return buildNativeScriptPresentation(
                approval: approval,
                fallbackTitle: fallbackTitle,
                cwd: parsed.cwd,
                command: parsed.command,
                isSandboxEscalation: parsed.isEscalated,
                truncated: truncated,
                messages: messages,
                tools: tools
            )
        }

        if let fileOp = parseNativeFileOperation(normalizedSummary) {
            return buildNativeFileOperationPresentation(
                approval: approval,
                fallbackTitle: fallbackTitle,
                kind: fileOp.kind,
                targetPath: fileOp.targetPath,
                body: fileOp.body,
                isSandboxEscalation: fileOp.isEscalated,
                truncated: truncated,
                messages: messages,
                tools: tools
            )
        }

        if let deletion = parseWorkspaceDeletion(normalizedSummary) {
            return buildWorkspaceDeletionPresentation(
                title: fallbackTitle,
                workspace: deletion.workspace,
                targets: deletion.targets,
                isRecursive: deletion.isRecursive,
                warningDetail: deletion.warningDetail,
                truncated: truncated
            )
        }

        if let desktopFile = parseDesktopFileDeletion(normalizedSummary) {
            return buildDesktopFileDeletionPresentation(
                title: fallbackTitle,
                target: desktopFile.target,
                subtitle: desktopFile.subtitle,
                warningDetail: desktopFile.warningDetail,
                truncated: truncated
            )
        }

        if let trash = parseTrashMove(normalizedSummary) {
            return buildTrashPresentation(
                title: fallbackTitle,
                source: trash.source,
                subtitle: trash.subtitle,
                isSandboxEscalation: trash.isSandboxEscalation,
                warningDetail: trash.warningDetail,
                truncated: truncated
            )
        }

        if let network = parseNetworkAccess(normalizedSummary) {
            return RemoteApprovalPresentation(
                headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
                title: fallbackTitle,
                subtitle: network.subtitle,
                modelNoteLabel: nil,
                modelNote: nil,
                metadataItems: [
                    MetadataItem(
                        id: "network-origin",
                        icon: "globe",
                        label: L10n.text("conversation.approval.targetHost"),
                        value: network.origin,
                        isMonospaced: true
                    )
                ],
                commandLabel: nil,
                command: nil,
                isDiffPreview: false,
                detailBody: nil,
                dangerLevel: .safe,
                dangerReasonText: nil,
                dangerHeadline: nil,
                dangerDetailText: nil,
                triggeredSnippet: nil,
                triggeredLineNumber: 0,
                showTriggeredSnippet: false,
                isSandboxEscalation: false,
                isSummaryTruncated: truncated
            )
        }

        if let settings = parseAgentSettingsChange(normalizedSummary) {
            return RemoteApprovalPresentation(
                headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
                title: fallbackTitle,
                subtitle: L10n.text("conversation.approval.summary.agentSettings"),
                modelNoteLabel: nil,
                modelNote: nil,
                metadataItems: [
                    MetadataItem(
                        id: "settings-section",
                        icon: "slider.horizontal.3",
                        label: L10n.text("conversation.approval.targetSection"),
                        value: settings.section,
                        isMonospaced: false
                    )
                ],
                commandLabel: L10n.text("conversation.approval.diffPreviewLabel"),
                command: settings.preview,
                isDiffPreview: true,
                detailBody: nil,
                dangerLevel: .safe,
                dangerReasonText: nil,
                dangerHeadline: nil,
                dangerDetailText: nil,
                triggeredSnippet: nil,
                triggeredLineNumber: 0,
                showTriggeredSnippet: false,
                isSandboxEscalation: false,
                isSummaryTruncated: truncated
            )
        }

        if let readDir = parseReadDirectory(normalizedSummary) {
            return RemoteApprovalPresentation(
                headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
                title: fallbackTitle,
                subtitle: normalizedSummary,
                modelNoteLabel: nil,
                modelNote: nil,
                metadataItems: [
                    MetadataItem(
                        id: "workspace-dir",
                        icon: "folder",
                        label: L10n.text("conversation.approval.targetWorkspace"),
                        value: readDir,
                        isMonospaced: true
                    )
                ],
                commandLabel: nil,
                command: nil,
                isDiffPreview: false,
                detailBody: nil,
                dangerLevel: .safe,
                dangerReasonText: nil,
                dangerHeadline: nil,
                dangerDetailText: nil,
                triggeredSnippet: nil,
                triggeredLineNumber: 0,
                showTriggeredSnippet: false,
                isSandboxEscalation: false,
                isSummaryTruncated: truncated
            )
        }

        let isCompactSummary = !normalizedSummary.contains("\n") && normalizedSummary.count <= 140
        let subtitle: String
        let detailBody: String?
        if approval.requiresLocalAction || isCompactSummary {
            subtitle = normalizedSummary
            detailBody = nil
        } else {
            subtitle = L10n.text("conversation.approval.summary.toolAction")
            detailBody = normalizedSummary.isEmpty ? nil : normalizedSummary
        }

        return RemoteApprovalPresentation(
            headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
            title: fallbackTitle,
            subtitle: subtitle,
            modelNoteLabel: nil,
            modelNote: nil,
            metadataItems: [],
            commandLabel: nil,
            command: nil,
            isDiffPreview: false,
            detailBody: detailBody,
            dangerLevel: .safe,
            dangerReasonText: nil,
            dangerHeadline: nil,
            dangerDetailText: nil,
            triggeredSnippet: nil,
            triggeredLineNumber: 0,
            showTriggeredSnippet: false,
            isSandboxEscalation: false,
            isSummaryTruncated: truncated
        )
    }

    // MARK: - Native Script Builder

    private static func buildNativeScriptPresentation(
        approval: RemoteApproval,
        fallbackTitle: String,
        cwd: String,
        command: String,
        isSandboxEscalation: Bool,
        truncated: Bool,
        messages: [RemoteMessageItem],
        tools: [RemoteToolState]
    ) -> RemoteApprovalPresentation {
        let danger = RemoteCommandDanger.analyze(command)
        let reasonText = danger.reason.map(dangerReasonTitle)
        let detailText = danger.reason.map(dangerRiskDetail)
        let commandLines = command.components(separatedBy: "\n")
        let isMultiLine = commandLines.count > 1

        let effectiveDangerLevel: RemoteCommandDanger.Level
        let effectiveHeadline: String?
        let effectiveDetail: String?
        if danger.reason != nil, let reasonText {
            effectiveDangerLevel = danger.level
            effectiveHeadline = danger.level == .destructive
                ? L10n.text("conversation.approval.whyAsk.destructive", reasonText)
                : L10n.text("conversation.approval.whyAsk.caution", reasonText)
            effectiveDetail = detailText
        } else if isSandboxEscalation {
            effectiveDangerLevel = .caution
            effectiveHeadline = L10n.text(
                "conversation.approval.whyAsk.caution",
                L10n.text("conversation.approval.dangerReason.sandboxEscalation")
            )
            effectiveDetail = L10n.text("conversation.approval.risk.sandboxEscalation")
        } else {
            effectiveDangerLevel = .safe
            effectiveHeadline = nil
            effectiveDetail = nil
        }

        let title: String
        var subtitle: String
        if let reason = danger.reason {
            if danger.isEmbeddedInScript, let reasonText {
                title = L10n.text("conversation.approval.title.scriptWithDanger", reasonText)
                subtitle = L10n.text("conversation.approval.summary.scriptWithDanger", reasonText)
            } else {
                title = titleForDangerReason(reason)
                subtitle = summaryForDangerReason(reason)
            }
            if isSandboxEscalation {
                subtitle += " " + L10n.text("conversation.approval.summary.alsoSandboxEscalation")
            }
        } else if isSandboxEscalation {
            title = L10n.text("conversation.approval.title.sandboxEscalation")
            subtitle = L10n.text("conversation.approval.summary.sandboxEscalation")
        } else {
            title = L10n.text("conversation.approval.title.shellCommand")
            subtitle = L10n.text("conversation.approval.summary.shellCommand")
        }

        let matchedNote = matchPendingToolNote(
            forCommand: command,
            runId: approval.runId,
            messages: messages,
            tools: tools
        )

        var metadata: [MetadataItem] = []
        if !cwd.isEmpty {
            metadata.append(MetadataItem(
                id: "target-dir",
                icon: "folder",
                label: L10n.text("conversation.approval.targetDir"),
                value: cwd,
                isMonospaced: true
            ))
        }

        let snippet = danger.matchedSnippet.isEmpty ? nil : danger.matchedSnippet
        let showSnippet = snippet != nil && (danger.isEmbeddedInScript || isMultiLine)
        let headerBadgeTitle = effectiveDangerLevel == .destructive
            ? L10n.text("conversation.approval.headerTitle.destructive")
            : L10n.text("conversation.approval.headerTitle")

        return RemoteApprovalPresentation(
            headerBadgeTitle: headerBadgeTitle,
            title: title.isEmpty ? fallbackTitle : title,
            subtitle: subtitle,
            modelNoteLabel: matchedNote != nil ? L10n.text("conversation.approval.modelNoteLabel") : nil,
            modelNote: matchedNote,
            metadataItems: metadata,
            commandLabel: L10n.text("conversation.approval.commandLabel"),
            command: command,
            isDiffPreview: false,
            detailBody: nil,
            dangerLevel: effectiveDangerLevel,
            dangerReasonText: reasonText,
            dangerHeadline: effectiveHeadline,
            dangerDetailText: effectiveDetail,
            triggeredSnippet: snippet,
            triggeredLineNumber: danger.matchedLineNumber,
            showTriggeredSnippet: showSnippet,
            isSandboxEscalation: isSandboxEscalation,
            isSummaryTruncated: truncated
        )
    }

    private enum NativeFileOpKind {
        case write
        case edit
        case applyPatch
    }

    private static func buildNativeFileOperationPresentation(
        approval: RemoteApproval,
        fallbackTitle: String,
        kind: NativeFileOpKind,
        targetPath: String,
        body: String?,
        isSandboxEscalation: Bool,
        truncated: Bool,
        messages: [RemoteMessageItem],
        tools: [RemoteToolState]
    ) -> RemoteApprovalPresentation {
        let title: String
        var subtitle: String
        let contentLabel: String
        let isDiffPreview: Bool
        switch kind {
        case .write:
            title = isSandboxEscalation
                ? L10n.text("conversation.approval.title.sandboxEscalation")
                : L10n.text("conversation.approval.title.fileWrite")
            subtitle = L10n.text("conversation.approval.summary.fileWrite")
            contentLabel = L10n.text("conversation.approval.fileContentLabel")
            isDiffPreview = false
        case .edit:
            title = isSandboxEscalation
                ? L10n.text("conversation.approval.title.sandboxEscalation")
                : L10n.text("conversation.approval.title.fileEdit")
            subtitle = L10n.text("conversation.approval.summary.fileEdit")
            contentLabel = L10n.text("conversation.approval.diffPreviewLabel")
            isDiffPreview = true
        case .applyPatch:
            title = isSandboxEscalation
                ? L10n.text("conversation.approval.title.sandboxEscalation")
                : L10n.text("conversation.approval.title.applyPatch")
            subtitle = L10n.text("conversation.approval.summary.applyPatch")
            contentLabel = L10n.text("conversation.approval.patchPreviewLabel")
            isDiffPreview = true
        }
        if isSandboxEscalation {
            subtitle += " " + L10n.text("conversation.approval.summary.alsoSandboxEscalation")
        }

        let matchedNote = matchPendingFileToolNote(
            forTargetPath: targetPath,
            kind: kind,
            runId: approval.runId,
            messages: messages,
            tools: tools
        )

        var metadata: [MetadataItem] = []
        if !targetPath.isEmpty {
            metadata.append(MetadataItem(
                id: "target-file",
                icon: "doc.text",
                label: L10n.text("conversation.approval.targetFile"),
                value: targetPath,
                isMonospaced: true
            ))
        }

        let hasPatchDeletion = kind == .applyPatch && (body?.contains("*** Delete File:") == true)
        let dangerLevel: RemoteCommandDanger.Level
        let dangerReasonText: String?
        let dangerHeadline: String?
        let dangerDetailText: String?
        if hasPatchDeletion {
            dangerLevel = .destructive
            let reason = L10n.text("conversation.approval.dangerReason.fileDelete")
            dangerReasonText = reason
            dangerHeadline = L10n.text("conversation.approval.whyAsk.destructive", reason)
            dangerDetailText = L10n.text("conversation.approval.risk.fileDelete")
        } else if isSandboxEscalation {
            dangerLevel = .caution
            let reason = L10n.text("conversation.approval.dangerReason.sandboxEscalation")
            dangerReasonText = reason
            dangerHeadline = L10n.text("conversation.approval.whyAsk.caution", reason)
            dangerDetailText = L10n.text("conversation.approval.risk.fileSandboxEscalation")
        } else {
            dangerLevel = .safe
            dangerReasonText = nil
            dangerHeadline = nil
            dangerDetailText = nil
        }

        let headerBadgeTitle = dangerLevel == .destructive
            ? L10n.text("conversation.approval.headerTitle.destructive")
            : L10n.text("conversation.approval.headerTitle")

        return RemoteApprovalPresentation(
            headerBadgeTitle: headerBadgeTitle,
            title: title.isEmpty ? fallbackTitle : title,
            subtitle: subtitle,
            modelNoteLabel: matchedNote != nil ? L10n.text("conversation.approval.modelNoteLabel") : nil,
            modelNote: matchedNote,
            metadataItems: metadata,
            commandLabel: (body?.isEmpty == false) ? contentLabel : nil,
            command: (body?.isEmpty == false) ? body : nil,
            isDiffPreview: isDiffPreview,
            detailBody: nil,
            dangerLevel: dangerLevel,
            dangerReasonText: dangerReasonText,
            dangerHeadline: dangerHeadline,
            dangerDetailText: dangerDetailText,
            triggeredSnippet: nil,
            triggeredLineNumber: 0,
            showTriggeredSnippet: false,
            isSandboxEscalation: isSandboxEscalation,
            isSummaryTruncated: truncated
        )
    }

    private static func buildWorkspaceDeletionPresentation(
        title: String,
        workspace: String,
        targets: String,
        isRecursive: Bool,
        warningDetail: String,
        truncated: Bool
    ) -> RemoteApprovalPresentation {
        let reason: RemoteCommandDanger.Reason = isRecursive ? .recursiveDelete : .fileDelete
        let reasonText = dangerReasonTitle(reason)
        let level: RemoteCommandDanger.Level = isRecursive ? .destructive : .caution
        let headline = isRecursive
            ? L10n.text("conversation.approval.whyAsk.destructive", reasonText)
            : L10n.text("conversation.approval.whyAsk.caution", reasonText)
        let subtitle = summaryForDangerReason(reason)
        var items: [MetadataItem] = []
        if !workspace.isEmpty {
            items.append(MetadataItem(
                id: "workspace",
                icon: "folder",
                label: L10n.text("conversation.approval.targetWorkspace"),
                value: workspace,
                isMonospaced: true
            ))
        }
        if !targets.isEmpty {
            items.append(MetadataItem(
                id: "delete-targets",
                icon: "trash",
                label: L10n.text("conversation.approval.deleteTargets"),
                value: targets,
                isMonospaced: true
            ))
        }
        return RemoteApprovalPresentation(
            headerBadgeTitle: isRecursive
                ? L10n.text("conversation.approval.headerTitle.destructive")
                : L10n.text("conversation.approval.headerTitle"),
            title: title,
            subtitle: subtitle,
            modelNoteLabel: nil,
            modelNote: nil,
            metadataItems: items,
            commandLabel: nil,
            command: nil,
            isDiffPreview: false,
            detailBody: nil,
            dangerLevel: level,
            dangerReasonText: reasonText,
            dangerHeadline: headline,
            dangerDetailText: warningDetail.isEmpty ? dangerRiskDetail(reason) : warningDetail,
            triggeredSnippet: nil,
            triggeredLineNumber: 0,
            showTriggeredSnippet: false,
            isSandboxEscalation: false,
            isSummaryTruncated: truncated
        )
    }

    private static func buildDesktopFileDeletionPresentation(
        title: String,
        target: String,
        subtitle: String,
        warningDetail: String,
        truncated: Bool
    ) -> RemoteApprovalPresentation {
        let reasonText = dangerReasonTitle(.fileDelete)
        return RemoteApprovalPresentation(
            headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
            title: title,
            subtitle: subtitle,
            modelNoteLabel: nil,
            modelNote: nil,
            metadataItems: [
                MetadataItem(
                    id: "target-file",
                    icon: "doc.text",
                    label: L10n.text("conversation.approval.targetFile"),
                    value: target,
                    isMonospaced: true
                )
            ],
            commandLabel: nil,
            command: nil,
            isDiffPreview: false,
            detailBody: nil,
            dangerLevel: .caution,
            dangerReasonText: reasonText,
            dangerHeadline: L10n.text("conversation.approval.whyAsk.caution", reasonText),
            dangerDetailText: warningDetail,
            triggeredSnippet: nil,
            triggeredLineNumber: 0,
            showTriggeredSnippet: false,
            isSandboxEscalation: false,
            isSummaryTruncated: truncated
        )
    }

    private static func buildTrashPresentation(
        title: String,
        source: String,
        subtitle: String,
        isSandboxEscalation: Bool,
        warningDetail: String,
        truncated: Bool
    ) -> RemoteApprovalPresentation {
        let reasonText = isSandboxEscalation
            ? L10n.text("conversation.approval.dangerReason.sandboxEscalation")
            : L10n.text("conversation.approval.dangerReason.moveToTrash")
        return RemoteApprovalPresentation(
            headerBadgeTitle: L10n.text("conversation.approval.headerTitle"),
            title: title,
            subtitle: subtitle,
            modelNoteLabel: nil,
            modelNote: nil,
            metadataItems: [
                MetadataItem(
                    id: "trash-source",
                    icon: "trash",
                    label: L10n.text("conversation.approval.targetFile"),
                    value: source,
                    isMonospaced: true
                )
            ],
            commandLabel: nil,
            command: nil,
            isDiffPreview: false,
            detailBody: nil,
            dangerLevel: .caution,
            dangerReasonText: reasonText,
            dangerHeadline: L10n.text("conversation.approval.whyAsk.caution", reasonText),
            dangerDetailText: warningDetail,
            triggeredSnippet: nil,
            triggeredLineNumber: 0,
            showTriggeredSnippet: false,
            isSandboxEscalation: isSandboxEscalation,
            isSummaryTruncated: truncated
        )
    }

    // MARK: - Safe Tool Input Note Matching

    /// Matches the server-redacted `justification` / `description` from the
    /// currently pending `tool_input` block in the same run whose verbatim
    /// command equals the authoritative command in `approval.summary`.
    private static func matchPendingToolNote(
        forCommand command: String,
        runId: String,
        messages: [RemoteMessageItem],
        tools: [RemoteToolState]
    ) -> String? {
        let targetCommand = command
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !targetCommand.isEmpty else { return nil }

        var completedToolCallIDs = Set<String>()
        for item in messages {
            guard case .message(let msg) = item else { continue }
            for block in msg.blocks where block.type == "tool_output" {
                if let id = block.toolCallId { completedToolCallIDs.insert(id) }
            }
        }
        let terminalToolStatuses: Set<String> = ["succeeded", "failed", "cancelled"]
        for tool in tools where terminalToolStatuses.contains(tool.status) {
            completedToolCallIDs.insert(tool.toolCallId)
        }

        for item in messages.reversed() {
            guard case .message(let msg) = item else { continue }
            if let msgRunId = msg.runId, msgRunId != runId { continue }
            for block in msg.blocks.reversed() where block.type == "tool_input" {
                if let id = block.toolCallId, completedToolCallIDs.contains(id) { continue }
                guard let text = block.text,
                      let data = text.data(using: .utf8),
                      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    continue
                }
                let candidateCommand = ["command", "cmd", "script"]
                    .compactMap { json[$0] as? String }
                    .first?
                    .replacingOccurrences(of: "\r\n", with: "\n")
                    .replacingOccurrences(of: "\r", with: "\n")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                guard candidateCommand == targetCommand else { continue }
                for key in ["justification", "description"] {
                    if let note = (json[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !note.isEmpty {
                        return note
                    }
                }
            }
        }
        return nil
    }

    private static func matchPendingFileToolNote(
        forTargetPath targetPath: String,
        kind: NativeFileOpKind,
        runId: String,
        messages: [RemoteMessageItem],
        tools: [RemoteToolState]
    ) -> String? {
        let normalizedTarget = targetPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedTarget.isEmpty else { return nil }

        var completedToolCallIDs = Set<String>()
        for item in messages {
            guard case .message(let msg) = item else { continue }
            for block in msg.blocks where block.type == "tool_output" {
                if let id = block.toolCallId { completedToolCallIDs.insert(id) }
            }
        }
        let terminalToolStatuses: Set<String> = ["succeeded", "failed", "cancelled"]
        for tool in tools where terminalToolStatuses.contains(tool.status) {
            completedToolCallIDs.insert(tool.toolCallId)
        }

        for item in messages.reversed() {
            guard case .message(let msg) = item else { continue }
            if let msgRunId = msg.runId, msgRunId != runId { continue }
            for block in msg.blocks.reversed() where block.type == "tool_input" {
                if let id = block.toolCallId, completedToolCallIDs.contains(id) { continue }
                guard let text = block.text,
                      let data = text.data(using: .utf8),
                      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    continue
                }
                let matches: Bool
                switch kind {
                case .write, .edit:
                    let candidatePath = ["file_path", "filePath", "path", "target_path"]
                        .compactMap { json[$0] as? String }
                        .first?
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    matches = candidatePath == normalizedTarget
                case .applyPatch:
                    let patchInput = (json["input"] as? String) ?? ""
                    let firstTarget = normalizedTarget
                        .components(separatedBy: ",")
                        .first?
                        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    matches = !firstTarget.isEmpty && (
                        patchInput.contains(firstTarget)
                        || patchInput.contains((firstTarget as NSString).lastPathComponent)
                    )
                }
                guard matches else { continue }
                for key in ["justification", "description"] {
                    if let note = (json[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !note.isEmpty {
                        return note
                    }
                }
            }
        }
        return nil
    }

    // MARK: - Wire Summary Parsers (zh & en)

    private static func parseNativeFileOperation(
        _ summary: String
    ) -> (kind: NativeFileOpKind, targetPath: String, body: String?, isEscalated: Bool)? {
        let prefixRules: [(prefixes: [String], kind: NativeFileOpKind, isEscalated: Bool)] = [
            (
                [
                    "仅本次允许创建或覆盖以下文件。",
                    "Allow creating or overwriting the file below once.",
                ],
                .write,
                false
            ),
            (
                [
                    "仅本次允许放宽沙箱限制，创建或覆盖以下文件。",
                    "Allow creating or overwriting the file below once with relaxed sandbox restrictions.",
                ],
                .write,
                true
            ),
            (
                [
                    "仅本次允许修改以下文件。",
                    "Allow editing the file below once.",
                ],
                .edit,
                false
            ),
            (
                [
                    "仅本次允许放宽沙箱限制，修改以下文件。",
                    "Allow editing the file below once with relaxed sandbox restrictions.",
                ],
                .edit,
                true
            ),
            (
                [
                    "仅本次允许应用以下文件补丁。",
                    "Allow applying the file patch below once.",
                ],
                .applyPatch,
                false
            ),
            (
                [
                    "仅本次允许放宽沙箱限制，应用以下文件补丁。",
                    "Allow applying the file patch below once with relaxed sandbox restrictions.",
                ],
                .applyPatch,
                true
            ),
        ]

        guard let firstNewline = summary.firstIndex(of: "\n") else { return nil }
        let firstLine = String(summary[..<firstNewline]).trimmingCharacters(in: .whitespaces)
        guard let matchedRule = prefixRules.first(where: { $0.prefixes.contains(firstLine) }) else {
            return nil
        }

        let afterFirst = summary[summary.index(after: firstNewline)...]
        let targetPath: String
        let body: String?
        if let separator = afterFirst.range(of: "\n\n") {
            targetPath = String(afterFirst[..<separator.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            let rawBody = String(afterFirst[separator.upperBound...]).trimmingCharacters(in: .newlines)
            body = rawBody.isEmpty ? nil : rawBody
        } else {
            targetPath = String(afterFirst).trimmingCharacters(in: .whitespacesAndNewlines)
            body = nil
        }
        guard !targetPath.isEmpty else { return nil }
        return (matchedRule.kind, targetPath, body, matchedRule.isEscalated)
    }

    private static func parseNativeScript(
        _ summary: String
    ) -> (cwd: String, command: String, isEscalated: Bool)? {
        let normalPrefixes = [
            "仅本次允许在以下目录运行所列完整命令。",
            "Allow the full command below to run once in this directory.",
        ]
        let escalatedPrefixes = [
            "仅本次允许放宽沙箱限制，在以下目录运行所列完整命令。",
            "Allow the full command below to run once with relaxed sandbox restrictions in this directory.",
        ]
        guard let firstNewline = summary.firstIndex(of: "\n") else { return nil }
        let firstLine = String(summary[..<firstNewline]).trimmingCharacters(in: .whitespaces)
        let isEscalated: Bool
        if normalPrefixes.contains(firstLine) {
            isEscalated = false
        } else if escalatedPrefixes.contains(firstLine) {
            isEscalated = true
        } else {
            return nil
        }

        let afterFirst = summary[summary.index(after: firstNewline)...]
        guard let separator = afterFirst.range(of: "\n\n") else { return nil }
        let cwd = String(afterFirst[..<separator.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
        let command = String(afterFirst[separator.upperBound...]).trimmingCharacters(in: .newlines)
        guard !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return (cwd, command, isEscalated)
    }

    private static func parseWorkspaceDeletion(
        _ summary: String
    ) -> (workspace: String, targets: String, isRecursive: Bool, warningDetail: String)? {
        let lines = summary.components(separatedBy: "\n")
        guard lines.count >= 3 else { return nil }
        let workspace: String
        let targets: String
        if lines[0].hasPrefix("工作区：") && lines[1].hasPrefix("删除目标：") {
            workspace = String(lines[0].dropFirst("工作区：".count)).trimmingCharacters(in: .whitespaces)
            targets = String(lines[1].dropFirst("删除目标：".count)).trimmingCharacters(in: .whitespaces)
        } else if lines[0].hasPrefix("Workspace: ") && lines[1].hasPrefix("Delete: ") {
            workspace = String(lines[0].dropFirst("Workspace: ".count)).trimmingCharacters(in: .whitespaces)
            targets = String(lines[1].dropFirst("Delete: ".count)).trimmingCharacters(in: .whitespaces)
        } else {
            return nil
        }
        let remainder = lines.dropFirst(2).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let isRecursive = remainder.contains("包含目录及其全部子项")
            || remainder.contains("Includes folders and their contents")
        let cleanedWarning = stripOnceSuffix(remainder)
        return (workspace, targets, isRecursive, cleanedWarning)
    }

    private static func parseDesktopFileDeletion(
        _ summary: String
    ) -> (target: String, subtitle: String, warningDetail: String)? {
        if summary.hasPrefix("永久删除桌面文件 "),
           let split = summary.range(of: "，不移入废纸篓") {
            let target = String(summary[summary.index(summary.startIndex, offsetBy: "永久删除桌面文件 ".count)..<split.lowerBound])
                .trimmingCharacters(in: .whitespaces)
            guard !target.isEmpty else { return nil }
            let warning = stripOnceSuffix(String(summary[summary.index(after: split.lowerBound)...]))
            return (
                target,
                L10n.text("conversation.approval.summary.desktopFileDelete"),
                warning
            )
        }
        if summary.hasPrefix("Permanently delete the desktop file "),
           let split = summary.range(of: ". This bypasses Trash") {
            let target = String(summary[summary.index(summary.startIndex, offsetBy: "Permanently delete the desktop file ".count)..<split.lowerBound])
                .trimmingCharacters(in: .whitespaces)
            guard !target.isEmpty else { return nil }
            let warningStart = summary.index(split.lowerBound, offsetBy: 2)
            let warning = stripOnceSuffix(String(summary[warningStart...]))
            return (
                target,
                L10n.text("conversation.approval.summary.desktopFileDelete"),
                warning
            )
        }
        return nil
    }

    private static func parseTrashMove(
        _ summary: String
    ) -> (source: String, subtitle: String, isSandboxEscalation: Bool, warningDetail: String)? {
        if summary.hasPrefix("仅本次允许 Bash 在工作区外操作，将 "),
           let endRange = summary.range(of: " 移入废纸篓。") {
            let start = summary.index(summary.startIndex, offsetBy: "仅本次允许 Bash 在工作区外操作，将 ".count)
            let source = String(summary[start..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            let tail = String(summary[endRange.upperBound...]).trimmingCharacters(in: .whitespaces)
            guard !source.isEmpty else { return nil }
            return (
                source,
                L10n.text("conversation.approval.summary.trashEscalation"),
                true,
                tail.isEmpty ? L10n.text("conversation.approval.risk.trashOverwrite") : tail
            )
        }
        if summary.hasPrefix("Allow Bash to operate outside the workspace once and move "),
           let endRange = summary.range(of: " to Trash.") {
            let start = summary.index(summary.startIndex, offsetBy: "Allow Bash to operate outside the workspace once and move ".count)
            let source = String(summary[start..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            let tail = String(summary[endRange.upperBound...]).trimmingCharacters(in: .whitespaces)
            guard !source.isEmpty else { return nil }
            return (
                source,
                L10n.text("conversation.approval.summary.trashEscalation"),
                true,
                tail.isEmpty ? L10n.text("conversation.approval.risk.trashOverwrite") : tail
            )
        }
        if summary.hasPrefix("将 "),
           let endRange = summary.range(of: " 移入废纸篓。") {
            let start = summary.index(summary.startIndex, offsetBy: "将 ".count)
            let source = String(summary[start..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            let tail = stripOnceSuffix(String(summary[endRange.upperBound...]))
            guard !source.isEmpty else { return nil }
            return (
                source,
                L10n.text("conversation.approval.summary.trashMove"),
                false,
                tail.isEmpty ? L10n.text("conversation.approval.risk.trashOverwrite") : tail
            )
        }
        if summary.hasPrefix("Move "),
           let endRange = summary.range(of: " to Trash once.") {
            let start = summary.index(summary.startIndex, offsetBy: "Move ".count)
            let source = String(summary[start..<endRange.lowerBound]).trimmingCharacters(in: .whitespaces)
            let tail = stripOnceSuffix(String(summary[endRange.upperBound...]))
            guard !source.isEmpty else { return nil }
            return (
                source,
                L10n.text("conversation.approval.summary.trashMove"),
                false,
                tail.isEmpty ? L10n.text("conversation.approval.risk.trashOverwrite") : tail
            )
        }
        return nil
    }

    private static func parseNetworkAccess(
        _ summary: String
    ) -> (origin: String, subtitle: String)? {
        let lines = summary.components(separatedBy: "\n")
        guard let first = lines.first else { return nil }
        let origin: String
        if first.hasPrefix("Codex 请求本次访问 ") && first.hasSuffix("。") {
            origin = String(first.dropFirst("Codex 请求本次访问 ".count).dropLast("。".count))
        } else if first.hasPrefix("Codex requests access to ") && first.hasSuffix(".") {
            origin = String(first.dropFirst("Codex requests access to ".count).dropLast(".".count))
        } else {
            return nil
        }
        guard !origin.isEmpty else { return nil }
        let remainder = lines.dropFirst().joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (origin, remainder.isEmpty ? first : stripOnceSuffix(remainder))
    }

    private static func parseAgentSettingsChange(
        _ summary: String
    ) -> (section: String, preview: String)? {
        let lines = summary.components(separatedBy: "\n")
        guard lines.count >= 2 else { return nil }
        let first = lines[0]
        let section: String
        if let range = first.range(of: "将发生以下变更（− 删除，+ 新增）：") {
            section = String(first[..<range.lowerBound]).trimmingCharacters(in: .whitespaces)
        } else if first.hasPrefix("Changes to "),
                  let range = first.range(of: " (− removed, + added):") {
            let start = first.index(first.startIndex, offsetBy: "Changes to ".count)
            section = String(first[start..<range.lowerBound]).trimmingCharacters(in: .whitespaces)
        } else {
            return nil
        }
        guard !section.isEmpty else { return nil }
        var bodyLines = Array(lines.dropFirst())
        if let last = bodyLines.last?.trimmingCharacters(in: .whitespaces),
           last == "仅允许本次修改。" || last == "Allow this change only." {
            bodyLines.removeLast()
        }
        let preview = bodyLines.joined(separator: "\n").trimmingCharacters(in: .newlines)
        guard !preview.isEmpty else { return nil }
        return (section, preview)
    }

    private static func parseReadDirectory(_ summary: String) -> String? {
        if summary.hasPrefix("显示工作区「") && summary.hasSuffix("」的当前目录。") {
            let value = String(summary.dropFirst("显示工作区「".count).dropLast("」的当前目录。".count))
            return value.isEmpty ? nil : value
        }
        if summary.hasPrefix("Show the current directory for workspace “") && summary.hasSuffix("”.") {
            let value = String(summary.dropFirst("Show the current directory for workspace “".count).dropLast("”.".count))
            return value.isEmpty ? nil : value
        }
        return nil
    }

    private static func stripOnceSuffix(_ text: String) -> String {
        var result = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for suffix in ["仅允许本次执行。", "仅允许本次访问。", "仅本次有效。", "Approval applies once."] {
            if result.hasSuffix(suffix) {
                result = String(result.dropLast(suffix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return result
    }

    // MARK: - Localized Copy Lookups (Desktop CoworkPermissionModal Parity)

    private static func dangerReasonTitle(_ reason: RemoteCommandDanger.Reason) -> String {
        switch reason {
        case .recursiveDelete: return L10n.text("conversation.approval.dangerReason.recursiveDelete")
        case .gitForcePush: return L10n.text("conversation.approval.dangerReason.gitForcePush")
        case .gitResetHard: return L10n.text("conversation.approval.dangerReason.gitResetHard")
        case .diskOverwrite: return L10n.text("conversation.approval.dangerReason.diskOverwrite")
        case .diskFormat: return L10n.text("conversation.approval.dangerReason.diskFormat")
        case .fileDelete: return L10n.text("conversation.approval.dangerReason.fileDelete")
        case .gitPush: return L10n.text("conversation.approval.dangerReason.gitPush")
        case .processKill: return L10n.text("conversation.approval.dangerReason.processKill")
        case .permissionChange: return L10n.text("conversation.approval.dangerReason.permissionChange")
        case .privilegeEscalation: return L10n.text("conversation.approval.dangerReason.privilegeEscalation")
        }
    }

    private static func dangerRiskDetail(_ reason: RemoteCommandDanger.Reason) -> String {
        switch reason {
        case .recursiveDelete: return L10n.text("conversation.approval.risk.recursiveDelete")
        case .gitForcePush: return L10n.text("conversation.approval.risk.gitForcePush")
        case .gitResetHard: return L10n.text("conversation.approval.risk.gitResetHard")
        case .diskOverwrite: return L10n.text("conversation.approval.risk.diskOverwrite")
        case .diskFormat: return L10n.text("conversation.approval.risk.diskFormat")
        case .fileDelete: return L10n.text("conversation.approval.risk.fileDelete")
        case .gitPush: return L10n.text("conversation.approval.risk.gitPush")
        case .processKill: return L10n.text("conversation.approval.risk.processKill")
        case .permissionChange: return L10n.text("conversation.approval.risk.permissionChange")
        case .privilegeEscalation: return L10n.text("conversation.approval.risk.privilegeEscalation")
        }
    }

    private static func titleForDangerReason(_ reason: RemoteCommandDanger.Reason) -> String {
        switch reason {
        case .gitPush: return L10n.text("conversation.approval.title.gitPush")
        case .gitForcePush: return L10n.text("conversation.approval.title.gitForcePush")
        case .gitResetHard: return L10n.text("conversation.approval.title.gitResetHard")
        case .fileDelete: return L10n.text("conversation.approval.title.fileDelete")
        case .recursiveDelete: return L10n.text("conversation.approval.title.recursiveDelete")
        case .processKill: return L10n.text("conversation.approval.title.processKill")
        case .permissionChange: return L10n.text("conversation.approval.title.permissionChange")
        case .privilegeEscalation: return L10n.text("conversation.approval.title.privilegeEscalation")
        case .diskOverwrite, .diskFormat: return L10n.text("conversation.approval.title.diskOp")
        }
    }

    private static func summaryForDangerReason(_ reason: RemoteCommandDanger.Reason) -> String {
        switch reason {
        case .gitPush: return L10n.text("conversation.approval.summary.gitPush")
        case .gitForcePush: return L10n.text("conversation.approval.summary.gitForcePush")
        case .gitResetHard: return L10n.text("conversation.approval.summary.gitResetHard")
        case .fileDelete: return L10n.text("conversation.approval.summary.fileDelete")
        case .recursiveDelete: return L10n.text("conversation.approval.summary.recursiveDelete")
        case .processKill: return L10n.text("conversation.approval.summary.processKill")
        case .permissionChange: return L10n.text("conversation.approval.summary.permissionChange")
        case .privilegeEscalation: return L10n.text("conversation.approval.summary.privilegeEscalation")
        case .diskOverwrite, .diskFormat: return L10n.text("conversation.approval.summary.diskOp")
        }
    }
}

enum DesktopHistoryKind: String, Codable, CaseIterable, Identifiable {
    case scheduled, im
    var id: String { rawValue }
    var title: String {
        self == .scheduled ? L10n.text("automationHistory.scheduled") : L10n.text("automationHistory.im")
    }
}

struct RunQuestionDraft: Equatable {
    let requestId: String
    let text: String
    var acceptedSessionId: String?

    init(_ text: String) {
        self.requestId = UUID().uuidString.lowercased()
        self.text = text
    }

    var valid: Bool { text.utf16.count <= 4000 && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

struct RunConversation: Decodable {
    let sessionId: String
    let submitted: Bool
}

struct DesktopHistoryPage: Decodable {
    struct Item: Decodable, Identifiable {
        enum Status: String, Decodable {
            case success, error, skipped, stopped
            var title: String {
                switch self {
                case .success: return L10n.text("automationHistory.success")
                case .error: return L10n.text("automationHistory.failed")
                case .skipped: return L10n.text("automationHistory.skipped")
                case .stopped: return L10n.text("automationHistory.stopped")
                }
            }
        }
        let id: String
        let sourceId: String
        let revision: String
        let kind: DesktopHistoryKind
        let title: String
        let occurredAt: String
        let status: Status
        let question: String
        let answer: String
        let partial: Bool
        let deliveryFailed: Bool
        let sessionId: String?
        let canFollowUp: Bool?
        let canCreateTask: Bool?

        var linkedSession: String? {
            guard kind == .scheduled || canCreateTask != nil, let id = sessionId, UUID(uuidString: id) != nil else { return nil }
            return id
        }

        var acceptsQuestion: Bool {
            kind == .scheduled && status == .success && canFollowUp == true && sessionId == nil && !answer.isEmpty
        }

        var allowsIndependentTask: Bool {
            kind == .im && status == .success && canCreateTask == true && sessionId == nil && !answer.isEmpty
        }
    }
    let items: [Item]
    let nextCursor: String?

    struct Pagination {
        private(set) var items: [Item] = []
        private(set) var cursor: String?
        private var consumed = Set<String?>()
        var isInitial: Bool { consumed.isEmpty }

        // Keep the last good cursor retryable when a page repeats or loops back.
        mutating func append(_ page: DesktopHistoryPage, after requested: String?, kind: DesktopHistoryKind) -> Bool {
            guard requested == cursor, !consumed.contains(requested) else { return false }
            if let next = page.nextCursor, next.isEmpty || next == requested || consumed.contains(next) {
                return false
            }
            items = page.merged(with: items, kind: kind)
            consumed.insert(requested)
            cursor = page.nextCursor
            return true
        }
    }

    func merged(with previous: [Item], kind: DesktopHistoryKind) -> [Item] {
        var seen = Set(previous.map(\.id))
        return previous + items.filter { $0.kind == kind && seen.insert($0.id).inserted }
    }
}
