import Foundation

struct RemoteMobileConnectionPolicy: Codable, Equatable {
    let limit: Int
    let scope: String
    let availability: String
    let managementAvailable: Bool
    let retryAfterMs: Int?

    var isAvailable: Bool { availability == "available" && managementAvailable }
}

struct RemoteMobileConnectionCounts: Codable, Equatable {
    let active: Int
    let pending: Int
    let recovering: Int
    let closing: Int
}

struct RemoteMobileConnectionAdmissionHint: Codable, Equatable {
    let limitScope: String
    let limit: Int
    let current: Int
    let counts: RemoteMobileConnectionCounts
    let managementAvailable: Bool
}

struct RemoteMobileConnection: Codable, Equatable, Identifiable {
    let deviceId: String
    let displayName: String
    let registeredName: String?
    let platform: String
    let shortLabel: String
    let appVersion: String?
    let state: String
    let connectionToken: String?
    let connectedAt: String?
    let lastHeartbeatAt: String?
    let recoveryUntil: String?
    let occupiesSlot: Bool
    let canDisconnect: Bool

    var id: String { deviceId }
}

struct RemoteMobileConnectionSnapshot: Codable, Equatable {
    let limitScope: String
    let limit: Int
    let used: Int?
    let counts: RemoteMobileConnectionCounts?
    let presenceAvailable: Bool
    let managementAvailable: Bool
    let serverTime: String
    let revision: String
    let currentDevice: RemoteMobileConnection
    let items: [RemoteMobileConnection]
    let nextCursor: String?

    /// A full space only blocks an App that does not already own a connection slot.
    var isCurrentDeviceBlockedByCapacity: Bool {
        guard presenceAvailable, let used, limit > 0 else { return false }
        return !currentDevice.occupiesSlot && used >= limit
    }
}

struct RemoteMobileConnectionDisconnectRequest: Codable, Equatable {
    let requestId: String
    let expectedConnectionToken: String
}

struct RemoteMobileConnectionOperation: Codable, Equatable {
    let requestId: String
    let deviceId: String
    let status: String
    let slotReleased: Bool
    let pollAfterMs: Int?
    let targetRetryNotBefore: String?

    var isReleased: Bool { status == "released" && slotReleased }
}

struct RemotePendingMobileConnectionOperation: Codable, Equatable {
    let targetDeviceId: String
    let request: RemoteMobileConnectionDisconnectRequest
    var operation: RemoteMobileConnectionOperation?
    let createdAt: Date
    var updatedAt: Date
}

struct RemoteDeviceConnectionPolicy: Codable, Equatable {
    let version: Int
    let enabled: Bool
    let clusterReady: Bool
    let maxOnlineDesktops: Int
    let reconnectSlotRetentionSeconds: Int
    let registrationLimitMode: String

    var isAvailable: Bool { version == 2 && enabled && clusterReady }
}

struct RemoteDeviceConnectionQuota: Codable, Equatable {
    let maxOnlineDesktops: Int
    let onlineSlotsUsed: Int?
    let scope: String
}

struct RemoteDeviceConnection: Codable, Equatable, Identifiable {
    let deviceId: String
    let name: String
    let platform: String?
    let instanceLabel: String?
    let isCurrent: Bool?
    let connectionState: String
    let connectionVersion: String
    let admissionState: String
    let syncState: String?
    let slotOccupied: Bool
    let slotExpiresAt: String?
    let releaseState: String?
    let retryAfterMs: Int?
    let blockReason: String?
    let canRemove: Bool?
    let resumeRequiresUpgrade: Bool?

    var id: String { deviceId }
}

struct RemoteDeviceConnectionList: Codable, Equatable {
    let observedAt: String
    let presenceAvailable: Bool
    let quota: RemoteDeviceConnectionQuota
    let currentDevice: RemoteDeviceConnection?
    let connections: [RemoteDeviceConnection]
}

struct RemoteDeviceConnectionOperationRequest: Codable, Equatable {
    let requestId: String
    let expectedConnectionVersion: String
}

struct RemoteDeviceConnectionOperation: Codable, Equatable {
    let requestId: String
    let deviceId: String
    let connectionState: String
    let connectionVersion: String
    let releaseState: String?
    let nextAction: String?
}

struct RemotePendingDeviceConnectionOperation: Codable, Equatable {
    let targetDeviceId: String
    let request: RemoteDeviceConnectionOperationRequest
    var operation: RemoteDeviceConnectionOperation?
    let createdAt: Date
    var updatedAt: Date
}

struct RemoteDesktopList: Codable {
    let items: [RemoteDesktopDevice]
    let nextCursor: String?
    let quota: RemoteDesktopQuota
    let serverTime: String

    // Metadata revisions cover desktop labels only. A newer grant, block or
    // connection state must take effect even when the label projection lags.
    func preservingMetadata(from previous: [RemoteDesktopDevice]) -> Self {
        let known = Dictionary(previous.map { ($0.deviceId, $0) }, uniquingKeysWith: { first, _ in first })
        let merged = items.map { item -> RemoteDesktopDevice in
            guard let old = known[item.deviceId],
                  RemoteDecimalString.compare(old.metadataVersion, item.metadataVersion) == .orderedDescending
            else { return item }
            return RemoteDesktopDevice(
                deviceId: item.deviceId, name: old.name, hostName: old.hostName, instanceLabel: old.instanceLabel,
                platform: old.platform, appVersion: old.appVersion, metadataVersion: old.metadataVersion,
                protocolVersion: item.protocolVersion, connectionStatus: item.connectionStatus,
                connectionBlockReason: item.connectionBlockReason, lastSeenAt: item.lastSeenAt,
                remoteEnabled: item.remoteEnabled, syncStatus: item.syncStatus, capabilities: item.capabilities,
                grant: item.grant, historySummary: item.historySummary
            )
        }
        return Self(items: merged, nextCursor: nextCursor, quota: quota, serverTime: serverTime)
    }
}

struct RemoteHistorySummary: Codable, Equatable {
    let syncing: Int
    let partial: Int
    let blocked: Int

    var isValid: Bool {
        [syncing, partial, blocked].allSatisfy { (0...Int(Int32.max)).contains($0) }
    }

    var label: String? {
        guard isValid else { return nil }
        let attention = partial + blocked
        if syncing > 0 && attention > 0 { return L10n.text("history.progress.both", syncing, attention) }
        if syncing == 1 { return L10n.text("history.progress.syncingOne") }
        if syncing > 0 { return L10n.text("history.progress.syncing", syncing) }
        if attention == 1 { return L10n.text("history.progress.attentionOne") }
        if attention > 0 { return L10n.text("history.progress.attention", attention) }
        return nil
    }
}

// A malformed optional aggregate must not hide all devices or change the legacy readiness fallback.
extension RemoteHistorySummary {
    init(from decoder: Decoder) throws {
        let values = try? decoder.container(keyedBy: CodingKeys.self)
        syncing = (try? values?.decode(Int.self, forKey: .syncing)) ?? -1
        partial = (try? values?.decode(Int.self, forKey: .partial)) ?? -1
        blocked = (try? values?.decode(Int.self, forKey: .blocked)) ?? -1
    }
}

struct RemoteDesktopDevice: Codable, Equatable, Identifiable {
    let deviceId: String
    let name: String
    let hostName: String?
    let instanceLabel: String
    let platform: String
    let appVersion: String
    let metadataVersion: String
    let protocolVersion: Int
    let connectionStatus: String
    let connectionBlockReason: String?
    let lastSeenAt: String?
    let remoteEnabled: Bool
    let syncStatus: String
    let capabilities: [String]
    let grant: RemoteDeviceGrant?
    var historySummary: RemoteHistorySummary? = nil

    var id: String { deviceId }

    var displayName: String {
        name.isEmpty ? (hostName ?? L10n.source("未命名电脑")) : name
    }

    func selectionName(in devices: [Self]) -> String {
        let others = devices.filter { $0.deviceId != deviceId && $0.displayName == displayName }
        guard !others.isEmpty else { return displayName }
        if let detailName, !others.contains(where: { $0.detailName == detailName }) {
            return "\(displayName) · \(detailName)"
        }
        // Keep the qualifier stable across refreshes and independent of list order.
        var length = 4
        while length < deviceId.count, others.contains(where: { $0.deviceId.suffix(length) == deviceId.suffix(length) }) {
            length += 1
        }
        return "\(displayName) · \(deviceId.suffix(length))"
    }

    var detailName: String? {
        let normalizedInstance = instanceLabel.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isDefaultInstance = normalizedInstance.isEmpty
            || normalizedInstance == "默认配置"
            || normalizedInstance == "default"
            || normalizedInstance == "lobsterai"
        let values = [hostName, isDefaultInstance ? nil : instanceLabel]
            .compactMap { $0 }
            .filter { !$0.isEmpty && $0 != displayName }
        return values.isEmpty ? nil : values.joined(separator: " · ")
    }

    var platformDisplayName: String? {
        let normalized = platform.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch normalized {
        case "darwin", "macos", "osx", "mac": return "macOS"
        case "win32", "windows", "win": return "Windows"
        case "linux": return "Linux"
        default: return normalized.isEmpty ? nil : platform
        }
    }

    var platformSymbolName: String {
        let normalized = platform.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        switch normalized {
        case "darwin", "macos", "osx", "mac": return "laptopcomputer"
        default: return "desktopcomputer"
        }
    }

    var versionDisplayText: String? {
        let trimmed = appVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return trimmed.hasPrefix("v") || trimmed.hasPrefix("V") ? trimmed : "v\(trimmed)"
    }

    var metadataSummary: String? {
        let parts = [platformDisplayName, versionDisplayText, detailName]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var hasReadAccess: Bool {
        grant?.status == "active" && grant?.permissions.contains("sessions:read") == true
    }

    var hasControlAccess: Bool {
        grant?.status == "active" && grant?.permissions.contains("sessions:control") == true
    }

    var isOnline: Bool { connectionStatus == "online" }

    var isReadyForControl: Bool {
        protocolVersion == 1 && isOnline && remoteEnabled && connectionBlockReason == nil && hasControlAccess
    }

    var supportsSessionCreation: Bool {
        capabilities.contains("session.create")
    }

    func presentationState(connection: String, sync: String) -> RemoteDesktopPresentationState {
        if connectionBlockReason == "DEVICE_RETIRED" { return .blocked(L10n.source("设备已移除")) }
        if !remoteEnabled || connectionBlockReason == "REMOTE_DISABLED" { return .remoteDisabled }
        if connectionBlockReason == "ONLINE_DESKTOP_LIMIT" {
            return .blocked(L10n.source("远控在线数量已达上限"))
        }
        if connectionBlockReason != nil { return .blocked(L10n.source("当前不可连接")) }
        if connection == "offline" { return .offline }
        guard connection == "online" else { return .unavailable }
        guard hasReadAccess else { return .needsAccess }
        // A history summary is advisory. It cannot hide a failed sync or
        // turn an unknown connection into a ready control channel.
        if sync == "error" { return .syncError }
        if hasHistoryStatus { return .available }
        switch sync {
        case "syncing": return .syncing
        case "stale": return .stale
        default: return .available
        }
    }

    var hasHistoryStatus: Bool {
        hasReadAccess && remoteEnabled && connectionBlockReason == nil && historySummary?.isValid == true
    }

    var historyStatusLabel: String? {
        guard hasHistoryStatus else { return nil }
        return historySummary?.label
    }

    var isAvailableForHomeTask: Bool {
        hasReadAccess && isReadyForControl && supportsSessionCreation
    }

    func onlineStatusTitle(canStartTask: Bool) -> String {
        if isSyncOnly { return L10n.text("devices.status.syncOnly") }
        guard canStartTask, isAvailableForHomeTask else { return L10n.text("devices.status.historyOnly") }
        return L10n.text(hasHistoryStatus ? "devices.history.ready" : "devices.status.ready")
    }

    var supportsAutomaticAccess: Bool {
        capabilities.contains("same_account_access")
    }

    static let remoteControlCommandCapabilities: Set<String> = [
        "session.create",
        "session.continue",
        "run.cancel",
        "approval.respond",
        "session.permission_preset",
        "question_response_v1"
    ]

    var supportsRemoteControlCommands: Bool {
        capabilities.contains(where: Self.remoteControlCommandCapabilities.contains)
    }

    /// True when the desktop has cloud sync active (`remoteEnabled` and `session.read`)
    /// without advertising any mobile remote-control command capabilities.
    var isSyncOnly: Bool {
        remoteEnabled
            && capabilities.contains("session.read")
            && !supportsRemoteControlCommands
    }

    /// Ignores heartbeat `lastSeenAt` churn while a desktop remains online so
    /// periodic device polls do not trigger needless conversation view redraws.
    func hasSameInteractiveState(as other: RemoteDesktopDevice) -> Bool {
        let compareLastSeen = connectionStatus != "online" || other.connectionStatus != "online"
        return deviceId == other.deviceId
            && name == other.name
            && hostName == other.hostName
            && instanceLabel == other.instanceLabel
            && platform == other.platform
            && appVersion == other.appVersion
            && metadataVersion == other.metadataVersion
            && protocolVersion == other.protocolVersion
            && connectionStatus == other.connectionStatus
            && connectionBlockReason == other.connectionBlockReason
            && (!compareLastSeen || lastSeenAt == other.lastSeenAt)
            && remoteEnabled == other.remoteEnabled
            && syncStatus == other.syncStatus
            && historySummary == other.historySummary
            && capabilities == other.capabilities
            && grant == other.grant
    }
}

enum RemoteDeviceSelection {
    static func resolvedDeviceId(current: String?, devices: [RemoteDesktopDevice]) -> String? {
        if let current = current,
           devices.contains(where: { $0.deviceId == current && $0.hasReadAccess }) {
            return current
        }
        return devices.first(where: { $0.isAvailableForHomeTask })?.deviceId
            ?? devices.first(where: { $0.hasReadAccess && $0.connectionStatus == "online" })?.deviceId
            ?? devices.first(where: { $0.hasReadAccess })?.deviceId
    }

    static func sortedForSwitcher(_ devices: [RemoteDesktopDevice]) -> [RemoteDesktopDevice] {
        devices.enumerated().sorted { lhs, rhs in
            let lRank = switcherSortRank(lhs.element)
            let rRank = switcherSortRank(rhs.element)
            if lRank != rRank { return lRank < rRank }
            return lhs.offset < rhs.offset
        }.map(\.element)
    }

    private static func switcherSortRank(_ device: RemoteDesktopDevice) -> Int {
        if device.isAvailableForHomeTask { return 0 }
        if device.hasReadAccess && device.connectionStatus == "online" { return 1 }
        if device.hasReadAccess { return 2 }
        return 3
    }
}

// Bind each send to the location shown when the composer produced it.
struct HomeExecutionTarget: Equatable {
    let identity: UUID
    let isCloud: Bool
    let deviceID: String?

    init(identity: UUID, isCloud: Bool, deviceID: String?) {
        self.identity = identity
        self.isCloud = isCloud
        self.deviceID = isCloud ? nil : deviceID
    }

    func accepts(_ current: HomeExecutionTarget, desktop: RemoteDesktopHomeAvailability) -> Bool {
        self == current && (isCloud || (deviceID != nil && desktop.canSendTask))
    }
}

/// Authoritative task-creation readiness for the currently selected desktop workspace.
/// Selection itself only requires `hasReadAccess` so server-synced history remains browsable
/// even when the desktop is offline, sync-only, or otherwise unable to accept new commands.
enum RemoteDesktopHomeAvailability: Equatable {
    case loading
    case networkOffline
    case noDevice
    case remoteDisabled
    case blocked(String)
    case deviceOffline(lastSeenAt: String?)
    case syncOnly
    case statusUnknown
    case unsupportedControl
    case ready

    var canSendTask: Bool { self == .ready }

    var showsStatusBanner: Bool {
        switch self {
        case .ready, .loading: return false
        default: return true
        }
    }

    static func resolve(
        device: RemoteDesktopDevice?,
        isNetworkAvailable: Bool,
        isLoadingDevices: Bool,
        isDeviceListFailed: Bool = false,
        serverCanCreateSession: Bool,
        presence: RemoteDesktopPresenceDisplay? = nil
    ) -> Self {
        if !isNetworkAvailable {
            return .networkOffline
        }
        if isLoadingDevices {
            return .loading
        }
        guard let device, device.hasReadAccess else {
            return isDeviceListFailed ? .statusUnknown : .noDevice
        }
        if !device.remoteEnabled || device.connectionBlockReason == "REMOTE_DISABLED" {
            return .remoteDisabled
        }
        if let blockReason = device.connectionBlockReason {
            switch blockReason {
            case "ONLINE_DESKTOP_LIMIT":
                return .blocked(L10n.source("远控在线数量已达上限"))
            case "DEVICE_RETIRED":
                return .blocked(L10n.source("设备已移除"))
            default:
                return .blocked(L10n.source("当前不可连接"))
            }
        }
        switch device.connectionStatus {
        case "offline":
            // A held online indicator must never enable task submission.
            if let presence {
                if presence.isConfirming(device) { return .loading }
                if presence.status(for: device) == "unknown" { return .statusUnknown }
            }
            return .deviceOffline(lastSeenAt: device.lastSeenAt)
        case "online":
            if device.isSyncOnly {
                return .syncOnly
            }
            if device.isAvailableForHomeTask && serverCanCreateSession {
                return .ready
            }
            return .unsupportedControl
        default:
            return .statusUnknown
        }
    }
}

protocol RemoteDevicePreferenceStoring {
    func selectedDeviceId(ownerKey: String) -> String?
    func saveSelectedDeviceId(_ deviceId: String?, ownerKey: String)
}

final class RemoteDevicePreferenceStore: RemoteDevicePreferenceStoring {
    static let shared = RemoteDevicePreferenceStore()

    private let defaults: UserDefaults
    private var storageKey: String {
        "remote.selected-device-by-owner.v2." + AppConfiguration.environment.rawValue
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func selectedDeviceId(ownerKey: String) -> String? {
        guard !ownerKey.isEmpty else { return nil }
        return defaults.dictionary(forKey: storageKey)?[ownerKey] as? String
    }

    func saveSelectedDeviceId(_ deviceId: String?, ownerKey: String) {
        guard !ownerKey.isEmpty else { return }
        var values = defaults.dictionary(forKey: storageKey) as? [String: String] ?? [:]
        if let deviceId = deviceId, !deviceId.isEmpty {
            values[ownerKey] = deviceId
        } else {
            values.removeValue(forKey: ownerKey)
        }
        defaults.set(values, forKey: storageKey)
    }
}

struct RemoteDesktopQuota: Codable {
    let registeredDesktops: Int
    let maxRegisteredDesktops: Int
    let onlineSlotsUsed: Int?
    let maxOnlineDesktops: Int
}

struct RemoteDeviceGrant: Codable, Equatable {
    let grantId: String
    let status: String
    let permissions: [String]
}

struct RemoteAccessRequestBody: Encodable {
    let requestId: String
    let permissions: [String]
}

struct RemoteAccessRequest: Decodable {
    let requestId: String
    let deviceId: String
    let status: String
    let expiresAt: String
    let grant: RemoteDeviceGrant?
}

struct RemoteGrantStatus: Decodable {
    let grantId: String
    let status: String
}

struct RemoteDeviceRetirement: Decodable {
    let deviceId: String
    let registrationStatus: String
}

struct RemoteEmptyBody: Encodable {}

enum RemoteAccessPollingPolicy {
    static func expirationDate(from value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: value)
    }

    static func canPoll(expiresAt value: String, now: Date = Date()) -> Bool {
        guard let expiration = expirationDate(from: value) else { return false }
        return expiration > now
    }
}

enum RemoteDesktopPresentationState: Equatable {
    case available
    case syncing
    case stale
    case syncError
    case needsAccess
    case waitingForApproval
    case offline
    case remoteDisabled
    case blocked(String)
    case unavailable

    var title: String {
        switch self {
        case .available, .syncing, .stale, .syncError: return L10n.source("已连接")
        case .needsAccess: return L10n.source("未连接")
        case .waitingForApproval: return L10n.source("等待电脑确认")
        case .offline: return L10n.source("电脑离线")
        case .remoteDisabled: return L10n.source("远控已关闭")
        case .blocked(let reason): return reason
        case .unavailable: return L10n.source("状态未知")
        }
    }
}

struct RemoteDeviceListItem: Identifiable {
    let device: RemoteDesktopDevice
    let state: RemoteDesktopPresentationState
    let isActive: Bool

    init(device: RemoteDesktopDevice, state: RemoteDesktopPresentationState, activeDeviceID: String? = nil) {
        self.device = device
        self.state = state
        self.isActive = device.hasReadAccess && device.deviceId == activeDeviceID
    }

    var id: String { device.id }

    private var sortRank: Int {
        if isActive { return -1 }
        switch state {
        case .available, .syncing, .stale, .syncError:
            return device.isAvailableForHomeTask ? 0 : 1
        case .needsAccess, .waitingForApproval:
            return device.isOnline ? 2 : 4
        case .offline, .remoteDisabled, .blocked, .unavailable:
            return device.hasReadAccess ? 3 : 4
        }
    }

    static func ordered(_ items: [Self]) -> [Self] {
        // Swift's stable sort preserves the server order within each group.
        items.sorted { $0.sortRank < $1.sortRank }
    }
}

/// Presentation-only hysteresis. Never use this cache to authorize or send commands.
struct RemoteDesktopPresenceDisplay: Equatable {
    static let confirmationDelay: TimeInterval = 4
    static let maximumHold: TimeInterval = 12
    private var statuses: [String: String] = [:]
    private var pendingSince: [String: TimeInterval] = [:]

    var needsConfirmation: Bool { !pendingSince.isEmpty }

    mutating func update(_ devices: [RemoteDesktopDevice], now: TimeInterval) {
        let ids = Set(devices.map(\.deviceId))
        statuses = statuses.filter { ids.contains($0.key) }
        pendingSince = pendingSince.filter { ids.contains($0.key) }
        for device in devices {
            let id = device.deviceId
            guard device.remoteEnabled, device.connectionBlockReason == nil, device.hasReadAccess else {
                statuses[id] = device.connectionStatus
                pendingSince[id] = nil
                continue
            }
            if device.connectionStatus == "offline", statuses[id] == "online" {
                if let since = pendingSince[id] {
                    if now - since >= Self.confirmationDelay {
                        statuses[id] = "offline"
                        pendingSince[id] = nil
                    }
                } else {
                    pendingSince[id] = now
                }
            } else {
                statuses[id] = device.connectionStatus
                pendingSince[id] = nil
            }
        }
    }

    mutating func expire(now: TimeInterval) {
        for (id, since) in pendingSince where now - since >= Self.maximumHold {
            statuses[id] = "unknown"
            pendingSince[id] = nil
        }
    }

    mutating func confirmationFailed() {
        for id in pendingSince.keys { statuses[id] = "unknown" }
        pendingSince.removeAll()
    }

    func isConfirming(_ device: RemoteDesktopDevice) -> Bool {
        pendingSince[device.deviceId] != nil
    }

    func sessionStatus(for device: RemoteDesktopDevice) -> String {
        guard device.connectionStatus == "offline", device.remoteEnabled,
              device.connectionBlockReason == nil, device.hasReadAccess else { return device.connectionStatus }
        return status(for: device) == "offline" ? "offline" : "unknown"
    }

    func status(for device: RemoteDesktopDevice) -> String {
        statuses[device.deviceId] ?? device.connectionStatus
    }
}

/// Presentation-only hysteresis for transient `stale` sync states.
/// Never use this cache to authorize or send commands.
struct RemoteDesktopSyncDisplay {
    static let staleConfirmationDelay: TimeInterval = 4
    static let maximumHold: TimeInterval = 12
    private var statuses: [String: String] = [:]
    private var pendingStaleSince: [String: TimeInterval] = [:]

    var needsConfirmation: Bool { !pendingStaleSince.isEmpty }

    mutating func update(_ devices: [RemoteDesktopDevice], now: TimeInterval) {
        let ids = Set(devices.map(\.deviceId))
        statuses = statuses.filter { ids.contains($0.key) }
        pendingStaleSince = pendingStaleSince.filter { ids.contains($0.key) }
        for device in devices {
            let id = device.deviceId
            let isHealthyOnline = device.connectionStatus == "online"
                && device.remoteEnabled
                && device.connectionBlockReason == nil
                && device.hasReadAccess
            guard isHealthyOnline else {
                statuses[id] = device.syncStatus
                pendingStaleSince[id] = nil
                continue
            }
            let previous = statuses[id]
            let wasHealthySync = previous != nil && previous != "stale" && previous != "error"
            if device.syncStatus == "stale", wasHealthySync {
                if let since = pendingStaleSince[id] {
                    if now - since >= Self.staleConfirmationDelay {
                        statuses[id] = "stale"
                        pendingStaleSince[id] = nil
                    }
                } else {
                    pendingStaleSince[id] = now
                }
            } else {
                statuses[id] = device.syncStatus
                pendingStaleSince[id] = nil
            }
        }
    }

    mutating func expire(now: TimeInterval) {
        for (id, since) in pendingStaleSince where now - since >= Self.maximumHold {
            statuses[id] = "stale"
            pendingStaleSince[id] = nil
        }
    }

    mutating func confirmationFailed() {
        for id in pendingStaleSince.keys { statuses[id] = "stale" }
        pendingStaleSince.removeAll()
    }

    func status(for device: RemoteDesktopDevice) -> String {
        statuses[device.deviceId] ?? device.syncStatus
    }
}
