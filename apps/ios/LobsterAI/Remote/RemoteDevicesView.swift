import Combine
import SwiftUI
import UIKit
import os.log

final class RemoteDevicesViewModel: ObservableObject {
    @Published private(set) var devices: [RemoteDesktopDevice] = []
    @Published private(set) var deviceStatusCheckedAt: Date?
    @Published private(set) var quota: RemoteDesktopQuota?
    @Published private(set) var connectionSnapshot: RemoteDeviceConnectionList?
    @Published private(set) var mobileConnectionSnapshot: RemoteMobileConnectionSnapshot?
    @Published private(set) var mobileConnectionError: String? {
        didSet {
            mobileConnectionErrorDismissTimer?.invalidate()
            mobileConnectionErrorDismissTimer = nil
        }
    }
    @Published private(set) var hasLoadedSnapshot = false
    @Published private(set) var isLoading = false
    @Published private(set) var isRefreshThrottled = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var pendingDeviceIds: Set<String> = []
    @Published private(set) var busyDeviceIds: Set<String> = []
    @Published private(set) var busyMobileDeviceIds: Set<String> = []
    @Published var selectedDeviceId: String?

    private let coordinator: RemoteBootstrapCoordinator
    private let service: RemoteDeviceService
    private let preferences: RemoteDevicePreferenceStoring
    private let mobileOperationStore: RemoteMobileConnectionOperationStoring
    private let deviceConnectionOperationStore: RemoteDeviceConnectionOperationStoring
    private var user: LoginUser?
    private var capabilities: RemoteCapabilities?
    @Published private var localDevice: RemoteLocalDeviceIdentity?
    // Preserve a confirmed removal when a later presence response omits the device.
    // A changed connection version supersedes the receipt; account/space changes clear it.
    @Published private var confirmedDisconnections: [String: String] = [:]
    @Published private var presenceDisplay = RemoteDesktopPresenceDisplay()
    @Published private var syncDisplay = RemoteDesktopSyncDisplay()
    private var presenceConfirmationTimer: Timer?
    private var connectionsByDeviceId: [String: RemoteDeviceConnection] = [:]
    private var bootstrapSubscription: AnyCancellable?
    private var realtimeInvalidationSubscription: AnyCancellable?
    private var pollTimers: [String: Timer] = [:]
    private var pollInFlightDeviceIds: Set<String> = []
    private var analyticsAccess: [String: (operation: AnalyticsOperation, status: String)] = [:]
    private var lastReadyDeviceId: String?
    private var activityGeneration = 0
    private var loadGeneration = 0
    private var loadingStartedAt = Date.distantPast
    private var connectionRefreshGeneration = 0
    private var mobileConnectionRefreshGeneration = 0
    private var isActive = false
    private var needsRefreshAfterCurrentLoad = false
    private var isRefreshing = false
    private var refreshThrottleTimer: Timer?
    private var mobileConnectionErrorDismissTimer: Timer?
    private var mobileRefreshRetryAt = Date.distantPast
    private var pendingMobileOperations: [String: RemotePendingMobileConnectionOperation] = [:]
    private var mobileOperationTimers: [String: Timer] = [:]
    private var mobileOperationPollAttempts: [String: Int] = [:]
    private var mobileOperationPollStartedAt: [String: Date] = [:]
    private var pendingDeviceConnectionOperations: [String: RemotePendingDeviceConnectionOperation] = [:]
    private var deviceConnectionOperationTimers: [String: Timer] = [:]
    private var deviceConnectionOperationPollAttempts: [String: Int] = [:]
    private var deviceConnectionOperationPollStartedAt: [String: Date] = [:]

    var acceptsSelectionUpdates: Bool { isActive && user != nil }

    init(
        coordinator: RemoteBootstrapCoordinator = .shared,
        service: RemoteDeviceService = RemoteDeviceService(),
        preferences: RemoteDevicePreferenceStoring = RemoteDevicePreferenceStore.shared,
        mobileOperationStore: RemoteMobileConnectionOperationStoring = RemoteStore.shared,
        deviceConnectionOperationStore: RemoteDeviceConnectionOperationStoring = RemoteStore.shared
    ) {
        self.coordinator = coordinator
        self.service = service
        self.preferences = preferences
        self.mobileOperationStore = mobileOperationStore
        self.deviceConnectionOperationStore = deviceConnectionOperationStore
        bootstrapSubscription = coordinator.$state.sink { [weak self] state in
            self?.handleBootstrap(state)
        }
        realtimeInvalidationSubscription = Publishers.Merge3(
            NotificationCenter.default.publisher(for: .remoteDeviceChanged),
            NotificationCenter.default.publisher(for: .remoteAccessChanged),
            NotificationCenter.default.publisher(for: .remoteReconcileRequested)
        )
        .filter { [weak self] notification in
            guard let self else { return false }
            return (notification.object as AnyObject?) !== self
        }
        .debounce(for: .milliseconds(250), scheduler: RunLoop.main)
        .sink { [weak self] _ in
            self?.handleRealtimeInvalidation()
        }
    }

    deinit {
        presenceConfirmationTimer?.invalidate()
        refreshThrottleTimer?.invalidate()
        mobileConnectionErrorDismissTimer?.invalidate()
        stopPolling()
        stopMobileOperationPolling()
        stopDeviceConnectionOperationPolling()
    }

    func configure(for user: LoginUser, cachedDevices: [RemoteDesktopDevice] = []) {
        resetPresenceDisplay()
        deviceStatusCheckedAt = nil
        loadingStartedAt = Date()
        isLoading = true
        isRefreshing = false
        activityGeneration += 1
        isActive = true
        let ownerKey = RemoteAuthService.ownerKey(for: user)
        let changedOwner = self.user.map { RemoteAuthService.ownerKey(for: $0) } != ownerKey
        self.user = user
        if changedOwner {
            analyticsAccess.removeAll()
            mobileRefreshRetryAt = .distantPast
            refreshThrottleTimer?.invalidate()
            isRefreshThrottled = false
            connectionRefreshGeneration &+= 1
            service.invalidate()
            stopPolling()
            devices = []
            quota = nil
            connectionSnapshot = nil
            mobileConnectionSnapshot = nil
            mobileConnectionError = nil
            connectionsByDeviceId = [:]
            confirmedDisconnections = [:]
            selectedDeviceId = preferences.selectedDeviceId(ownerKey: ownerKey)
            capabilities = nil
            localDevice = nil
            lastReadyDeviceId = nil
            pendingMobileOperations = [:]
            stopMobileOperationPolling()
            pendingDeviceConnectionOperations = [:]
            stopDeviceConnectionOperationPolling()
        } else {
            // Reopening the screen starts a fresh refresh and does not resume
            // polling that belonged to a previously dismissed waiting page.
            lastReadyDeviceId = nil
        }
        isLoading = true
        errorMessage = nil
        coordinator.synchronize(for: user)
        handleBootstrap(coordinator.state)
        if devices.isEmpty && !cachedDevices.isEmpty {
            devices = cachedDevices
            let now = ProcessInfo.processInfo.systemUptime
            presenceDisplay.update(cachedDevices, now: now)
            syncDisplay.update(cachedDevices, now: now)
        }
    }

    func pause() {
        analyticsAccess.removeAll()
        resetPresenceDisplay()
        isRefreshing = false
        activityGeneration += 1
        isActive = false
        stopPolling()
        stopMobileOperationPolling()
        stopDeviceConnectionOperationPolling()
        busyDeviceIds.removeAll()
        busyMobileDeviceIds.removeAll()
        needsRefreshAfterCurrentLoad = false
        os_log("Remote device screen paused", log: AppLog.remote, type: .debug)
    }

    func suspendForSyncTargetRefresh() {
        guard isActive else { return }
        analyticsAccess.removeAll()
        resetPresenceDisplay()
        isRefreshing = false
        mobileRefreshRetryAt = .distantPast
        activityGeneration += 1
        connectionRefreshGeneration &+= 1
        mobileConnectionRefreshGeneration &+= 1
        service.invalidate()
        stopPolling()
        stopMobileOperationPolling()
        stopDeviceConnectionOperationPolling()
        capabilities = nil
        localDevice = nil
        busyDeviceIds.removeAll()
        busyMobileDeviceIds.removeAll()
        needsRefreshAfterCurrentLoad = false
        isLoading = true
        errorMessage = L10n.source("服务数据已更新，正在重新连接。")
        os_log("Remote device work suspended for synchronization target refresh",
               log: AppLog.remote, type: .info)
    }

    func reset() {
        analyticsAccess.removeAll()
        pause()
        mobileRefreshRetryAt = .distantPast
        refreshThrottleTimer?.invalidate()
        isRefreshThrottled = false
        connectionRefreshGeneration &+= 1
        user = nil
        capabilities = nil
        localDevice = nil
        devices = []
        quota = nil
        connectionSnapshot = nil
        mobileConnectionSnapshot = nil
        mobileConnectionError = nil
        connectionsByDeviceId = [:]
        confirmedDisconnections = [:]
        selectedDeviceId = nil
        errorMessage = nil
        isLoading = false
        lastReadyDeviceId = nil
        pendingMobileOperations = [:]
        pendingDeviceConnectionOperations = [:]
        service.invalidate()
    }

    var needsRegistration: Bool { user.map { coordinator.requiresRegistration(for: $0) } == true }

    func registerAgain() {
        guard isActive, needsRegistration, let user else { return }
        coordinator.registerAgain(for: user)
    }

    func refreshManually(entry: String = "devices") {
        guard !isLoading, !isRefreshThrottled else { return }
        AppAnalytics.record(.device, [.operation: "refresh", .entry: entry])
        throttleManualRefresh(for: 3)
        refresh()
    }

    private func throttleManualRefresh(for delay: TimeInterval) {
        isRefreshThrottled = true
        refreshThrottleTimer?.invalidate()
        refreshThrottleTimer = Timer.scheduledTimer(withTimeInterval: max(3, delay), repeats: false) { [weak self] _ in
            self?.isRefreshThrottled = false
        }
    }

    func refresh() {
        guard isActive else { return }
        guard !isRefreshing else {
            RemoteSyncDiagnostics.record("device_refresh_queued generation=\(loadGeneration)")
            needsRefreshAfterCurrentLoad = true
            return
        }
        if case .protocolBlocked = coordinator.state {
            NotificationCenter.default.post(name: .remoteProtocolRetryRequested, object: nil)
            return
        }
        guard let user = user, let capabilities = capabilities, let localDevice = localDevice else {
            if let user = user {
                isLoading = true
                coordinator.synchronize(for: user, force: true)
            }
            return
        }
        isRefreshing = true
        if !isLoading { loadingStartedAt = Date() }
        isLoading = true
        errorMessage = nil
        let currentGeneration = activityGeneration
        loadGeneration &+= 1
        let currentLoadGeneration = loadGeneration
        let startedAt = ProcessInfo.processInfo.systemUptime
        RemoteSyncDiagnostics.record("device_load_start generation=\(currentLoadGeneration)")
        let loadGroup = DispatchGroup()
        // Keep cached rows hidden until both the list and its presence snapshots
        // have settled, so an old offline state cannot flash during entry.
        loadGroup.enter()
        loadGroup.enter()
        refreshMobileConnectionsIfSupported(
            user: user, capabilities: capabilities, localDevice: localDevice,
            generation: currentGeneration,
            completion: {
                RemoteSyncDiagnostics.record("device_load_item generation=\(currentLoadGeneration) item=mobile_connections duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                loadGroup.leave()
            }
        )
        service.fetchDevices(for: user, capabilities: capabilities, localDevice: localDevice) { [weak self] result in
            defer {
                RemoteSyncDiagnostics.record("device_load_item generation=\(currentLoadGeneration) item=desktop_list duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                loadGroup.leave()
            }
            guard let self = self, self.isActive, self.activityGeneration == currentGeneration,
                  self.loadGeneration == currentLoadGeneration else { return }
            switch result {
            case .success(let response):
                let list = response.preservingMetadata(from: self.devices)
                let now = ProcessInfo.processInfo.systemUptime
                self.presenceDisplay.update(list.items, now: now)
                self.syncDisplay.update(list.items, now: now)
                self.schedulePresenceConfirmation()
                self.devices = list.items
                self.deviceStatusCheckedAt = RemoteAccessPollingPolicy.expirationDate(from: list.serverTime)
                self.quota = list.quota
                let resolvedDeviceId = RemoteDeviceSelection.resolvedDeviceId(
                    current: self.selectedDeviceId, devices: list.items
                )
                if self.selectedDeviceId != resolvedDeviceId {
                    self.selectedDeviceId = resolvedDeviceId
                }
                self.preferences.saveSelectedDeviceId(resolvedDeviceId, ownerKey: RemoteAuthService.ownerKey(for: user))
                self.errorMessage = nil
                loadGroup.enter()
                self.refreshConnectionsIfSupported(
                    user: user, capabilities: capabilities, localDevice: localDevice,
                    generation: currentGeneration,
                    completion: {
                        RemoteSyncDiagnostics.record("device_load_item generation=\(currentLoadGeneration) item=desktop_connections duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                        loadGroup.leave()
                    }
                )
                let onlineCount = list.items.filter { $0.connectionStatus == "online" }.count
                let offlineCount = list.items.filter { $0.connectionStatus == "offline" }.count
                let unknownCount = list.items.count - onlineCount - offlineCount
                let onlineSlots = list.quota.onlineSlotsUsed.map(String.init) ?? "unknown"
                os_log(
                    "Remote desktop list refreshed; count=%{public}ld online=%{public}ld offline=%{public}ld unknown=%{public}ld online_slots=%{public}@",
                    log: AppLog.remote,
                    type: .info,
                    list.items.count,
                    onlineCount,
                    offlineCount,
                    unknownCount,
                    onlineSlots
                )
            case .failure(let error):
                self.presenceDisplay.confirmationFailed()
                self.syncDisplay.confirmationFailed()
                self.schedulePresenceConfirmation()
                self.errorMessage = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("电脑列表加载失败，请稍后重试。")
                os_log("Remote desktop list refresh failed", log: AppLog.remote, type: .error)
            }
        }
        loadGroup.notify(queue: .main) { [weak self] in
            RemoteSyncDiagnostics.record("device_load_settled generation=\(currentLoadGeneration) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt)) refresh_queued=\(self?.needsRefreshAfterCurrentLoad ?? false)")
            guard let self, self.isActive, self.activityGeneration == currentGeneration,
                  self.loadGeneration == currentLoadGeneration else { return }
            self.isRefreshing = false
            if self.needsRefreshAfterCurrentLoad {
                self.needsRefreshAfterCurrentLoad = false
                self.refresh()
            } else {
                // Keep entry loading visible through the navigation animation.
                let delay = max(0, 0.4 - Date().timeIntervalSince(self.loadingStartedAt))
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    guard let self, self.isActive, self.activityGeneration == currentGeneration,
                          self.loadGeneration == currentLoadGeneration else { return }
                    if self.needsRefreshAfterCurrentLoad {
                        self.needsRefreshAfterCurrentLoad = false
                        self.refresh()
                    } else {
                        self.hasLoadedSnapshot = true
                        self.isLoading = false
                        RemoteSyncDiagnostics.record("device_load_visible generation=\(currentLoadGeneration) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                    }
                }
            }
        }
    }

    var supportsMobileConnectionManagement: Bool {
        capabilities?.capabilities.contains("mobile_connection_management_v1") == true
            && capabilities?.mobileConnectionPolicy?.managementAvailable == true
    }

    var currentMobileDeviceIdentity: (name: String, code: String)? {
        guard let registration = localDevice?.registration, let code = registration.shortLabel else { return nil }
        let current = mobileConnectionSnapshot?.currentDevice
        let registeredName = current?.deviceId == registration.deviceId ? current?.registeredName : nil
        return (registeredName ?? String(UIDevice.current.name.prefix(100)), code)
    }

    func disconnectMobileConnection(_ connection: RemoteMobileConnection) {
        guard isActive, supportsMobileConnectionManagement,
              connection.canDisconnect, let token = connection.connectionToken,
              !busyMobileDeviceIds.contains(connection.deviceId),
              let user, let localDevice, let scope = ownerScope else { return }
        let request = RemoteMobileConnectionDisconnectRequest(
            requestId: UUID().uuidString.lowercased(), expectedConnectionToken: token
        )
        let pending = RemotePendingMobileConnectionOperation(
            targetDeviceId: connection.deviceId, request: request, operation: nil,
            createdAt: Date(), updatedAt: Date()
        )
        let analytics = AppAnalytics.beginUserAction(.device, [.operation: "disconnect_mobile"])
        busyMobileDeviceIds.insert(connection.deviceId)
        mobileConnectionError = nil
        mobileOperationStore.persistMobileConnectionOperation(pending, scope: scope) { [weak self] result in
            guard let self, self.isActive else { return }
            switch result {
            case .failure(let error):
                analytics.fail(error)
                self.busyMobileDeviceIds.remove(connection.deviceId)
                self.mobileConnectionError = error.localizedDescription
                os_log("Remote mobile disconnect persistence failed", log: AppLog.remote, type: .error)
            case .success(let saved):
                self.pendingMobileOperations[saved.request.requestId] = saved
                self.submitMobileDisconnect(saved, user: user, localDevice: localDevice, scope: scope, analytics: analytics)
            }
        }
    }

    private func submitMobileDisconnect(
        _ pending: RemotePendingMobileConnectionOperation, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity, scope: RemoteOwnerScope, analytics: AnalyticsUserAction? = nil
    ) {
        let generation = activityGeneration
        os_log("Remote mobile disconnect submitted", log: AppLog.remote, type: .info)
        service.disconnectMobileConnection(
            targetDeviceId: pending.targetDeviceId, request: pending.request,
            for: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self, self.isActive, self.activityGeneration == generation else { return }
            analytics?.finish(result) {
                $0.requestId == pending.request.requestId && $0.deviceId == pending.targetDeviceId
            }
            switch result {
            case .success(let operation):
                self.applyMobileOperation(operation, pending: pending, scope: scope)
            case .failure(let error):
                self.mobileConnectionError = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("断开连接失败，请稍后重试。")
                let delay = Double((error as? RemoteAPIError)?.retryAfterMs ?? 0) / 1_000
                self.scheduleMobileOperationPoll(pending, after: max(2, delay))
                os_log("Remote mobile disconnect result uncertain", log: AppLog.remote, type: .error)
            }
        }
    }

    private func applyMobileOperation(
        _ operation: RemoteMobileConnectionOperation,
        pending: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope
    ) {
        guard operation.requestId == pending.request.requestId,
              operation.deviceId == pending.targetDeviceId else {
            mobileConnectionError = L10n.source("连接操作回执异常，请刷新后重试。")
            scheduleMobileOperationPoll(pending, after: 2)
            os_log("Remote mobile connection receipt binding rejected", log: AppLog.remote, type: .error)
            return
        }
        var updated = pending
        updated.operation = operation
        updated.updatedAt = Date()
        pendingMobileOperations[operation.requestId] = updated
        mobileOperationStore.updateMobileConnectionOperation(updated, scope: scope, completion: nil)
        os_log(
            "Remote mobile connection operation updated; status=%{public}@ slot_released=%{public}@",
            log: AppLog.remote, type: .info, operation.status,
            operation.slotReleased ? "true" : "false"
        )
        if operation.isReleased {
            mobileOperationTimers[operation.requestId]?.invalidate()
            mobileOperationTimers.removeValue(forKey: operation.requestId)
            mobileOperationPollAttempts.removeValue(forKey: operation.requestId)
            mobileOperationPollStartedAt.removeValue(forKey: operation.requestId)
            pendingMobileOperations.removeValue(forKey: operation.requestId)
            busyMobileDeviceIds.remove(pending.targetDeviceId)
            mobileOperationStore.deleteMobileConnectionOperation(
                requestId: operation.requestId, scope: scope
            )
            mobileConnectionError = nil
            if let user, let localDevice, let capabilities {
                refreshMobileConnectionsIfSupported(
                    user: user, capabilities: capabilities, localDevice: localDevice,
                    generation: activityGeneration
                )
            }
            NotificationCenter.default.post(name: .remoteMobileConnectionSlotReleased, object: nil)
            return
        }
        let serverDelay = Double(max(0, operation.pollAfterMs ?? 0)) / 1_000
        scheduleMobileOperationPoll(updated, after: max(2, serverDelay))
    }

    private func scheduleMobileOperationPoll(
        _ pending: RemotePendingMobileConnectionOperation, after serverDelay: TimeInterval
    ) {
        guard isActive else { return }
        let requestId = pending.request.requestId
        let startedAt = mobileOperationPollStartedAt[requestId] ?? Date()
        mobileOperationPollStartedAt[requestId] = startedAt
        let elapsed = Date().timeIntervalSince(startedAt)
        guard elapsed < 30 else {
            mobileOperationTimers[requestId]?.invalidate()
            mobileOperationTimers.removeValue(forKey: requestId)
            mobileOperationPollAttempts.removeValue(forKey: requestId)
            mobileOperationPollStartedAt.removeValue(forKey: requestId)
            busyMobileDeviceIds.remove(pending.targetDeviceId)
            mobileConnectionError = L10n.source("连接仍在断开，可稍后刷新查看结果。")
            os_log("Remote mobile connection receipt polling paused; reason=observation_window_elapsed",
                   log: AppLog.remote, type: .info)
            return
        }
        let attempt = mobileOperationPollAttempts[requestId] ?? 0
        let localDelay = [2.0, 5.0, 10.0][min(attempt, 2)]
        let delay = max(serverDelay, localDelay)
        mobileOperationPollAttempts[requestId] = attempt + 1
        mobileOperationTimers[requestId]?.invalidate()
        mobileOperationTimers[requestId] = Timer.scheduledTimer(
            withTimeInterval: delay, repeats: false
        ) { [weak self] _ in self?.pollMobileOperation(pending) }
    }

    private func pollMobileOperation(_ pending: RemotePendingMobileConnectionOperation) {
        guard isActive, let user, let localDevice, let scope = ownerScope else { return }
        let generation = activityGeneration
        service.fetchMobileConnectionOperation(
            requestId: pending.request.requestId, for: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self, self.isActive, self.activityGeneration == generation else { return }
            switch result {
            case .success(let operation):
                self.applyMobileOperation(operation, pending: pending, scope: scope)
            case .failure(let error):
                self.mobileConnectionError = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("连接状态查询失败。")
                let delay = Double((error as? RemoteAPIError)?.retryAfterMs ?? 0) / 1_000
                self.scheduleMobileOperationPoll(pending, after: delay)
            }
        }
    }

    private func restoreMobileOperations() {
        guard let scope = ownerScope else { return }
        mobileOperationStore.loadMobileConnectionOperations(scope: scope) { [weak self] result in
            guard let self, self.isActive, self.ownerScope == scope else { return }
            guard case .success(let records) = result else {
                os_log("Remote mobile operations restore failed", log: AppLog.remote, type: .error)
                return
            }
            for record in records {
                self.pendingMobileOperations[record.request.requestId] = record
                self.busyMobileDeviceIds.insert(record.targetDeviceId)
                self.mobileOperationPollStartedAt[record.request.requestId] = Date()
                self.scheduleMobileOperationPoll(record, after: 0)
            }
            os_log(
                "Remote mobile operations restored; count=%{public}d",
                log: AppLog.remote, type: .info, records.count
            )
        }
    }

    private func stopMobileOperationPolling() {
        mobileOperationTimers.values.forEach { $0.invalidate() }
        mobileOperationTimers.removeAll()
        mobileOperationPollAttempts.removeAll()
        mobileOperationPollStartedAt.removeAll()
    }

    private var ownerScope: RemoteOwnerScope? {
        guard let registration = localDevice?.registration else { return nil }
        return RemoteOwnerScope(
            userId: registration.userId, scopeKey: registration.scopeKey,
            mobileDeviceId: registration.deviceId,
            syncTarget: registration.syncTarget
        )
    }

    private func refreshMobileConnectionsIfSupported(
        user: LoginUser, capabilities: RemoteCapabilities,
        localDevice: RemoteLocalDeviceIdentity, generation: Int,
        completion: @escaping () -> Void = {}
    ) {
        mobileConnectionRefreshGeneration &+= 1
        let refreshGeneration = mobileConnectionRefreshGeneration
        guard capabilities.capabilities.contains("mobile_connection_management_v1"),
              capabilities.mobileConnectionPolicy?.managementAvailable == true else {
            mobileConnectionSnapshot = nil
            mobileConnectionError = nil
            completion()
            return
        }
        guard Date() >= mobileRefreshRetryAt else {
            completion()
            return
        }
        service.fetchMobileConnections(for: user, localDevice: localDevice) { [weak self] result in
            defer { completion() }
            guard let self, self.isActive, self.activityGeneration == generation,
                  self.mobileConnectionRefreshGeneration == refreshGeneration else { return }
            switch result {
            case .success(let snapshot):
                self.mobileConnectionSnapshot = snapshot
                self.mobileConnectionError = nil
                os_log(
                    "Remote mobile connection snapshot refreshed; count=%{public}ld presence=%{public}@ used=%{public}@ limit=%{public}ld currentSlot=%{public}@",
                    log: AppLog.remote, type: .info, snapshot.items.count,
                    snapshot.presenceAvailable ? "available" : "unavailable",
                    snapshot.used.map(String.init) ?? "unknown", snapshot.limit,
                    snapshot.currentDevice.occupiesSlot ? "occupied" : "unoccupied"
                )
            case .failure(let error):
                if let apiError = error as? RemoteAPIError, case .server(429, _, _, _) = apiError {
                    let delay = max(3, Double(apiError.retryAfterMs ?? 3_000) / 1_000)
                    self.mobileRefreshRetryAt = Date().addingTimeInterval(delay)
                    self.throttleManualRefresh(for: delay)
                }
                self.mobileConnectionError = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("App 连接列表暂不可用。")
                if let apiError = error as? RemoteAPIError,
                   case .server(429, _, _, _) = apiError,
                   self.mobileConnectionError == L10n.source("请求过于频繁，请稍后重试。") {
                    // Dismissing the message must not shorten the server's retry cooldown.
                    // Any subsequent error assignment cancels this timer.
                    self.mobileConnectionErrorDismissTimer = Timer.scheduledTimer(
                        withTimeInterval: 4, repeats: false
                    ) { [weak self] _ in
                        self?.mobileConnectionError = nil
                    }
                }
                os_log("Remote mobile connection snapshot refresh failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func select(_ device: RemoteDesktopDevice, entry: String = "devices") {
        guard device.hasReadAccess, let user = user else { return }
        if selectedDeviceId != device.deviceId {
            AppAnalytics.record(.device, [.operation: "select", .entry: entry, .devicePlatform: device.platform, .connectionStatus: device.connectionStatus])
        }
        selectedDeviceId = device.deviceId
        preferences.saveSelectedDeviceId(device.deviceId, ownerKey: RemoteAuthService.ownerKey(for: user))
        os_log("Remote desktop selected", log: AppLog.remote, type: .info)
    }

    func requestAccess(to device: RemoteDesktopDevice) {
        guard isActive, !busyDeviceIds.contains(device.deviceId),
              let user = user, let localDevice = localDevice else { return }
        busyDeviceIds.insert(device.deviceId)
        errorMessage = nil
        let analytics = AppAnalytics.begin(.device, [.operation: "request_access", .devicePlatform: device.platform,
            .deviceVersion: device.appVersion, .connectionStatus: device.connectionStatus, .grantStatus: device.grant?.status ?? "none"])
        let currentGeneration = activityGeneration
        os_log("Remote access request submitted", log: AppLog.remote, type: .info)
        service.requestAccess(to: device.deviceId, for: user, localDevice: localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.activityGeneration == currentGeneration else { return }
            self.busyDeviceIds.remove(device.deviceId)
            switch result {
            case .success: analytics.record(stage: "receipt", outcome: "success")
            case .failure(let error): analytics.record(stage: "receipt", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            switch result {
            case .failure(let error):
                self.errorMessage = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("连接申请失败，请稍后重试。")
                os_log("Remote access request failed", log: AppLog.remote, type: .error)
            case .success(let request):
                if self.analyticsAccess.count >= 100 { self.analyticsAccess.removeAll() }
                self.analyticsAccess[request.requestId] = (analytics, "")
                self.handleAccessRequest(request)
            }
        }
    }

    func revoke(_ device: RemoteDesktopDevice) {
        guard isActive, !busyDeviceIds.contains(device.deviceId),
              let grantId = device.grant?.grantId, let user = user, let localDevice = localDevice else { return }
        busyDeviceIds.insert(device.deviceId)
        let analytics = AppAnalytics.begin(.device, [.operation: "revoke_access", .devicePlatform: device.platform,
            .deviceVersion: device.appVersion, .connectionStatus: device.connectionStatus, .grantStatus: device.grant?.status ?? "none"])
        let currentGeneration = activityGeneration
        os_log("Remote grant revoke submitted", log: AppLog.remote, type: .info)
        service.revoke(grantId: grantId, deviceId: device.deviceId, for: user, localDevice: localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.activityGeneration == currentGeneration else { return }
            self.busyDeviceIds.remove(device.deviceId)
            switch result {
            case .success: analytics.record(stage: "receipt", outcome: "success")
            case .failure(let error): analytics.record(stage: "receipt", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            switch result {
            case .success:
                if self.selectedDeviceId == device.deviceId { self.selectedDeviceId = nil }
                NotificationCenter.default.post(name: .remoteAccessChanged, object: self)
                self.refresh()
            case .failure(let error):
                self.errorMessage = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("撤销手机授权失败，请稍后重试。")
                os_log("Remote grant revoke failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func retire(_ device: RemoteDesktopDevice) {
        guard isActive, !busyDeviceIds.contains(device.deviceId),
              let user = user, let localDevice = localDevice else { return }
        busyDeviceIds.insert(device.deviceId)
        let analytics = AppAnalytics.begin(.device, [.operation: "remove_device", .devicePlatform: device.platform,
            .deviceVersion: device.appVersion, .connectionStatus: device.connectionStatus, .grantStatus: device.grant?.status ?? "none"])
        let currentGeneration = activityGeneration
        os_log("Remote desktop retirement submitted", log: AppLog.remote, type: .info)
        service.retire(deviceId: device.deviceId, for: user, localDevice: localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.activityGeneration == currentGeneration else { return }
            self.busyDeviceIds.remove(device.deviceId)
            switch result {
            case .success: analytics.record(stage: "receipt", outcome: "success")
            case .failure(let error): analytics.record(stage: "receipt", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
            }
            switch result {
            case .success:
                self.pendingDeviceIds.remove(device.deviceId)
                self.pollTimers[device.deviceId]?.invalidate()
                self.pollTimers[device.deviceId] = nil
                if self.selectedDeviceId == device.deviceId { self.selectedDeviceId = nil }
                NotificationCenter.default.post(name: .remoteDeviceChanged, object: self)
                self.refresh()
            case .failure(let error):
                self.errorMessage = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("移除设备失败，请稍后重试。")
                os_log("Remote desktop retirement failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func removeConnection(for device: RemoteDesktopDevice) {
        guard isActive, !busyDeviceIds.contains(device.deviceId),
              let user, let localDevice, let scope = ownerScope,
              capabilities?.capabilities.contains("device_connection_management_v2") == true,
              capabilities?.deviceConnectionPolicy?.isAvailable == true,
              let connection = connectionSnapshot?.connections.first(where: { $0.deviceId == device.deviceId }),
              connection.canRemove == true, connection.connectionState != "removed" else { return }
        let request = RemoteDeviceConnectionOperationRequest(
            requestId: UUID().uuidString.lowercased(),
            expectedConnectionVersion: connection.connectionVersion
        )
        let pending = RemotePendingDeviceConnectionOperation(
            targetDeviceId: device.deviceId, request: request, operation: nil,
            createdAt: Date(), updatedAt: Date()
        )
        let analytics = AppAnalytics.beginUserAction(.device, [.operation: "disconnect"])
        busyDeviceIds.insert(device.deviceId)
        errorMessage = nil
        deviceConnectionOperationStore.persistDeviceConnectionOperation(
            pending, scope: scope
        ) { [weak self] result in
            guard let self, self.isActive else { return }
            switch result {
            case .failure(let error):
                analytics.fail(error)
                self.busyDeviceIds.remove(device.deviceId)
                self.errorMessage = error.localizedDescription
                os_log("Remote connection removal persistence failed", log: AppLog.remote, type: .error)
            case .success(let saved):
                self.pendingDeviceConnectionOperations[saved.request.requestId] = saved
                self.submitDeviceConnectionRemoval(
                    saved, user: user, localDevice: localDevice, scope: scope, analytics: analytics
                )
            }
        }
    }

    private func submitDeviceConnectionRemoval(
        _ pending: RemotePendingDeviceConnectionOperation, user: LoginUser,
        localDevice: RemoteLocalDeviceIdentity, scope: RemoteOwnerScope, analytics: AnalyticsUserAction? = nil
    ) {
        let currentGeneration = activityGeneration
        os_log("Remote connection removal submitted", log: AppLog.remote, type: .info)
        service.removeConnection(
            deviceId: pending.targetDeviceId, request: pending.request,
            for: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self, self.isActive, self.activityGeneration == currentGeneration else { return }
            analytics?.finish(result) {
                $0.requestId == pending.request.requestId && $0.deviceId == pending.targetDeviceId
            }
            switch result {
            case .success(let operation):
                self.applyDeviceConnectionOperation(operation, pending: pending, scope: scope)
            case .failure(let error):
                self.errorMessage = (error as? LocalizedError)?.errorDescription
                    ?? L10n.source("移除连接失败，请刷新后重试。")
                self.scheduleDeviceConnectionOperationPoll(pending, after: 2)
                os_log("Remote connection removal result uncertain", log: AppLog.remote, type: .error)
            }
        }
    }

    private func applyDeviceConnectionOperation(
        _ operation: RemoteDeviceConnectionOperation,
        pending: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope
    ) {
        guard operation.requestId == pending.request.requestId,
              operation.deviceId == pending.targetDeviceId else {
            errorMessage = L10n.source("移除连接失败，请刷新后重试。")
            scheduleDeviceConnectionOperationPoll(pending, after: 2)
            os_log("Remote desktop connection receipt binding rejected", log: AppLog.remote, type: .error)
            return
        }
        var updated = pending
        updated.operation = operation
        updated.updatedAt = Date()
        pendingDeviceConnectionOperations[operation.requestId] = updated
        deviceConnectionOperationStore.updateDeviceConnectionOperation(updated, scope: scope, completion: nil)
        os_log(
            "Remote desktop connection operation updated; release_state=%{public}@",
            log: AppLog.remote, type: .info, operation.releaseState ?? "unknown"
        )
        guard operation.releaseState == "released" else {
            scheduleDeviceConnectionOperationPoll(updated, after: 2)
            return
        }
        if operation.connectionState == "removed" {
            confirmedDisconnections[operation.deviceId] = operation.connectionVersion
        }
        deviceConnectionOperationTimers[operation.requestId]?.invalidate()
        deviceConnectionOperationTimers.removeValue(forKey: operation.requestId)
        deviceConnectionOperationPollAttempts.removeValue(forKey: operation.requestId)
        deviceConnectionOperationPollStartedAt.removeValue(forKey: operation.requestId)
        pendingDeviceConnectionOperations.removeValue(forKey: operation.requestId)
        busyDeviceIds.remove(pending.targetDeviceId)
        deviceConnectionOperationStore.deleteDeviceConnectionOperation(
            requestId: operation.requestId, scope: scope
        )
        errorMessage = nil
        NotificationCenter.default.post(name: .remoteDeviceChanged, object: self)
        refresh()
    }

    private func scheduleDeviceConnectionOperationPoll(
        _ pending: RemotePendingDeviceConnectionOperation, after serverDelay: TimeInterval
    ) {
        guard isActive else { return }
        let requestId = pending.request.requestId
        let startedAt = deviceConnectionOperationPollStartedAt[requestId] ?? Date()
        deviceConnectionOperationPollStartedAt[requestId] = startedAt
        guard Date().timeIntervalSince(startedAt) < 30 else {
            deviceConnectionOperationTimers[requestId]?.invalidate()
            deviceConnectionOperationTimers.removeValue(forKey: requestId)
            deviceConnectionOperationPollAttempts.removeValue(forKey: requestId)
            deviceConnectionOperationPollStartedAt.removeValue(forKey: requestId)
            busyDeviceIds.remove(pending.targetDeviceId)
            errorMessage = L10n.source("连接仍在移除，可稍后刷新查看结果。")
            os_log("Remote desktop connection receipt polling paused; reason=observation_window_elapsed",
                   log: AppLog.remote, type: .info)
            return
        }
        let attempt = deviceConnectionOperationPollAttempts[requestId] ?? 0
        let localDelay = [2.0, 5.0, 10.0][min(attempt, 2)]
        deviceConnectionOperationPollAttempts[requestId] = attempt + 1
        deviceConnectionOperationTimers[requestId]?.invalidate()
        deviceConnectionOperationTimers[requestId] = Timer.scheduledTimer(
            withTimeInterval: max(serverDelay, localDelay), repeats: false
        ) { [weak self] _ in self?.pollDeviceConnectionOperation(pending) }
    }

    private func pollDeviceConnectionOperation(_ pending: RemotePendingDeviceConnectionOperation) {
        guard isActive, let user, let localDevice, let scope = ownerScope else { return }
        let currentGeneration = activityGeneration
        service.fetchConnectionOperation(
            requestId: pending.request.requestId, for: user, localDevice: localDevice
        ) { [weak self] result in
            guard let self, self.isActive, self.activityGeneration == currentGeneration else { return }
            switch result {
            case .success(let operation):
                self.applyDeviceConnectionOperation(operation, pending: pending, scope: scope)
            case .failure(let error):
                if (error as? RemoteAPIError)?.isOperationNotFound == true {
                    self.submitDeviceConnectionRemoval(
                        pending, user: user, localDevice: localDevice, scope: scope
                    )
                } else {
                    self.scheduleDeviceConnectionOperationPoll(pending, after: 0)
                }
                os_log("Remote connection operation query failed", log: AppLog.remote, type: .error)
            }
        }
    }

    private func restoreDeviceConnectionOperations() {
        guard let scope = ownerScope else { return }
        deviceConnectionOperationStore.loadDeviceConnectionOperations(scope: scope) { [weak self] result in
            guard let self, self.isActive, self.ownerScope == scope else { return }
            guard case .success(let records) = result else {
                os_log("Remote desktop connection operations restore failed", log: AppLog.remote, type: .error)
                return
            }
            for record in records {
                self.pendingDeviceConnectionOperations[record.request.requestId] = record
                self.busyDeviceIds.insert(record.targetDeviceId)
                self.deviceConnectionOperationPollStartedAt[record.request.requestId] = Date()
                self.scheduleDeviceConnectionOperationPoll(record, after: 0)
            }
            os_log(
                "Remote desktop connection operations restored; count=%{public}d",
                log: AppLog.remote, type: .info, records.count
            )
        }
    }

    private func stopDeviceConnectionOperationPolling() {
        deviceConnectionOperationTimers.values.forEach { $0.invalidate() }
        deviceConnectionOperationTimers.removeAll()
        deviceConnectionOperationPollAttempts.removeAll()
        deviceConnectionOperationPollStartedAt.removeAll()
    }

    func connection(for device: RemoteDesktopDevice) -> RemoteDeviceConnection? {
        guard capabilities?.capabilities.contains("device_connection_management_v2") == true,
              capabilities?.deviceConnectionPolicy?.isAvailable == true else { return nil }
        return connectionsByDeviceId[device.deviceId]
    }

    func canRemoveConnection(for device: RemoteDesktopDevice) -> Bool {
        guard let connection = connection(for: device) else { return false }
        return connection.canRemove == true && connection.connectionState != "removed"
    }

    private func refreshConnectionsIfSupported(
        user: LoginUser, capabilities: RemoteCapabilities,
        localDevice: RemoteLocalDeviceIdentity, generation: Int,
        completion: @escaping () -> Void = {}
    ) {
        connectionRefreshGeneration &+= 1
        let refreshGeneration = connectionRefreshGeneration
        guard capabilities.deviceConnectionPolicy?.version == 2 else {
            connectionSnapshot = nil
            connectionsByDeviceId = [:]
            completion()
            return
        }
        os_log("Remote connection snapshot refresh requested", log: AppLog.remote, type: .debug)
        service.fetchConnections(for: user, localDevice: localDevice) { [weak self] result in
            defer { completion() }
            guard let self, self.isActive, self.activityGeneration == generation,
                  self.connectionRefreshGeneration == refreshGeneration else { return }
            switch result {
            case .success(let snapshot):
                self.connectionsByDeviceId = Dictionary(
                    snapshot.connections.map { ($0.deviceId, $0) },
                    uniquingKeysWith: { _, latest in latest }
                )
                for connection in snapshot.connections {
                    if connection.connectionState == "removed" {
                        self.confirmedDisconnections[connection.deviceId] = connection.connectionVersion
                    } else if let removedVersion = self.confirmedDisconnections[connection.deviceId],
                              connection.connectionVersion != removedVersion {
                        self.confirmedDisconnections.removeValue(forKey: connection.deviceId)
                    }
                }
                self.connectionSnapshot = snapshot
                os_log(
                    "Remote connection snapshot refreshed; count=%{public}d presence=%{public}@ slots=%{public}@",
                    log: AppLog.remote, type: .info, snapshot.connections.count,
                    snapshot.presenceAvailable ? "available" : "unavailable",
                    snapshot.quota.onlineSlotsUsed.map(String.init) ?? "unknown"
                )
            case .failure:
                // Connection management is an optional v2 enhancement. Keep the
                // established v1 device list usable when this secondary request fails.
                self.connectionSnapshot = nil
                self.connectionsByDeviceId = [:]
                os_log("Remote connection snapshot refresh failed", log: AppLog.remote, type: .error)
            }
        }
    }

    private func resetPresenceDisplay() {
        hasLoadedSnapshot = false
        presenceConfirmationTimer?.invalidate()
        presenceConfirmationTimer = nil
        presenceDisplay = RemoteDesktopPresenceDisplay()
        syncDisplay = RemoteDesktopSyncDisplay()
    }

    private func schedulePresenceConfirmation() {
        guard presenceDisplay.needsConfirmation || syncDisplay.needsConfirmation else {
            presenceConfirmationTimer?.invalidate()
            presenceConfirmationTimer = nil
            return
        }
        // Realtime events must not postpone the original confirmation deadline.
        guard presenceConfirmationTimer == nil, isActive else { return }
        presenceConfirmationTimer = Timer.scheduledTimer(
            withTimeInterval: RemoteDesktopPresenceDisplay.confirmationDelay, repeats: false
        ) { [weak self] _ in
            guard let self, self.isActive else { return }
            self.presenceConfirmationTimer = nil
            let now = ProcessInfo.processInfo.systemUptime
            self.presenceDisplay.expire(now: now)
            self.syncDisplay.expire(now: now)
            self.schedulePresenceConfirmation()
            self.refresh()
        }
    }

    func isConnectionRemoved(for device: RemoteDesktopDevice) -> Bool {
        connection(for: device)?.connectionState == "removed"
            || confirmedDisconnections[device.deviceId] != nil
    }

    func canStartTask(on device: RemoteDesktopDevice) -> Bool {
        guard let capabilities else { return false }
        return capabilities.supportsProtocolV1 && capabilities.features.sessionControl
            && capabilities.features.textInput && device.isAvailableForHomeTask && !isConnectionRemoved(for: device)
    }

    func deviceListItems(activeDeviceID: String?) -> [RemoteDeviceListItem] {
        RemoteDeviceListItem.ordered(devices.map { device in
            RemoteDeviceListItem(device: device, state: presentationState(for: device), activeDeviceID: activeDeviceID)
        })
    }

    func presentationState(for device: RemoteDesktopDevice) -> RemoteDesktopPresentationState {
        if isConnectionRemoved(for: device) {
            return .blocked(L10n.text("devices.connection.removed"))
        }
        if pendingDeviceIds.contains(device.deviceId) { return .waitingForApproval }
        return device.presentationState(connection: presenceDisplay.status(for: device), sync: syncDisplay.status(for: device))
    }

    private func handleBootstrap(_ state: RemoteBootstrapState) {
        guard isActive, user != nil else { return }
        switch state {
        case .ready(let capabilities, let localDevice):
            if self.localDevice?.registration?.syncTarget != localDevice.registration?.syncTarget {
                confirmedDisconnections = [:]
                resetPresenceDisplay()
                devices = []
            }
            self.capabilities = capabilities
            self.localDevice = localDevice
            let readyDeviceId = localDevice.registration?.deviceId
            if lastReadyDeviceId != readyDeviceId {
                lastReadyDeviceId = readyDeviceId
                restoreMobileOperations()
                restoreDeviceConnectionOperations()
                refresh()
            }
        case .protocolBlocked:
            capabilities = nil
            localDevice = nil
            isLoading = false
            errorMessage = RemoteProtocolEnvironment.message
        case .unavailable(let message), .failed(let message):
            if needsRegistration {
                suspendForSyncTargetRefresh()
                devices = []
                localDevice = nil
                capabilities = nil
            }
            isLoading = false
            errorMessage = message
        case .idle, .authenticating, .checkingCapabilities, .registeringDevice:
            // A foreground bootstrap can register the same mobile device again.
            // Its next ready state must still refresh and settle this loading UI.
            lastReadyDeviceId = nil
            isLoading = true
        }
    }

    private func handleRealtimeInvalidation() {
        guard isActive else { return }
        os_log("Remote device reconciliation requested", log: AppLog.renderer, type: .debug)
        if isLoading {
            needsRefreshAfterCurrentLoad = true
        } else {
            refresh()
        }
    }

    private func handleAccessRequest(_ request: RemoteAccessRequest) {
        if let tracked = analyticsAccess[request.requestId], tracked.status != request.status {
            let status = ["approved", "pending", "rejected", "expired"].contains(request.status) ? request.status : "unknown"
            tracked.operation.record(stage: "authorization", outcome: status)
            if request.status == "pending" { analyticsAccess[request.requestId] = (tracked.operation, request.status) }
            else { analyticsAccess.removeValue(forKey: request.requestId) }
        }
        switch request.status {
        case "approved":
            stopPolling(deviceId: request.deviceId)
            refresh()
        case "pending":
            pendingDeviceIds.insert(request.deviceId)
            startPolling(request)
        case "rejected":
            stopPolling(deviceId: request.deviceId)
            errorMessage = L10n.source("电脑拒绝了连接申请。")
        case "expired":
            stopPolling(deviceId: request.deviceId)
            errorMessage = L10n.source("连接申请已过期，请重新申请。")
        default:
            errorMessage = L10n.source("连接申请返回了未知状态，请刷新后重试。")
        }
    }

    private func startPolling(_ request: RemoteAccessRequest) {
        guard isActive, pollTimers[request.deviceId] == nil else { return }
        guard let expiration = RemoteAccessPollingPolicy.expirationDate(from: request.expiresAt),
              expiration > Date() else {
            stopPolling(deviceId: request.deviceId)
            errorMessage = L10n.source("连接申请已过期，请重新申请。")
            return
        }
        let currentGeneration = activityGeneration
        let timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            guard let self = self, self.isActive, self.activityGeneration == currentGeneration,
                  let user = self.user, let localDevice = self.localDevice else { return }
            if expiration <= Date() {
                self.stopPolling(deviceId: request.deviceId)
                self.errorMessage = L10n.source("连接申请已过期，请重新申请。")
                return
            }
            guard !self.pollInFlightDeviceIds.contains(request.deviceId) else { return }
            self.pollInFlightDeviceIds.insert(request.deviceId)
            self.service.queryAccess(requestId: request.requestId, for: user, localDevice: localDevice) { [weak self] result in
                guard let self = self, self.isActive, self.activityGeneration == currentGeneration else { return }
                self.pollInFlightDeviceIds.remove(request.deviceId)
                switch result {
                case .success(let updated): self.handleAccessRequest(updated)
                case .failure(let error):
                    self.errorMessage = (error as? LocalizedError)?.errorDescription
                        ?? L10n.source("连接状态查询失败。")
                }
            }
        }
        pollTimers[request.deviceId] = timer
    }

    private func stopPolling() {
        pollTimers.values.forEach { $0.invalidate() }
        pollTimers.removeAll()
        pollInFlightDeviceIds.removeAll()
        pendingDeviceIds.removeAll()
    }

    private func stopPolling(deviceId: String) {
        pollTimers[deviceId]?.invalidate()
        pollTimers[deviceId] = nil
        pollInFlightDeviceIds.remove(deviceId)
        pendingDeviceIds.remove(deviceId)
    }

}

struct RemoteDevicesView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @ObservedObject var viewModel: RemoteDevicesViewModel
    @ObservedObject private var connectivity = RemoteConnectivity.shared
    let openDrawer: () -> Void
    let isActive: Bool
    var activeComputerDeviceID: String? = nil
    var isCloudMode: Bool = false
    var onUseDevice: ((RemoteDesktopDevice) -> Void)? = nil
    @State private var activeAlert: RemoteDeviceAlert?
    @State private var showsAddAnotherComputer = false

    var body: some View {
        GeometryReader { viewport in
            let split = LobsterDuoLayout.usesColumns(
                enabled: duo, width: viewport.size.width,
                largeText: sizeCategory.isAccessibilityCategory)
            VStack(spacing: 0) {
                ScrollView(showsIndicators: false) {
                    pageContent(split: split)
                        .padding(.horizontal, LobsterTheme.Metrics.pageHorizontalPadding)
                        .padding(.top, LobsterTheme.Spacing.medium)
                        .padding(.bottom, LobsterTheme.Spacing.xxLarge)
                        .frame(maxWidth: LobsterDuoLayout.formContentWidth(enabled: duo, split: split))
                        .frame(maxWidth: .infinity)
                }
                .refreshable {
                    await pullToRefresh()
                }
            }
            .lobsterTopBar { header }
        }
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.groupedCanvas.edgesIgnoringSafeArea(.all))
        .onAppear {
            os_log("Remote device view appeared", log: AppLog.renderer, type: .info)
        }
        .onReceive(connectivity.$isAvailable.removeDuplicates().dropFirst()) { available in
            os_log("Remote device renderer connectivity changed; available=%{public}@ cached_devices=%{public}ld",
                   log: AppLog.renderer, type: .info, available ? "true" : "false", viewModel.devices.count)
            if available && isActive { viewModel.refresh() }
        }
        .onChange(of: isActive) { active in
            if !active {
                viewModel.pause()
                showsAddAnotherComputer = false
            }
        }
        .onDisappear {
            os_log("Remote device view disappeared", log: AppLog.renderer, type: .info)
            self.viewModel.pause()
        }
        // Keep a single alert presenter: a parent legacy alert can suppress row alerts.
        .lobsterAlert(item: $activeAlert) { alert in
            switch alert {
            case .recovery(let titleKey, let messageKey):
                return LobsterAlert(
                    title: Text(L10n.text(titleKey)),
                    message: Text(L10n.text(messageKey)),
                    dismissButton: .default(Text(L10n.text("devices.connection.recovery.dismiss")))
                )
            case .confirmation(let item):
                return LobsterAlert(
                    title: Text(item.title),
                    message: Text(item.message),
                    primaryButton: .destructive(Text(item.confirmTitle)) {
                        os_log(
                            "Remote device destructive action confirmed; action=%{public}@",
                            log: AppLog.renderer, type: .info, item.logValue
                        )
                        switch item.action {
                        case .retire:
                            if let device = item.desktopDevice { self.viewModel.retire(device) }
                        case .disconnectMobile:
                            if let connection = item.mobileConnection {
                                self.viewModel.disconnectMobileConnection(connection)
                            }
                        }
                    },
                    secondaryButton: .cancel()
                )
            }
        }
    }

    @ViewBuilder
    private func pageContent(split: Bool) -> some View {
        if !connectivity.isAvailable && viewModel.devices.isEmpty {
            VStack(spacing: 16) {
                RemoteStateContent(
                    icon: .wifiOff,
                    title: L10n.source("暂时无法加载电脑"),
                    message: L10n.source("网络不可用，请检查网络连接。")
                )
                .frame(maxWidth: .infinity)
                .onAppear {
                    os_log("Remote offline empty state displayed", log: AppLog.renderer, type: .info)
                }
                mobileIdentityFooter
            }
        } else if viewModel.isLoading && !viewModel.hasLoadedSnapshot && viewModel.devices.isEmpty {
            VStack(spacing: 14) {
                LobsterActivityIndicator()
                Text(L10n.source("设备加载中"))
                    .lobsterFont(.body)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 64)
        } else if let error = viewModel.errorMessage, viewModel.devices.isEmpty {
            VStack(spacing: 16) {
                RemoteStateContent(
                    icon: .wifiOff,
                    title: L10n.source("暂时无法加载电脑"),
                    message: error,
                    retry: { viewModel.refreshManually() },
                    isRetryDisabled: viewModel.isLoading || viewModel.isRefreshThrottled || !connectivity.isAvailable
                )
                .frame(maxWidth: .infinity)
                if viewModel.needsRegistration {
                    Button(L10n.text("remote.identity.register"), action: viewModel.registerAgain)
                        .disabled(!connectivity.isAvailable)
                }
                mobileIdentityFooter
            }
        } else if viewModel.devices.isEmpty {
            emptyOnboardingContent(split: split)
        } else {
            connectedManagementContent(split: split)
        }
    }

    private func emptyOnboardingContent(split: Bool) -> some View {
        LobsterAdaptiveColumns(split: split, spacing: split ? 20 : 16) {
            RemotePCShowcaseCard()
                .frame(maxWidth: .infinity)

            VStack(alignment: .leading, spacing: 14) {
                RemotePCSetupStepsCard(
                    isChecking: viewModel.isLoading,
                    isDisabled: !connectivity.isAvailable || viewModel.isLoading || viewModel.isRefreshThrottled,
                    checkConnection: {
                        viewModel.refreshManually(entry: "devices_empty_check")
                    }
                )
                mobileIdentityFooter
            }
            .frame(maxWidth: .infinity)
        }
        .transaction { transaction in
            transaction.animation = nil
        }
    }

    private func connectedManagementContent(split: Bool) -> some View {
        LobsterAdaptiveColumns(split: split, spacing: split ? 20 : 16) {
            deviceList
                .frame(maxWidth: .infinity)

            VStack(alignment: .leading, spacing: 14) {
                RemoteAddAnotherComputerCard(
                    isExpanded: split ? .constant(true) : $showsAddAnotherComputer,
                    collapsible: !split
                )
                mobileIdentityFooter
            }
            .frame(maxWidth: split ? 360 : .infinity)
        }
        .transaction { transaction in
            transaction.animation = nil
        }
    }

    @ViewBuilder
    private var mobileIdentityFooter: some View {
        if let phone = viewModel.currentMobileDeviceIdentity {
            CurrentMobileDeviceFooter(name: phone.name, code: phone.code)
        }
    }

    @MainActor
    private func pullToRefresh() async {
        guard connectivity.isAvailable, !viewModel.isLoading, !viewModel.isRefreshThrottled else { return }
        viewModel.refreshManually(entry: "devices_pull")
        for _ in 0..<60 {
            if Task.isCancelled || !viewModel.isLoading { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    private var header: some View {
        ZStack {
            Text(L10n.text("home.quick_action.connect_computer"))
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)

            HStack {
                AppDrawerButton(action: openDrawer)
                Spacer()
                Button(action: { viewModel.refreshManually() }) {
                    Group {
                        if viewModel.isLoading {
                            LobsterActivityIndicator()
                        } else {
                            LobsterIcon(.refresh, size: 18)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                        }
                    }
                    .frame(
                        width: LobsterTheme.Metrics.iconButton,
                        height: LobsterTheme.Metrics.iconButton
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .disabled(!connectivity.isAvailable || viewModel.isLoading || viewModel.isRefreshThrottled)
                .opacity(!viewModel.isLoading && (!connectivity.isAvailable || viewModel.isRefreshThrottled) ? 0.45 : 1)
                .accessibility(label: Text(L10n.source("刷新电脑列表")))
            }
        }
        .frame(height: 56)
        .padding(.horizontal, LobsterTheme.Spacing.medium)
    }

    private var deviceList: some View {
        VStack(alignment: .leading, spacing: 14) {
            // App connection management is temporarily hidden by product policy.
            if !connectivity.isAvailable {
                RemoteConnectivityBanner(message: L10n.source("网络不可用，显示上次同步的电脑状态"))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            if let error = viewModel.errorMessage {
                Text(error)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.notification)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(LobsterTheme.Spacing.medium)
                    .background(LobsterTheme.Colors.notification.opacity(0.08))
                    .cornerRadius(LobsterTheme.Radius.control)
            }

            HStack(alignment: .center, spacing: 8) {
                Text(L10n.source("我的电脑"))
                    .lobsterFont(.sectionTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    Circle()
                        .fill(onlineSlotCount > 0 ? LobsterTheme.Colors.statusOnline : LobsterTheme.Colors.supportingIcon)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                    Text(onlineStatusPillText)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(LobsterTheme.Colors.elevatedSurface, in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                        .allowsHitTesting(false)
                )
            }
            .padding(.horizontal, 2)

            if let checked = viewModel.deviceStatusCheckedAt {
                Text(L10n.text("devices.status.checked", checked.formatted(date: .abbreviated, time: .shortened)))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .padding(.horizontal, 2)
            }

            ForEach(viewModel.deviceListItems(activeDeviceID: activeDeviceID)) { item in
                let device = item.device
                RemoteDeviceRow(
                    device: device,
                    state: item.state,
                    canStartTask: viewModel.canStartTask(on: device),
                    connection: viewModel.connection(for: device),
                    isConnectionRemoved: viewModel.isConnectionRemoved(for: device),
                    isSelected: item.isActive,
                    isBusy: viewModel.busyDeviceIds.contains(device.deviceId),
                    isRefreshing: viewModel.isLoading,
                    isRefreshDisabled: !connectivity.isAvailable || viewModel.isLoading || viewModel.isRefreshThrottled,
                    useDevice: onUseDevice.map { action in { action(device) } },
                    refreshStatus: { self.viewModel.refreshManually(entry: "devices_sync_stale") },
                    requestAccess: { self.viewModel.requestAccess(to: device) },
                    retire: {
                        DispatchQueue.main.async {
                            self.activeAlert = .confirmation(.retire(device))
                        }
                    },
                    showRecoveryHelp: { titleKey, messageKey in
                        DispatchQueue.main.async {
                            self.activeAlert = .recovery(titleKey: titleKey, messageKey: messageKey)
                        }
                    }
                )
            }

            if let quotaNote = quotaFootnoteText {
                Text(quotaNote)
                    .lobsterFont(.caption)
                    .foregroundColor(isAtQuotaLimit
                        ? LobsterTheme.Colors.catalogWarning
                        : LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
        }
    }

    private var activeDeviceID: String? {
        guard onUseDevice != nil else { return viewModel.selectedDeviceId }
        return isCloudMode ? nil : activeComputerDeviceID
    }

    private var onlineSlotCount: Int {
        if let snapshot = viewModel.connectionSnapshot, snapshot.presenceAvailable, let used = snapshot.quota.onlineSlotsUsed {
            return used
        }
        if let used = viewModel.quota?.onlineSlotsUsed {
            return used
        }
        return viewModel.devices.filter { $0.connectionStatus == "online" }.count
    }

    private var maxOnlineDesktops: Int? {
        if let snapshot = viewModel.connectionSnapshot, snapshot.presenceAvailable {
            return snapshot.quota.maxOnlineDesktops
        }
        return viewModel.quota?.maxOnlineDesktops
    }

    private var isAtQuotaLimit: Bool {
        guard let max = maxOnlineDesktops, max > 0 else { return false }
        return onlineSlotCount >= max
    }

    private var onlineStatusPillText: String {
        if let max = maxOnlineDesktops, max > 0 {
            return L10n.text("devices.onlineSlot.summary", onlineSlotCount, max)
        }
        return L10n.text("devices.onlineSlot.count", onlineSlotCount)
    }

    private var quotaFootnoteText: String? {
        if let snapshot = viewModel.connectionSnapshot {
            guard snapshot.presenceAvailable, let used = snapshot.quota.onlineSlotsUsed else {
                return L10n.source("连接名额暂不可用")
            }
            if used >= snapshot.quota.maxOnlineDesktops {
                return L10n.source("电脑连接已占用 %lld 台（最多 %lld 台，含断线重连保留）",
                                   used, snapshot.quota.maxOnlineDesktops)
            }
            return L10n.text("devices.quota.normal", snapshot.quota.maxOnlineDesktops)
        }
        if let quota = viewModel.quota {
            guard let used = quota.onlineSlotsUsed else {
                return L10n.source("连接名额暂不可用")
            }
            if used >= quota.maxOnlineDesktops {
                return L10n.source("电脑连接已占用 %lld 台（最多 %lld 台，含断线重连保留）",
                                   used, quota.maxOnlineDesktops)
            }
            return L10n.text("devices.quota.normal", quota.maxOnlineDesktops)
        }
        return nil
    }

    private var mobileConnectionSection: some View {
        VStack(alignment: .leading, spacing: LobsterTheme.Spacing.medium) {
            Text(L10n.source("App 连接管理"))
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.secondaryText)

            if let error = viewModel.mobileConnectionError {
                Text(error)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.notification)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let snapshot = viewModel.mobileConnectionSnapshot {
                Text(snapshot.presenceAvailable && snapshot.used != nil
                    ? L10n.source("当前空间 App 已连接 %lld 台（最多 %lld 台）", snapshot.used ?? 0, snapshot.limit)
                    : L10n.source("App 连接状态暂不可用"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if (snapshot.currentDevice.occupiesSlot && snapshot.currentDevice.state != "active") ||
                    snapshot.items.contains(where: { $0.occupiesSlot && $0.state != "active" }) {
                    Text(L10n.source("连接中、等待恢复和正在断开的 App 也占用名额。"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // Reaching capacity does not block an App that already owns a slot.
                if snapshot.isCurrentDeviceBlockedByCapacity, let used = snapshot.used {
                    Text(L10n.source(
                        "当前空间的连接数已满（%lld/%lld）。选择一个设备断开连接后，可在此设备继续使用。",
                        used, snapshot.limit
                    ))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.notification)
                        .fixedSize(horizontal: false, vertical: true)
                }
                RemoteMobileConnectionRow(
                    connection: snapshot.currentDevice, isCurrent: true,
                    isBusy: viewModel.busyMobileDeviceIds.contains(snapshot.currentDevice.deviceId),
                    disconnect: {}
                )
                ForEach(snapshot.items) { connection in
                    RemoteMobileConnectionRow(
                        connection: connection, isCurrent: false,
                        isBusy: viewModel.busyMobileDeviceIds.contains(connection.deviceId),
                        disconnect: { self.activeAlert = .confirmation(.disconnectMobile(connection)) }
                    )
                }
            } else if viewModel.mobileConnectionError == nil {
                HStack(spacing: LobsterTheme.Spacing.small) {
                    LobsterActivityIndicator()
                    Text(L10n.source("正在加载 App 连接…"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                }
            }
        }
    }
}

private struct CurrentMobileDeviceFooter: View {
    let name: String
    let code: String
    @State private var copied = false
    @State private var copyReset: DispatchWorkItem?

    var body: some View {
        Button(action: copyCode) {
            HStack(alignment: .center, spacing: 8) {
                LobsterIcon(.phone, size: 14)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
                Text(L10n.text("devices.mobileFooter.label", name, code))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                LobsterIcon(copied ? .check : .copy, size: 13)
                    .foregroundColor(copied
                        ? LobsterTheme.Colors.catalogSuccess
                        : LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDevicePressStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(Text(L10n.text(copied ? "devices.mobileCode.copied" : "devices.mobileCode.copy")))
        .accessibilityIdentifier("devices.currentMobileIdentity")
        .onDisappear {
            copyReset?.cancel()
            copyReset = nil
            copied = false
        }
    }

    private func copyCode() {
        UIPasteboard.general.string = code
        LobsterHaptics.play(.copied)
        copied = true
        UIAccessibility.post(notification: .announcement,
                             argument: L10n.text("devices.mobileCode.copied"))
        copyReset?.cancel()
        let reset = DispatchWorkItem { copied = false }
        copyReset = reset
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: reset)
    }
}

private struct RemotePCShowcaseCard: View {
    @Environment(\.lobsterDuoEnabled) private var duo

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 6) {
                LobsterIcon(.computer, size: 12)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                Text(L10n.text("devices.hero.badge"))
                    .lobsterFont(.badge)
                    .foregroundColor(LobsterTheme.Colors.titleText)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(LobsterTheme.Colors.homeAuxiliarySurface, in: Capsule())

            VStack(alignment: .leading, spacing: 6) {
                Text(L10n.text("devices.hero.title"))
                    .lobsterFont(.sectionTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(L10n.text("devices.hero.subtitle"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Image("DeviceManagementHero")
                .resizable()
                .scaledToFit()
                .frame(maxHeight: duo ? 230 : 184)
                .frame(maxWidth: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                        .allowsHitTesting(false)
                )
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 12) {
                featureRow(
                    symbol: "folder",
                    title: L10n.text("devices.hero.feature1.title"),
                    subtitle: L10n.text("devices.hero.feature1.subtitle")
                )
                featureRow(
                    symbol: "terminal",
                    title: L10n.text("devices.hero.feature2.title"),
                    subtitle: L10n.text("devices.hero.feature2.subtitle")
                )
                featureRow(
                    symbol: "checkmark.shield",
                    title: L10n.text("devices.hero.feature3.title"),
                    subtitle: L10n.text("devices.hero.feature3.subtitle")
                )
            }

            RemoteDesktopDownloadActions()
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.65), radius: 6, y: 2)
    }

    private func featureRow(symbol: String, title: String, subtitle: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .regular))
                .foregroundColor(LobsterTheme.Colors.titleText)
                .frame(width: 32, height: 32)
                .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .lobsterFont(.emphasis)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(subtitle)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct RemotePCSetupStepsCard: View {
    let isChecking: Bool
    let isDisabled: Bool
    let checkConnection: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L10n.text("devices.steps.title"))
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .accessibilityAddTraits(.isHeader)

            VStack(alignment: .leading, spacing: 12) {
                stepRow(
                    number: 1,
                    title: L10n.text("devices.steps.1.title"),
                    detail: L10n.text("devices.steps.1.detail")
                )
                stepRow(
                    number: 2,
                    title: L10n.text("devices.steps.2.title"),
                    detail: L10n.text("devices.steps.2.detail")
                )
                stepRow(
                    number: 3,
                    title: L10n.text("devices.steps.3.title"),
                    detail: L10n.text("devices.steps.3.detail")
                )
            }

            Button(action: checkConnection) {
                HStack(spacing: 8) {
                    if isChecking {
                        LobsterActivityIndicator()
                    } else {
                        LobsterIcon(.refresh, size: 15)
                    }
                    Text(L10n.text(isChecking ? "devices.steps.checking" : "devices.steps.checkConnection"))
                        .lobsterFont(.emphasis)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .foregroundColor(LobsterTheme.Colors.titleText)
                .frame(maxWidth: .infinity, minHeight: 44)
                .padding(.horizontal, 14)
                .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                        .allowsHitTesting(false)
                )
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(RemoteDevicePressStyle())
            .disabled(isDisabled)
            .accessibilityIdentifier("devices.checkConnection")
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.65), radius: 6, y: 2)
    }

    private func stepRow(number: Int, title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: "\(number)")
                .lobsterFont(size: 12, weight: .semibold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .frame(width: 24, height: 24)
                .background(LobsterTheme.Colors.homeAuxiliarySurface, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(detail)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct RemoteAddAnotherComputerCard: View {
    @Binding var isExpanded: Bool
    let collapsible: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if collapsible {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    withAnimation(.easeInOut(duration: 0.2)) {
                        isExpanded.toggle()
                    }
                } label: {
                    headerRow
                }
                .buttonStyle(RemoteDevicePressStyle())
                .accessibilityIdentifier("devices.addAnotherComputer")
            } else {
                headerRow
            }

            if isExpanded {
                VStack(alignment: .leading, spacing: 12) {
                    Rectangle()
                        .fill(LobsterTheme.Colors.separator)
                        .frame(height: 0.5)
                        .accessibilityHidden(true)
                    Text(L10n.text("devices.addAnother.hint"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    RemoteDesktopDownloadActions()
                }
                .padding(.top, 12)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.55), radius: 5, y: 2)
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "plus")
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(LobsterTheme.Colors.titleText)
                .frame(width: 38, height: 38)
                .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.text("devices.addAnother.title"))
                    .lobsterFont(.cardTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(L10n.text("devices.addAnother.subtitle"))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if collapsible {
                Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct RemoteDesktopDownloadActions: View {
    @State private var copied = false
    @State private var copyReset: DispatchWorkItem?

    private let website = "https://lobsterai.youdao.com/"
    private var websiteURL: URL? { URL(string: website) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            sendToComputerButton
            copyWebsiteButton
        }
        .onDisappear {
            copyReset?.cancel()
            copyReset = nil
            copied = false
        }
    }

    @ViewBuilder
    private var sendToComputerButton: some View {
        if let url = websiteURL {
            if #available(iOS 16.0, *) {
                ShareLink(item: url, message: Text(L10n.text("devices.download.shareMessage"))) {
                    sendToComputerLabel
                }
                .buttonStyle(RemoteDevicePressStyle())
                .accessibilityLabel(Text(L10n.text("devices.download.sendToComputer")))
            } else {
                Button {
                    presentLegacyShareSheet(url: url, message: L10n.text("devices.download.shareMessage"))
                } label: {
                    sendToComputerLabel
                }
                .buttonStyle(RemoteDevicePressStyle())
                .accessibilityLabel(Text(L10n.text("devices.download.sendToComputer")))
            }
        }
    }

    private var sendToComputerLabel: some View {
        HStack(spacing: 8) {
            Image(systemName: "square.and.arrow.up")
                .font(.system(size: 15, weight: .semibold))
                .accessibilityHidden(true)
            Text(L10n.text("devices.download.sendToComputer"))
                .lobsterFont(.buttonLabel)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundColor(LobsterTheme.Colors.primaryActionText)
        .frame(maxWidth: .infinity, minHeight: 46)
        .padding(.horizontal, 16)
        .background(LobsterTheme.Colors.primaryActionSurface, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private var copyWebsiteButton: some View {
        Button(action: copyWebsite) {
            HStack(spacing: 8) {
                Text(verbatim: "lobsterai.youdao.com")
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 8)
                HStack(spacing: 4) {
                    LobsterIcon(copied ? .check : .copy, size: 15)
                    Text(L10n.text(copied ? "devices.download.copiedShort" : "devices.download.copyShort"))
                        .lobsterFont(.caption)
                }
                .foregroundColor(copied
                    ? LobsterTheme.Colors.catalogSuccess
                    : LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                    .allowsHitTesting(false)
            )
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(RemoteDevicePressStyle())
        .accessibilityLabel(Text(L10n.text(copied
            ? "devices.download.copied" : "devices.download.copy")))
        .accessibilityValue(Text(verbatim: website))
    }

    private func copyWebsite() {
        UIPasteboard.general.string = website
        LobsterHaptics.play(.copied)
        copied = true
        UIAccessibility.post(notification: .announcement,
                             argument: L10n.text("devices.download.copied"))
        copyReset?.cancel()
        let reset = DispatchWorkItem { copied = false }
        copyReset = reset
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: reset)
    }

    private func presentLegacyShareSheet(url: URL, message: String) {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        guard var top = scene?.windows.first(where: \.isKeyWindow)?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        let activity = UIActivityViewController(activityItems: [message, url], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        top.present(activity, animated: true)
    }
}

private struct RemoteMobileConnectionRow: View {
    let connection: RemoteMobileConnection
    let isCurrent: Bool
    let isBusy: Bool
    let disconnect: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: LobsterTheme.Spacing.medium) {
            HStack(alignment: .top, spacing: 12) {
                LobsterIcon(.phone, size: 19)
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 40, height: 40)
                    .background(LobsterTheme.Colors.surface)
                    .clipShape(Circle())
                    .overlay(alignment: .topTrailing) {
                        Circle()
                            .fill(statusColor)
                            .frame(width: 8, height: 8)
                            .overlay(Circle().stroke(LobsterTheme.Colors.elevatedSurface, lineWidth: 2))
                            .offset(x: -1, y: 1)
                    }
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: LobsterTheme.Spacing.xSmall) {
                    Text(isCurrent ? (connection.registeredName ?? L10n.source("此设备")) : connection.displayName)
                        .lobsterFont(.cardTitle)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineLimit(2)
                    Text(detail)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(statusTitle)
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(statusColor)
                }
                Spacer()
                if isBusy { LobsterActivityIndicator() }
            }
            if !isCurrent && connection.canDisconnect {
                RemoteDeviceActionButton(
                    title: connection.state == "closing"
                        ? L10n.source("正在断开") : L10n.source("断开此 App 连接"),
                    style: .destructive, action: disconnect
                )
                .disabled(isBusy || connection.state == "closing")
            }
        }
        .padding(.horizontal, LobsterTheme.Spacing.large)
        .padding(.vertical, LobsterTheme.Spacing.medium)
        .background(LobsterTheme.Colors.elevatedSurface)
        .cornerRadius(12)
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
        )
    }

    private var detail: String {
        if isCurrent {
            let code = L10n.source("设备识别码 %@", connection.shortLabel)
            return connection.registeredName == nil ? code : "\(L10n.source("此设备")) · \(code)"
        }
        let platform = connection.platform.lowercased() == "ios" ? "iOS" : connection.platform.uppercased()
        return "\(platform) · \(connection.shortLabel)"
    }

    private var statusTitle: String {
        switch connection.state {
        case "active": return L10n.source("在线")
        case "pending": return L10n.source("正在连接")
        case "recovering": return L10n.source("暂时断线，等待恢复")
        case "closing": return L10n.source("正在断开")
        case "not_connected": return L10n.source("尚未连接，不占名额")
        default: return L10n.source("状态未知")
        }
    }

    private var statusColor: Color {
        switch connection.state {
        case "active": return LobsterTheme.Colors.statusOnline
        case "pending", "recovering", "closing": return LobsterTheme.Colors.catalogWarning
        default: return LobsterTheme.Colors.catalogSecondaryText
        }
    }
}

private struct RemoteDeviceRow: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let device: RemoteDesktopDevice
    let state: RemoteDesktopPresentationState
    let canStartTask: Bool
    let connection: RemoteDeviceConnection?
    let isConnectionRemoved: Bool
    let isSelected: Bool
    let isBusy: Bool
    let isRefreshing: Bool
    let isRefreshDisabled: Bool
    let useDevice: (() -> Void)?
    let refreshStatus: () -> Void
    let requestAccess: () -> Void
    let retire: () -> Void
    let showRecoveryHelp: (String, String) -> Void

    private static let relativeDateFormatter: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return formatter
    }()

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                ZStack(alignment: .topTrailing) {
                    Image(systemName: device.platformSymbolName)
                        .font(.system(size: 19, weight: .regular))
                        .foregroundColor(iconForegroundColor)
                        .frame(width: 44, height: 44)
                        .background(iconBackgroundColor, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                    statusBadgeDot
                        .offset(x: 2, y: -2)
                }
                .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .center, spacing: 6) {
                        Text(device.displayName)
                            .lobsterFont(.cardTitle)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .lineLimit(2)
                        if isSelected {
                            Text(L10n.text("devices.badge.current"))
                                .lobsterFont(.badge)
                                .foregroundColor(isOnlineConnected
                                    ? LobsterTheme.Colors.titleText
                                    : LobsterTheme.Colors.secondaryText)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(LobsterTheme.Colors.deviceCurrentBadgeSurface, in: Capsule())
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                    if let meta = device.metadataSummary {
                        Text(verbatim: meta)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .lineLimit(2)
                    }
                    Text(statusTitle)
                        .lobsterFont(.caption)
                        .foregroundColor(statusTextColor)
                        .fixedSize(horizontal: false, vertical: true)
                    if state == .available, let progress = device.historyStatusLabel {
                        Text(progress)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)

                if isBusy || state == .waitingForApproval {
                    LobsterActivityIndicator()
                        .frame(width: 36, height: 36)
                } else {
                    managementMenu
                }
            }

            if state == .waitingForApproval {
                Text(L10n.text("devices.approval.waitingHint"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            } else if needsRecoveryHelp {
                recoveryBar
                if device.hasReadAccess, let useDevice {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        useDevice()
                    } label: {
                        HStack(spacing: 6) {
                            Text(L10n.text(isSelected
                                ? "devices.action.viewHistory"
                                : "devices.action.useForHistory"))
                                .lobsterFont(.emphasis)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Image(systemName: "arrow.right")
                                .font(.system(size: 12, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                        .background(
                            LobsterTheme.Colors.secondarySurface,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(RemoteDevicePressStyle())
                    .disabled(isBusy)
                    .accessibilityIdentifier("devices.row.use.\(device.id)")
                }
            } else if canRequestAccess {
                RemoteDeviceActionButton(title: L10n.text("devices.action.connect"), style: .primary, action: requestAccess)
                    .disabled(isBusy)
            } else if device.hasReadAccess, isOnlineConnected {
                if state == .stale {
                    staleSyncNoticeBar
                } else if state == .syncError {
                    syncErrorNoticeBar
                }
                if device.isSyncOnly {
                    Text(L10n.text("devices.syncOnly.guide"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                if let useDevice {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        useDevice()
                    } label: {
                        HStack(spacing: 6) {
                            Text(L10n.text(!canStartTask
                                ? (isSelected ? "devices.action.viewTasks" : "devices.action.useComputer")
                                : (isSelected ? "devices.action.startTask" : "devices.action.useComputer")))
                                .lobsterFont(.emphasis)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Image(systemName: "arrow.right")
                                .font(.system(size: 12, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        .foregroundColor(isSelected
                            ? LobsterTheme.Colors.primaryActionText
                            : LobsterTheme.Colors.titleText)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                        .background(
                            isSelected
                                ? LobsterTheme.Colors.primaryActionSurface
                                : LobsterTheme.Colors.secondarySurface,
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                        )
                        .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(RemoteDevicePressStyle())
                    .disabled(isBusy)
                    .accessibilityIdentifier("devices.row.use.\(device.id)")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(LobsterTheme.Colors.elevatedSurface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(cardBorderColor, lineWidth: isSelected ? 0.75 : 0.5)
                .allowsHitTesting(false)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.65), radius: 6, y: 2)
    }

    @ViewBuilder
    private var statusBadgeDot: some View {
        if isOnlineConnected {
            LobsterBreathingDot(
                color: stateColor,
                size: 8,
                isPulsing: state == .available || state == .stale
            )
            .padding(2)
            .background(Circle().fill(LobsterTheme.Colors.elevatedSurface))
        } else {
            Circle()
                .fill(stateColor)
                .frame(width: 9, height: 9)
                .overlay(Circle().stroke(LobsterTheme.Colors.elevatedSurface, lineWidth: 2))
        }
    }

    private var managementMenu: some View {
        Menu {
            if device.hasReadAccess, let useDevice {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    useDevice()
                } label: {
                    Label(
                        L10n.text(isSelected ? "devices.menu.openWorkspace" : "devices.menu.switchTo"),
                        systemImage: "arrow.right.circle"
                    )
                }
            }
            if canRequestAccess {
                Button(action: requestAccess) {
                    Label(L10n.text("devices.menu.requestAccess"), systemImage: "link")
                }
            }
            if needsRecoveryHelp {
                Button(action: openRecoveryHelp) {
                    Label(L10n.text("devices.menu.recoveryHelp"), systemImage: "questionmark.circle")
                }
            } else if state == .syncError {
                Button(action: openSyncErrorHelp) {
                    Label(L10n.text("devices.sync.error.action"), systemImage: "questionmark.circle")
                }
            }
            Divider()
            Button(role: .destructive, action: retire) {
                Label(L10n.text("devices.menu.retire"), systemImage: "trash")
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(width: 34, height: 34)
                .background(LobsterTheme.Colors.secondarySurface, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .disabled(isBusy)
        .accessibilityLabel(Text(L10n.text("devices.menu.accessibility")))
        .accessibilityIdentifier("devices.row.menu.\(device.id)")
    }

    private func inlineNoticeBar<Trailing: View>(
        summary: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        let summaryText = Text(summary)
            .lobsterFont(.caption)
            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            .fixedSize(horizontal: false, vertical: true)
        return Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 4) {
                    summaryText
                    trailing()
                }
            } else {
                HStack(alignment: .center, spacing: 12) {
                    summaryText
                        .frame(maxWidth: .infinity, alignment: .leading)
                    trailing()
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private var recoveryBar: some View {
        inlineNoticeBar(
            summary: L10n.text(isConnectionRemoved
                ? "devices.connection.recovery.summary"
                : "devices.connection.recovery.checkSummary")
        ) {
            recoveryHelpButton
        }
    }

    private var staleSyncNoticeBar: some View {
        inlineNoticeBar(
            summary: L10n.text(!canStartTask
                ? "devices.sync.stale.syncOnlySummary"
                : "devices.sync.stale.summary")
        ) {
            staleRefreshButton
        }
    }

    private var syncErrorNoticeBar: some View {
        inlineNoticeBar(
            summary: L10n.text(!canStartTask
                ? "devices.sync.error.syncOnlySummary"
                : "devices.sync.error.summary")
        ) {
            syncErrorHelpButton
        }
    }

    private var recoveryHelpButton: some View {
        Button(action: openRecoveryHelp) {
            HStack(spacing: 3) {
                Text(L10n.text("devices.connection.recovery.action"))
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .lobsterFont(size: 12.5, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.deviceHelpLink)
            .frame(minWidth: 44, minHeight: 36, alignment: sizeCategory.isAccessibilityCategory ? .leading : .trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDevicePressStyle())
    }

    private var staleRefreshButton: some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            refreshStatus()
        } label: {
            Group {
                if isRefreshing {
                    LobsterActivityIndicator()
                } else {
                    HStack(spacing: 4) {
                        LobsterIcon(.refresh, size: 12)
                            .accessibilityHidden(true)
                        Text(L10n.text("devices.sync.refreshAction"))
                    }
                }
            }
            .lobsterFont(size: 12.5, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.deviceHelpLink)
            .frame(minWidth: 44, minHeight: 36, alignment: sizeCategory.isAccessibilityCategory ? .leading : .trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDevicePressStyle())
        .disabled(isRefreshDisabled)
        .opacity(!isRefreshing && isRefreshDisabled ? 0.45 : 1)
        .accessibilityIdentifier("devices.row.refreshSync.\(device.id)")
    }

    private var syncErrorHelpButton: some View {
        Button(action: openSyncErrorHelp) {
            HStack(spacing: 3) {
                Text(L10n.text("devices.sync.error.action"))
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .lobsterFont(size: 12.5, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.deviceHelpLink)
            .frame(minWidth: 44, minHeight: 36, alignment: sizeCategory.isAccessibilityCategory ? .leading : .trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDevicePressStyle())
        .accessibilityIdentifier("devices.row.syncErrorHelp.\(device.id)")
    }

    private func openRecoveryHelp() {
        showRecoveryHelp(
            "devices.connection.recovery.title",
            connection?.resumeRequiresUpgrade == true
                ? "devices.connection.recovery.upgradeMessage"
                : (isConnectionRemoved ? "devices.connection.recovery.message"
                    : "devices.connection.recovery.checkMessage")
        )
    }

    private func openSyncErrorHelp() {
        showRecoveryHelp(
            "devices.sync.error.helpTitle",
            !canStartTask
                ? "devices.sync.error.syncOnlyHelpMessage"
                : "devices.sync.error.helpMessage"
        )
    }

    private var needsRecoveryHelp: Bool {
        if isConnectionRemoved { return true }
        switch state {
        case .offline, .remoteDisabled, .blocked, .unavailable: return true
        default: return false
        }
    }

    private var stateColor: Color {
        switch state {
        case .available, .syncing, .stale: return LobsterTheme.Colors.statusOnline
        case .syncError, .waitingForApproval: return LobsterTheme.Colors.catalogWarning
        case .needsAccess, .offline, .remoteDisabled, .blocked, .unavailable: return LobsterTheme.Colors.tertiaryText
        }
    }

    private var statusTextColor: Color {
        switch state {
        case .available, .syncing, .stale: return LobsterTheme.Colors.catalogSuccess
        case .syncError, .waitingForApproval: return LobsterTheme.Colors.catalogWarning
        case .needsAccess: return LobsterTheme.Colors.primaryText
        case .offline, .remoteDisabled, .blocked, .unavailable: return LobsterTheme.Colors.catalogSecondaryText
        }
    }

    private var isOnlineConnected: Bool {
        switch state {
        case .available, .syncing, .stale, .syncError: return true
        default: return false
        }
    }

    private var iconBackgroundColor: Color {
        LobsterTheme.Colors.secondarySurface
    }

    private var iconForegroundColor: Color {
        isOnlineConnected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon
    }

    private var cardBorderColor: Color {
        if isSelected {
            return LobsterTheme.Colors.primaryText.opacity(0.14)
        }
        return LobsterTheme.Colors.subtleBorder
    }

    private var statusTitle: String {
        if connection?.releaseState == "pending" {
            return L10n.source("正在移除连接")
        }
        switch state {
        case .available, .stale:
            return device.onlineStatusTitle(canStartTask: canStartTask)
        case .syncing:
            return L10n.text("devices.status.syncing")
        case .syncError:
            return L10n.text("devices.status.syncError")
        case .needsAccess:
            return L10n.text("devices.status.needsAccess")
        case .offline:
            let base = device.hasReadAccess ? L10n.source("电脑离线 · 已授权") : state.title
            if let lastSeen = lastSeenDescription {
                return "\(base) · \(lastSeen)"
            }
            return base
        case .waitingForApproval, .remoteDisabled, .blocked, .unavailable:
            return state.title
        }
    }

    private var lastSeenDescription: String? {
        guard let raw = device.lastSeenAt,
              let date = RemoteAccessPollingPolicy.expirationDate(from: raw) else {
            return nil
        }
        let now = Date()
        guard date <= now else { return nil }
        Self.relativeDateFormatter.locale = L10n.locale
        return Self.relativeDateFormatter.localizedString(for: date, relativeTo: now)
    }

    private var canRequestAccess: Bool {
        guard !device.hasReadAccess else { return false }
        return state == .needsAccess
    }
}

private enum RemoteDeviceAppearance {
    static let destructiveText = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 1, green: 0.56, blue: 0.53, alpha: 1)
            : UIColor(red: 0.73, green: 0.13, blue: 0.12, alpha: 1)
    })
}

private struct RemoteDevicePressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(isEnabled ? (configuration.isPressed ? 0.65 : 1) : 0.45)
    }
}

struct RemoteDeviceActionButton: View {
    enum Style { case primary, secondary, destructive }

    let title: String
    let style: Style
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .lobsterFont(.cardTitle)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .foregroundColor(foregroundColor)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(backgroundColor)
                .cornerRadius(LobsterTheme.Radius.control)
                .overlay(
                    RoundedRectangle(cornerRadius: LobsterTheme.Radius.control)
                        .stroke(borderColor, lineWidth: 0.75)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDevicePressStyle())
    }

    private var foregroundColor: Color {
        switch style {
        case .primary: return LobsterTheme.Colors.primaryActionText
        case .secondary: return LobsterTheme.Colors.primaryText
        case .destructive: return RemoteDeviceAppearance.destructiveText
        }
    }

    private var backgroundColor: Color {
        switch style {
        case .primary: return LobsterTheme.Colors.primaryActionSurface
        case .secondary, .destructive: return LobsterTheme.Colors.surface.opacity(0.6)
        }
    }

    private var borderColor: Color {
        switch style {
        case .primary: return LobsterTheme.Colors.primaryActionSurface
        case .secondary, .destructive: return .clear
        }
    }
}

private enum RemoteDeviceAlert: Identifiable {
    case confirmation(RemoteDeviceConfirmation)
    case recovery(titleKey: String, messageKey: String)

    var id: String {
        switch self {
        case .confirmation(let confirmation): return confirmation.id.uuidString
        case .recovery(let titleKey, let messageKey): return "\(titleKey):\(messageKey)"
        }
    }
}

private struct RemoteDeviceConfirmation: Identifiable {
    enum Action { case retire, disconnectMobile }

    let id = UUID()
    let desktopDevice: RemoteDesktopDevice?
    let mobileConnection: RemoteMobileConnection?
    let action: Action
    let title: String
    let message: String
    let confirmTitle: String

    var logValue: String {
        switch action {
        case .retire: return "retire_device"
        case .disconnectMobile: return "disconnect_mobile_connection"
        }
    }

    static func retire(_ device: RemoteDesktopDevice) -> Self {
        Self(
            desktopDevice: device,
            mobileConnection: nil,
            action: .retire,
            title: L10n.text("devices.confirm.retire.title"),
            message: L10n.text("devices.confirm.retire.message"),
            confirmTitle: L10n.source("从账号移除")
        )
    }

    static func disconnectMobile(_ connection: RemoteMobileConnection) -> Self {
        Self(
            desktopDevice: nil,
            mobileConnection: connection,
            action: .disconnectMobile,
            title: L10n.source("断开此 App 连接？"),
            message: L10n.source(
                "将断开“%@”（%@）的实时连接，但不会退出账号、停止电脑任务或删除历史。",
                connection.displayName, connection.shortLabel
            ),
            confirmTitle: L10n.source("断开连接")
        )
    }
}

/// Shared content for empty, offline and failed remote reads. The host owns scrolling.
struct RemoteStateContent: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let icon: LobsterIconName
    let title: String
    let message: String
    var retry: (() -> Void)? = nil
    var isRetryDisabled = false

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 16) {
                LobsterIcon(icon, size: 32)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .frame(width: 64, height: 64)
                    .background(LobsterTheme.Colors.catalogSecondaryText.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .accessibilityHidden(true)

                VStack(spacing: 8) {
                    Text(title)
                        .lobsterFont(.cardTitle)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                    Text(message)
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            }

            if let retry = retry {
                RemoteDeviceActionButton(title: L10n.source("重新加载"), style: .primary, action: retry)
                    .frame(maxWidth: sizeCategory.isAccessibilityCategory ? .infinity : 180)
                    .disabled(isRetryDisabled)
            }
        }
        .padding(32)
        .frame(maxWidth: 360)
    }
}

struct RemoteReadStateView: View {
    var icon: LobsterIconName = .alertCircle
    let title: String
    let message: String
    var retry: (() -> Void)? = nil

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                RemoteStateContent(icon: icon, title: title, message: message, retry: retry)
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
        }
    }
}

struct RemoteOfflineStateView: View {
    let title: String
    let message: String

    var body: some View {
        RemoteReadStateView(icon: .wifiOff, title: title, message: message)
            .onAppear {
                os_log("Remote offline empty state displayed", log: AppLog.renderer, type: .info)
            }
    }
}

/// Calm, focused empty state when a session has no readable cache and its host computer is unavailable.
struct RemoteDesktopUnavailableStateView: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let reason: RemoteSessionDesktopUnavailableReason
    let deviceName: String
    let lastSeenAt: String?
    let isChecking: Bool
    let recheck: (() -> Void)?

    private static let relativeDateFormatter: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return formatter
    }()

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 24) {
                    VStack(spacing: 16) {
                        ZStack(alignment: .bottomTrailing) {
                            LobsterIcon(.computer, size: 30)
                                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                .frame(width: 64, height: 64)
                                .background(LobsterTheme.Colors.catalogSecondaryText.opacity(0.08))
                                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))

                            LobsterIcon(badgeIcon, size: 11)
                                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                .frame(width: 22, height: 22)
                                .background(LobsterTheme.Colors.surface)
                                .clipShape(Circle())
                                .overlay(
                                    Circle()
                                        .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                                )
                                .offset(x: 4, y: 4)
                        }
                        .accessibilityHidden(true)

                        VStack(spacing: 10) {
                            Text(title)
                                .lobsterFont(.cardTitle)
                                .foregroundColor(LobsterTheme.Colors.titleText)

                            if !resolvedDeviceName.isEmpty {
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(LobsterTheme.Colors.tertiaryText)
                                        .frame(width: 6, height: 6)
                                        .accessibilityHidden(true)
                                    Text(deviceMetaText)
                                        .lobsterFont(.caption)
                                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                        .lineLimit(sizeCategory.isAccessibilityCategory ? 2 : 1)
                                        .truncationMode(.middle)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(LobsterTheme.Colors.secondarySurface)
                                .clipShape(Capsule())
                                .overlay(
                                    Capsule()
                                        .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                )
                                .accessibilityIdentifier("conversation.currentDevice")
                            }

                            Text(message)
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                .lineSpacing(3)
                        }
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    }

                    if let recheck, reason != .retired {
                        Button(action: {
                            LobsterHaptics.play(.selectionChanged)
                            recheck()
                        }) {
                            HStack(spacing: 8) {
                                if isChecking {
                                    LobsterActivityIndicator(size: 14)
                                }
                                Text(isChecking ? L10n.source("检查中…") : L10n.source("重新检查"))
                                    .lobsterFont(.emphasis)
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                                    .lineLimit(1)
                            }
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(LobsterTheme.Colors.secondarySurface)
                            .clipShape(RoundedRectangle(cornerRadius: LobsterTheme.Radius.control, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: LobsterTheme.Radius.control, style: .continuous)
                                    .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(RemoteDevicePressStyle())
                        .frame(maxWidth: sizeCategory.isAccessibilityCategory ? .infinity : 168)
                        .disabled(isChecking)
                        .opacity(isChecking ? 0.72 : 1)
                        .accessibilityIdentifier("conversation.desktopUnavailable.recheck")
                    }
                }
                .padding(32)
                .frame(maxWidth: 360)
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
        }
        .accessibilityIdentifier("conversation.desktopUnavailable")
        .onAppear {
            os_log("Remote desktop unavailable empty state displayed", log: AppLog.renderer, type: .info)
        }
    }

    private var badgeIcon: LobsterIconName {
        switch reason {
        case .offline: return .wifiOff
        case .remoteDisabled: return .lock
        case .retired: return .close
        }
    }

    private var title: String {
        switch reason {
        case .offline: return L10n.source("电脑已离线")
        case .remoteDisabled: return L10n.source("电脑已关闭远程控制")
        case .retired: return L10n.source("电脑已移除")
        }
    }

    private var message: String {
        switch reason {
        case .offline:
            return L10n.source("该任务记录暂未同步。在电脑上打开 LobsterAI 并保持联网，上线后将自动加载。")
        case .remoteDisabled:
            return L10n.source("该任务记录暂未同步。请在电脑端开启远程控制后重新查看。")
        case .retired:
            return L10n.source("该电脑已从账号中移除，无法继续加载未同步的消息。")
        }
    }

    private var resolvedDeviceName: String {
        deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var deviceMetaText: String {
        guard reason == .offline, let lastSeen = lastSeenDescription else {
            return resolvedDeviceName
        }
        return "\(resolvedDeviceName) · \(L10n.source("最近在线 %@", lastSeen))"
    }

    private var lastSeenDescription: String? {
        guard let raw = lastSeenAt,
              let date = RemoteAccessPollingPolicy.expirationDate(from: raw) else {
            return nil
        }
        let now = Date()
        guard date <= now else { return nil }
        Self.relativeDateFormatter.locale = L10n.locale
        return Self.relativeDateFormatter.localizedString(for: date, relativeTo: now)
    }
}

struct RemoteConnectivityBanner: View {
    let message: String
    var isInformational: Bool = false
    @ScaledMetric(relativeTo: .body) private var iconBaselineOffset: CGFloat = 4.5

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            LobsterIcon(isInformational ? .infoCircle : .alertCircle, size: 16)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + iconBaselineOffset }
                .accessibilityHidden(true)
            Text(message).lobsterFont(.secondaryBody)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .foregroundColor(isInformational ? LobsterTheme.Colors.catalogAccent : LobsterTheme.Colors.secondaryText)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(isInformational ? LobsterTheme.Colors.pickerSelectedSurface : Color.orange.opacity(0.08))
    }
}
