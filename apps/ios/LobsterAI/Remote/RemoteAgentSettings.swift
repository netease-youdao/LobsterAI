import Foundation
import Combine
import os.log

enum RemoteAgentSettingsSection: String, CaseIterable, Codable, Identifiable {
    case model, collaboration, identity, memory, userProfile
    var id: String { rawValue }
    var title: String {
        switch self {
        case .model: return "模型"
        case .collaboration: return "协作"
        case .identity: return "助手身份"
        case .memory: return "助手记忆"
        case .userProfile: return "关于你"
        }
    }
}

struct RemoteAgentSettingsCapabilities: Decodable {
    struct Binding: Decodable, Equatable { let id: String; let version: String; let accountEpoch: String }
    struct Permission: Decodable, Equatable {
        let readable: Bool
        let directEditable: Bool?
        let conversationEditable: Bool?
        let readReason: String?

    }
    let deviceId: String
    let agentId: String
    let schemaVersion: Int
    let supported: Bool
    let online: Bool
    let sharedOnDevice: Bool
    let binding: Binding?
    let sections: [String: Permission]
    let serverTime: String

    var availabilityFailure: RemoteAgentSettingsFailure? {
        if !supported { return RemoteAgentSettingsFailure(reason: "DESKTOP_SETTINGS_UNSUPPORTED") }
        if !online { return RemoteAgentSettingsFailure(reason: "DEVICE_OFFLINE") }
        return nil
    }
}

struct RemoteAgentSettingsRead: Encodable {
    let schemaVersion = 1
    let operationId: String
    let type = "read"
    let section: RemoteAgentSettingsSection
    let bindingId: String
    let bindingVersion: String
    let accountEpoch: String
    let issuedAt: String
    let expiresAt: String
}

struct RemoteAgentSettingsUpdate: Encodable {
    enum Value: Encodable {
        struct Collaborator: Encodable, Hashable { let agentId: String; let agentVersion: String }
        case model(ref: String, version: String, thinkingLevel: String?)
        case collaboration([Collaborator])

        var section: RemoteAgentSettingsSection {
            switch self {
            case .model: return .model
            case .collaboration: return .collaboration
            }
        }

        private enum CodingKeys: String, CodingKey { case modelRef, modelVersion, thinkingLevel, selected }
        func encode(to encoder: Encoder) throws {
            var fields = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case let .model(ref, version, thinkingLevel):
                try fields.encode(ref, forKey: .modelRef)
                try fields.encode(version, forKey: .modelVersion)
                try fields.encode(thinkingLevel, forKey: .thinkingLevel)
            case .collaboration(let selected):
                try fields.encode(selected, forKey: .selected)
            }
        }
    }
    let schemaVersion = 1
    let type = "update"
    let operationId: String
    let section: RemoteAgentSettingsSection
    let bindingId: String
    let bindingVersion: String
    let accountEpoch: String
    let expectedRevision: String
    let value: Value
    let issuedAt: String
    let expiresAt: String
}

struct RemoteAgentSettingsOperation: Decodable {
    struct Value: Decodable {
        struct Agent: Decodable { let agentId: String; let agentVersion: String; let name: String?; let icon: String? }
        let text: String?
        let modelRef: String?
        let modelVersion: String?
        let thinkingLevel: String?
        let inherited: Bool?
        let selectionState: String?
        let selected: [Agent]?
        let candidates: [Agent]?
        let requiresLocalCleanup: Bool?
    }
    struct Content: Decodable {
        let revision: String
        let value: Value?
        let effect: String?
        let documentState: String?
        let sourceUpdatedAt: String?
        let readAt: String?
        let expiresAt: String?
    }
    struct Failure: Decodable { let reason: String? }
    let operationId: String
    let type: String
    let section: String
    let status: String
    let pollAfterMs: Int?
    let result: Content?
    let error: Failure?
    let resultExpired: Bool?
    let resultUnavailableReason: String?
}

struct RemoteAgentSettingsReader {
    let capabilities: (@escaping (Result<RemoteAgentSettingsCapabilities, Error>) -> Void) -> Void
    let read: (RemoteAgentSettingsRead, @escaping (Result<RemoteAgentSettingsOperation, Error>) -> Void) -> Void
    let operation: (String, @escaping (Result<RemoteAgentSettingsOperation, Error>) -> Void) -> Void
    var update: ((RemoteAgentSettingsUpdate, @escaping (Result<RemoteAgentSettingsOperation, Error>) -> Void) -> Void)? = nil

    // One reader belongs to one settings page, account and target. Reusing a
    // rejection must not restart its wait or replay a write.
    fileprivate func respectingRetryAfter() -> Self {
        var paused: RemoteAgentSettingsFailure?
        func observed<T>(_ reply: @escaping (Result<T, Error>) -> Void) -> (Result<T, Error>) -> Void {
            { result in
                if case .failure(let failure as RemoteAgentSettingsFailure) = result,
                   failure.remainingDelay > (paused?.remainingDelay ?? 0) {
                    paused = failure
                }
                reply(result)
            }
        }
        func perform<T>(_ reply: @escaping (Result<T, Error>) -> Void,
                        _ read: (@escaping (Result<T, Error>) -> Void) -> Void) {
            if let paused, paused.remainingDelay > 0 { reply(.failure(paused)); return }
            read(observed(reply))
        }
        // A submission error may delay receipt checks. Never schedule the submission itself.
        return Self(capabilities: { perform($0, capabilities) },
                    read: { request, reply in perform(reply) { read(request, $0) } },
                    operation: { id, reply in perform(reply) { operation(id, $0) } },
                    update: update.map { submit in { request, reply in submit(request, observed(reply)) } })
    }
}

struct RemoteAgentSettingsFailure: LocalizedError {
    let reason: String
    let httpStatus: Int?
    private let retryAt: TimeInterval?
    fileprivate var remainingDelay: TimeInterval {
        retryAt.map { max(0, $0 - ProcessInfo.processInfo.systemUptime) } ?? 0
    }

    init(reason: String, httpStatus: Int? = nil, retryAfterMs: Int? = nil) {
        retryAt = retryAfterMs.map { ProcessInfo.processInfo.systemUptime + Double($0) / 1000 }
        self.reason = (httpStatus == 408 || httpStatus == 504) ? "TIMEOUT" : reason
        self.httpStatus = httpStatus
    }
    // Older nodes may return the business code without a structured reason.
    // Only map codes defined for settings and never surface backend diagnostics.
    init(status: Int, code: Int, reason: String?, retryAfterMs: Int? = nil) {
        if status == 429 || code == 47011 {
            self.init(reason: "SETTINGS_RATE_LIMITED", httpStatus: status, retryAfterMs: retryAfterMs ?? 1000)
            return
        }
        if (500...599).contains(status) {
            self.init(reason: "SETTINGS_UNAVAILABLE", httpStatus: status, retryAfterMs: retryAfterMs)
            return
        }
        let fallback: String
        switch code {
        case 47001: fallback = "DEVICE_OFFLINE"
        case 47017: fallback = "DESKTOP_SETTINGS_UNSUPPORTED"
        case 47028: fallback = "AGENT_UNAVAILABLE"
        case 47201: fallback = "LOCAL_AUTHORIZATION_REQUIRED"
        case 47202: fallback = "SETTINGS_ACCESS_REVOKED"
        default: fallback = "UNKNOWN"
        }
        let resolved = reason?.isEmpty == false ? reason ?? fallback : fallback
        self.init(reason: resolved == "CAPABILITY_UNSUPPORTED" ? "DESKTOP_SETTINGS_UNSUPPORTED" : resolved,
                  httpStatus: status)
    }
    var errorDescription: String? { Self.message(reason) }
    var title: String {
        switch reason {
        case "AGENT_UNAVAILABLE": return L10n.source("Agent 信息暂不可用")
        case "SERVER_SETTINGS_UNAVAILABLE": return L10n.source("设置同步尚未开放")
        case "SETTINGS_UNAVAILABLE": return L10n.source("服务暂时不可用。")
        case "DESKTOP_SETTINGS_UNSUPPORTED": return L10n.source("电脑端尚未就绪")
        case "CONNECTION_NOT_READY", "DEVICE_OFFLINE": return L10n.source("等待电脑连接")
        case "LOCAL_AUTHORIZATION_REQUIRED": return L10n.text("remote.settings.authorization.title")
        case "SETTINGS_ACCESS_REVOKED": return L10n.text("remote.settings.revoked.title")
        default: return L10n.source("暂时无法读取")
        }
    }
    static func message(_ reason: String?) -> String {
        switch reason {
        case "AGENT_UNAVAILABLE": return RemoteInputPreparationFailure.message(for: reason)
        case "LOCAL_AUTHORIZATION_REQUIRED": return L10n.text("remote.settings.authorization.message")
        case "SETTINGS_ACCESS_REVOKED": return L10n.text("remote.settings.revoked.message")
        case "SETTINGS_UNAVAILABLE": return L10n.source("远程服务暂时不可用，请稍后重试。")
        case "SERVER_SETTINGS_UNAVAILABLE":
            return L10n.source("当前服务尚未开放设置同步。你仍可在电脑端查看，服务就绪后再刷新。")
        case "DESKTOP_SETTINGS_UNSUPPORTED":
            return L10n.source("这台电脑尚未启用设置同步。请在电脑端更新并重新连接。")
        case "CONNECTION_NOT_READY":
            return L10n.source("正在连接电脑。请稍后刷新，或返回首页检查连接状态。")
        case "CAPABILITY_UNSUPPORTED":
            return L10n.source("设置同步暂不可用，请在电脑端查看。")
        case "DEVICE_OFFLINE": return L10n.source("电脑已离线，请连接电脑后重试。")
        case "SETTINGS_RATE_LIMITED": return L10n.source("读取过于频繁，请稍后重试。")
        case "AGENT_BUSY", "SETTINGS_OPERATION_PENDING": return L10n.source("电脑正在处理其他操作，请稍后重试。")
        case "LOCAL_ACTION_REQUIRED", "LOCAL_CLEANUP_REQUIRED": return L10n.source("此项设置需要在电脑端查看或处理。")
        case "SETTINGS_CONTENT_TOO_LARGE": return L10n.source("内容较长，请在电脑端查看。")
        case "SETTINGS_REVISION_CONFLICT": return L10n.source("设置已在电脑端更新，请刷新后再保存。")
        case "EXPIRED": return L10n.source("内容已过期，请刷新查看。")
        case "TIMEOUT": return L10n.source("读取超时，请确认电脑在线后重试。")
        default: return L10n.source("暂时无法读取设置，请稍后重试。")
        }
    }
}

/// A page-scoped reader with strictly in-memory prefetching.
/// No document, binding, or operation is persisted; everything clears on page exit,
/// backgrounding, expiry, or binding/permission revocation.
final class RemoteAgentSettingsStore: ObservableObject {
    private struct CachedEntry {
        let content: RemoteAgentSettingsOperation.Content
        let permission: RemoteAgentSettingsCapabilities.Permission
        let binding: RemoteAgentSettingsCapabilities.Binding
        let sharedOnDevice: Bool
        let expiresAtUptime: TimeInterval
    }

    @Published private(set) var content: RemoteAgentSettingsOperation.Content?
    @Published private(set) var permission: RemoteAgentSettingsCapabilities.Permission?
    @Published private(set) var savingSection: RemoteAgentSettingsSection?
    var isSaving: Bool { savingSection != nil }
    @Published private(set) var saveMessage: String?
    @Published private(set) var saveNeedsCheck = false
    @Published private(set) var isLoading = false
    @Published private(set) var isWaitingForAccess = false
    @Published private(set) var message: String?
    @Published private(set) var statusTitle = L10n.source("暂时无法读取")
    @Published private(set) var unavailableAgentMessage: String?
    @Published private(set) var sharedOnDevice = false
    @Published private(set) var cachedContents: [RemoteAgentSettingsSection: RemoteAgentSettingsOperation.Content] = [:]
    @Published private(set) var isPrefetching = false

    private enum SavedSectionRefresh { case reading, retrying, failed }
    @Published private var savedSectionRefresh: SavedSectionRefresh?

    var refreshingSavedSection: RemoteAgentSettingsSection? {
        savedSectionRefresh == nil ? nil : activeSection
    }
    var canRetrySavedRefresh: Bool { savedSectionRefresh == .failed }

    private let accessRetryDelays: [TimeInterval]
    private let accessRecheckInterval: TimeInterval
    private let reader: RemoteAgentSettingsReader?
    private let deviceID: String
    private let agentID: String

    /// Incremented on full wipe (`clear()`), invalidating all in-flight operations, cache, and timers.
    private var sessionGeneration = 0
    /// Incremented whenever the active foreground section changes or resets.
    private var foregroundGeneration = 0
    private var refreshInterruptedPrefetch = false

    private var scheduled: DispatchWorkItem?
    private var timeout: DispatchWorkItem?
    private var accessCheck: DispatchWorkItem?
    private var accessCheckID: UUID?
    private var analyticsSave: AnalyticsUserAction?
    private var savePoll: DispatchWorkItem?
    private var saveTimeout: DispatchWorkItem?
    private var pendingUpdates: [RemoteAgentSettingsSection: String] = [:]
    private var readBinding: RemoteAgentSettingsCapabilities.Binding?
    private var deferredSavedSection: RemoteAgentSettingsSection?
    private var activeSection: RemoteAgentSettingsSection?

    // Page-scoped in-memory prefetch state (cleared on `clear()`).
    private var sectionCache: [RemoteAgentSettingsSection: CachedEntry] = [:]
    private var expiryTimers: [RemoteAgentSettingsSection: DispatchWorkItem] = [:]
    private var cachedCapabilities: RemoteAgentSettingsCapabilities?
    private var cachedCapabilitiesClock: (serverTime: Date, uptime: TimeInterval)?
    private var capabilitiesRequestID: UUID?
    private var capabilitiesWaitingForAccess = false
    private var capabilitiesRetryWork: DispatchWorkItem?
    private var pendingPrefetchQueue: [RemoteAgentSettingsSection] = []
    private var inFlightPrefetch: RemoteAgentSettingsRead?
    private var inFlightPrefetchSection: RemoteAgentSettingsSection? { inFlightPrefetch?.section }
    private var inFlightPrefetchPoll: DispatchWorkItem?
    private var prefetchTimeout: DispatchWorkItem?

    func canSave(_ section: RemoteAgentSettingsSection) -> Bool {
        reader?.update != nil && (section == .model || section == .collaboration) &&
            permission?.directEditable == true && content != nil && pendingUpdates[section] == nil && !saveNeedsCheck &&
            (section != .collaboration || content?.value?.requiresLocalCleanup != true)
    }

    init(deviceID: String, agentID: String, reader: RemoteAgentSettingsReader?,
         accessRetryDelays: [TimeInterval] = [1, 2, 3, 5, 8], accessRecheckInterval: TimeInterval = 15) {
        self.accessRecheckInterval = accessRecheckInterval
        self.accessRetryDelays = accessRetryDelays
        self.deviceID = deviceID; self.agentID = agentID; self.reader = reader?.respectingRetryAfter()
    }

    /// Wipes all active state, prefetched entries, cached capabilities, and timers.
    func clear() {
        deferredSavedSection = nil
        savedSectionRefresh = nil
        analyticsSave = nil
        sessionGeneration += 1
        foregroundGeneration += 1
        scheduled?.cancel(); scheduled = nil
        timeout?.cancel(); timeout = nil
        resetReadCache()
        savePoll?.cancel(); savePoll = nil
        saveTimeout?.cancel(); saveTimeout = nil
        savingSection = nil; saveMessage = nil; saveNeedsCheck = false; readBinding = nil
        permission = nil
        unavailableAgentMessage = nil
        content = nil; message = nil; isLoading = false; isWaitingForAccess = false; sharedOnDevice = false
        activeSection = nil
    }

    // A fresh capability check may replace the binding for every section. Retire
    // old reads without touching a pending update or its original operation ID.
    private func resetReadCache() {
        accessCheck?.cancel(); accessCheck = nil
        accessCheckID = nil
        capabilitiesRetryWork?.cancel(); capabilitiesRetryWork = nil
        capabilitiesRequestID = nil
        capabilitiesWaitingForAccess = false
        pauseBackgroundPrefetch()
        expiryTimers.values.forEach { $0.cancel() }
        expiryTimers.removeAll()
        sectionCache.removeAll()
        cachedContents.removeAll()
        cachedCapabilities = nil
        cachedCapabilitiesClock = nil
    }

    /// Leaves the currently displayed section back to overview while keeping valid in-memory
    /// prefetched snapshots (still bounded by server expiry and 15s revocation checks).
    func closeActiveSection() {
        savedSectionRefresh = nil
        foregroundGeneration += 1
        scheduled?.cancel(); scheduled = nil
        timeout?.cancel(); timeout = nil
        activeSection = nil
        content = nil
        permission = nil
        message = nil
        isLoading = false
        isWaitingForAccess = false
        if !isSaving {
            saveMessage = nil
            saveNeedsCheck = false
        }
        if let section = deferredSavedSection {
            deferredSavedSection = nil
            refreshSavedSection(section)
        } else {
            pumpPrefetchQueue()
        }
    }

    /// Starts priority in-memory prefetching when entering the settings overview.
    func prefetch(order: [RemoteAgentSettingsSection] = [.model, .collaboration, .identity, .memory, .userProfile]) {
        guard reader != nil, !isSaving else { return }
        var added = false
        for section in order {
            guard validCachedEntry(for: section) == nil,
                  inFlightPrefetchSection != section,
                  !pendingPrefetchQueue.contains(section) else { continue }
            pendingPrefetchQueue.append(section)
            added = true
        }
        guard added || !pendingPrefetchQueue.isEmpty else { return }
        if cachedCapabilities != nil {
            pumpPrefetchQueue()
        } else if capabilitiesRequestID == nil {
            fetchCapabilities(for: nil, session: sessionGeneration, foreground: nil, attempt: 0)
        }
    }

    /// Removes a specific cached entry (e.g. when a conversation edit produced a newer revision).
    func invalidateCachedSection(_ section: RemoteAgentSettingsSection) {
        sectionCache.removeValue(forKey: section)
        cachedContents.removeValue(forKey: section)
        expiryTimers.removeValue(forKey: section)?.cancel()
    }

    func load(_ section: RemoteAgentSettingsSection, bypassCache: Bool = false) {
        resetForeground()
        activeSection = section
        guard reader != nil else {
            failForeground(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY"))
            return
        }
        if let operationID = pendingUpdates[section] {
            guard savingSection != section else { return }
            pauseBackgroundPrefetch()
            beginSave(section, resuming: true)
            pollUpdate(operationID, section: section, session: sessionGeneration,
                       deadline: ProcessInfo.processInfo.systemUptime + 65)
            return
        }
        if !bypassCache, let cached = validCachedEntry(for: section) {
            record("read_cache_hit")
            content = cached.content
            permission = cached.permission
            readBinding = cached.binding
            sharedOnDevice = cached.sharedOnDevice
            isLoading = false
            isWaitingForAccess = false
            ensureAccessRecheckRunning(binding: cached.binding, session: sessionGeneration)
            return
        }

        // The desktop can still be finishing a read after its local callbacks are retired.
        refreshInterruptedPrefetch = bypassCache && inFlightPrefetch != nil
        if bypassCache { resetReadCache() }

        record("read_started")
        isLoading = true
        let session = sessionGeneration
        let foreground = foregroundGeneration
        armForegroundTimeout(session: session, foreground: foreground)

        // If prefetch is already reading this exact section, join it instead of duplicating work.
        if !bypassCache, inFlightPrefetchSection == section {
            return
        }

        // Remove from background queue so prefetch doesn't duplicate this foreground read.
        pendingPrefetchQueue.removeAll { $0 == section }

        if !bypassCache, let caps = cachedCapabilities, let clock = cachedCapabilitiesClock,
           let binding = caps.binding, let perm = caps.sections[section.rawValue], perm.readable {
            isWaitingForAccess = false
            permission = perm
            readBinding = binding
            sharedOnDevice = caps.sharedOnDevice
            submitForegroundRead(section: section, binding: binding, clock: clock,
                                 session: session, foreground: foreground, busyRetriesLeft: inFlightPrefetchSection != nil ? 2 : 0)
            return
        }

        if capabilitiesRequestID != nil && !bypassCache {
            isWaitingForAccess = capabilitiesWaitingForAccess
            return
        }

        fetchCapabilities(for: section, session: session, foreground: foreground, attempt: 0)
    }

    private func resetForeground() {
        savedSectionRefresh = nil
        foregroundGeneration += 1
        scheduled?.cancel(); scheduled = nil
        timeout?.cancel(); timeout = nil
        content = nil
        permission = nil
        message = nil
        isLoading = false
        isWaitingForAccess = false
        if !isSaving {
            saveMessage = nil
            saveNeedsCheck = false
        }
    }

    private func armForegroundTimeout(session: Int, foreground: Int) {
        timeout?.cancel()
        let deadline = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session,
                  self.foregroundGeneration == foreground else { return }
            self.failForeground(RemoteAgentSettingsFailure(reason: "TIMEOUT"))
        }
        timeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 65, execute: deadline)
    }

    private func pauseBackgroundPrefetch() {
        pendingPrefetchQueue.removeAll()
        inFlightPrefetchPoll?.cancel(); inFlightPrefetchPoll = nil
        prefetchTimeout?.cancel(); prefetchTimeout = nil
        inFlightPrefetch = nil
        isPrefetching = false
    }

    private func validCachedEntry(for section: RemoteAgentSettingsSection) -> CachedEntry? {
        guard let entry = sectionCache[section] else { return nil }
        guard ProcessInfo.processInfo.systemUptime < entry.expiresAtUptime else {
            invalidateCachedSection(section)
            return nil
        }
        return entry
    }

    private func fetchCapabilities(for targetSection: RemoteAgentSettingsSection?, session: Int, foreground: Int?, attempt: Int) {
        guard sessionGeneration == session, let reader else { return }
        if let foreground, foregroundGeneration != foreground { return }
        capabilitiesRetryWork?.cancel()
        capabilitiesRetryWork = nil
        let requestID = UUID()
        capabilitiesRequestID = requestID
        reader.capabilities { [weak self] response in
            DispatchQueue.main.async {
                guard let self = self, self.sessionGeneration == session,
                      self.capabilitiesRequestID == requestID else { return }
                let active = self.activeSection
                let activeFG = self.isLoading ? self.foregroundGeneration : nil
                switch response {
                case .failure(let error):
                    self.retryCapabilitiesAccess(error, targetSection: active ?? targetSection,
                                                 session: session, foreground: activeFG, attempt: attempt)
                case .success(let capabilities):
                    guard capabilities.schemaVersion == 1, capabilities.deviceId == self.deviceID,
                          capabilities.agentId == self.agentID else {
                        self.finishCapabilitiesFailure(nil, session: session, foreground: activeFG)
                        return
                    }
                    if let failure = capabilities.availabilityFailure {
                        self.finishCapabilitiesFailure(failure, session: session, foreground: activeFG)
                        return
                    }

                    // A partial grant may allow collaboration but not the first (model) section.
                    let readablePrefetch = self.pendingPrefetchQueue.first { capabilities.sections[$0.rawValue]?.readable == true }
                    let checkSection = active ?? targetSection ?? readablePrefetch ?? self.pendingPrefetchQueue.first
                    let checkPermission = checkSection.flatMap { capabilities.sections[$0.rawValue] }
                    let anyReadable = capabilities.sections.values.contains { $0.readable }
                    let readableOK = checkSection != nil ? (checkPermission?.readable == true) : anyReadable
                    guard let binding = capabilities.binding, readableOK else {
                        let reason = checkPermission?.readReason ?? "LOCAL_AUTHORIZATION_REQUIRED"
                        if capabilities.binding != nil && reason == "SETTINGS_ACCESS_REVOKED" {
                            self.finishCapabilitiesFailure(RemoteAgentSettingsFailure(reason: reason), session: session, foreground: activeFG)
                            return
                        }
                        self.retryCapabilitiesAccess(RemoteAgentSettingsFailure(reason: reason),
                                                     targetSection: active ?? targetSection,
                                                     session: session, foreground: activeFG, attempt: attempt)
                        return
                    }
                    guard let now = Self.date(capabilities.serverTime) else {
                        self.finishCapabilitiesFailure(nil, session: session, foreground: activeFG)
                        return
                    }

                    self.capabilitiesRequestID = nil
                    self.capabilitiesWaitingForAccess = false
                    self.isWaitingForAccess = false
                    self.unavailableAgentMessage = nil
                    self.cachedCapabilities = capabilities
                    let clock = (serverTime: now, uptime: ProcessInfo.processInfo.systemUptime)
                    self.cachedCapabilitiesClock = clock
                    self.readBinding = binding
                    self.sharedOnDevice = capabilities.sharedOnDevice
                    self.ensureAccessRecheckRunning(binding: binding, session: session)

                    if let active = self.activeSection, self.isLoading {
                        guard let perm = capabilities.sections[active.rawValue], perm.readable else {
                            let reason = capabilities.sections[active.rawValue]?.readReason ?? "LOCAL_AUTHORIZATION_REQUIRED"
                            self.failForeground(RemoteAgentSettingsFailure(reason: reason))
                            return
                        }
                        self.permission = perm
                        let mayBeBusy = self.inFlightPrefetch != nil || self.refreshInterruptedPrefetch
                        self.submitForegroundRead(section: active, binding: binding, clock: clock,
                                                  session: session, foreground: self.foregroundGeneration,
                                                  busyRetriesLeft: mayBeBusy ? 2 : 0)
                    } else {
                        self.pumpPrefetchQueue()
                    }
                }
            }
        }
    }

    private func retryCapabilitiesAccess(_ error: Error, targetSection: RemoteAgentSettingsSection?,
                                         session: Int, foreground: Int?, attempt: Int) {
        let reason = (error as? RemoteAgentSettingsFailure)?.reason
        let waiting = ["LOCAL_AUTHORIZATION_REQUIRED", "SETTINGS_ACCESS_REVOKED", "CONNECTION_NOT_READY"].contains(reason ?? "")
        guard waiting, attempt < accessRetryDelays.count else {
            finishCapabilitiesFailure(error, session: session, foreground: foreground)
            return
        }
        capabilitiesWaitingForAccess = true
        if activeSection != nil && isLoading {
            isWaitingForAccess = true
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session else { return }
            self.fetchCapabilities(for: self.activeSection ?? targetSection,
                                   session: session,
                                   foreground: self.isLoading ? self.foregroundGeneration : nil,
                                   attempt: attempt + 1)
        }
        capabilitiesRetryWork?.cancel()
        capabilitiesRetryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + accessRetryDelays[attempt], execute: work)
    }

    private func finishCapabilitiesFailure(_ error: Error?, session: Int, foreground: Int?) {
        capabilitiesRequestID = nil
        capabilitiesWaitingForAccess = false
        pendingPrefetchQueue.removeAll()
        isPrefetching = false
        if (error as? RemoteAgentSettingsFailure)?.reason == "AGENT_UNAVAILABLE"
            || (activeSection != nil && isLoading && (foreground == nil || foreground == foregroundGeneration)) {
            failForeground(error)
        }
    }

    private func makeReadRequest(section: RemoteAgentSettingsSection,
                                 binding: RemoteAgentSettingsCapabilities.Binding,
                                 clock: (serverTime: Date, uptime: TimeInterval)) -> RemoteAgentSettingsRead {
        let elapsed = max(0, ProcessInfo.processInfo.systemUptime - clock.uptime)
        let now = clock.serverTime.addingTimeInterval(elapsed)
        let formatter = ISO8601DateFormatter()
        return RemoteAgentSettingsRead(
            operationId: UUID().uuidString.lowercased(),
            section: section,
            bindingId: binding.id,
            bindingVersion: binding.version,
            accountEpoch: binding.accountEpoch,
            issuedAt: formatter.string(from: now),
            expiresAt: formatter.string(from: now.addingTimeInterval(60))
        )
    }

    // MARK: - Foreground Read

    private func submitForegroundRead(section: RemoteAgentSettingsSection,
                                      binding: RemoteAgentSettingsCapabilities.Binding,
                                      clock: (serverTime: Date, uptime: TimeInterval),
                                      session: Int, foreground: Int, busyRetriesLeft: Int) {
        guard sessionGeneration == session, foregroundGeneration == foreground, let reader else { return }
        let request = makeReadRequest(section: section, binding: binding, clock: clock)
        reader.read(request) { [weak self] response in
            DispatchQueue.main.async {
                self?.receiveForeground(response, request: request, binding: binding, clock: clock,
                                        session: session, foreground: foreground, busyRetriesLeft: busyRetriesLeft)
            }
        }
    }

    private func receiveForeground(_ response: Result<RemoteAgentSettingsOperation, Error>,
                                   request: RemoteAgentSettingsRead,
                                   binding: RemoteAgentSettingsCapabilities.Binding,
                                   clock: (serverTime: Date, uptime: TimeInterval),
                                   session: Int, foreground: Int, busyRetriesLeft: Int) {
        guard sessionGeneration == session, foregroundGeneration == foreground else { return }
        switch response {
        case .failure(let error):
            let reason = (error as? RemoteAgentSettingsFailure)?.reason
            if busyRetriesLeft > 0, reason == "SETTINGS_OPERATION_PENDING" || reason == "AGENT_BUSY" {
                let retry = DispatchWorkItem { [weak self] in
                    self?.submitForegroundRead(section: request.section, binding: binding, clock: clock,
                                               session: session, foreground: foreground, busyRetriesLeft: busyRetriesLeft - 1)
                }
                scheduled = retry
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: retry)
                return
            }
            failForeground(error)
        case .success(let operation):
            guard operation.operationId == request.operationId, operation.type == "read",
                  operation.section == request.section.rawValue else { failForeground(nil); return }
            switch operation.status {
            case "accepted", "claimed", "applying", "reconciling":
                let work = DispatchWorkItem { [weak self] in
                    guard let self = self, self.sessionGeneration == session, self.foregroundGeneration == foreground else { return }
                    self.reader?.operation(request.operationId) { [weak self] response in
                        DispatchQueue.main.async {
                            self?.receiveForeground(response, request: request, binding: binding, clock: clock,
                                                    session: session, foreground: foreground, busyRetriesLeft: busyRetriesLeft)
                        }
                    }
                }
                scheduled = work
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.readPollDelay(operation.pollAfterMs), execute: work)
            case "succeeded":
                switch Self.validatedResult(operation, section: request.section, clock: clock) {
                case .failure(let failure):
                    failForeground(failure)
                case .success(let (result, lifetime)):
                    timeout?.cancel(); timeout = nil
                    let perm = permission ?? cachedCapabilities?.sections[request.section.rawValue]
                    if let perm {
                        storeCachedEntry(section: request.section, content: result, permission: perm,
                                         binding: binding, sharedOnDevice: sharedOnDevice, lifetime: lifetime, session: session)
                    }
                    content = result
                    savedSectionRefresh = nil
                    isLoading = false
                    record("read_loaded")
                    ensureAccessRecheckRunning(binding: binding, session: session)
                    pumpPrefetchQueue()
                }
            default:
                let reason = operation.error?.reason
                if busyRetriesLeft > 0, reason == "SETTINGS_OPERATION_PENDING" || reason == "AGENT_BUSY" {
                    let retry = DispatchWorkItem { [weak self] in
                        self?.submitForegroundRead(section: request.section, binding: binding, clock: clock,
                                                   session: session, foreground: foreground, busyRetriesLeft: busyRetriesLeft - 1)
                    }
                    scheduled = retry
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: retry)
                    return
                }
                failForeground(RemoteAgentSettingsFailure(reason: reason ?? "UNKNOWN"))
            }
        }
    }

    // MARK: - Background Priority Prefetch

    private func pumpPrefetchQueue() {
        guard !isSaving, inFlightPrefetchSection == nil,
              !(activeSection != nil && isLoading),
              let reader,
              let caps = cachedCapabilities,
              let clock = cachedCapabilitiesClock,
              let binding = caps.binding else {
            if inFlightPrefetchSection == nil && pendingPrefetchQueue.isEmpty { isPrefetching = false }
            return
        }

        while let next = pendingPrefetchQueue.first {
            pendingPrefetchQueue.removeFirst()
            guard validCachedEntry(for: next) == nil,
                  let perm = caps.sections[next.rawValue], perm.readable else { continue }
            startPrefetch(section: next, permission: perm, binding: binding,
                          sharedOnDevice: caps.sharedOnDevice, clock: clock,
                          session: sessionGeneration, reader: reader)
            return
        }
        isPrefetching = false
    }

    private func startPrefetch(section: RemoteAgentSettingsSection,
                               permission: RemoteAgentSettingsCapabilities.Permission,
                               binding: RemoteAgentSettingsCapabilities.Binding,
                               sharedOnDevice: Bool,
                               clock: (serverTime: Date, uptime: TimeInterval),
                               session: Int,
                               reader: RemoteAgentSettingsReader) {
        isPrefetching = true
        let request = makeReadRequest(section: section, binding: binding, clock: clock)
        inFlightPrefetch = request
        let deadline = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session,
                  self.inFlightPrefetch?.operationId == request.operationId else { return }
            self.finishPrefetchFailure(section: section, error: RemoteAgentSettingsFailure(reason: "TIMEOUT"),
                                       stopsQueue: false, session: session)
        }
        prefetchTimeout?.cancel()
        prefetchTimeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 65, execute: deadline)
        reader.read(request) { [weak self] response in
            DispatchQueue.main.async {
                self?.receivePrefetch(response, request: request, permission: permission,
                                      binding: binding, sharedOnDevice: sharedOnDevice,
                                      clock: clock, session: session)
            }
        }
    }

    private func receivePrefetch(_ response: Result<RemoteAgentSettingsOperation, Error>,
                                 request: RemoteAgentSettingsRead,
                                 permission: RemoteAgentSettingsCapabilities.Permission,
                                 binding: RemoteAgentSettingsCapabilities.Binding,
                                 sharedOnDevice: Bool,
                                 clock: (serverTime: Date, uptime: TimeInterval),
                                 session: Int) {
        guard sessionGeneration == session, inFlightPrefetch?.operationId == request.operationId else { return }
        switch response {
        case .failure(let error):
            let reason = (error as? RemoteAgentSettingsFailure)?.reason
            finishPrefetchFailure(section: request.section, error: error,
                                  stopsQueue: Self.isGlobalPrefetchStopReason(reason), session: session)
        case .success(let operation):
            guard operation.operationId == request.operationId, operation.type == "read",
                  operation.section == request.section.rawValue else {
                finishPrefetchFailure(section: request.section, error: nil, stopsQueue: false, session: session)
                return
            }
            switch operation.status {
            case "accepted", "claimed", "applying", "reconciling":
                let work = DispatchWorkItem { [weak self] in
                    guard let self = self, self.sessionGeneration == session,
                          self.inFlightPrefetch?.operationId == request.operationId else { return }
                    self.reader?.operation(request.operationId) { [weak self] response in
                        DispatchQueue.main.async {
                            self?.receivePrefetch(response, request: request, permission: permission,
                                                  binding: binding, sharedOnDevice: sharedOnDevice,
                                                  clock: clock, session: session)
                        }
                    }
                }
                inFlightPrefetchPoll?.cancel()
                inFlightPrefetchPoll = work
                DispatchQueue.main.asyncAfter(deadline: .now() + Self.readPollDelay(operation.pollAfterMs), execute: work)
            case "succeeded":
                prefetchTimeout?.cancel(); prefetchTimeout = nil
                inFlightPrefetchPoll?.cancel(); inFlightPrefetchPoll = nil
                inFlightPrefetch = nil
                switch Self.validatedResult(operation, section: request.section, clock: clock) {
                case .failure(let failure):
                    if failure.reason == "AGENT_UNAVAILABLE" || (activeSection == request.section && isLoading) {
                        failForeground(failure)
                    }
                case .success(let (result, lifetime)):
                    storeCachedEntry(section: request.section, content: result, permission: permission,
                                     binding: binding, sharedOnDevice: sharedOnDevice,
                                     lifetime: lifetime, session: session)
                    if activeSection == request.section && isLoading {
                        timeout?.cancel(); timeout = nil
                        self.permission = permission
                        self.readBinding = binding
                        self.sharedOnDevice = sharedOnDevice
                        self.content = result
                        self.isLoading = false
                        self.isWaitingForAccess = false
                        record("read_loaded")
                    }
                }
                pumpPrefetchQueue()
            default:
                let reason = operation.error?.reason
                finishPrefetchFailure(section: request.section,
                                      error: RemoteAgentSettingsFailure(reason: reason ?? "UNKNOWN"),
                                      stopsQueue: Self.isGlobalPrefetchStopReason(reason), session: session)
            }
        }
    }

    private func finishPrefetchFailure(section: RemoteAgentSettingsSection, error: Error?,
                                       stopsQueue: Bool, session: Int) {
        guard sessionGeneration == session else { return }
        prefetchTimeout?.cancel(); prefetchTimeout = nil
        inFlightPrefetchPoll?.cancel(); inFlightPrefetchPoll = nil
        inFlightPrefetch = nil
        if stopsQueue {
            pendingPrefetchQueue.removeAll()
        }
        if (error as? RemoteAgentSettingsFailure)?.reason == "AGENT_UNAVAILABLE" || (activeSection == section && isLoading) {
            failForeground(error)
        }
        pumpPrefetchQueue()
    }

    private func storeCachedEntry(section: RemoteAgentSettingsSection,
                                  content: RemoteAgentSettingsOperation.Content,
                                  permission: RemoteAgentSettingsCapabilities.Permission,
                                  binding: RemoteAgentSettingsCapabilities.Binding,
                                  sharedOnDevice: Bool,
                                  lifetime: TimeInterval,
                                  session: Int) {
        let expiresAtUptime = ProcessInfo.processInfo.systemUptime + lifetime
        sectionCache[section] = CachedEntry(
            content: content,
            permission: permission,
            binding: binding,
            sharedOnDevice: sharedOnDevice,
            expiresAtUptime: expiresAtUptime
        )
        cachedContents[section] = content
        ensureAccessRecheckRunning(binding: binding, session: session)
        expiryTimers[section]?.cancel()
        let expiry = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session else { return }
            self.invalidateCachedSection(section)
            if self.activeSection == section && self.content != nil {
                self.failForeground(RemoteAgentSettingsFailure(reason: "EXPIRED"))
            }
        }
        expiryTimers[section] = expiry
        DispatchQueue.main.asyncAfter(deadline: .now() + lifetime, execute: expiry)
    }

    // MARK: - Save

    func save(_ value: RemoteAgentSettingsUpdate.Value) {
        let section = value.section
        guard canSave(section), !isSaving, let reader = reader, let update = reader.update,
              let revision = content?.revision, let readBinding = readBinding else { return }
        pauseBackgroundPrefetch()
        invalidateCachedSection(section)
        analyticsSave = AppAnalytics.beginUserAction(.agentSettings, [.operation: "save", .section: section.rawValue])
        beginSave(section)
        let session = sessionGeneration
        reader.capabilities { [weak self] response in
            DispatchQueue.main.async {
                guard let self = self, self.sessionGeneration == session, self.savingSection == section else { return }
                guard case .success(let capabilities) = response,
                      capabilities.schemaVersion == 1, capabilities.deviceId == self.deviceID,
                      capabilities.agentId == self.agentID, capabilities.availabilityFailure == nil,
                      capabilities.binding == readBinding,
                      capabilities.sections[section.rawValue]?.readable == true,
                      capabilities.sections[section.rawValue]?.directEditable == true,
                      let now = Self.date(capabilities.serverTime) else {
                    if self.activeSection != section {
                        self.finishRejectedUpdate(section, reason: nil)
                    } else if case .failure(let error) = response {
                        self.fail(error)
                    } else if case .success(let capabilities) = response, let failure = capabilities.availabilityFailure {
                        self.fail(failure)
                    } else {
                        self.fail(RemoteAgentSettingsFailure(reason: "SETTINGS_ACCESS_REVOKED"))
                    }
                    return
                }
                self.cachedCapabilities = capabilities
                self.cachedCapabilitiesClock = (now, ProcessInfo.processInfo.systemUptime)
                let formatter = ISO8601DateFormatter()
                let id = UUID().uuidString.lowercased()
                let request = RemoteAgentSettingsUpdate(operationId: id, section: section,
                    bindingId: readBinding.id, bindingVersion: readBinding.version, accountEpoch: readBinding.accountEpoch,
                    expectedRevision: revision, value: value, issuedAt: formatter.string(from: now),
                    expiresAt: formatter.string(from: now.addingTimeInterval(60)))
                self.pendingUpdates[section] = id
                self.record("save_submitted")
                let deadline = ProcessInfo.processInfo.systemUptime + 65
                update(request) { [weak self] result in
                    DispatchQueue.main.async {
                        self?.receiveUpdate(result, id: id, section: section, session: session, deadline: deadline, submitting: true)
                    }
                }
            }
        }
    }

    private func pollUpdate(_ id: String, section: RemoteAgentSettingsSection, session: Int, deadline: TimeInterval) {
        reader?.operation(id) { [weak self] result in
            DispatchQueue.main.async {
                self?.receiveUpdate(result, id: id, section: section, session: session, deadline: deadline)
            }
        }
    }

    private func receiveUpdate(_ response: Result<RemoteAgentSettingsOperation, Error>, id: String,
        section: RemoteAgentSettingsSection, session: Int, deadline: TimeInterval, submitting: Bool = false) {
        guard sessionGeneration == session, savingSection == section, pendingUpdates[section] == id else { return }
        var pollDelay = 0.6
        switch response {
        case .success(let operation) where operation.operationId == id && operation.type == "update" && operation.section == section.rawValue:
            switch operation.status {
            case "applied" where operation.result?.effect == "future_safe_boundary":
                analyticsSave?.finish(outcome: "applied")
                record("save_applied")
                pendingUpdates[section] = nil
                saveTimeout?.cancel(); saveTimeout = nil
                savePoll?.cancel(); savePoll = nil
                savingSection = nil
                if activeSection == section || activeSection == nil {
                    refreshSavedSection(section)
                } else {
                    invalidateCachedSection(section)
                    deferredSavedSection = section
                }
                return
            case "rejected", "expired", "conflict", "failed":
                finishRejectedUpdate(section, reason: operation.error?.reason)
                return
            case "accepted", "claimed", "applying", "reconciling":
                pollDelay = Self.readPollDelay(operation.pollAfterMs)
            default: break
            }
        case .failure(let error as RemoteAgentSettingsFailure)
            where submitting && (400...499).contains(error.httpStatus ?? 0) && error.httpStatus != 408:
            finishRejectedUpdate(section, reason: error.reason, httpStatus: error.httpStatus)
            return
        case .failure(let error as RemoteAgentSettingsFailure):
            pollDelay = max(pollDelay, error.remainingDelay)
        default: break
        }
        guard ProcessInfo.processInfo.systemUptime + pollDelay < deadline else {
            finishUnconfirmedSave(section)
            return
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session else { return }
            self.pollUpdate(id, section: section, session: session, deadline: deadline)
        }
        savePoll = work
        DispatchQueue.main.asyncAfter(deadline: .now() + pollDelay, execute: work)
    }

    private func finishRejectedUpdate(_ section: RemoteAgentSettingsSection, reason: String?, httpStatus: Int? = nil) {
        analyticsSave?.finish(outcome: "failed", reason: "rejected")
        analyticsSave = nil
        record("save_rejected", reason: reason, status: httpStatus)
        pendingUpdates[section] = nil
        saveTimeout?.cancel(); saveTimeout = nil
        savePoll?.cancel(); savePoll = nil
        savingSection = nil
        guard activeSection == section else { return }
        saveNeedsCheck = true
        saveMessage = reason.map(RemoteAgentSettingsFailure.message) ?? L10n.source("设置未保存，请刷新后重试。")
    }

    private func refreshSavedSection(_ section: RemoteAgentSettingsSection, retrying: Bool = false) {
        load(section, bypassCache: true)
        savedSectionRefresh = retrying ? .retrying : .reading
        saveMessage = L10n.source("设置已保存")
    }

    func retrySavedRefresh() {
        guard canRetrySavedRefresh, let section = activeSection else { return }
        refreshSavedSection(section, retrying: true)
    }

    private func beginSave(_ section: RemoteAgentSettingsSection, resuming: Bool = false) {
        savingSection = section
        saveMessage = nil
        saveNeedsCheck = false
        record(resuming ? "save_check" : "save_requested")
        let session = sessionGeneration
        let deadline = DispatchWorkItem { [weak self] in
            guard let self = self, self.sessionGeneration == session, self.isSaving else { return }
            self.finishUnconfirmedSave(section)
        }
        saveTimeout = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 65, execute: deadline)
    }

    private func finishUnconfirmedSave(_ section: RemoteAgentSettingsSection) {
        analyticsSave?.finish(outcome: "unconfirmed", reason: "timeout")
        record("save_timeout")
        let pending = pendingUpdates[section] != nil
        if activeSection != section {
            savePoll?.cancel(); savePoll = nil
            saveTimeout?.cancel(); saveTimeout = nil
            savingSection = nil
            return
        }
        clear()
        saveNeedsCheck = true
        saveMessage = L10n.source(pending ? "保存结果尚未确认，请刷新以继续检查。" : "设置未保存，请刷新后重试。")
    }

    // MARK: - Periodic Revocation Recheck

    // Settings-binding revocation currently has no dedicated server push event.
    // Revalidate while any private content is held in memory; never retain it on a failed check.
    private func ensureAccessRecheckRunning(binding: RemoteAgentSettingsCapabilities.Binding, session: Int) {
        guard accessCheckID == nil else { return }
        scheduleAccessRecheck(binding: binding, session: session)
    }

    private func scheduleAccessRecheck(binding: RemoteAgentSettingsCapabilities.Binding, session: Int) {
        accessCheck?.cancel()
        let checkID = UUID()
        accessCheckID = checkID
        let check = DispatchWorkItem { [weak self] in
            guard let self, self.sessionGeneration == session, self.accessCheckID == checkID else { return }
            self.accessCheck = nil
            guard self.content != nil || !self.sectionCache.isEmpty else {
                self.accessCheckID = nil
                return
            }
            self.reader?.capabilities { [weak self] response in
                DispatchQueue.main.async {
                    guard let self, self.sessionGeneration == session, self.accessCheckID == checkID else { return }
                    self.accessCheckID = nil
                    switch response {
                    case .failure(let error):
                        self.fail(error)
                    case .success(let capabilities):
                        guard capabilities.schemaVersion == 1,
                              capabilities.deviceId == self.deviceID, capabilities.agentId == self.agentID else {
                            self.fail(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY"))
                            return
                        }
                        if let failure = capabilities.availabilityFailure {
                            self.fail(failure)
                            return
                        }
                        guard capabilities.binding == binding,
                              let now = Self.date(capabilities.serverTime) else {
                            self.fail(RemoteAgentSettingsFailure(reason: "SETTINGS_ACCESS_REVOKED"))
                            return
                        }
                        self.cachedCapabilities = capabilities
                        self.cachedCapabilitiesClock = (now, ProcessInfo.processInfo.systemUptime)
                        self.sharedOnDevice = capabilities.sharedOnDevice
                        for cachedSection in Array(self.sectionCache.keys) {
                            let perm = capabilities.sections[cachedSection.rawValue]
                            if perm?.readable != true {
                                self.invalidateCachedSection(cachedSection)
                            }
                        }
                        if let active = self.activeSection, self.content != nil {
                            let perm = capabilities.sections[active.rawValue]
                            guard perm?.readable == true else {
                                self.fail(RemoteAgentSettingsFailure(reason: "SETTINGS_ACCESS_REVOKED"))
                                return
                            }
                            if self.permission != perm { self.permission = perm }
                        }
                        if self.content != nil || !self.sectionCache.isEmpty {
                            self.scheduleAccessRecheck(binding: binding, session: session)
                        }
                    }
                }
            }
        }
        accessCheck = check
        DispatchQueue.main.asyncAfter(deadline: .now() + accessRecheckInterval, execute: check)
    }

    // MARK: - Failure & Validation Helpers

    private func failForeground(_ error: Error?) {
        let settingsFailure = error as? RemoteAgentSettingsFailure
        // Agent removal invalidates all sections, including late previews.
        if settingsFailure?.reason == "AGENT_UNAVAILABLE" {
            fail(error)
            return
        }
        record("request_failed", reason: settingsFailure?.reason, status: settingsFailure?.httpStatus)
        if savedSectionRefresh == .reading, settingsFailure?.reason == "TIMEOUT", let section = activeSection {
            refreshSavedSection(section, retrying: true)
            return
        }
        if savedSectionRefresh != nil { savedSectionRefresh = .failed }
        foregroundGeneration += 1
        scheduled?.cancel(); scheduled = nil
        timeout?.cancel(); timeout = nil
        content = nil
        permission = nil
        isLoading = false
        isWaitingForAccess = false
        statusTitle = settingsFailure?.title ?? L10n.source("暂时无法读取")
        message = settingsFailure?.errorDescription ?? RemoteAgentSettingsFailure.message(nil)
    }

    private func fail(_ error: Error?) {
        analyticsSave?.finish(outcome: "failed", reason: "failed")
        let settingsFailure = error as? RemoteAgentSettingsFailure
        record("request_failed", reason: settingsFailure?.reason, status: settingsFailure?.httpStatus)
        clear()
        statusTitle = settingsFailure?.title ?? L10n.source("暂时无法读取")
        message = settingsFailure?.errorDescription ?? RemoteAgentSettingsFailure.message(nil)
        if settingsFailure?.reason == "AGENT_UNAVAILABLE" { unavailableAgentMessage = message }
    }

    private func record(_ event: String, reason: String? = nil, status: Int? = nil) {
        let code = reason.flatMap { value in
            value.utf8.count <= 64 && value.utf8.allSatisfy { (65...90).contains($0) || (48...57).contains($0) || $0 == 95 }
                ? value : nil
        } ?? "none"
        os_log("agent_settings event=%{public}@ section=%{public}@ reason=%{public}@ http=%{public}d",
               log: AppLog.renderer, type: .info, event, activeSection?.rawValue ?? "none", code, status ?? 0)
    }

    private static func readPollDelay(_ pollAfterMs: Int?) -> TimeInterval {
        min(5, max(0.4, Double(pollAfterMs ?? 500) / 1000))
    }

    private static func isGlobalPrefetchStopReason(_ reason: String?) -> Bool {
        guard let reason else { return false }
        return [
            "AGENT_UNAVAILABLE", "DEVICE_OFFLINE", "SETTINGS_RATE_LIMITED", "SETTINGS_ACCESS_REVOKED",
            "LOCAL_AUTHORIZATION_REQUIRED", "CAPABILITY_UNSUPPORTED",
            "SERVER_SETTINGS_UNAVAILABLE", "SETTINGS_UNAVAILABLE",
            "DESKTOP_SETTINGS_UNSUPPORTED", "CONNECTION_NOT_READY"
        ].contains(reason)
    }

    private static func validatedResult(_ operation: RemoteAgentSettingsOperation,
                                        section: RemoteAgentSettingsSection,
                                        clock: (serverTime: Date, uptime: TimeInterval))
    -> Result<(RemoteAgentSettingsOperation.Content, TimeInterval), RemoteAgentSettingsFailure> {
        if operation.resultExpired == true { return .failure(RemoteAgentSettingsFailure(reason: "EXPIRED")) }
        if let reason = operation.resultUnavailableReason { return .failure(RemoteAgentSettingsFailure(reason: reason)) }
        guard let result = operation.result, let value = result.value else {
            return .failure(RemoteAgentSettingsFailure(reason: "UNKNOWN"))
        }
        if [.identity, .memory, .userProfile].contains(section) {
            guard let text = value.text, ["present", "empty", "missing"].contains(result.documentState ?? ""),
                  result.readAt.flatMap(Self.date) != nil,
                  (result.documentState == "present" ? !text.isEmpty : text.isEmpty) else {
                return .failure(RemoteAgentSettingsFailure(reason: "UNKNOWN"))
            }
        } else if section == .collaboration {
            guard let selected = value.selected, let candidates = value.candidates,
                  Self.hasUniqueAgents(selected), Self.hasUniqueAgents(candidates) else {
                return .failure(RemoteAgentSettingsFailure(reason: "UNKNOWN"))
            }
        } else {
            guard ["available", "unavailable", "unconfigured"].contains(value.selectionState ?? "") else {
                return .failure(RemoteAgentSettingsFailure(reason: "UNKNOWN"))
            }
        }
        let serverNow = clock.serverTime.addingTimeInterval(max(0, ProcessInfo.processInfo.systemUptime - clock.uptime))
        let lifetime = min(300, result.expiresAt.flatMap(Self.date)?.timeIntervalSince(serverNow) ?? 300)
        guard lifetime > 0 else { return .failure(RemoteAgentSettingsFailure(reason: "EXPIRED")) }
        return .success((result, lifetime))
    }

    static func date(_ string: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: string) ?? ISO8601DateFormatter().date(from: string)
    }

    private static func hasUniqueAgents(_ agents: [RemoteAgentSettingsOperation.Value.Agent]) -> Bool {
        var seen = Set<String>()
        return agents.allSatisfy { !$0.agentId.isEmpty && !$0.agentVersion.isEmpty && seen.insert($0.agentId).inserted }
    }
}
