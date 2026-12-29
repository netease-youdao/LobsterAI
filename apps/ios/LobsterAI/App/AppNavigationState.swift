import Combine
import Foundation

/// Keep the tagged text separate from the ordinary draft and its attachments.
/// Never submit a retained tag under another account or cloud environment.
struct ScheduleAgentDraft: Identifiable, Equatable {
    let id = UUID()
    let identity: UUID
    var text: String
    let prefix: String

    init(identity: UUID, text: String, prefix: String = L10n.text("cloud.schedule.agentTag.prefix")) {
        self.identity = identity
        self.text = text
        self.prefix = prefix
    }

    static func untag(_ text: String) -> String? {
        for language in [AppLanguage.simplifiedChinese, .english] {
            let prefix = L10n.localizedValue(for: "cloud.schedule.agentTag.prefix", language: language)
            if text.hasPrefix(prefix), text.count > prefix.count { return String(text.dropFirst(prefix.count)) }
        }
        return nil
    }

    func request(for currentIdentity: UUID) -> String? {
        guard identity == currentIdentity, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return prefix + text
    }
}

/// Business navigation is independent of account/purchase overlays and of the
/// remote session's network lifecycle. Keeping a session alive is not a route.
struct AppNavigationState: Equatable {
    struct ScheduleLink: Equatable {
        let id: String
        let identity: UUID
    }
    var pendingScheduleDetail: ScheduleLink?
    struct ScheduleReturn: Equatable {
        let occurrenceID: String
        let runID: String
        let detailID: String?
        let results: Bool
    }
    enum ConversationOrigin: Equatable { case drawer, history, search, agentSpace(String), schedule(ScheduleReturn), desktopSchedule }
    enum Destination: Equatable {
        case home, history, devices, search, schedules
        case agentSpace(String)
        case conversation(ConversationOrigin)
    }
    private(set) var destination: Destination = .home
    private(set) var searchReturnDestination: Destination = .home
    private(set) var historyReturnDestination: Destination = .home
    private(set) var hasVisitedSearch = false
    private(set) var hasVisitedHistory = false
    private(set) var hasOpenedHistoryDetail = false
    private(set) var hasOpenedAgentSpaceDetail = false
    private(set) var hasVisitedDevices = false

    var diagnosticDestination: String {
        switch destination {
        case .home: return "home"
        case .schedules: return "schedules"
        case .conversation(.schedule), .conversation(.desktopSchedule): return "conversation_schedule"
        case .history: return "history"
        case .search: return "search"
        case .agentSpace: return "agent_space"
        case .conversation(.search): return "conversation_search"
        case .devices: return "devices"
        case .conversation(.drawer): return "conversation_drawer"
        case .conversation(.history): return "conversation_history"
        case .conversation(.agentSpace): return "conversation_agent_space"
        }
    }

    var showsConversation: Bool {
        if case .conversation = destination { return true }
        return false
    }
    // A pushed conversation must reveal its originating catalog during an
    // interactive back swipe. Visibility is separate from interaction/activity.
    var scheduleReturn: ScheduleReturn? {
        if case .conversation(.schedule(let origin)) = destination { return origin }
        return nil
    }
    var showsSchedules: Bool { destination == .schedules || scheduleReturn != nil || destination == .conversation(.desktopSchedule) }
    var showsHistory: Bool { destination == .history || destination == .conversation(.history) }
    var activeAgentSpaceID: String? {
        switch destination {
        case .agentSpace(let id), .conversation(.agentSpace(let id)): return id
        default: return nil
        }
    }
    var showsAgentSpace: Bool { activeAgentSpaceID != nil }
    var isOnAgentSpaceRoot: Bool {
        if case .agentSpace = destination { return true }
        return false
    }
    var conversationUsesDrawer: Bool { destination == .conversation(.drawer) }
    var showsSearch: Bool { destination == .search || destination == .conversation(.search) }
    // Presentation only: the covered source remains visible but not interactive.
    func isSearchBackdrop(_ route: Destination) -> Bool {
        showsSearch && searchReturnDestination == route
    }
    var allowsDrawerOpening: Bool {
        if showsSearch || showsHistory || scheduleReturn != nil || destination == .conversation(.desktopSchedule) { return false }
        if case .conversation(.agentSpace) = destination { return false }
        return true
    }
    var selectedMenuID: String? {
        switch destination {
        case .home: return "new-task"
        case .schedules, .conversation(.schedule), .conversation(.desktopSchedule): return "schedules"
        case .search, .conversation(.search): return "search-task"
        case .history, .conversation(.history): return "session-history"
        case .devices: return "devices"
        case .agentSpace, .conversation(.drawer), .conversation(.agentSpace): return nil
        }
    }
    mutating func select(_ destination: Destination) {
        pendingScheduleDetail = nil
        if destination == .history && !showsHistory {
            hasOpenedHistoryDetail = false
            // A history selection may replace the retained conversation. Do not
            // restore a route that would then display a different session.
            historyReturnDestination = showsConversation ? .home : self.destination
        }
        if destination == .search {
            if !showsSearch { searchReturnDestination = self.destination }
            hasVisitedSearch = true
        }
        if case .agentSpace(let id) = destination, activeAgentSpaceID != id {
            hasOpenedAgentSpaceDetail = false
        }
        self.destination = destination
        if destination == .conversation(.history) { hasOpenedHistoryDetail = true }
        if case .conversation(.agentSpace) = destination { hasOpenedAgentSpaceDetail = true }
        if !showsAgentSpace { hasOpenedAgentSpaceDetail = false }
        if destination == .history { hasVisitedHistory = true }
        if destination == .devices { hasVisitedDevices = true }
    }

    mutating func showScheduleDetail(_ id: String, identity: UUID) {
        select(.schedules)
        pendingScheduleDetail = ScheduleLink(id: id, identity: identity)
    }

    mutating func searchSourceUnavailable() {
        searchReturnDestination = .home
    }

    mutating func closeHistory() {
        guard destination == .history else { return }
        destination = historyReturnDestination
    }
    mutating func sessionRouteChanged(hasSession: Bool) {
        if !hasSession {
            conversationClosed()
        } else if destination == .home {
            // New tasks start at home. A retained session receiving its real ID
            // must not pull the user out of a different business destination.
            select(.conversation(.drawer))
        } else if case .agentSpace(let agentID) = destination {
            select(.conversation(.agentSpace(agentID)))
        }
    }
    mutating func cloudDetailClosed(hasDesktopSession: Bool) {
        // The drawer reuses the same route when a desktop session replaces a cloud task.
        // A desktop session retained behind a search result is only its backdrop.
        if conversationUsesDrawer && hasDesktopSession { return }
        conversationClosed()
    }
    mutating func conversationClosed() {
        guard showsConversation else { return }
        switch destination {
        case .conversation(.schedule), .conversation(.desktopSchedule): destination = .schedules
        case .conversation(.search): destination = .search
        case .conversation(.history): destination = .history
        case .conversation(.agentSpace(let agentID)): destination = .agentSpace(agentID)
        default: destination = .home
        }
    }
}

/// Tracks an in-sheet retained push to Agent Settings so tapping Back returns to
/// the originating Agent directory or picker instead of dismissing back to Home.
struct AgentSheetSettingsNavigationState<Context: Identifiable & Equatable>: Equatable {
    private(set) var activeContext: Context?
    private(set) var isPresented = false
    private(set) var isDetailPresented = false

    /// Keeps sheet chrome (detents, drag indicator, interactive dismiss lock)
    /// stable from initial push until the slide-out animation completes.
    var locksSheetPresentation: Bool {
        isPresented || activeContext != nil
    }

    /// The outer retained push handles root edge-swipe back only when settings
    /// overview is topmost; once a settings detail page is pushed, the detail
    /// page owns edge-swipe back.
    var allowsRootEdgeSwipeBack: Bool {
        isPresented && !isDetailPresented
    }

    mutating func present(_ context: Context) {
        if activeContext?.id != context.id {
            isDetailPresented = false
        }
        activeContext = context
        isPresented = true
    }

    mutating func setDetailPresented(_ presented: Bool) {
        guard isPresented else {
            isDetailPresented = false
            return
        }
        isDetailPresented = presented
    }

    mutating func dismiss() {
        isDetailPresented = false
        isPresented = false
    }

    mutating func finishDismissal() {
        guard !isPresented else { return }
        activeContext = nil
        isDetailPresented = false
    }

    mutating func reset() {
        activeContext = nil
        isPresented = false
        isDetailPresented = false
    }
}

enum AppDrawerGesturePolicy {
    static func reveal(width: CGFloat, isPresented: Bool, translation: CGFloat) -> CGFloat {
        guard width > 0 else { return 0 }
        return min(width, max(0, (isPresented ? width : 0) + translation))
    }

    static func targetIsPresented(width: CGFloat, isPresented: Bool, translation: CGFloat, velocity: CGFloat) -> Bool {
        guard width > 0 else { return false }
        let distance = reveal(width: width, isPresented: isPresented, translation: translation)
        // A decisive flick follows its final direction, including reversal mid-drag.
        if abs(velocity) >= 450 { return velocity > 0 }
        return distance > width * 0.5
    }

    static func isHorizontalDrag(x: CGFloat, y: CGFloat, opening: Bool) -> Bool {
        (opening ? x > 0 : x < 0) && abs(x) > abs(y) * 1.25
    }
}

/// Attachments survive peer navigation for the retained conversation, not every conversation ever opened.
/// Actual payloads stay out of saved navigation state and diagnostic logs.
enum AppConversationAttachmentScope {
    static func retainingCurrent<Value>(_ values: [String: Value], sessionID: String?) -> [String: Value] {
        guard let id = sessionID, let value = values[id] else { return [:] }
        return [id: value]
    }
}

/// Pure display formatting for the sidebar footer account identity badge.
enum DrawerAccountPresentation {
    static func resolvedDisplayName(profileDisplayName: String?, fallbackDisplayName: String) -> String {
        let trimmed = profileDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty else { return fallbackDisplayName }
        return trimmed.replacingOccurrences(
            of: #"^(\+?86[- ]?)?([0-9]{3})[0-9]{4}([0-9]{4})$"#,
            with: "$1$2****$3",
            options: .regularExpression
        )
    }

    /// Validates a remote avatar URL string so only HTTP(S) URLs with a host are loaded.
    static func validatedAvatarURL(from rawString: String?) -> URL? {
        let trimmed = rawString?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmed.isEmpty, let url = URL(string: trimmed) else { return nil }
        return validatedAvatarURL(url)
    }

    static func validatedAvatarURL(_ url: URL?) -> URL? {
        guard let url,
              let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http",
              let host = url.host,
              !host.isEmpty else {
            return nil
        }
        return url
    }

    static func resolvedAvatarURL(profileAvatarURL: URL?, fallbackAvatarURL: URL?) -> URL? {
        validatedAvatarURL(profileAvatarURL) ?? validatedAvatarURL(fallbackAvatarURL)
    }
}

/// Persists user-pinned Agent IDs per account owner and desktop device, preserving pin order.
final class DrawerAgentPinStore: ObservableObject {
    static let shared = DrawerAgentPinStore()
    @Published private(set) var revision = 0
    private let defaults: UserDefaults
    private let keyPrefix: String

    init(defaults: UserDefaults = .standard, keyPrefix: String = "drawer.pinnedAgents.v1") {
        self.defaults = defaults
        self.keyPrefix = keyPrefix
    }

    private func storageKey(ownerKey: String, deviceId: String) -> String {
        "\(keyPrefix).\(ownerKey).\(deviceId)"
    }

    func pinnedIDs(ownerKey: String, deviceId: String) -> [String] {
        guard !ownerKey.isEmpty, !deviceId.isEmpty else { return [] }
        let raw = defaults.stringArray(forKey: storageKey(ownerKey: ownerKey, deviceId: deviceId)) ?? []
        var seen = Set<String>()
        return raw.filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    func isPinned(_ agentId: String, ownerKey: String, deviceId: String) -> Bool {
        pinnedIDs(ownerKey: ownerKey, deviceId: deviceId).contains(agentId)
    }

    @discardableResult
    func togglePin(_ agentId: String, ownerKey: String, deviceId: String) -> Bool {
        let next = !isPinned(agentId, ownerKey: ownerKey, deviceId: deviceId)
        setPinned(agentId, pinned: next, ownerKey: ownerKey, deviceId: deviceId)
        return next
    }

    func setPinned(_ agentId: String, pinned: Bool, ownerKey: String, deviceId: String) {
        guard !ownerKey.isEmpty, !deviceId.isEmpty, !agentId.isEmpty else { return }
        var current = pinnedIDs(ownerKey: ownerKey, deviceId: deviceId)
        let had = current.contains(agentId)
        if pinned && !had {
            current.append(agentId)
        } else if !pinned && had {
            current.removeAll { $0 == agentId }
        } else {
            return
        }
        let key = storageKey(ownerKey: ownerKey, deviceId: deviceId)
        if current.isEmpty {
            defaults.removeObject(forKey: key)
        } else {
            defaults.set(current, forKey: key)
        }
        revision &+= 1
    }
}

struct DrawerAgentOrderItem: Equatable {
    let id: String
    let isMain: Bool
    var hasFailed: Bool = false
    var hasNeedsAttention: Bool = false
    let hasActiveRun: Bool
    let hasUnread: Bool
    let latestActivityDate: Date?
    let catalogIndex: Int
}

/// Separates execution liveness (`lastProgressAt`, for loading inactivity timeouts) from the
/// authoritative session timestamp (`displayUpdatedAt`, for Agent ordering, timeline bucketing,
/// and relative time labels) so historical backfill or streaming heartbeats cannot reorder Agents.
struct DrawerTaskActivity {
    let session: RemoteSessionSummary
    let lastProgressAt: Date?
    let displayUpdatedAt: Date?
    let isPendingExecution: Bool

    static func fallback(_ session: RemoteSessionSummary) -> Self {
        Self(
            session: session,
            lastProgressAt: nil,
            displayUpdatedAt: RemoteCommandDate.date(session.updatedAt),
            isPendingExecution: false
        )
    }
}

/// Adaptive drawer presentation tier for the Agent area based on how many Agents exist on the device.
/// Single-agent setups stay task-first without exposing Agent switching or settings chrome.
enum DrawerAgentsPresentationMode: Equatable {
    case hidden
    case multiDock

    static func resolve(agentCount: Int) -> Self {
        agentCount >= 2 ? .multiDock : .hidden
    }
}

/// Keeps drawer empty states steady across periodic background reconciles once initial sync has settled.
enum DrawerRecentListLoadingPolicy {
    static func showsInitialSkeleton(
        isLoading: Bool,
        hasLoaded: Bool,
        isAwaitingInitialSync: Bool
    ) -> Bool {
        if hasLoaded { return false }
        return isLoading || isAwaitingInitialSync
    }
}

/// Orders Agents for the compact drawer section:
/// 1) Explicitly pinned Agents (preserving user pin order)
/// 2) Default/main Agent
/// 3) Agents with unread failed/interrupted tasks
/// 4) Agents needing user input/approval
/// 5) Agents with unread completed tasks
/// 6) Agents with active running tasks
/// 7) Agents with recent task activity (newest first)
/// 8) Unused Agents in original catalog order
enum DrawerAgentOrderPolicy {
    static let defaultCollapsedLimit = 5
    static let directorySearchMinCount = 6

    static func orderedIDs(items: [DrawerAgentOrderItem], pinnedIDs: [String]) -> [String] {
        var pinRank: [String: Int] = [:]
        for (index, id) in pinnedIDs.enumerated() where pinRank[id] == nil {
            pinRank[id] = index
        }
        return items.sorted { lhs, rhs in
            let lPin = pinRank[lhs.id]
            let rPin = pinRank[rhs.id]
            if lPin != rPin {
                if let l = lPin, let r = rPin { return l < r }
                return lPin != nil
            }
            if lhs.isMain != rhs.isMain { return lhs.isMain }
            if lhs.hasFailed != rhs.hasFailed { return lhs.hasFailed }
            if lhs.hasNeedsAttention != rhs.hasNeedsAttention { return lhs.hasNeedsAttention }
            if lhs.hasUnread != rhs.hasUnread { return lhs.hasUnread }
            if lhs.hasActiveRun != rhs.hasActiveRun { return lhs.hasActiveRun }
            switch (lhs.latestActivityDate, rhs.latestActivityDate) {
            case let (l?, r?) where l != r:
                return l > r
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            default:
                return lhs.catalogIndex < rhs.catalogIndex
            }
        }.map(\.id)
    }

    static func visibleCount(totalCount: Int, pinnedCount: Int, limit: Int = defaultCollapsedLimit) -> Int {
        guard totalCount > 0 else { return 0 }
        return min(totalCount, max(limit, pinnedCount))
    }

    static func showsDirectoryHeaderAction(totalCount: Int, visibleCount: Int, hasRowActions: Bool) -> Bool {
        if totalCount > visibleCount { return true }
        return hasRowActions && totalCount >= 2
    }

    static func showsDirectorySearch(totalCount: Int) -> Bool {
        totalCount >= directorySearchMinCount
    }
}

enum AgentPickerSearchPolicy {
    static let minimumAgentCount = 5

    static func showsSearch(totalCount: Int) -> Bool {
        totalCount >= minimumAgentCount
    }
}

enum DrawerTimelineBucket: String, CaseIterable, Equatable, Hashable {
    case today
    case yesterday
    case twoToSevenDaysAgo
    case earlier

    var localizationKey: String {
        switch self {
        case .today: return "drawer.timeline.today"
        case .yesterday: return "drawer.timeline.yesterday"
        case .twoToSevenDaysAgo: return "drawer.timeline.twoToSevenDaysAgo"
        case .earlier: return "drawer.timeline.earlier"
        }
    }

    static func classify(
        updatedAt: Date?,
        isActive: Bool = false,
        now: Date = Date(),
        calendar: Calendar = .current
    ) -> Self {
        guard let date = updatedAt else {
            return isActive ? .today : .earlier
        }
        guard let daysAgo = calendar.dateComponents([.day], from: calendar.startOfDay(for: date),
                                                    to: calendar.startOfDay(for: now)).day else { return .earlier }
        switch daysAgo {
        case ...0: return .today
        case 1: return .yesterday
        case 2...7: return .twoToSevenDaysAgo
        default: return .earlier
        }
    }
}

enum DrawerRelativeTimeToken: Equatable {
    case justNow
    case minutes(Int)
    case hours(Int)
    case yesterday
    case days(Int)
    case monthDay(String)
    case yearMonthDay(String)

    static func resolve(from date: Date, now: Date = Date(), calendar: Calendar = .current) -> Self {
        let elapsed = now.timeIntervalSince(date)
        if elapsed < 60 { return .justNow }
        if elapsed < 3600 { return .minutes(max(1, Int(elapsed / 60))) }
        if calendar.isDate(date, inSameDayAs: now) {
            return .hours(max(1, Int(elapsed / 3600)))
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
           calendar.isDate(date, inSameDayAs: yesterday) {
            return .yesterday
        }
        let startNow = calendar.startOfDay(for: now)
        let startDate = calendar.startOfDay(for: date)
        let dayDelta = calendar.dateComponents([.day], from: startDate, to: startNow).day ?? 0
        if dayDelta >= 2 && dayDelta <= 6 {
            return .days(dayDelta)
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
            formatter.dateFormat = "MM/dd"
            return .monthDay(formatter.string(from: date))
        }
        formatter.dateFormat = "yy/MM/dd"
        return .yearMonthDay(formatter.string(from: date))
    }
}

/// Cleans mDNS `.local` suffixes for concise UI display without mutating device identifiers.
enum DrawerDeviceNameFormatter {
    static func compactDisplayName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > 6, trimmed.lowercased().hasSuffix(".local") else { return trimmed }
        let stripped = String(trimmed.dropLast(6)).trimmingCharacters(in: .whitespacesAndNewlines)
        return stripped.isEmpty ? trimmed : stripped
    }
}

/// Sidebar browsing scope, strictly decoupled from Home's new-task execution target.
enum DrawerTaskFilter: Equatable, Hashable {
    case all
    case cloud
    case allDesktops
    case desktop(String)
    case agent(deviceId: String, agentId: String)

    var includesCloud: Bool {
        switch self {
        case .all, .cloud: return true
        case .allDesktops, .desktop, .agent: return false
        }
    }

    var includesDesktop: Bool {
        switch self {
        case .all, .allDesktops, .desktop, .agent: return true
        case .cloud: return false
        }
    }

    /// Cloud has no multi-agent concept, so hide the Agent dock whenever the user narrows to Cloud.
    var showsAgentsSection: Bool { includesDesktop }

    var isDesktopSelected: Bool {
        switch self {
        case .allDesktops, .desktop, .agent: return true
        case .all, .cloud: return false
        }
    }

    var desktopDeviceID: String? {
        switch self {
        case .desktop(let id), .agent(let id, _): return id
        case .all, .cloud, .allDesktops: return nil
        }
    }

    var scopedAgent: (deviceId: String, agentId: String)? {
        if case .agent(let deviceId, let agentId) = self { return (deviceId, agentId) }
        return nil
    }

    /// True whenever the sidebar is narrowed away from the unified "All" timeline.
    var isFiltered: Bool { self != .all }

    /// Show subtle cloud/computer icons only when both sources are interleaved.
    var showsSourceIconInTimeline: Bool { self == .all }
}

enum DrawerTaskFilterPolicy {
    static func showsFilterBar(hasCloud: Bool, readableDeviceCount: Int) -> Bool {
        (hasCloud && readableDeviceCount >= 1) || readableDeviceCount >= 2
    }

    static func resolved(
        _ filter: DrawerTaskFilter,
        hasCloud: Bool,
        readableDevices: [RemoteDesktopDevice]
    ) -> DrawerTaskFilter {
        switch filter {
        case .all:
            return .all
        case .cloud:
            return hasCloud ? .cloud : .all
        case .allDesktops:
            return readableDevices.isEmpty ? .all : .allDesktops
        case .desktop(let deviceId):
            return readableDevices.contains(where: { $0.deviceId == deviceId }) ? filter : .all
        case .agent(let deviceId, _):
            return readableDevices.contains(where: { $0.deviceId == deviceId }) ? filter : .all
        }
    }

    static func desktopSelectionFilter(readableDevices: [RemoteDesktopDevice]) -> DrawerTaskFilter {
        readableDevices.count == 1 ? .desktop(readableDevices[0].deviceId) : .allDesktops
    }

    /// Picks which computer supplies the horizontal Agent dock when the drawer shows Agents.
    static func agentDevice(
        for filter: DrawerTaskFilter,
        preferredDeviceId: String?,
        readableDevices: [RemoteDesktopDevice]
    ) -> RemoteDesktopDevice? {
        guard filter.showsAgentsSection, !readableDevices.isEmpty else { return nil }
        if let explicitID = filter.desktopDeviceID {
            return readableDevices.first { $0.deviceId == explicitID }
        }
        if let preferredDeviceId,
           let preferred = readableDevices.first(where: { $0.deviceId == preferredDeviceId }) {
            return preferred
        }
        return readableDevices.first(where: { $0.isAvailableForHomeTask })
            ?? readableDevices.first(where: { $0.connectionStatus == "online" })
            ?? readableDevices.first
    }

    /// Computes the desktop `deviceId` scope that `RemoteSessionsViewModel` should maintain
    /// for the drawer's recent-sessions feed.
    /// - Strictly driven by the source-level funnel filter (never by an Agent scope), so
    ///   toggling `All ↔ Agent` never mutates or wipes the recent-sessions feed.
    /// - Normalized to `nil` (`.allReadable`) whenever there are `<= 1` readable computers,
    ///   since a single computer's recent sessions are identical to `.allReadable`.
    static func recentQueryDeviceId(
        for funnelFilter: DrawerTaskFilter,
        readableDevices: [RemoteDesktopDevice]
    ) -> String? {
        guard readableDevices.count > 1 else { return nil }
        if case .desktop(let deviceId) = funnelFilter,
           readableDevices.contains(where: { $0.deviceId == deviceId }) {
            return deviceId
        }
        return nil
    }
}

/// Single authoritative computer connection summary for the top "Connect Computer" drawer nav row.
enum DrawerComputerNavStatus: Equatable {
    case unconnected
    case singleOnline
    case singleSyncOnly
    case singleDisabled
    case singleOffline
    case multiOnline(onlineCount: Int, totalCount: Int)
    case multiOffline(totalCount: Int)

    static func resolve(devices: [RemoteDesktopDevice]) -> Self {
        guard !devices.isEmpty else { return .unconnected }
        if devices.count == 1, let device = devices.first {
            if !device.remoteEnabled || device.connectionBlockReason == "REMOTE_DISABLED" {
                return .singleDisabled
            }
            guard device.connectionStatus == "online" else { return .singleOffline }
            return device.isSyncOnly ? .singleSyncOnly : .singleOnline
        }
        let onlineCount = devices.filter { $0.connectionStatus == "online" }.count
        return onlineCount > 0
            ? .multiOnline(onlineCount: onlineCount, totalCount: devices.count)
            : .multiOffline(totalCount: devices.count)
    }
}

enum DrawerUnifiedTaskItem: Identifiable {
    case cloud(CloudTaskSummary, sortDate: Date?)
    case desktop(RemoteSessionSummary, sortDate: Date?)

    var id: String {
        switch self {
        case .cloud(let task, _): return "cloud/\(task.id)"
        case .desktop(let session, _): return "desktop/\(session.sessionId)"
        }
    }

    var sortDate: Date? {
        switch self {
        case .cloud(_, let date), .desktop(_, let date): return date
        }
    }

    var isCloud: Bool {
        if case .cloud = self { return true }
        return false
    }

    var tieBreakKey: String {
        switch self {
        case .cloud(let task, _): return task.id
        case .desktop(let session, _): return session.sessionId
        }
    }
}

enum DrawerUnifiedTimelineMerger {
    static func merge(
        cloudTasks: [CloudTaskSummary],
        desktopSessions: [RemoteSessionSummary],
        cloudDate: (CloudTaskSummary) -> Date?,
        desktopDate: (RemoteSessionSummary) -> Date?
    ) -> [DrawerUnifiedTaskItem] {
        var seenCloud = Set<String>()
        var seenDesktop = Set<String>()
        var items: [DrawerUnifiedTaskItem] = []
        items.reserveCapacity(cloudTasks.count + desktopSessions.count)

        for task in cloudTasks where seenCloud.insert(task.id).inserted {
            items.append(.cloud(task, sortDate: cloudDate(task)))
        }
        for session in desktopSessions where seenDesktop.insert(session.sessionId).inserted {
            items.append(.desktop(session, sortDate: desktopDate(session)))
        }

        return items.sorted { lhs, rhs in
            switch (lhs.sortDate, rhs.sortDate) {
            case let (l?, r?) where l != r:
                return l > r
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            default:
                if lhs.tieBreakKey != rhs.tieBreakKey { return lhs.tieBreakKey > rhs.tieBreakKey }
                return !lhs.isCloud && rhs.isCloud
            }
        }
    }
}

enum DrawerUnifiedPaginationPolicy {
    /// Advance whichever source's loaded tail is newer so merged history stays gap-free;
    /// when both tails are close (within 24h) or timestamps are missing, load both together.
    static func sourcesToLoadMore(
        cloudHasMore: Bool,
        cloudOldestDate: Date?,
        desktopHasMore: Bool,
        desktopOldestDate: Date?
    ) -> (loadCloud: Bool, loadDesktop: Bool) {
        switch (cloudHasMore, desktopHasMore) {
        case (false, false): return (false, false)
        case (true, false): return (true, false)
        case (false, true): return (false, true)
        case (true, true):
            guard let cloudOldest = cloudOldestDate, let desktopOldest = desktopOldestDate else {
                return (true, true)
            }
            let gap = abs(cloudOldest.timeIntervalSince(desktopOldest))
            if gap <= 86_400 { return (true, true) }
            return cloudOldest > desktopOldest ? (true, false) : (false, true)
        }
    }
}

enum TaskSearchScopeFilter: String, CaseIterable, Equatable, Hashable {
    case all
    case cloud
    case desktop
}

enum UnifiedSearchResultItem: Identifiable {
    case cloud(CloudTaskSummary, sortDate: Date?)
    case desktop(RemoteSessionSummary, sortDate: Date?)

    var id: String {
        switch self {
        case .cloud(let task, _): return "cloud/\(task.id)"
        case .desktop(let session, _): return "desktop/\(session.sessionId)"
        }
    }

    var sortDate: Date? {
        switch self {
        case .cloud(_, let date), .desktop(_, let date): return date
        }
    }

    var isCloud: Bool {
        if case .cloud = self { return true }
        return false
    }

    var tieBreakKey: String {
        switch self {
        case .cloud(let task, _): return task.id
        case .desktop(let session, _): return session.sessionId
        }
    }
}

enum UnifiedSearchMerger {
    static func merge(
        cloudTasks: [CloudTaskSummary],
        desktopSessions: [RemoteSessionSummary],
        scope: TaskSearchScopeFilter,
        cloudDate: (CloudTaskSummary) -> Date?,
        desktopDate: (RemoteSessionSummary) -> Date?
    ) -> [UnifiedSearchResultItem] {
        var items: [UnifiedSearchResultItem] = []
        if scope == .all || scope == .cloud {
            var seenCloud = Set<String>()
            for task in cloudTasks where seenCloud.insert(task.id).inserted {
                items.append(.cloud(task, sortDate: cloudDate(task)))
            }
        }
        if scope == .all || scope == .desktop {
            var seenDesktop = Set<String>()
            for session in desktopSessions where seenDesktop.insert(session.sessionId).inserted {
                items.append(.desktop(session, sortDate: desktopDate(session)))
            }
        }
        return items.sorted { lhs, rhs in
            switch (lhs.sortDate, rhs.sortDate) {
            case let (l?, r?) where l != r:
                return l > r
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            default:
                if lhs.tieBreakKey != rhs.tieBreakKey { return lhs.tieBreakKey > rhs.tieBreakKey }
                return !lhs.isCloud && rhs.isCloud
            }
        }
    }
}

/// A pre-cached cold-launch splash ad ready to display on frame 0 without blocking app entry.
struct ColdLaunchAd: Equatable, Identifiable {
    enum Creative: Equatable {
        case localImageFile(URL)
        case imageData(Data)
    }

    enum TapAction: Equatable {
        case openURL(URL)
        case providerHandled
    }

    let id: String
    let creative: Creative
    let displayDuration: TimeInterval
    let tapAction: TapAction?
    let allowsSkip: Bool
    let accessibilityLabel: String?

    init(
        id: String,
        creative: Creative,
        displayDuration: TimeInterval = 3,
        tapAction: TapAction? = nil,
        allowsSkip: Bool = true,
        accessibilityLabel: String? = nil
    ) {
        self.id = id
        self.creative = creative
        self.displayDuration = min(max(displayDuration, 1), 10)
        self.tapAction = tapAction
        self.allowsSkip = allowsSkip
        self.accessibilityLabel = accessibilityLabel
    }
}

enum ColdLaunchAdDismissReason: String, Equatable {
    case completed
    case skipped
    case clicked
    case renderFailed
}

/// Extension point for cold-launch-only splash ads.
///
/// Implementations must keep `readyColdLaunchAd()` fast and non-blocking (returning a locally
/// cached creative or `nil`) so the app enters Home immediately whenever no ad is ready.
/// Returning from background (warm launch) never invokes this slot.
protocol ColdLaunchAdProviding: AnyObject {
    func readyColdLaunchAd() -> ColdLaunchAd?
    func prefetchNextColdLaunchAd()
    func didPresentColdLaunchAd(_ ad: ColdLaunchAd)
    func didTapColdLaunchAd(_ ad: ColdLaunchAd)
    func didDismissColdLaunchAd(_ ad: ColdLaunchAd, reason: ColdLaunchAdDismissReason)
}

extension ColdLaunchAdProviding {
    func prefetchNextColdLaunchAd() {}
    func didPresentColdLaunchAd(_ ad: ColdLaunchAd) {}
    func didTapColdLaunchAd(_ ad: ColdLaunchAd) {}
    func didDismissColdLaunchAd(_ ad: ColdLaunchAd, reason: ColdLaunchAdDismissReason) {}
}

final class NoopColdLaunchAdProvider: ColdLaunchAdProviding {
    func readyColdLaunchAd() -> ColdLaunchAd? { nil }
}

/// Process-wide registration point for an optional cold-launch splash ad provider.
/// Public builds default to `NoopColdLaunchAdProvider`; internal builds may register
/// a concrete provider during app startup before the root view mounts.
final class ColdLaunchAdRegistry {
    static let shared = ColdLaunchAdRegistry()

    private let lock = NSLock()
    private var registeredProvider: ColdLaunchAdProviding

    init(provider: ColdLaunchAdProviding = NoopColdLaunchAdProvider()) {
        registeredProvider = provider
    }

    var provider: ColdLaunchAdProviding {
        lock.lock()
        defer { lock.unlock() }
        return registeredProvider
    }

    func register(_ provider: ColdLaunchAdProviding) {
        lock.lock()
        registeredProvider = provider
        lock.unlock()
    }

    func reset() {
        register(NoopColdLaunchAdProvider())
    }
}

/// Guarantees that the cold-launch splash ad slot is evaluated at most once per app process.
final class ColdLaunchAdGate {
    static let process = ColdLaunchAdGate()

    private let lock = NSLock()
    private var hasConsumedColdLaunch = false

    func claimColdLaunchSlot() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !hasConsumedColdLaunch else { return false }
        hasConsumedColdLaunch = true
        return true
    }
}

/// Owns cold-launch splash ad state, countdown, and idempotent lifecycle reporting.
final class ColdLaunchAdCoordinator: ObservableObject {
    @Published private(set) var activeAd: ColdLaunchAd?
    @Published private(set) var remainingSeconds: Int = 0

    var isPresenting: Bool { activeAd != nil }

    private let provider: ColdLaunchAdProviding
    private let startsCountdownTimer: Bool
    private var hasRecordedPresentation = false
    private var hasTriggeredPrefetch = false
    private var countdownTimer: AnyCancellable?

    init(
        provider: ColdLaunchAdProviding = ColdLaunchAdRegistry.shared.provider,
        gate: ColdLaunchAdGate = .process,
        isColdLaunchEligible: Bool,
        validateCreative: (ColdLaunchAd) -> Bool = { _ in true },
        startsCountdownTimer: Bool = true
    ) {
        self.provider = provider
        self.startsCountdownTimer = startsCountdownTimer

        guard gate.claimColdLaunchSlot(), isColdLaunchEligible else { return }
        guard let candidate = provider.readyColdLaunchAd() else { return }
        guard validateCreative(candidate) else {
            provider.didDismissColdLaunchAd(candidate, reason: .renderFailed)
            return
        }
        activeAd = candidate
        remainingSeconds = max(1, Int(ceil(candidate.displayDuration)))
    }

    deinit {
        stopCountdown()
    }

    func markPresentedIfNeeded() {
        guard let ad = activeAd, !hasRecordedPresentation else { return }
        hasRecordedPresentation = true
        provider.didPresentColdLaunchAd(ad)
        startCountdownIfNeeded()
    }

    func tick() {
        guard activeAd != nil else {
            stopCountdown()
            return
        }
        if remainingSeconds <= 1 {
            remainingSeconds = 0
            dismiss(reason: .completed)
        } else {
            remainingSeconds -= 1
        }
    }

    func skip() {
        guard let ad = activeAd, ad.allowsSkip else { return }
        dismiss(reason: .skipped)
    }

    @discardableResult
    func handleTap() -> URL? {
        guard let ad = activeAd, let tapAction = ad.tapAction else { return nil }
        provider.didTapColdLaunchAd(ad)
        dismiss(reason: .clicked)
        if case .openURL(let url) = tapAction {
            return url
        }
        return nil
    }

    func dismiss(reason: ColdLaunchAdDismissReason) {
        guard let ad = activeAd else { return }
        stopCountdown()
        activeAd = nil
        remainingSeconds = 0
        provider.didDismissColdLaunchAd(ad, reason: reason)
        prefetchNextIfNeeded()
    }

    func prefetchNextIfNeeded() {
        guard !hasTriggeredPrefetch else { return }
        hasTriggeredPrefetch = true
        provider.prefetchNextColdLaunchAd()
    }

    private func startCountdownIfNeeded() {
        guard startsCountdownTimer, countdownTimer == nil, activeAd != nil else { return }
        countdownTimer = Timer.publish(every: 1, on: .main, in: .common)
            .autoconnect()
            .sink { [weak self] _ in
                self?.tick()
            }
    }

    private func stopCountdown() {
        countdownTimer?.cancel()
        countdownTimer = nil
    }
}
