import Combine
import Foundation
import ImageIO
import UIKit
import UserNotifications
import os.log

/// Uses the same unread set as the in-app dots. No separate badge counter is persisted.
private final class RemoteSessionIconBadge {
    func whenIdle(_ completion: @escaping () -> Void) { writer.whenIdle(completion) }
    private var count = 0
    private var expectsCompletion = false
    private var checkingAuthorization = false
    private lazy var writer = RemoteUnreadBadgeWriter { count, completion in
        let writeID = UUID().uuidString
        let operation = count == 0 ? "clear" : "set"
        RemoteSyncDiagnostics.record("session_badge write_started id=\(writeID) operation=\(operation) count=\(count) app_state=\(UIApplication.shared.applicationState.rawValue)")
        if #available(iOS 16.0, *) {
            UNUserNotificationCenter.current().setBadgeCount(count) { error in
                DispatchQueue.main.async {
                    let outcome = error == nil ? "success" : "failure"
                    let errorCode = (error as NSError?)?.code ?? 0
                    RemoteSyncDiagnostics.record("session_badge write_finished id=\(writeID) operation=\(operation) count=\(count) result=\(outcome) clear_result=\(count == 0 ? outcome : "not_applicable") error_code=\(errorCode) confirmation=system_callback")
                    completion(error == nil)
                }
            }
        } else {
            UIApplication.shared.applicationIconBadgeNumber = count
            let actual = UIApplication.shared.applicationIconBadgeNumber
            let outcome = actual == count ? "success" : "mismatch"
            RemoteSyncDiagnostics.record("session_badge write_finished id=\(writeID) operation=\(operation) count=\(count) readback=\(actual) result=\(outcome) clear_result=\(count == 0 ? outcome : "not_applicable") confirmation=legacy_readback")
            completion(true)
        }
    }

    func update(count: Int) {
        self.count = count
        RemoteSyncDiagnostics.record("session_badge desired count=\(count) app_state=\(UIApplication.shared.applicationState.rawValue)")
        // Always submit zero, even if permission was denied or state loading failed.
        writer.update(count: count)
        requestAuthorizationIfNeeded()
    }

    func prepareForTaskCompletion(hasWork: Bool) {
        expectsCompletion = hasWork
        requestAuthorizationIfNeeded()
    }

    private func requestAuthorizationIfNeeded() {
        guard (count > 0 || expectsCompletion), UIApplication.shared.applicationState == .active,
              !checkingAuthorization else { return }
        checkingAuthorization = true
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                guard let self else { return }
                RemoteSyncDiagnostics.record("session_badge settings auth_status=\(settings.authorizationStatus.rawValue) badge_setting=\(settings.badgeSetting.rawValue)")
                guard (self.count > 0 || self.expectsCompletion), UIApplication.shared.applicationState == .active,
                      settings.authorizationStatus == .notDetermined else {
                    self.checkingAuthorization = false
                    return
                }
                center.requestAuthorization(options: [.badge]) { [weak self] granted, error in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        self.checkingAuthorization = false
                        RemoteSyncDiagnostics.record("session_badge authorization_result granted=\(granted) error_code=\((error as NSError?)?.code ?? 0)")
                        // Permission may finish after logout or reading the last task.
                        self.writer.update(count: self.count)
                    }
                }
            }
        }
    }
}

final class RemoteSessionsViewModel: ObservableObject {
    let settingsConversation = RemoteSettingsConversation()

    struct OptimisticCreateState: Equatable {
        var sessionId: String
        let deviceId: String
        let text: String
        let attachmentCount: Int
        var commandId: String?
    }

    struct AgentFilter: Identifiable {
        let id: String
        let name: String
    }
    struct InputRecoveryPrompt: Identifiable, Equatable {
        let id: String
        let title: String
        let message: String
        let canContinue: Bool
    }
    struct DeletionActionPrompt: Identifiable, Equatable {
        let id: String
        let title: String
        let message: String
        let canConfirm: Bool
        let canWithdraw: Bool
        let isWorking: Bool
        let isSubmitting: Bool
    }
    @Published private(set) var completedUnreadSessionIDs = Set<String>()
    @Published private(set) var failedUnreadSessionIDs = Set<String>()
    private let readTracker = RemoteSessionReadTracker()
    private let unreadBadge = RemoteSessionIconBadge()
    @Published private var backgroundActivity = RemoteBackgroundSessionActivity()
    private lazy var backgroundSync = RemoteBackgroundSyncLease(
        begin: { expiration in
            let identifier = UIApplication.shared.beginBackgroundTask(withName: "FinishRemoteTasks") {
                RemoteSyncDiagnostics.record("background_sync expired")
                expiration()
            }
            RemoteSyncDiagnostics.record("background_sync requested granted=\(identifier != .invalid)")
            return identifier == .invalid ? nil : identifier.rawValue
        },
        end: { identifier in
            UIApplication.shared.endBackgroundTask(UIBackgroundTaskIdentifier(rawValue: identifier))
            RemoteSyncDiagnostics.record("background_sync released")
        },
        pause: { [weak self] in self?.realtime.pause() },
        flushBadge: { [weak self] completion in
            guard let self else { completion(); return }
            self.unreadBadge.whenIdle(completion)
        }
    )

    var allowsRealtimeActivation: Bool {
        UIApplication.shared.applicationState != .background || backgroundSync.keepingConnection
    }

    private var hasBackgroundWork: Bool {
        backgroundActivity.hasWork || isSubmittingCommand || optimisticCreate != nil
            || pendingCommands.values.contains { backgroundActivity.needsExecutionObservation($0) }
    }

    private func updateBackgroundSync() { backgroundSync.update(hasWork: hasBackgroundWork) }

    private func forgetReadSession(sessionID: String) {
        readTracker.forget(sessionID: sessionID)
        backgroundActivity.forget(sessionID: sessionID)
        updateBackgroundSync()
    }

    private func forgetReadDevice(deviceID: String) {
        readTracker.forget(deviceID: deviceID)
        backgroundActivity.forget(deviceID: deviceID)
        updateBackgroundSync()
    }

    private var displayedReadSessionID: String?
    private var cacheResetInProgress = false
    private var deferredCacheSession: RemoteSessionSummary?
    private var isReadCovered = false
    private var isReadForeground = UIApplication.shared.applicationState == .active

    func setReadCovered(_ covered: Bool) {
        guard isReadCovered != covered else { return }
        isReadCovered = covered
        if !covered { resumeClearedConversationIfVisible() }
        RemoteSyncDiagnostics.record("renderer session_read covered=\(covered)")
        markDisplayedDetailRead()
    }

    func setReadVisibility(sessionID: String, visible: Bool) {
        let previous = displayedReadSessionID
        if visible { displayedReadSessionID = sessionID }
        else if displayedReadSessionID == sessionID { displayedReadSessionID = nil }
        if previous != displayedReadSessionID {
            RemoteSyncDiagnostics.record("renderer session_read detail_visible=\(displayedReadSessionID != nil)")
        }
        if visible { resumeClearedConversationIfVisible() }
        markDisplayedDetailRead()
    }

    private func markDisplayedDetailRead() {
        guard let detail else { return }
        let sessionID = detail.session.sessionId
        let visible = isActive && !isReadCovered && displayedReadSessionID == sessionID
        let foreground = isReadForeground && UIApplication.shared.applicationState == .active
        let verifiedReply = partialReadReply.flatMap { proof -> RemoteMessage? in
            let source = proof.session
            guard isShowingPartialData, source.sessionId == sessionID, source.deviceId == detail.session.deviceId,
                  source.latestSeq == detail.session.latestSeq, source.controlVersion == detail.session.controlVersion,
                  source.run == detail.session.run else { return nil }
            return proof.message
        }
        if completedUnreadSessionIDs.contains(sessionID),
           RemoteSessionReadState.canMarkDisplayed(detail,
               visible: visible,
               foreground: foreground,
               partial: isShowingPartialData, verifiedPartialReply: verifiedReply,
               contentIsLoaded: { reference in
                   if case .loaded = self.replyContentState(for: reference, sessionId: sessionID) { return true }
                   return false
               }) {
            readTracker.markDisplayed(detail.session)
        } else if failedUnreadSessionIDs.contains(sessionID),
                  RemoteSessionReadState.canMarkFailureDisplayed(detail,
                      visible: visible,
                      foreground: foreground,
                      partial: isShowingPartialData) {
            readTracker.markDisplayed(detail.session)
        }
    }

    func drawerTaskActivity(_ session: RemoteSessionSummary) -> DrawerTaskActivity {
        backgroundActivity.drawerTaskActivity(
            for: session,
            pendingUpdatedAt: pendingDrawerExecutionUpdatedAt(for: session.sessionId)
        )
    }

    private func pendingDrawerExecutionUpdatedAt(for sessionId: String) -> Date? {
        var latestDate: Date?
        if optimisticCreate?.sessionId == sessionId {
            latestDate = detail.flatMap { RemoteCommandDate.date($0.session.updatedAt) } ?? Date()
        }
        for command in pendingCommands.values where [.createSession, .sendMessage].contains(command.request.type) {
            guard (command.request.sessionId ?? command.response?.sessionId) == sessionId,
                  backgroundActivity.needsExecutionObservation(command) else { continue }
            latestDate = maxDate(latestDate, command.updatedAt)
        }
        return latestDate
    }

    private func maxDate(_ lhs: Date?, _ rhs: Date?) -> Date? {
        switch (lhs, rhs) {
        case let (a?, b?): return max(a, b)
        case let (a?, nil): return a
        case let (nil, b?): return b
        case (nil, nil): return nil
        }
    }

    private func observeReadState(_ sessions: [RemoteSessionSummary], serverTime: String, catalogVersion: UUID? = nil) {
        // Snapshots have no read marker. A list started before reconnect can also miss later receipts.
        let check = service.sessionReadsEnabled && catalogVersion != readTracker.reconciliationVersion
        readTracker.observe(sessions, serverTime: serverTime, locallyCreatedIDs: locallyCreatedSessionIDs,
                            checkNewCompletions: check)
        markDisplayedDetailRead()
        backgroundActivity.observe(sessions)
        unreadBadge.prepareForTaskCompletion(hasWork: hasBackgroundWork)
        updateBackgroundSync()
    }

    @Published private(set) var isNetworkAvailable = true
    @Published private(set) var sessions: [RemoteSessionSummary] = [] {
        didSet {
            logCatalogDiagnostic("sessions_changed old=\(oldValue.count) new=\(sessions.count) unique=\(Set(sessions.map(\.sessionId)).count)")
        }
    }
    enum RecentSessionsScope: Equatable, Hashable {
        case allReadable
        case device(String)

        var deviceId: String? {
            if case .device(let id) = self { return id }
            return nil
        }
    }

    private struct RecentSessionsCacheEntry {
        var items: [RemoteSessionSummary]
        var nextCursor: String?
        var overflow: ArraySlice<RemoteSessionSummary>
        var hasLoadedFromNetwork: Bool
    }

    // The drawer lists recent sessions according to its own independent scope
    // (all readable computers or a single computer), strictly decoupled from Home's
    // execution target and from the History catalog filters.
    @Published private(set) var recentSessions: [RemoteSessionSummary] = []
    @Published private(set) var hasMoreRecentSessions = false
    @Published private(set) var isLoadingRecentSessions = false
    @Published private(set) var drawerRecentScope: RecentSessionsScope = .allReadable
    @Published private(set) var recentLoadedScope: RecentSessionsScope?
    @Published private(set) var isBootstrapInProgress = false
    @Published private(set) var recentSessionsError: String?

    var hasLoadedRecentSessions: Bool {
        guard isNetworkAvailable else { return true }
        if isAwaitingInitialDeviceList { return false }
        switch drawerRecentScope {
        case .allReadable:
            guard devices.contains(where: \.hasReadAccess) else { return true }
            return recentLoadedScope == .allReadable
                || recentSessionsCacheByScope[.allReadable]?.hasLoadedFromNetwork == true
        case .device(let deviceId):
            guard devices.contains(where: { $0.deviceId == deviceId && $0.hasReadAccess }) else { return true }
            return recentLoadedScope == .device(deviceId)
                || recentSessionsCacheByScope[.device(deviceId)]?.hasLoadedFromNetwork == true
        }
    }

    var isInitialRecentSessionsLoading: Bool {
        guard !hasLoadedRecentSessions, recentSessionsError == nil else { return false }
        return isLoadingRecentSessions || isBootstrapInProgress || (isAwaitingInitialDeviceList && isLoadingList)
    }
    @Published private(set) var drawerAgentSessions: [String: [RemoteSessionSummary]] = [:]
    @Published private(set) var drawerAgentCursors: [String: String] = [:]
    @Published private(set) var drawerAgentErrors: [String: String] = [:]
    @Published private(set) var loadingDrawerAgentIDs: Set<String> = []
    @Published private(set) var activeAgentSpaceID: String?
    private var drawerAgentGeneration = 0
    private var drawerAgentRefreshNeeded: Set<String> = []
    private(set) var drawerAgentDeviceID: String?
    @Published private var locallyCreatedSessionIDs: Set<String> = []
    func isLocallyCreatedSession(_ sessionId: String) -> Bool {
        locallyCreatedSessionIDs.contains(sessionId)
    }
    private var recentNetworkPublishedGeneration: Int?
    private var listNetworkPublishedGeneration: Int?
    private var recentGeneration = 0
    private var activeRecentScope: RecentSessionsScope? {
        didSet {
            if oldValue != activeRecentScope {
                recentNextCursor = nil
                cachedRecentOverflow = []
                recentLoadWasMore = false
            }
        }
    }
    private var recentNextCursor: String?
    private var cachedRecentOverflow: ArraySlice<RemoteSessionSummary> = []
    private var recentSessionsCacheByScope: [RecentSessionsScope: RecentSessionsCacheEntry] = [:]
    private var recentLoadWasMore = false
    private var recentRefreshQueued = false
    private var queuedRecentAgentRefresh = false
    @Published private(set) var routedSession: RemoteSessionSummary?
    @Published private(set) var detail: RemoteSessionCache? {
        didSet {
            if oldValue?.session.sessionId != detail?.session.sessionId || detail == nil {
                resetDeliveryCheck()
            }
            if snapshotInFlight, let old = oldValue?.session, let current = detail?.session,
               old.sessionId == current.sessionId, old.deviceId == current.deviceId,
               current.run?.status == "succeeded",
               old.run?.status != "succeeded" || old.run?.runId != current.run?.runId {
                // A successful snapshot can be the first terminal observation
                // even when both run.updated and artifact.changed were missed.
                refreshArtifactsAfterSnapshot = true
            }
            updateDecisionDeadlines()
            if let session = detail?.session, inputVersionConflict?.resolved(by: session) == true {
                inputVersionConflict = nil
            }
            if let request = awaitingPermissionSnapshot, let session = detail?.session,
               request.isPermissionReflected(in: session) {
                awaitingPermissionSnapshot = nil
            }
            if let detail, let context {
                if !detail.session.sessionId.hasPrefix("pending:") {
                    storeMemoryDetailCache(detail, scope: context.scope)
                }
                activityTiming.observe(detail, namespace: context.scope.namespaceKey)
                observeSettingsRun(detail.session)
                markDisplayedDetailRead()
            }
        }
    }
    @Published private(set) var wasDetailRestoredFromCache = false
    private var memoryDetailCache: [String: RemoteSessionCache] = [:]
    private var memoryDetailOrder: [String] = []
    private let memoryDetailCacheLimit = 10
    private var pendingFallbackCache: (generation: Int, cache: RemoteSessionCache)?
    private var pendingFallbackWorkItem: DispatchWorkItem?
    @Published private(set) var isLoadingList = false
    @Published private(set) var hasLoadedList = false
    var isInitiallyLoadingList: Bool {
        isLoadingList && !hasLoadedList && sessions.isEmpty
    }
    @Published private(set) var isLoadingDetail = false
    @Published private(set) var isRecheckingDetailDevice = false
    @Published private(set) var isRefreshingDeviceCapabilities = false
    @Published private(set) var isRefreshingDesktopStatus = false
    @Published private(set) var isLoadingHistory = false
    @Published private(set) var isResolvingShortHistory = false
    @Published private(set) var isShowingCachedData = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var detailErrorCode: Int?
    @Published private(set) var catalogErrorMessage: String?
    let deletionFeedback = PassthroughSubject<String, Never>()
    let detailCommandErrors = PassthroughSubject<String, Never>()
    let detailHistoryErrors = PassthroughSubject<String, Never>()
    @Published private(set) var deviceConnectionStatuses: [String: String] = [:]
    @Published private(set) var devices: [RemoteDesktopDevice] = []
    @Published private var presenceDisplay = RemoteDesktopPresenceDisplay()
    private var presenceConfirmationTimer: Timer?
    private var presenceConfirmationGeneration = 0
    private enum DeviceListState: Equatable { case pending, restoring(String), received, failed }
    @Published private var deviceListState = DeviceListState.pending
    @Published private(set) var agentCatalogs: [String: RemoteAgentCatalog] = [:]
    @Published private(set) var selectedAgentIds: [String: String] = [:]
    @Published private(set) var agentCatalogErrors: [String: String] = [:]
    @Published private(set) var inputCapabilitiesByDevice: [String: RemoteInputCapabilities] = [:]
    @Published private(set) var modelCatalogs: [String: RemoteModelCatalog] = [:]
    @Published private(set) var loadingInputCapabilitiesDeviceIds: Set<String> = []
    @Published private(set) var loadingModelCatalogDeviceIds: Set<String> = []
    @Published private(set) var loadingAgentCatalogDeviceIds: Set<String> = []
    @Published private(set) var inputMetadataErrors: [String: String] = [:]
    @Published private(set) var selectedCreateModelKeys: [String: String] = [:]
    @Published private(set) var selectedSessionModelKeys: [String: String] = [:]
    @Published private(set) var selectedCreateThinking: [String: String] = [:]
    @Published private(set) var selectedSessionThinking: [String: String] = [:]
    private var sessionModelDraftSubmissions = RemoteSessionModelDraftSubmissions()
    private var createDraftGeneration = 0
    @Published private var createDraftDeviceId: String?
    @Published private(set) var inputPreparationStatus: String?
    @Published private(set) var inputRecoveryPrompt: InputRecoveryPrompt?
    @Published private(set) var pendingCommands: [String: RemotePendingCommand] = [:] {
        didSet { DispatchQueue.main.async { [weak self] in self?.updateBackgroundSync() } }
    }
    private var submittedMessageDrafts: [String: String] = [:]
    @Published private(set) var optimisticCreate: OptimisticCreateState? {
        didSet { DispatchQueue.main.async { [weak self] in self?.updateBackgroundSync() } }
    }
    @Published private(set) var attachmentImageRevision = 0
    @Published private(set) var replyContentStates: [String: RemoteReplyContentLoadState] = [:] {
        didSet { markDisplayedDetailRead() }
    }
    @Published private(set) var artifacts: [RemoteArtifact] = []
    @Published private(set) var artifactTransferStates: [String: RemoteArtifactTransferState] = [:]
    @Published private(set) var attachmentTransferStates: [String: RemoteArtifactTransferState] = [:]
    @Published private(set) var isLoadingArtifacts = false
    @Published private var submittingPermission: RemoteCommandRequest?
    @Published private var awaitingPermissionSnapshot: RemoteCommandRequest?
    @Published private(set) var isSubmittingCommand = false {
        didSet { DispatchQueue.main.async { [weak self] in self?.updateBackgroundSync() } }
    }
    @Published private(set) var isDeletingSession = false
    @Published private(set) var listDeletionSessionId: String?
    @Published private(set) var deletionOperations: [String: RemoteSessionDeletionOperation] = [:]
    @Published private(set) var deletionActionsInFlight: Set<String> = []
    @Published private(set) var deletionReview: RemoteSessionDeletionOperation?
    @Published private var deletionLoadingDismissed: Set<String> = []
    @Published private var submittingDeletionSessionId: String?
    @Published private var cancelSubmissions: [String: String] = [:]
    @Published private var questionResponseLocks = Set<String>()
    @Published var detailDraftText = ""
    @Published var newTaskText = ""
    @Published var selectedDeviceId: String?
    @Published var selectedAgentFilterId: String?
    @Published var navigationSessionId: String? {
        didSet {
            guard oldValue != navigationSessionId else { return }
            logCatalogDiagnostic(navigationSessionId == nil ? "detail_route_cleared" : "detail_route_opened")
        }
    }

    var createInputRecoveryPrompt: InputRecoveryPrompt? {
        recoveryRecord?.isCreateSession == true ? inputRecoveryPrompt : nil
    }

    var messageInputRecoveryPrompt: InputRecoveryPrompt? {
        recoveryRecord?.isCreateSession == false ? inputRecoveryPrompt : nil
    }

    func activityInterval(for response: [RemoteMessageItem]) -> DateInterval? {
        guard let detail, let context else { return nil }
        return activityTiming.interval(for: response, cache: detail, namespace: context.scope.namespaceKey)
    }

    var settingsScopeKey: String? { context?.scope.namespaceKey }

    func settingsReader(deviceID: String, agentID: String) -> RemoteAgentSettingsReader {
        // Refresh credentials within the original account and sync target only.
        var scope = context?.scope
        func resolve() throws -> (LoginUser, RemoteLocalDeviceIdentity) {
            guard let context = self.context, scope == nil || scope == context.scope else {
                throw RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY")
            }
            scope = context.scope
            return (context.user, context.localDevice)
        }
        func isCurrent() -> Bool { scope != nil && self.context?.scope == scope }
        func sanitized<T>(_ result: Result<T, Error>) -> Result<T, Error> {
            guard isCurrent() else { return .failure(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY")) }
            return result.mapError { error in
                if case let RemoteAPIError.transport(urlError) = error, urlError.code == .timedOut {
                    return RemoteAgentSettingsFailure(reason: "TIMEOUT")
                }
                if case let RemoteAPIError.server(status, code, _, details) = error {
                    return RemoteAgentSettingsFailure(status: status, code: code, reason: details?.reason,
                                                      retryAfterMs: details?.retryAfterMs)
                }
                return error
            }
        }
        return RemoteAgentSettingsReader(capabilities: { completion in
            do {
                let (user, device) = try resolve()
                self.service.fetchAgentSettingsCapabilities(deviceId: deviceID, agentId: agentID,
                    user: user, localDevice: device, isCurrent: isCurrent) { completion(sanitized($0)) }
            } catch { completion(.failure(error)) }
        }, read: { request, completion in
            do {
                let (user, device) = try resolve()
                self.service.submitAgentSettings(deviceId: deviceID, agentId: agentID, request: request,
                    user: user, localDevice: device) { completion(sanitized($0)) }
            } catch { completion(.failure(error)) }
        }, operation: { id, completion in
            do {
                let (user, device) = try resolve()
                self.service.fetchAgentSettingsOperation(id, user: user, localDevice: device) { completion(sanitized($0)) }
            } catch { completion(.failure(error)) }
        }, update: { request, completion in
            do {
                let (user, device) = try resolve()
                self.service.submitAgentSettings(deviceId: deviceID, agentId: agentID, request: request,
                    user: user, localDevice: device) { completion(sanitized($0)) }
            } catch { completion(.failure(error)) }
        })
    }

    /// Observe real changes after viewing settings; never navigate, edit drafts or send a message.
    func observeSettingsConversation(deviceID: String, agentID: String, section: RemoteAgentSettingsSection,
        sourceSessionID: String?) {
        guard let context, isActive, [.identity, .memory, .userProfile].contains(section),
              !settingsConversation.matches(deviceID: deviceID, agentID: agentID) else { return }
        settingsConversation.begin(target: .init(deviceID: deviceID, agentID: agentID, section: section),
            sessionID: sourceSessionID) { [weak self] commandID, cursor, reply in
            guard let self, let current = self.context, current.scope == context.scope else {
                reply(.failure(RemoteAgentSettingsFailure(reason: "CONNECTION_NOT_READY"))); return
            }
            self.service.fetchConversationSettingsChanges(deviceId: deviceID, agentId: agentID,
                commandId: commandID, cursor: cursor, user: current.user, localDevice: current.localDevice,
                completion: reply)
        }
    }

    private func trackSettingsCommand(_ request: RemoteCommandRequest, agentID: String) {
        settingsConversation.track(commandID: request.commandId, deviceID: request.deviceId,
            agentID: agentID, sessionID: request.sessionId)
    }
    private func observeSettingsCommand(_ command: RemotePendingCommand) {
        settingsConversation.observe(commandID: command.commandId,
            sessionID: command.response?.sessionId ?? command.request.sessionId,
            runID: command.runId, rejected: command.status == .rejected || command.status == .expired)
        if let session = detail?.session { observeSettingsRun(session) }
    }
    private func observeSettingsRun(_ session: RemoteSessionSummary) {
        guard settingsConversation.matches(deviceID: session.deviceId, agentID: session.agent?.agentId ?? ""),
              let run = session.run else { return }
        settingsConversation.observeRun(sessionID: session.sessionId, runID: run.runId, terminal: Self.isTerminalRun(run.status))
    }

    private struct Context {
        let user: LoginUser
        let localDevice: RemoteLocalDeviceIdentity
        let scope: RemoteOwnerScope
    }

    private struct DeferredCatalog {
        var sessions: [RemoteSessionSummary]
        let nextCursor: String?
    }

    private let coordinator: RemoteBootstrapCoordinator
    private let service: RemoteSessionService
    private let store: RemoteSessionCacheStoring
    private let agentStore: RemoteAgentCatalogStoring
    private let deviceSnapshotStore: RemoteDeviceSnapshotStoring
    private let realtime: RemoteRealtimeCoordinator
    private let commandService: RemoteCommandService
    private let commandStore: RemoteCommandStoring
    private let recoveryStore: RemoteInputRecoveryStoring
    private let deletionStore: RemoteSessionDeletionStoring
    private let devicePreferences: RemoteDevicePreferenceStoring
    private let credentials: RemoteCredentialStore
    private let activityTiming: RemoteActivityTimingStore
    private var context: Context?
    @Published private var persistedSearchScope: RemoteOwnerScope?
    private var user: LoginUser?
    func supportsTaskCredits(on deviceID: String) -> Bool {
        capabilities?.negotiatedProjectionVersion == .v6
            && capabilities?.capabilities.contains("task_credits_v1") == true
            && devices.contains { $0.deviceId == deviceID && $0.hasReadAccess && $0.capabilities.contains("task_credits_v1") }
    }

    @Published private var capabilities: RemoteCapabilities?

    var desktopHistoryDevice: RemoteDesktopDevice? {
        guard capabilities?.capabilities.contains("automation_history_read_v1") == true,
              let current = context, current.localDevice.registration?.syncTarget != nil else { return nil }
        let eligible = devices.filter { $0.hasReadAccess && $0.remoteEnabled && $0.connectionBlockReason == nil }
        if let id = selectedDeviceId { return eligible.first { $0.deviceId == id } }
        return eligible.count == 1 ? eligible.first : nil
    }

    var desktopHistoryScope: RemoteOwnerScope? { context?.scope }
    var desktopHistoryTarget: RemoteSyncTarget? { context?.localDevice.registration?.syncTarget }

    var supportsRunQuestions: Bool {
        capabilities?.capabilities.contains("automation_follow_up_v1") == true
    }

    func canAskAboutRun(on device: RemoteDesktopDevice) -> Bool {
        guard supportsRunQuestions, isNetworkAvailable, !isSubmittingCommand,
              let latest = desktopHistoryDevice, latest.deviceId == device.deviceId else { return false }
        return canCreateSession(on: latest)
    }

    func askAboutRun(device: RemoteDesktopDevice, item: DesktopHistoryPage.Item, draft: RunQuestionDraft,
                     completion: @escaping (RunConversation?) -> Void) {
        guard let expected = context, canAskAboutRun(on: device) else { completion(nil); return }
        service.askAboutRun(device: device.deviceId, item: item, draft: draft, user: expected.user,
                            localDevice: expected.localDevice) { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self, self.context?.scope == expected.scope,
                      self.desktopHistoryTarget == expected.localDevice.registration?.syncTarget,
                      self.desktopHistoryDevice?.deviceId == device.deviceId else { return }
                let link = try? result.get()
                completion(UUID(uuidString: link?.sessionId ?? "") == nil ? nil : link)
            }
        }
    }

    // Session publication may lag command admission. Only repeat reads, never the send.
    func openRunConversation(_ id: String, device: String, completion: @escaping (RemoteSessionSummary?) -> Void) {
        guard let expected = context, desktopHistoryDevice?.deviceId == device else { completion(nil); return }
        if let loaded = sessions.first(where: { $0.sessionId == id && $0.deviceId == device }) {
            completion(loaded)
            return
        }
        func read(_ attempts: Int) {
            guard self.context?.scope == expected.scope, self.desktopHistoryDevice?.deviceId == device,
                  self.desktopHistoryTarget == expected.localDevice.registration?.syncTarget else { return }
            self.service.fetchSnapshot(sessionId: id, messageLimit: 1, user: expected.user,
                                       localDevice: expected.localDevice) { [weak self] result in
                DispatchQueue.main.async {
                    guard let self = self, self.context?.scope == expected.scope,
                          self.desktopHistoryTarget == expected.localDevice.registration?.syncTarget,
                          self.desktopHistoryDevice?.deviceId == device else { return }
                    if let session = try? result.get().session, session.sessionId == id, session.deviceId == device {
                        completion(session)
                    } else if attempts > 0 && self.isNetworkAvailable {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { read(attempts - 1) }
                    } else {
                        completion(nil)
                    }
                }
            }
        }
        read(4)
    }

    func loadDesktopHistory(device: String, kind: DesktopHistoryKind, cursor: String?,
                            completion: @escaping (Result<DesktopHistoryPage, Error>) -> Void) {
        guard let expected = context, desktopHistoryDevice?.deviceId == device else { return }
        service.automationHistory(device: device, kind: kind, cursor: cursor, user: expected.user,
                                  localDevice: expected.localDevice) { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self, self.context?.scope == expected.scope,
                      self.desktopHistoryTarget == expected.localDevice.registration?.syncTarget,
                      self.desktopHistoryDevice?.deviceId == device else { return }
                completion(result)
            }
        }
    }
    private var serverClock = RemoteServerClock()
    private var nextCursor: String?
    private var deferredCatalog: DeferredCatalog?
    private var historyAgentFilters = RemoteHistoryAgentFilters()
    @Published private var drawerAgentFilters = RemoteHistoryAgentFilters()
    private var activeSessionId: String? {
        didSet {
            if oldValue != activeSessionId {
                awaitingPermissionSnapshot = nil
                inputVersionConflict = nil
            }
        }
    }
    private var activeSessionDeviceId: String?
    private var manualRecheckSessionId: String?
    private var listGeneration = 0
    private var deviceListGeneration = 0
    private var catalogRefreshQueued = false
    private lazy var catalogRefreshCoalescer = RemoteCatalogRefreshCoalescer { [weak self] plan in
        self?.applyCatalogRefresh(plan)
    }
    private var detailGeneration = 0
    private var isActive = false
    private var connectivityRevision = 0
    private var snapshotInFlight = false
    private lazy var snapshotRetry = RemoteSnapshotRetryCoordinator { [weak self] key, intent in
        guard let self = self, self.isActive, self.activeSessionId == key.sessionId,
              self.detailGeneration == key.generation else { return }
        RemoteSyncDiagnostics.record("snapshot_retry_fired")
        self.rebuildSnapshot(
            sessionId: key.sessionId, generation: key.generation,
            resubscribe: intent.resubscribe, preservingHistory: intent.preservingHistory,
            silent: intent.silent
        )
    }
    // In-memory only: cached cursors may have been produced by read-view.
    private var snapshotReadBaselineGeneration: Int?
    private var gapInFlight = false
    private var replayRecovery: (sessionId: String, generation: Int)?
    private var bufferedEvents: [String: (RemoteSessionEvent, Int)] = [:]
    private var bufferedBytes = 0
    private var commandPollTimer: Timer?
    private var commandPollAttempt = 0
    private lazy var detailRefresh = RemoteDetailRefreshScheduler { [weak self] key in
        self?.performDetailRefresh(for: key)
    }
    private var detailRefreshBoostUntil: Date?
    private var snapshotRefreshQueued = false
    private var listRequestInFlight = false
    private var recentRequestInFlight = false
    private var inFlightInputCapabilitiesDeviceIds: Set<String> = []
    private var inFlightModelCatalogDeviceIds: Set<String> = []
    private var inFlightAgentCatalogDeviceIds: Set<String> = []
    private var agentRequestGenerations: [String: Int] = [:]
    private var inputRequestGenerations: [String: Int] = [:]
    private var metadataRequestEpoch = 0
    private var preparationLifecycle = RemoteInputPreparationLifecycle()
    private var preparationPollScheduleGeneration = 0
    private var preparationRefreshAction: (() -> Void)?
    private var recoveryRecord: RemoteInputRecoveryRecord?
    @Published private var rejectedDrafts: [RemoteInputRecoveryRecord] = []
    private var recoveryGeneration = 0
    private var restoredRecoveryScope: RemoteOwnerScope?
    private let attachmentImageCache = NSCache<NSString, UIImage>()
    @Published private(set) var recheckingFileAccess = false
    private var attachmentImageLoads = Set<String>()
    private var attachmentImageFailures: [String: Date] = [:]
    private var sessionReadRequestGate = RemoteSessionReadRequestGate()
    private var replyContentRequestGate = RemoteReplyContentRequestGate()
    private var artifactNextCursor: String?
    private var artifactSnapshotRevision: String?
    private var artifactRequestGeneration = 0
    private let thumbnailQueue = RemoteThumbnailQueue<UIImage>()
    private var fileReadGeneration = 0 {
        didSet { thumbnailQueue.cancel() }
    }
    private var artifactListInFlight = false
    private var queuedArtifactRefreshGeneration: Int?
    private var hydratedArtifactPolicyGeneration: Int?
    private var hydratedUnmatchedArtifactKeys = Set<String>()
    private var refreshArtifactsAfterSnapshot = false
    private var shouldRevalidateHistory = false
    private var deliveryRefresh: DispatchWorkItem?
    private var deliveryRunId: String?
    private var deliveryBudget = RemoteTerminalDelivery()
    @Published private(set) var finalReplyPending = false
    var finalReplyCheckExpired: Bool { deliveryBudget.nextDelay == nil }
    private var decisionExpiry: DispatchWorkItem?
    private var areSnapshotDependentReadsSuspended = false
    private var detailMutationInFlight = false
    private var pendingDetailMutations: [() -> Void] = []
    private var messageRefreshGate = RemoteMessageRefreshGate()
    private var historyPage = RemoteHistoryPageGate()
    private var pendingHistoryPage: (() -> Void)?
    private var historyPageInFlight: Bool { historyPage.active != nil }
    private var lastHistoryHint: (session: String, time: Date)?
    private var historyPagination = RemoteHistoryPagination()
    private var historyRepairGeneration: Int?
    private var historyRecheck: RemoteHistoryRecheck?
    private var historyRecheckPages = 0
    private var historyContinuation: DispatchWorkItem?
    private var isApplyingEvent = false
    private var snapshotInvalidationQueued = false
    @Published private(set) var detailSynchronizationState = RemoteDetailSynchronizationState.initial
    @Published private var approvalReadySessionId: String?
    @Published private(set) var isCurrentControlReady = true
    private var partialReadReply: (session: RemoteSessionSummary, message: RemoteMessage)?
    @Published private(set) var isShowingPartialData = false {
        didSet {
            if !isShowingPartialData {
                partialReadReply = nil
                partialReadBackoff = RemotePartialReadBackoff()
            }
        }
    }
    @Published private var filePoliciesByDevice: [String: RemoteFilePolicy] = [:]
    private var cancellables = Set<AnyCancellable>()
    private var deletionRequests: [String: RemoteSessionDeletionRequest] = [:]
    @Published private var pendingDeletions: [String: RemotePendingSessionDeletion] = [:]
    private var deletionPollTimer: Timer?
    private var deletionRetryNotBefore: TimeInterval = 0
    private var deletionPollInFlight = false
    private var deletionReconcileQueued = false
    private var deletionPollGeneration = 0
    private var deletionLoadingTimers: [String: Timer] = [:]
    private var loggedArtifactDiagnostics = Set<String>()

    init(
        coordinator: RemoteBootstrapCoordinator = .shared,
        service: RemoteSessionService = RemoteSessionService(),
        store: RemoteSessionCacheStoring = RemoteStore.shared,
        agentStore: RemoteAgentCatalogStoring = RemoteStore.shared,
        realtime: RemoteRealtimeCoordinator = .shared,
        commandService: RemoteCommandService = RemoteCommandService(),
        commandStore: RemoteCommandStoring = RemoteStore.shared,
        recoveryStore: RemoteInputRecoveryStoring = RemoteStore.shared,
        deletionStore: RemoteSessionDeletionStoring = RemoteStore.shared,
        devicePreferences: RemoteDevicePreferenceStoring = RemoteDevicePreferenceStore.shared,
        credentials: RemoteCredentialStore = .shared,
        activityTiming: RemoteActivityTimingStore = RemoteActivityTimingStore(),
        deviceSnapshotStore: RemoteDeviceSnapshotStoring = RemoteStore.shared
    ) {
        self.coordinator = coordinator
        self.service = service
        self.store = store
        self.agentStore = agentStore
        self.deviceSnapshotStore = deviceSnapshotStore
        self.realtime = realtime
        self.commandService = commandService
        self.commandStore = commandStore
        self.recoveryStore = recoveryStore
        self.deletionStore = deletionStore
        self.devicePreferences = devicePreferences
        self.credentials = credentials
        self.activityTiming = activityTiming
        readTracker.canSync = { [weak self] scope in
            guard let self else { return false }
            return self.isActive && self.context?.scope == scope && self.service.sessionReadsEnabled && self.isNetworkAvailable
        }
        readTracker.queryReads = { [weak self] scope, deviceId, sessionIds, completion in
            guard let self, let context = self.context, context.scope == scope else { completion(nil); return }
            self.service.queryReads(deviceId: deviceId, sessionIds: sessionIds, user: context.user,
                                    localDevice: context.localDevice, completion: completion)
        }
        readTracker.sendRead = { [weak self] scope, receipt, completion in
            guard let self, let context = self.context, context.scope == scope else { completion(false); return }
            self.service.markRead(receipt, user: context.user, localDevice: context.localDevice, completion: completion)
        }
        readTracker.onChange = { [weak self] ids in
            guard let self else { return }
            self.unreadBadge.update(count: ids.count)
            guard self.completedUnreadSessionIDs != ids else { return }
            self.completedUnreadSessionIDs = ids
            self.markDisplayedDetailRead()
        }
        readTracker.onFailedUnreadChange = { [weak self] ids in
            guard let self, self.failedUnreadSessionIDs != ids else { return }
            self.failedUnreadSessionIDs = ids
            self.markDisplayedDetailRead()
        }
        unreadBadge.update(count: completedUnreadSessionIDs.count)
        NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)
            .sink { [weak self] _ in
                if self?.isActive == true { self?.settingsConversation.setForeground(true) }
                self?.backgroundSync.enterForeground()
                self?.isReadForeground = true
                self?.objectWillChange.send()
                self?.updateDecisionDeadlines()
                self?.readTracker.retryPersistence()
                self?.readTracker.flushReads()
                self?.markDisplayedDetailRead()
                if let self { self.unreadBadge.update(count: self.completedUnreadSessionIDs.count) }
                if let self { self.unreadBadge.prepareForTaskCompletion(hasWork: self.hasBackgroundWork) }
                self?.scheduleHistoryContinuation()
                if let self, self.isActive, !self.pendingDeletions.isEmpty || !self.deletionOperations.isEmpty {
                    self.reconcileSessionDeletions(resetDelay: true)
                }
                if let self, self.isActive {
                    if self.pendingCommands.values.contains(where: { !$0.status.isTerminal }) {
                        self.reconcilePendingCommands(resetBackoff: true)
                    }
                    if let sessionId = self.activeSessionId, !sessionId.hasPrefix("pending:") {
                        self.requestDeliveryRevalidation()
                        self.scheduleDetailRefresh(after: 0.5)
                    }
                }
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)
            .sink { [weak self] _ in
                self?.settingsConversation.setForeground(false)
                self?.isReadForeground = false
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)
            .sink { [weak self] _ in
                self?.isReadForeground = false
                self?.readTracker.retryPersistence()
                if let self {
                    self.backgroundActivity.observe(self.sessions + self.recentSessions + [self.detail?.session].compactMap { $0 })
                    self.backgroundSync.enterBackground(hasWork: self.hasBackgroundWork)
                }
            }
            .store(in: &cancellables)
        RemoteConnectivity.shared.$isAvailable
            .removeDuplicates()
            .sink { [weak self] available in
                guard let self = self, self.isNetworkAvailable != available else { return }
                let recovered = !self.isNetworkAvailable && available
                self.connectivityRevision += 1
                self.isNetworkAvailable = available
                self.resetPresenceDisplay()
                self.isRecheckingDetailDevice = false
                self.isRefreshingDeviceCapabilities = false
                self.isRefreshingDesktopStatus = false
                self.manualRecheckSessionId = nil
                if !available { self.detailSynchronizationState = .interrupted }
                self.isCurrentControlReady = false
                os_log("Remote renderer connectivity changed; available=%{public}@ active=%{public}@ cached_sessions=%{public}ld cached_messages=%{public}ld",
                       log: AppLog.renderer, type: .info, available ? "true" : "false",
                       self.isActive ? "true" : "false", self.sessions.count, self.detail?.messages.count ?? 0)
                if recovered && self.isActive {
                    self.readTracker.flushReads()
                    if self.context != nil {
                        os_log("Remote connectivity recovery scheduled; catalog=true detail=%{public}@",
                               log: AppLog.remote, type: .info, self.activeSessionId == nil ? "false" : "true")
                        self.refresh()
                        if !self.pendingDeletions.isEmpty || !self.deletionOperations.isEmpty {
                            self.reconcileSessionDeletions(resetDelay: true)
                        }
                        if let sessionId = self.activeSessionId {
                            if self.detail == nil {
                                self.errorMessage = nil
                                self.detailErrorCode = nil
                            }
                            self.refreshAfterNetworkRecovery(sessionId: sessionId)
                        }
                    } else if let user = self.user {
                        self.coordinator.synchronize(for: user, force: true)
                    }
                }
            }.store(in: &cancellables)
        attachmentImageCache.countLimit = 24
        attachmentImageCache.totalCostLimit = 32 * 1_024 * 1_024
        coordinator.$state.sink { [weak self] state in self?.handleBootstrap(state) }.store(in: &cancellables)
        Publishers.Merge4(
            NotificationCenter.default.publisher(for: .remoteCatalogChanged),
            NotificationCenter.default.publisher(for: .remoteDeviceChanged),
            NotificationCenter.default.publisher(for: .remoteReconcileRequested),
            // Both realtime and device management publish on the main thread.
            // Cancel bytes here, before catalog coalescing or the next run loop.
            NotificationCenter.default.publisher(for: .remoteAccessChanged)
                .handleEvents(receiveOutput: { [weak self] _ in
                    guard let self, let context = self.context else { return }
                    self.deviceListGeneration += 1
                    self.recheckingFileAccess = true
                    self.invalidateFileAccess(scope: context.scope)
                })
        )
        .receive(on: RunLoop.main)
        .handleEvents(receiveOutput: { notification in
            RemoteSyncDiagnostics.record("catalog_invalidation source=\(notification.name.rawValue)")
        })
        .sink { [weak self] notification in
            guard let self = self, self.isActive, self.context != nil else { return }
            if notification.name == .remoteAccessChanged, let context = self.context {
                // Realtime may have cleared the entire owner cache after revocation.
                // Reload after that queued deletion; never repersist the old memory state.
                self.clearMemoryDetailCache()
                self.clearPendingFallbackCache()
                self.backgroundSync.cancel()
                self.backgroundActivity = RemoteBackgroundSessionActivity()
                self.unreadBadge.prepareForTaskCompletion(hasWork: false)
                self.readTracker.reset()
                self.readTracker.configure(scope: context.scope)
            }
            if notification.name == .remoteReconcileRequested {
                // The active session may be outside the catalog page/filter, and
                // control updates need not advance its message sequence.
                self.scheduleDetailRefresh(after: 1)
            }
            let plan = notification.name == .remoteCatalogChanged
                ? RemoteCatalogRefreshPlan.catalog(notification.object as? RemoteCatalogChange)
                : RemoteCatalogRefreshPlan(fullRefresh: true)
            self.catalogRefreshCoalescer.enqueue(plan)
        }
        .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteConversationCacheWillClear)
            .sink { [weak self] notification in
                guard let self, let cleared = notification.object as? RemoteStore,
                      (self.store as? RemoteStore) === cleared else { return }
                self.prepareForConversationCacheClear()
            }.store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteConversationCacheDidClear)
            .sink { [weak self] notification in
                guard let self, let cleared = notification.object as? RemoteStore,
                      (self.store as? RemoteStore) === cleared else { return }
                self.cacheResetInProgress = false
                self.resumeClearedConversationIfVisible()
            }.store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteSessionEventReceived)
            .sink { [weak self] notification in self?.receiveEvent(notification.object as? Data) }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteSessionResyncRequired)
            .sink { [weak self] notification in self?.receiveResync(notification.object as? RemoteSocketResyncRequired) }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteRealtimeConnected)
            .sink { [weak self] _ in
                self?.restoreActiveSubscription()
                self?.readTracker.flushReads()
                self?.readTracker.reconcileReads()
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteReadRecoveryRequested)
            .sink { [weak self] notification in
                guard let self, let scope = notification.object as? RemoteOwnerScope,
                      self.context?.scope == scope else { return }
                self.readTracker.reconcileReads()
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteSessionRead)
            .sink { [weak self] notification in
                guard let self, let (scope, receipt) = notification.object as? (RemoteOwnerScope, RemoteReadReceipt),
                      self.context?.scope == scope, self.service.sessionReadsEnabled else { return }
                self.readTracker.receive(receipt, scope: scope)
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteCommandChanged)
            .sink { [weak self] _ in self?.reconcilePendingCommands(resetBackoff: true) }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteInputPreparationUpdated)
            .sink { [weak self] notification in
                guard let self = self,
                      let update = notification.object as? RemoteInputPreparationUpdate,
                      update.preparationId == self.preparationLifecycle.activeId else { return }
                self.preparationRefreshAction?()
            }
            .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .remoteSessionDeletionUpdated)
            .sink { [weak self] _ in self?.reconcileSessionDeletions(resetDelay: true) }
            .store(in: &cancellables)
    }

    func configure(for user: LoginUser) {
        logCatalogDiagnostic("configure")
        let newOwnerKey = RemoteAuthService.ownerKey(for: user)
        if isActive, self.user.map({ RemoteAuthService.ownerKey(for: $0) }) == newOwnerKey {
            return
        }
        isActive = true
        let ownerChanged = self.user.map { RemoteAuthService.ownerKey(for: $0) } != newOwnerKey
        self.user = user
        if ownerChanged {
            service.invalidate()
            context = nil
            resetState()
            self.user = user
            // History starts with all computers, independently of the creation preference.
            selectedDeviceId = nil
            loadPersistedCatalog(user: user, ownerKey: newOwnerKey)
        }
        isLoadingList = true
        coordinator.synchronize(for: user)
        handleBootstrap(coordinator.state)
        settingsConversation.setForeground(UIApplication.shared.applicationState == .active)
    }

    var localSearchScope: RemoteOwnerScope? {
        context?.scope ?? persistedSearchScope
    }

    /// Search results can be outside both the paged history and the recent list.
    func showLocalSearchResult(_ session: RemoteSessionSummary, scope: RemoteOwnerScope) -> Bool {
        guard localSearchScope == scope else { return false }
        if let target = settingsConversation.target,
           target.deviceID != session.deviceId || target.agentID != session.agent?.agentId ||
            (settingsConversation.sessionID != nil && settingsConversation.sessionID != session.sessionId) {
            settingsConversation.clear()
        }
        routedSession = session
        navigationSessionId = session.sessionId
        return true
    }

    func show(_ session: RemoteSessionSummary) {
        if let target = settingsConversation.target,
           target.deviceID != session.deviceId || target.agentID != session.agent?.agentId ||
            (settingsConversation.sessionID != nil && settingsConversation.sessionID != session.sessionId) {
            settingsConversation.clear()
        }
        guard sessions.contains(where: { $0.sessionId == session.sessionId })
            || recentSessions.contains(where: { $0.sessionId == session.sessionId })
            || drawerAgentSessions.values.contains(where: { $0.contains(where: { $0.sessionId == session.sessionId }) })
            || optimisticCreate?.sessionId == session.sessionId else {
            os_log("Recent remote session no longer exists in catalog", log: AppLog.remote, type: .info)
            refresh()
            return
        }
        os_log("Remote session route selected; source=%{public}@", log: AppLog.renderer, type: .info,
               recentSessions.contains(where: { $0.sessionId == session.sessionId }) ? "recent" : "history")
        routedSession = session
        navigationSessionId = session.sessionId
    }

    func isDeletionLoading(for sessionId: String) -> Bool {
        !deletionLoadingDismissed.contains(sessionId) && deletionPrompt(for: sessionId)?.isWorking == true
    }

    func deletionPrompt(for sessionId: String) -> DeletionActionPrompt? {
        if let operation = deletionOperations.values.first(where: { $0.sessionId == sessionId && !$0.isTerminal }) {
            let busy = deletionActionsInFlight.contains(operation.operationId)
            return DeletionActionPrompt(
                id: operation.operationId,
                title: operation.canConfirm ? L10n.source("删除任务需要再次确认") : L10n.source("任务正在删除"),
                message: deletionOperationMessage(operation),
                canConfirm: operation.canConfirm,
                canWithdraw: operation.canWithdraw,
                isWorking: busy || (!operation.canConfirm && operation.state != "blocked" && operation.state != "needs_confirmation"),
                isSubmitting: busy
            )
        }
        guard submittingDeletionSessionId == sessionId || pendingDeletions.values.contains(where: { $0.sessionId == sessionId }) else { return nil }
        return DeletionActionPrompt(
            id: sessionId, title: L10n.source("任务正在删除"),
            message: L10n.source("正在确认删除请求的处理结果，请稍候。"),
            canConfirm: false, canWithdraw: false, isWorking: true, isSubmitting: true
        )
    }

    private func reportDeletionError(_ message: String, sessionId: String) {
        deletionLoadingDismissed.insert(sessionId)
        guard activeSessionId == sessionId || listDeletionSessionId == sessionId else { return }
        deletionFeedback.send(message)
    }

    /// Resolve the current row without routing, marking it read or loading a detail.
    func currentListSession(_ sessionId: String) -> RemoteSessionSummary? {
        guard !sessionId.isEmpty else { return nil }
        if detail?.session.sessionId == sessionId { return detail?.session }
        return drawerAgentSessions.values.lazy.flatMap { $0 }.first { $0.sessionId == sessionId }
            ?? recentSessions.first { $0.sessionId == sessionId }
            ?? sessions.first { $0.sessionId == sessionId }
    }

    func requestListDeletion(of sessionId: String, entry: String = "history") {
        guard !isDeletingSession, deletionPrompt(for: sessionId) == nil, context != nil,
              let session = currentListSession(sessionId) else { return }
        listDeletionSessionId = sessionId
        requestDeletion(of: session, entry: entry)
    }

    func canDelete(_ session: RemoteSessionSummary) -> Bool {
        deletionAccess(for: session) == .available
    }

    func deletionAccess(for session: RemoteSessionSummary) -> RemoteSessionDeletionAccess {
        RemoteSessionDeletionAccess.evaluate(
            networkAvailable: isNetworkAvailable, capabilities: capabilities,
            device: devices.first(where: { $0.deviceId == session.deviceId }),
            deletionGuard: session.deletionGuard
        )
    }

    /// Record on explicit menu opening/submission, never from SwiftUI body evaluation.
    func recordDeletionAccess(for session: RemoteSessionSummary) {
        let device = devices.first(where: { $0.deviceId == session.deviceId })
        RemoteSyncDiagnostics.record(
            "deletion_access reason=\(deletionAccess(for: session).rawValue) " +
            "network_available=\(isNetworkAvailable) " +
            "service_loaded=\(capabilities != nil) " +
            "service_supported=\(capabilities?.capabilities.contains("session_delete_v1") == true) " +
            "service_available=\(capabilities?.sessionDeletion?.available == true) " +
            "device_found=\(device != nil) " +
            "device_supported=\(device?.capabilities.contains("session_delete_v1") == true) " +
            "control_access=\(device?.hasControlAccess == true) " +
            "baseline_present=\(session.deletionGuard != nil)"
        )
    }

    private func latestSessionSummary(
        for sessionId: String, fallback: RemoteSessionSummary
    ) -> RemoteSessionSummary {
        var candidates: [RemoteSessionSummary] = []
        if let detailSession = detail?.session, detailSession.sessionId == sessionId {
            candidates.append(detailSession)
        }
        for list in drawerAgentSessions.values {
            if let found = list.first(where: { $0.sessionId == sessionId }) {
                candidates.append(found)
            }
        }
        if let found = recentSessions.first(where: { $0.sessionId == sessionId }) {
            candidates.append(found)
        }
        if let found = sessions.first(where: { $0.sessionId == sessionId }) {
            candidates.append(found)
        }
        var latest = fallback
        for candidate in candidates {
            let comparison = RemoteDecimalString.compare(latest.controlVersion, candidate.controlVersion)
            let preferCandidate: Bool
            switch comparison {
            case .orderedAscending:
                preferCandidate = true
            case .orderedSame:
                switch (latest.deletionGuard, candidate.deletionGuard) {
                case (nil, .some):
                    preferCandidate = true
                case (.some(let current), .some(let next)):
                    preferCandidate = RemoteDecimalString.compare(current.version, next.version) == .orderedAscending
                default:
                    preferCandidate = false
                }
            default:
                preferCandidate = false
            }
            latest = preferCandidate ? latest.merged(with: candidate) : candidate.merged(with: latest)
        }
        return latest
    }

    func requestDeletion(of displayedSession: RemoteSessionSummary, entry: String = "conversation") {
        guard !isDeletingSession, deletionPrompt(for: displayedSession.sessionId) == nil,
              let context = context else { return }
        let session = latestSessionSummary(for: displayedSession.sessionId, fallback: displayedSession)
        let access = deletionAccess(for: session)
        recordDeletionAccess(for: session)
        guard access == .available, let guardValue = session.deletionGuard else {
            if let message = access.unavailableMessage { reportDeletionError(message, sessionId: session.sessionId) }
            if listDeletionSessionId == session.sessionId { listDeletionSessionId = nil }
            return
        }
        let isRunning = RemoteSessionDeletionAccess.isRunActive(session.run)
        let request = deletionRequests[session.sessionId] ?? RemoteSessionDeletionRequest(
            requestId: UUID().uuidString.lowercased(),
            deviceId: session.deviceId,
            expectedControlVersion: session.controlVersion,
            expectedDeletionGuard: guardValue.version,
            expectedRunId: guardValue.runId,
            action: isRunning ? "stop_and_delete" : "delete"
        )
        deletionRequests[session.sessionId] = request
        let pending = pendingDeletions[request.requestId] ?? RemotePendingSessionDeletion(
            sessionId: session.sessionId, request: request, operation: nil,
            createdAt: Date(), updatedAt: Date()
        )
        let analytics = AppAnalytics.beginUserAction(.history, [.operation: request.action, .entry: entry])
        deletionLoadingDismissed.remove(session.sessionId)
        submittingDeletionSessionId = session.sessionId
        isDeletingSession = true
        scheduleDeletionLoadingTimeout(for: session.sessionId)
        deletionStore.persistSessionDeletion(pending, scope: context.scope) { [weak self] result in
            guard let self, self.context?.scope == context.scope else { return }
            switch result {
            case .failure(let error):
                analytics.fail(error)
                self.submittingDeletionSessionId = nil
                self.isDeletingSession = false
                self.cancelDeletionLoadingTimeout(for: session.sessionId)
                self.deletionRequests.removeValue(forKey: session.sessionId)
                self.reportDeletionError(error.localizedDescription, sessionId: session.sessionId)
                if self.listDeletionSessionId == session.sessionId { self.listDeletionSessionId = nil }
                os_log("Remote session deletion persistence failed", log: AppLog.remote, type: .error)
            case .success(let saved):
                self.pendingDeletions[saved.request.requestId] = saved
                self.submitSessionDeletion(saved, context: context, analytics: analytics)
            }
        }
    }

    func reviewableDeletion(for sessionId: String) -> RemoteSessionDeletionOperation? {
        deletionOperations.values.first { $0.sessionId == sessionId && $0.needsReview }
    }

    func reviewDeletion(_ operation: RemoteSessionDeletionOperation) {
        guard let current = deletionOperations[operation.operationId], current.needsReview,
              current.matchesReview(operation), !deletionActionsInFlight.contains(operation.operationId) else { return }
        deletionReview = current
    }

    func canConfirmDeletion(_ operation: RemoteSessionDeletionOperation) -> Bool {
        guard let session = currentListSession(operation.sessionId), session.deviceId == operation.deviceId,
              canDelete(session), let current = deletionOperations[operation.operationId],
              current.matchesReview(operation) else { return false }
        return current.currentConfirmation(at: serverClock.now()) != nil
    }

    func confirmDeletion(_ displayed: RemoteSessionDeletionOperation) {
        guard deletionReview == displayed else { return }
        deletionReview = nil
        let operationId = displayed.operationId
        guard let context, let operation = deletionOperations[operationId],
              !deletionActionsInFlight.contains(operationId),
              canConfirmDeletion(displayed), let confirmation = operation.confirmation else {
            reportDeletionError(L10n.source("任务状态已变化，删除尚未完成。"), sessionId: displayed.sessionId)
            reconcileSessionDeletions(resetDelay: true)
            return
        }
        let request = RemoteSessionDeletionConfirmationRequest(
            confirmationId: UUID().uuidString.lowercased(),
            expectedStateVersion: operation.stateVersion,
            confirmationToken: confirmation.token,
            action: confirmation.requiredAction
        )
        let analytics = AppAnalytics.beginUserAction(.history, [.operation: "confirm_delete", .entry: "conversation"])
        deletionActionsInFlight.insert(operationId)
        os_log("Remote session deletion confirmation submitted", log: AppLog.remote, type: .info)
        service.confirmSessionDeletion(
            operationId: operationId, request: request,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            analytics.finish(result) { $0.operationId == operationId && $0.sessionId == operation.sessionId }
            guard let self, self.context?.scope == context.scope else { return }
            self.deletionActionsInFlight.remove(operationId)
            self.handleDeletionActionResult(result, expected: operation, context: context)
        }
    }

    func cancelDeletionReview(_ displayed: RemoteSessionDeletionOperation) {
        guard deletionReview == displayed else { return }
        deletionReview = nil
        let operationId = displayed.operationId
        guard displayed.canWithdraw, let context, let operation = deletionOperations[operationId],
              operation.canWithdraw, operation.matchesReview(displayed),
              !deletionActionsInFlight.contains(operationId) else { return }
        let request = RemoteSessionDeletionWithdrawalRequest(
            withdrawalId: UUID().uuidString.lowercased(), expectedStateVersion: operation.stateVersion
        )
        let analytics = AppAnalytics.beginUserAction(.history, [.operation: "withdraw_delete", .entry: "conversation"])
        deletionActionsInFlight.insert(operationId)
        os_log("Remote session deletion withdrawal submitted", log: AppLog.remote, type: .info)
        service.withdrawSessionDeletion(
            operationId: operationId, request: request,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            analytics.finish(result) { $0.operationId == operationId && $0.sessionId == operation.sessionId }
            guard let self, self.context?.scope == context.scope else { return }
            self.deletionActionsInFlight.remove(operationId)
            self.handleDeletionActionResult(result, expected: operation, context: context)
        }
    }

    func reportRenameUnavailable() {
        detailCommandErrors.send(L10n.source("远程重命名尚未由服务端和电脑端开放。"))
    }

    func pause() {
        settingsConversation.setForeground(false)
        invalidateDrawerAgentRequests()
        catalogRefreshCoalescer.cancel()
        catalogRefreshQueued = false
        deviceListGeneration += 1
        resetPresenceDisplay()
        logCatalogDiagnostic("pause")
        persistDetailDraft()
        isActive = false
        isLoadingHistory = false
        isResolvingShortHistory = false
        deletionPollTimer?.invalidate()
        deletionPollTimer = nil
        deletionPollGeneration &+= 1
        deletionPollInFlight = false
        deletionReconcileQueued = false
        isDeletingSession = false
        submittingDeletionSessionId = nil
        deletionActionsInFlight = []
        deletionReview = nil
        cancelAllDeletionLoadingTimeouts()
        stopDetailRefresh()
        if let sessionId = detail?.session.sessionId { realtime.unsubscribe(sessionId: sessionId) }
        listGeneration += 1
        createDraftGeneration += 1
        recentGeneration += 1
        recentRefreshQueued = false
        listRequestInFlight = false
        recentRequestInFlight = false
        isLoadingRecentSessions = false
        isBootstrapInProgress = false
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        snapshotInFlight = false
        gapInFlight = false
        clearEventBuffer()
        readTracker.cancelReadUpload()
        service.sessionReadsEnabled = false
        service.invalidate()
        thumbnailQueue.cancel()
        metadataRequestEpoch &+= 1
        inFlightInputCapabilitiesDeviceIds = []
        inFlightModelCatalogDeviceIds = []
        inFlightAgentCatalogDeviceIds = []
        loadingInputCapabilitiesDeviceIds = []
        loadingModelCatalogDeviceIds = []
        loadingAgentCatalogDeviceIds = []
        preparationLifecycle.invalidate()
        preparationPollScheduleGeneration += 1
        inputPreparationStatus = nil
        preparationRefreshAction = nil
        isSubmittingCommand = false
        recoveryGeneration += 1
        restoredRecoveryScope = nil
        commandService.invalidate()
        cancelSubmissions.removeAll()
        commandPollTimer?.invalidate()
        commandPollTimer = nil
        os_log("Remote sessions screen paused", log: AppLog.remote, type: .debug)
    }

    func suspendForSyncTargetRefresh() {
        clearMemoryDetailCache()
        clearPendingFallbackCache()
        wasDetailRestoredFromCache = false
        settingsConversation.clear()
        invalidateDrawerAgentRequests(clear: true)
        persistedSearchScope = nil
        deviceListState = .pending
        recentLoadedScope = nil
        recentSessionsCacheByScope = [:]
        isBootstrapInProgress = false
        catalogRefreshCoalescer.cancel()
        catalogRefreshQueued = false
        deviceListGeneration += 1
        resetPresenceDisplay()
        guard isActive else { return }
        persistDetailDraft()
        isLoadingHistory = false
        isResolvingShortHistory = false
        deletionPollTimer?.invalidate()
        deletionPollTimer = nil
        deletionPollGeneration &+= 1
        deletionPollInFlight = false
        deletionReconcileQueued = false
        isDeletingSession = false
        submittingDeletionSessionId = nil
        deletionActionsInFlight = []
        deletionReview = nil
        cancelAllDeletionLoadingTimeouts()
        stopDetailRefresh()
        if let sessionId = detail?.session.sessionId { realtime.unsubscribe(sessionId: sessionId) }
        listGeneration += 1
        createDraftGeneration += 1
        recentGeneration += 1
        recentRefreshQueued = false
        listRequestInFlight = false
        recentRequestInFlight = false
        isLoadingRecentSessions = false
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        snapshotInFlight = false
        gapInFlight = false
        clearEventBuffer()
        readTracker.cancelReadUpload()
        service.sessionReadsEnabled = false
        service.invalidate()
        thumbnailQueue.cancel()
        metadataRequestEpoch &+= 1
        inFlightInputCapabilitiesDeviceIds = []
        inFlightModelCatalogDeviceIds = []
        inFlightAgentCatalogDeviceIds = []
        loadingInputCapabilitiesDeviceIds = []
        loadingModelCatalogDeviceIds = []
        loadingAgentCatalogDeviceIds = []
        preparationLifecycle.invalidate()
        preparationPollScheduleGeneration += 1
        preparationRefreshAction = nil
        isSubmittingCommand = false
        recoveryGeneration += 1
        restoredRecoveryScope = nil
        commandService.invalidate()
        cancelSubmissions.removeAll()
        commandPollTimer?.invalidate()
        commandPollTimer = nil
        capabilities = nil
        context = nil
        isLoadingList = true
        errorMessage = L10n.source("服务数据已更新，正在重新连接。")
        catalogErrorMessage = errorMessage
        os_log("Remote session work suspended for synchronization target refresh",
               log: AppLog.remote, type: .info)
    }

    func reset() {
        if let scope = context?.scope {
            recoveryStore.deleteAllInputRecoveries(scope: scope, cleanupFiles: true)
            service.clearArtifactFiles(scope: scope)
        }
        pause()
        resetState()
        user = nil
        context = nil
    }

    func refresh() {
        RemoteSyncDiagnostics.record("catalog_refresh active=\(isActive) context_ready=\(context != nil) in_flight=\(isLoadingList) generation=\(listGeneration)")
        logCatalogDiagnostic("refresh_requested")
        if case .protocolBlocked = coordinator.state {
            NotificationCenter.default.post(name: .remoteProtocolRetryRequested, object: nil)
            return
        }
        guard isActive, let context = context else { return }
        loadSessionPage(cursor: nil, replacing: true, context: context)
        refreshRecentSessions()
    }

    func continueRecoveredInput() {
        guard isNetworkAvailable else {
            os_log("Remote input recovery deferred; reason=network_unavailable",
                   log: AppLog.remote, type: .info)
            return
        }
        guard !isSubmittingCommand, let context = context,
              let record = recoveryRecord, record.draftOnly != true,
              let device = devices.first(where: {
                  $0.deviceId == record.deviceId && $0.hasReadAccess
              }) else {
            errorMessage = L10n.source("原电脑或访问授权当前不可用，已保留草稿。")
            return
        }
        let selectionValid = validateRecoverySelection(record, device: device)
        if let command = record.command {
            guard command.deviceId == record.deviceId, command.sessionId == record.request.sessionId,
                  command.type == (record.isCreateSession ? .createSession : .sendMessage) else {
                publishRecoveryPrompt(record: record, message: L10n.source("输入恢复状态已变化，请重新确认草稿。"),
                                      canContinue: false)
                return
            }
            let canSubmit = selectionValid && device.isReadyForControl
                && (!record.isCreateSession || device.supportsSessionCreation)
                && (RemoteCommandDate.date(command.expiresAt) ?? .distantPast) > Date().addingTimeInterval(serverClock.offset)
            submitRecoveredCommand(
                command, draftId: record.draftId, context: context,
                maxTextBytes: inputCapabilitiesByDevice[device.deviceId]?.limits.maxTextBytes
                    ?? capabilities?.limits.maxTextBytes ?? 0,
                mode: canSubmit ? .resumeUnsent : .receiptOnly
            )
            return
        }
        guard selectionValid else {
            publishRecoveryPrompt(
                record: record,
                message: L10n.source("原 Agent、模型或输入版本已变化，请保留草稿并重新选择。"),
                canContinue: false
            )
            return
        }
        if let preparation = record.preparation,
           preparation.status == "ready", preparation.inputDigest?.isEmpty == false {
            submitReadyRecovery(record, receipt: preparation, device: device, context: context)
            return
        }
        let staged: [RemoteUploadAttachment]
        do { staged = try record.attachments.map { try $0.attachment() } }
        catch {
            publishRecoveryPrompt(
                record: record,
                message: L10n.source("附件安全副本缺失或内容已变化，请重新选择附件。"),
                canContinue: false
            )
            return
        }
        let allReady = !record.attachments.isEmpty && record.attachments.allSatisfy {
            $0.asset?.status == "ready"
        }
        if record.attachments.isEmpty || allReady {
            createRecoveredPreparation(record, device: device, context: context)
            return
        }
        isSubmittingCommand = true
        inputRecoveryPrompt = nil
        inputPreparationStatus = L10n.source("上传附件 %lld%%", 0)
        uploadRecoveryAttachments(
            record, staged: staged, context: context,
            progress: { [weak self] completed, total in
                guard total > 0 else { return }
                self?.inputPreparationStatus = L10n.source(
                    "上传附件 %lld%%",
                    min(100, Int(completed * 100 / total))
                )
            }, completion: { [weak self] result in
                guard let self = self else { return }
                self.isSubmittingCommand = false
                self.inputPreparationStatus = nil
                switch result {
                case .failure(let error): self.errorMessage = Self.message(for: error)
                case .success(let updated):
                    self.createRecoveredPreparation(updated, device: device, context: context)
                }
            }
        )
    }

    func rejectedDraft(deviceId: String, sessionId: String?) -> RemoteInputRecoveryRecord? {
        guard context != nil, devices.contains(where: { $0.deviceId == deviceId && $0.hasReadAccess }) else { return nil }
        if let sessionId {
            guard sessionId == activeSessionId, deviceId == activeSessionDeviceId else { return nil }
        } else if selectedCreateDevice?.deviceId != deviceId { return nil }
        return rejectedDrafts.first { $0.matchesComposer(deviceId: deviceId, sessionId: sessionId) }
    }

    func removeRejectedDraft(_ draft: RemoteInputRecoveryRecord) {
        guard let context, rejectedDrafts.contains(draft) else { return }
        rejectedDrafts.removeAll { $0.draftId == draft.draftId }
        recoveryStore.deleteInputRecovery(draftId: draft.draftId, scope: context.scope, cleanupFiles: true)
    }

    private func retainRejectedDraft(_ record: RemoteInputRecoveryRecord, context: Context) {
        guard self.context?.scope == context.scope else { return }
        if recoveryRecord?.draftId == record.draftId {
            recoveryGeneration += 1
            recoveryRecord = nil
            inputRecoveryPrompt = nil
        }
        let draft = record.rejectedDraft()
        rejectedDrafts.removeAll { $0.draftId == record.draftId }
        rejectedDrafts.insert(draft, at: 0)
        recoveryStore.saveInputRecovery(draft, scope: context.scope) { [weak self] result in
            guard let self, self.context?.scope == context.scope, case .failure = result else { return }
            self.errorMessage = L10n.source("无法保存输入恢复状态，请稍后重试。")
        }
    }

    func discardRecoveredInput() {
        guard let context = context, let record = recoveryRecord else { return }
        clearRecovery(record, context: context)
    }

    func loadMore() {
        logCatalogDiagnostic("pagination_requested")
        guard isNetworkAvailable, isActive, !isLoadingList, !listRequestInFlight, let context = context, let cursor = nextCursor else { return }
        loadSessionPage(cursor: cursor, replacing: false, context: context)
    }

    /// History-only filter. Global device selection belongs to selectCreateDevice.
    func selectDevice(_ deviceId: String?) {
        guard selectedDeviceId != deviceId else { return }
        selectedDeviceId = deviceId
        selectedAgentFilterId = nil
        AppAnalytics.record(.history, [.operation: "filter_device", .outcome: deviceId == nil ? "all" : "selected"])
        logCatalogDiagnostic("device_filter_changed")
        if let device = devices.first(where: { $0.deviceId == deviceId }) { refreshAgents(on: device) }
        reloadHistoryCatalog()
    }

    func selectAgentFilter(_ agentId: String?) {
        guard selectedDeviceId != nil, selectedAgentFilterId != agentId else { return }
        selectedAgentFilterId = agentId
        AppAnalytics.record(.history, [.operation: "filter_agent", .outcome: agentId == nil ? "all" : "selected"])
        logCatalogDiagnostic("agent_filter_changed")
        reloadHistoryCatalog()
    }

    private var isHistoryCatalogVisible = false

    func setHistoryCatalogVisible(_ visible: Bool) {
        guard isHistoryCatalogVisible != visible else { return }
        isHistoryCatalogVisible = visible
        if visible { scheduleDeferredCatalogPublication() }
    }

    func beginHistoryBrowsing(preservingDetail: Bool = false) {
        if !preservingDetail { closeDetail() }
        historyAgentFilters = RemoteHistoryAgentFilters()
        selectedDeviceId = nil
        selectedAgentFilterId = nil
        logCatalogDiagnostic("history_browsing_started")
        reloadHistoryCatalog()
    }

    func followHistoryDevice(_ device: RemoteDesktopDevice) {
        guard isActive, device.hasReadAccess, createDraftDeviceId == device.deviceId else { return }
        historyAgentFilters = RemoteHistoryAgentFilters()
        selectedDeviceId = device.deviceId
        selectedAgentFilterId = nil
        reloadHistoryCatalog()
    }

    private func reloadHistoryCatalog() {
        // Invalidate both network and cache callbacks even when there is no connection.
        listGeneration += 1
        hasLoadedList = false
        sessions = []
        nextCursor = nil
        deferredCatalog = nil
        isShowingCachedData = false
        listRequestInFlight = false
        isLoadingList = false
        catalogErrorMessage = nil
        guard isActive, let context = context else { return }
        if isNetworkAvailable { loadSessionPage(cursor: nil, replacing: true, context: context) }
        loadCachedCatalog(scope: context.scope, ownerKey: RemoteAuthService.ownerKey(for: context.user))
    }

    func setDrawerRecentDeviceId(_ deviceId: String?) {
        let next: RecentSessionsScope = deviceId.map { .device($0) } ?? .allReadable
        guard drawerRecentScope != next else { return }
        drawerRecentScope = next
        refreshRecentSessions(refreshAgentGroups: false)
    }

    func refreshRecentSessions(refreshAgentGroups: Bool = true) {
        loadRecentSessions(more: false, refreshAgentGroups: refreshAgentGroups)
    }

    func retryRecentSessions() {
        loadRecentSessions(more: recentLoadWasMore, refreshAgentGroups: false)
    }

    func loadMoreRecentSessions() {
        guard !isLoadingRecentSessions, !recentRequestInFlight, hasMoreRecentSessions, activeRecentScope == drawerRecentScope else { return }
        switch drawerRecentScope {
        case .allReadable:
            guard devices.contains(where: \.hasReadAccess) else { return }
        case .device(let deviceId):
            guard devices.contains(where: { $0.deviceId == deviceId && $0.hasReadAccess }) else { return }
        }
        if !cachedRecentOverflow.isEmpty {
            let page = cachedRecentOverflow.prefix(RemoteRecentSessionPolicy.drawerTimelineLimit)
            recentSessions.append(contentsOf: page)
            cachedRecentOverflow = cachedRecentOverflow.dropFirst(page.count)
            hasMoreRecentSessions = !cachedRecentOverflow.isEmpty || recentNextCursor != nil
        } else {
            loadRecentSessions(more: true, refreshAgentGroups: false)
        }
    }

    private func loadRecentSessions(more: Bool, refreshAgentGroups: Bool) {
        guard isActive, let context = context else { return }
        let targetScope = drawerRecentScope
        if more, recentNextCursor == nil || targetScope != activeRecentScope { return }
        if (isLoadingRecentSessions || recentRequestInFlight), activeRecentScope == targetScope {
            if more { return }
            recentRefreshQueued = true
            queuedRecentAgentRefresh = queuedRecentAgentRefresh || refreshAgentGroups
            logRecentDiagnostic("request_coalesced")
            return
        }
        recentRefreshQueued = false
        queuedRecentAgentRefresh = false
        recentGeneration += 1
        let generation = recentGeneration
        let readableIds = Set(devices.filter(\.hasReadAccess).map(\.deviceId))
        if activeRecentScope != targetScope {
            if let previousScope = activeRecentScope, !recentSessions.isEmpty {
                recentSessionsCacheByScope[previousScope] = RecentSessionsCacheEntry(
                    items: recentSessions,
                    nextCursor: recentNextCursor,
                    overflow: cachedRecentOverflow,
                    hasLoadedFromNetwork: recentLoadedScope == previousScope
                        || recentSessionsCacheByScope[previousScope]?.hasLoadedFromNetwork == true
                )
            }
            activeRecentScope = targetScope
            hydrateRecentSessionsForScopeSwitch(targetScope, readableIds: readableIds)
        }
        recentLoadWasMore = more
        if refreshAgentGroups { refreshActiveAgentSpaceIfNeeded() }
        if recentSessionsError != nil { recentSessionsError = nil }
        let hasReadableTarget: Bool = {
            switch targetScope {
            case .allReadable:
                return !readableIds.isEmpty
            case .device(let deviceId):
                return readableIds.contains(deviceId)
            }
        }()
        guard hasReadableTarget, isNetworkAvailable else {
            recentRequestInFlight = false
            if isLoadingRecentSessions { isLoadingRecentSessions = false }
            if !hasReadableTarget && !isAwaitingInitialDeviceList {
                if !recentSessions.isEmpty { recentSessions = [] }
                if hasMoreRecentSessions { hasMoreRecentSessions = false }
                if recentLoadedScope != targetScope { recentLoadedScope = targetScope }
                recentSessionsCacheByScope.removeValue(forKey: targetScope)
            } else if more {
                recentSessionsError = L10n.source("任务同步失败")
            }
            logRecentDiagnostic("request_skipped")
            return
        }
        let silentBackgroundRefresh = !more
            && recentLoadedScope == targetScope
            && RemoteSessionCatalogPublicationPolicy.shouldDefer(
                activeSessionId: activeSessionId,
                navigationSessionId: navigationSessionId,
                isCatalogVisible: isHistoryCatalogVisible
            )
        recentRequestInFlight = true
        if !silentBackgroundRefresh && !isLoadingRecentSessions {
            isLoadingRecentSessions = true
        }
        let startedAt = ProcessInfo.processInfo.systemUptime
        logRecentDiagnostic("request_started")
        let cursor = more ? recentNextCursor : nil
        let pageSize = RemoteRecentSessionPolicy.drawerTimelineLimit
        let limit = more ? pageSize : max(pageSize, min(100, recentSessions.count))
        let requestDeviceId = targetScope.deviceId
        let readVersion = readTracker.reconciliationVersion
        RemoteSessionListResponse.readWindow(keeping: recentSessions, after: cursor) { [weak self] next, reply in
            guard let self, self.isActive, self.context?.scope == context.scope, self.recentGeneration == generation else { return }
            self.service.fetchSessions(deviceId: requestDeviceId, cursor: next, limit: limit, user: context.user,
                                       localDevice: context.localDevice) { result in
                reply(result.map { page in
                    let currentReadableIds = Set(self.devices.filter(\.hasReadAccess).map(\.deviceId))
                    let items: [RemoteSessionSummary]
                    if let requestDeviceId {
                        items = page.items.filter { $0.deviceId == requestDeviceId }
                    } else {
                        items = page.items.filter { currentReadableIds.contains($0.deviceId) }
                    }
                    return RemoteSessionListResponse(items: items, nextCursor: page.nextCursor, serverTime: page.serverTime)
                })
            }
        } completion: { [weak self] result in
            guard let self = self else { return }
            RemoteSyncDiagnostics.record("recent_response request=\(generation) current=\(self.recentGeneration) active=\(self.isActive) scope_current=\(self.context?.scope == context.scope) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
            guard self.isActive, self.context?.scope == context.scope,
                  self.recentGeneration == generation else {
                self.logRecentDiagnostic("response_ignored request=\(generation)")
                return
            }
            self.recentRequestInFlight = false
            if self.isLoadingRecentSessions { self.isLoadingRecentSessions = false }
            switch result {
            case .success(let page):
                let currentReadableIds = Set(self.devices.filter(\.hasReadAccess).map(\.deviceId))
                let fetched = (more ? Array(page.items.dropFirst(self.recentSessions.count)) : page.items)
                    .filter { currentReadableIds.contains($0.deviceId) }
                self.store.saveSessionSummaries(fetched, scope: context.scope, completion: nil)
                self.observeReadState(fetched, serverTime: page.lastPage.serverTime, catalogVersion: readVersion)
                self.historyAgentFilters.observe(fetched)
                self.drawerAgentFilters.observe(fetched)
                if !more && page.nextCursor == nil {
                    self.pruneDeletedHistoricalAgents(
                        usingCompleteSessions: page.items,
                        scope: targetScope,
                        readableDeviceIds: Set(self.devices.filter(\.hasReadAccess).map(\.deviceId))
                    )
                }
                if !more { self.refreshActiveAgentSpaceIfNeeded() }
                self.refreshDetailIfCatalogIsAhead(fetched)
                self.recentNetworkPublishedGeneration = generation
                let readable: Bool = {
                    switch targetScope {
                    case .allReadable: return !currentReadableIds.isEmpty
                    case .device(let id): return currentReadableIds.contains(id)
                    }
                }()
                let filtered = readable ? page.items.filter { currentReadableIds.contains($0.deviceId) } : []
                self.cachedRecentOverflow = []
                if self.recentSessions != filtered { self.recentSessions = filtered }
                self.recentNextCursor = readable ? page.nextCursor : nil
                let nextHasMore = self.recentNextCursor != nil
                if self.hasMoreRecentSessions != nextHasMore { self.hasMoreRecentSessions = nextHasMore }
                if readable {
                    if self.recentLoadedScope != targetScope { self.recentLoadedScope = targetScope }
                    self.recentSessionsCacheByScope[targetScope] = RecentSessionsCacheEntry(
                        items: filtered,
                        nextCursor: self.recentNextCursor,
                        overflow: [],
                        hasLoadedFromNetwork: true
                    )
                } else {
                    self.recentSessionsCacheByScope.removeValue(forKey: targetScope)
                }
                self.logRecentDiagnostic("response_published")
            case .failure(let error):
                self.recentSessionsError = Self.message(for: error)
                self.logRecentDiagnostic("request_failed")
                os_log("Remote recent request failed; generation=%{public}d error_type=%{public}@",
                       log: AppLog.renderer, type: .error, generation, String(describing: type(of: error)))
            }
            if self.recentRefreshQueued && !(more && self.recentSessionsError != nil) {
                self.refreshRecentSessions(refreshAgentGroups: self.queuedRecentAgentRefresh)
            }
        }
    }

    private func hydrateRecentSessionsForScopeSwitch(
        _ targetScope: RecentSessionsScope,
        readableIds: Set<String>
    ) {
        let matchesTarget: (RemoteSessionSummary) -> Bool = { session in
            switch targetScope {
            case .allReadable:
                return readableIds.contains(session.deviceId)
            case .device(let deviceId):
                return readableIds.contains(deviceId) && session.deviceId == deviceId
            }
        }
        if let cached = recentSessionsCacheByScope[targetScope] {
            let filteredItems = cached.items.filter(matchesTarget)
            let filteredOverflow = ArraySlice(cached.overflow.filter(matchesTarget))
            recentSessions = filteredItems
            cachedRecentOverflow = filteredOverflow
            recentNextCursor = cached.nextCursor
            hasMoreRecentSessions = !filteredOverflow.isEmpty || cached.nextCursor != nil
            return
        }
        var seen = Set<String>()
        var preview: [RemoteSessionSummary] = []
        let pool = recentSessions + sessions + recentSessionsCacheByScope.values.flatMap(\.items)
        for session in pool where matchesTarget(session) && seen.insert(session.sessionId).inserted {
            preview.append(session)
        }
        preview.sort {
            if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
            return $0.sessionId > $1.sessionId
        }
        let page = preview.prefix(RemoteRecentSessionPolicy.drawerTimelineLimit)
        recentSessions = Array(page)
        cachedRecentOverflow = []
        recentNextCursor = nil
        hasMoreRecentSessions = false
    }

    private func removeSessionFromRecentCache(_ sessionId: String) {
        for scope in Array(recentSessionsCacheByScope.keys) {
            guard var entry = recentSessionsCacheByScope[scope] else { continue }
            entry.items.removeAll { $0.sessionId == sessionId }
            entry.overflow = ArraySlice(entry.overflow.filter { $0.sessionId != sessionId })
            recentSessionsCacheByScope[scope] = entry
        }
    }

    private func pruneRecentCache(retaining readableIds: Set<String>, invalidatingAllReadable: Bool = false) {
        for scope in Array(recentSessionsCacheByScope.keys) {
            if case .device(let deviceId) = scope, !readableIds.contains(deviceId) {
                recentSessionsCacheByScope.removeValue(forKey: scope)
                continue
            }
            guard var entry = recentSessionsCacheByScope[scope] else { continue }
            entry.items.removeAll { !readableIds.contains($0.deviceId) }
            entry.overflow = ArraySlice(entry.overflow.filter { readableIds.contains($0.deviceId) })
            if invalidatingAllReadable && scope == .allReadable {
                entry.hasLoadedFromNetwork = false
            }
            recentSessionsCacheByScope[scope] = entry
        }
    }

    /// Recheck the active drawer Agent catalog and decoupled recent timeline when opening the drawer.
    /// Avoids N+1 per-agent fetches; individual Agent Spaces load on demand when opened.
    func refreshDrawerAgents(on device: RemoteDesktopDevice? = nil) {
        guard isActive, let context = context else { return }
        if let targetDevice = device ?? selectedCreateDevice, targetDevice.hasReadAccess {
            loadCachedAgents(on: targetDevice, scope: context.scope)
            refreshAgents(on: targetDevice)
        }
        refreshRecentSessions(refreshAgentGroups: false)
    }

    private func invalidateDrawerAgentRequests(clear: Bool = false) {
        drawerAgentGeneration += 1
        loadingDrawerAgentIDs = []
        if clear {
            drawerAgentRefreshNeeded = []
            drawerAgentFilters = RemoteHistoryAgentFilters()
            drawerAgentDeviceID = nil
            drawerAgentSessions = [:]
            drawerAgentCursors = [:]
            drawerAgentErrors = [:]
        }
    }

    /// History carries Agent identities even when the current creation catalog is incomplete.
    /// Keep both sources scoped to the selected computer; catalog order/names take precedence.
    func drawerAgents(on device: RemoteDesktopDevice) -> [AgentFilter] {
        guard device.hasReadAccess else { return [] }
        var names = drawerAgentFilters.names(on: device.deviceId)
        names.merge(historyAgentFilters.names(on: device.deviceId)) { _, latest in latest }
        for session in sessions + recentSessions where session.deviceId == device.deviceId {
            if let agent = session.agent { names[agent.agentId] = agent.name }
        }
        let catalog = agentCatalogs[device.deviceId]?.items ?? []
        for agent in catalog { names[agent.agentId] = agent.name }
        let catalogIDs = Set(catalog.map(\.agentId))
        let historical = names.filter { !catalogIDs.contains($0.key) }
            .map { AgentFilter(id: $0.key, name: RemoteAgentPresentation.displayName(agentId: $0.key, name: $0.value)) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return catalog.map {
            AgentFilter(id: $0.agentId, name: RemoteAgentPresentation.displayName(agentId: $0.agentId, name: $0.name))
        } + historical
    }

    private func requiresAgentIdentity(on device: RemoteDesktopDevice) -> Bool {
        agentCatalogs[device.deviceId] != nil || supportsSessionAgent(on: device) || supportsAgentSelection(on: device)
    }

    func drawerVisibleSessions(for agentId: String, on device: RemoteDesktopDevice) -> [RemoteSessionSummary] {
        guard device.hasReadAccess else { return [] }
        let catalog = agentCatalogs[device.deviceId]
        let supportsMultiAgent = requiresAgentIdentity(on: device)
        let defaultID = catalog?.defaultAgentId ?? "main"
        let base: [RemoteSessionSummary]
        if drawerAgentDeviceID == device.deviceId, let loaded = drawerAgentSessions[agentId] {
            base = loaded
        } else {
            // Preserve the existing offline/cached preview while a group has not synced yet.
            var seen = Set<String>()
            base = Array((recentSessions + sessions).filter {
                $0.deviceId == device.deviceId
                    && RemoteDrawerAgentAttribution.belongs(
                        $0,
                        to: agentId,
                        defaultAgentId: defaultID,
                        supportsMultiAgent: supportsMultiAgent
                    )
                    && seen.insert($0.sessionId).inserted
            }.prefix(RemoteRecentSessionPolicy.limit))
        }
        // Keep newly created optimistic/syncing sessions visible at the top of their
        // agent group even before the server catalog includes them.
        let existingIDs = Set(base.map(\.sessionId))
        var seenPending = Set<String>()
        let pending = pendingDrawerSessions(for: agentId, on: device, defaultAgentId: defaultID).filter {
            !existingIDs.contains($0.sessionId) && seenPending.insert($0.sessionId).inserted
        }
        return pending + base
    }

    private func pendingDrawerSessions(
        for agentId: String, on device: RemoteDesktopDevice, defaultAgentId: String
    ) -> [RemoteSessionSummary] {
        var candidates: [RemoteSessionSummary] = []
        let multiAgent = requiresAgentIdentity(on: device)
        if let optimistic = optimisticCreate,
           let current = detail?.session,
           current.sessionId == optimistic.sessionId,
           current.deviceId == device.deviceId,
           RemoteDrawerAgentAttribution.belongs(current, to: agentId, defaultAgentId: defaultAgentId, supportsMultiAgent: multiAgent) {
            candidates.append(current)
        }
        let activeCreateSessionIDs = Set(pendingCommands.values.compactMap { command -> String? in
            guard command.request.type == .createSession,
                  backgroundActivity.needsExecutionObservation(command) else { return nil }
            return command.request.sessionId ?? command.response?.sessionId
        })
        let trackedIDs = locallyCreatedSessionIDs.union(activeCreateSessionIDs)
        if !trackedIDs.isEmpty {
            for sessionId in trackedIDs where failedCreateCommand(for: sessionId) == nil {
                let summary: RemoteSessionSummary? =
                    (detail?.session.sessionId == sessionId ? detail?.session : nil)
                    ?? backgroundActivity.latestSummary(for: sessionId)
                    ?? sessions.first(where: { $0.sessionId == sessionId })
                if let summary,
                   summary.deviceId == device.deviceId,
                   RemoteDrawerAgentAttribution.belongs(summary, to: agentId, defaultAgentId: defaultAgentId, supportsMultiAgent: multiAgent) {
                    candidates.append(summary)
                }
            }
        }
        return candidates.sorted {
            if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
            return $0.sessionId > $1.sessionId
        }
    }

    private var currentDrawerAgentDevice: RemoteDesktopDevice? {
        if let id = drawerAgentDeviceID,
           let device = devices.first(where: { $0.deviceId == id && $0.hasReadAccess }) {
            return device
        }
        return selectedCreateDevice
    }

    private func ensureDrawerAgentSessions(on device: RemoteDesktopDevice? = nil) {
        guard let device = device ?? currentDrawerAgentDevice else { return }
        guard drawerAgentDeviceID == device.deviceId else { refreshDrawerAgentSessions(on: device); return }
        for agent in drawerAgents(on: device)
            where drawerAgentSessions[agent.id] == nil && drawerAgentErrors[agent.id] == nil {
            fetchDrawerAgentSessions(agent.id, on: device, replacing: true)
        }
    }

    private func refreshDrawerAgentSessions(on targetDevice: RemoteDesktopDevice? = nil) {
        drawerAgentGeneration += 1
        loadingDrawerAgentIDs = []
        let device = targetDevice ?? currentDrawerAgentDevice
        let deviceID = device?.deviceId
        if drawerAgentDeviceID != deviceID {
            drawerAgentRefreshNeeded = []
            drawerAgentSessions = [:]
            drawerAgentCursors = [:]
            drawerAgentErrors = [:]
        }
        drawerAgentDeviceID = deviceID
        guard let device else { return }
        let agents = drawerAgents(on: device)
        let ids = Set(agents.map(\.id))
        drawerAgentSessions = drawerAgentSessions.filter { ids.contains($0.key) }
        drawerAgentCursors = drawerAgentCursors.filter { ids.contains($0.key) }
        drawerAgentErrors = drawerAgentErrors.filter { ids.contains($0.key) }
        for agent in agents { fetchDrawerAgentSessions(agent.id, on: device, replacing: true) }
    }

    func loadMoreDrawerAgentSessions(_ agentId: String, on device: RemoteDesktopDevice? = nil) {
        fetchDrawerAgentSessions(agentId, on: device, replacing: drawerAgentSessions[agentId] == nil)
    }

    private func fetchDrawerAgentSessions(
        _ agentId: String,
        on targetDevice: RemoteDesktopDevice? = nil,
        replacing: Bool,
        pageSize: Int = RemoteRecentSessionPolicy.limit
    ) {
        guard isActive, let context = context, let device = targetDevice ?? currentDrawerAgentDevice,
              device.hasReadAccess, drawerAgentDeviceID == device.deviceId,
              drawerAgents(on: device).contains(where: { $0.id == agentId }),
              !loadingDrawerAgentIDs.contains(agentId) else { return }
        // Record the first-page requirement even when the request cannot start offline.
        if replacing { drawerAgentRefreshNeeded.insert(agentId) }
        guard isNetworkAvailable else {
            drawerAgentErrors[agentId] = L10n.source("任务同步失败")
            return
        }
        // Keep the visible pagination state stable during background refresh.
        // A failed refresh must still retry page one, not the retained cursor.
        let cursor = drawerAgentRefreshNeeded.contains(agentId) ? nil : drawerAgentCursors[agentId]
        // A failed refresh retries page one, even when an older preview remains visible.
        let replacesPage = replacing || cursor == nil
        let limit = replacesPage ? max(pageSize, min(100, drawerAgentSessions[agentId]?.count ?? 0)) : pageSize
        let generation = drawerAgentGeneration
        loadingDrawerAgentIDs.insert(agentId)
        drawerAgentErrors[agentId] = nil
        let existing = drawerAgentSessions[agentId] ?? []
        let defaultID = agentCatalogs[device.deviceId]?.defaultAgentId ?? "main"
        let readVersion = readTracker.reconciliationVersion
        RemoteSessionListResponse.readWindow(keeping: existing, after: cursor) { [weak self] next, reply in
            guard let self, self.isActive, self.context?.scope == context.scope,
                  self.drawerAgentGeneration == generation, self.drawerAgentDeviceID == device.deviceId else { return }
            self.service.fetchSessions(deviceId: device.deviceId, agentId: agentId, cursor: next, limit: limit,
                                       user: context.user, localDevice: context.localDevice) { result in
                reply(result.map { page in
                    let multiAgent = self.requiresAgentIdentity(on: device)
                    let matching = page.items.filter {
                        $0.deviceId == device.deviceId && RemoteDrawerAgentAttribution.belongs(
                            $0, to: agentId, defaultAgentId: defaultID, supportsMultiAgent: multiAgent)
                    }
                    return RemoteSessionListResponse(items: matching, nextCursor: page.nextCursor, serverTime: page.serverTime)
                })
            }
        } completion: { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == context.scope,
                  self.drawerAgentGeneration == generation,
                  self.drawerAgentDeviceID == device.deviceId else { return }
            self.loadingDrawerAgentIDs.remove(agentId)
            switch result {
            case .success(let page):
                self.drawerAgentRefreshNeeded.remove(agentId)
                let fetched = replacesPage ? page.items : Array(page.items.dropFirst(existing.count))
                self.store.saveSessionSummaries(fetched, scope: context.scope, completion: nil)
                self.observeReadState(fetched, serverTime: page.lastPage.serverTime, catalogVersion: readVersion)
                self.locallyCreatedSessionIDs.subtract(fetched.map(\.sessionId))
                if replacesPage, page.items.isEmpty, page.nextCursor == nil,
                   let catalog = self.agentCatalogs[device.deviceId],
                   catalog.syncStatus == "ready",
                   !catalog.items.contains(where: { $0.agentId == agentId }),
                   self.pendingDrawerSessions(for: agentId, on: device, defaultAgentId: defaultID).isEmpty {
                    self.drawerAgentFilters.removeAgents([agentId], on: device.deviceId)
                    self.historyAgentFilters.removeAgents([agentId], on: device.deviceId)
                    self.drawerAgentSessions.removeValue(forKey: agentId)
                    self.drawerAgentCursors.removeValue(forKey: agentId)
                    self.drawerAgentErrors.removeValue(forKey: agentId)
                    self.drawerAgentRefreshNeeded.remove(agentId)
                    if self.activeAgentSpaceID == agentId {
                        self.activeAgentSpaceID = nil
                    }
                } else {
                    self.drawerAgentSessions[agentId] = page.items
                    self.drawerAgentCursors[agentId] = page.nextCursor
                }
            case .failure(let error):
                self.drawerAgentErrors[agentId] = Self.message(for: error)
            }
        }
    }

    private func logRecentDiagnostic(_ event: String) {
        let deviceSelected = activeRecentScope?.deviceId != nil
        RemoteSyncDiagnostics.record("recent \(event) generation=\(recentGeneration) count=\(recentSessions.count) loading=\(isLoadingRecentSessions) device_selected=\(deviceSelected) network=\(isNetworkAvailable)")
        os_log("Remote recent catalog; event=%{public}@ generation=%{public}d count=%{public}d loading=%{public}@ device_selected=%{public}@ network=%{public}@",
               log: AppLog.renderer, type: .debug, event, recentGeneration, recentSessions.count,
               isLoadingRecentSessions ? "true" : "false", deviceSelected ? "true" : "false",
               isNetworkAvailable ? "true" : "false")
    }

    /// Unified cross-agent recent timeline for the drawer, keeping pending/optimistic tasks at top.
    func drawerTimelineSessions(on device: RemoteDesktopDevice) -> [RemoteSessionSummary] {
        guard device.hasReadAccess else { return [] }
        return drawerTimelineSessions(deviceId: device.deviceId)
    }

    /// Unified desktop timeline for the drawer: nil returns sessions across all readable computers.
    func drawerTimelineSessions(deviceId: String?) -> [RemoteSessionSummary] {
        let readableIds = Set(devices.filter(\.hasReadAccess).map(\.deviceId))
        if let deviceId {
            guard readableIds.contains(deviceId) else { return [] }
        } else if readableIds.isEmpty {
            return []
        }
        let matchesScope: (RemoteSessionSummary) -> Bool = { session in
            if let deviceId { return session.deviceId == deviceId }
            return readableIds.contains(session.deviceId)
        }
        let base = recentSessions.filter(matchesScope)
        let existingIDs = Set(base.map(\.sessionId))
        var seenPending = Set<String>()
        var pending: [RemoteSessionSummary] = []
        if let optimistic = optimisticCreate,
           let current = detail?.session,
           current.sessionId == optimistic.sessionId,
           matchesScope(current),
           !existingIDs.contains(current.sessionId),
           seenPending.insert(current.sessionId).inserted {
            pending.append(current)
        }
        let activeCreateSessionIDs = Set(pendingCommands.values.compactMap { command -> String? in
            guard command.request.type == .createSession,
                  backgroundActivity.needsExecutionObservation(command) else { return nil }
            return command.request.sessionId ?? command.response?.sessionId
        })
        for sessionId in locallyCreatedSessionIDs.union(activeCreateSessionIDs)
            where failedCreateCommand(for: sessionId) == nil && !existingIDs.contains(sessionId) {
            let summary: RemoteSessionSummary? =
                (detail?.session.sessionId == sessionId ? detail?.session : nil)
                ?? backgroundActivity.latestSummary(for: sessionId)
                ?? sessions.first(where: { $0.sessionId == sessionId })
            if let summary, matchesScope(summary),
               seenPending.insert(summary.sessionId).inserted {
                pending.append(summary)
            }
        }
        pending.sort {
            if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
            return $0.sessionId > $1.sessionId
        }
        return pending + base
    }

    /// Loads or refreshes only the single Agent Space currently viewed by the user.
    func openAgentSpaceSessions(_ agentId: String, on targetDevice: RemoteDesktopDevice? = nil, forceRefresh: Bool = false) {
        activeAgentSpaceID = agentId
        guard let device = targetDevice ?? currentDrawerAgentDevice, device.hasReadAccess else { return }
        if drawerAgentDeviceID != device.deviceId {
            drawerAgentGeneration += 1
            loadingDrawerAgentIDs = []
            drawerAgentRefreshNeeded = []
            drawerAgentSessions = [:]
            drawerAgentCursors = [:]
            drawerAgentErrors = [:]
            drawerAgentDeviceID = device.deviceId
        }
        if forceRefresh || drawerAgentSessions[agentId] == nil {
            fetchDrawerAgentSessions(agentId, on: device, replacing: true, pageSize: RemoteRecentSessionPolicy.drawerTimelineLimit)
        }
    }

    func loadMoreAgentSpaceSessions(_ agentId: String, on targetDevice: RemoteDesktopDevice? = nil) {
        fetchDrawerAgentSessions(
            agentId,
            on: targetDevice,
            replacing: drawerAgentSessions[agentId] == nil,
            pageSize: RemoteRecentSessionPolicy.drawerTimelineLimit
        )
    }

    func clearActiveAgentSpace() {
        activeAgentSpaceID = nil
    }

    private func refreshActiveAgentSpaceIfNeeded() {
        guard let device = currentDrawerAgentDevice, device.hasReadAccess else { return }
        let validIDs = Set(drawerAgents(on: device).map(\.id))
        if drawerAgentDeviceID == device.deviceId {
            drawerAgentSessions = drawerAgentSessions.filter { validIDs.contains($0.key) }
            drawerAgentCursors = drawerAgentCursors.filter { validIDs.contains($0.key) }
            drawerAgentErrors = drawerAgentErrors.filter { validIDs.contains($0.key) }
        }
        guard let activeAgentSpaceID else { return }
        guard validIDs.contains(activeAgentSpaceID) else {
            self.activeAgentSpaceID = nil
            return
        }
        if drawerAgentDeviceID != device.deviceId {
            drawerAgentGeneration += 1
            loadingDrawerAgentIDs = []
            drawerAgentRefreshNeeded = []
            drawerAgentSessions = [:]
            drawerAgentCursors = [:]
            drawerAgentErrors = [:]
            drawerAgentDeviceID = device.deviceId
        }
        fetchDrawerAgentSessions(
            activeAgentSpaceID,
            on: device,
            replacing: true,
            pageSize: RemoteRecentSessionPolicy.drawerTimelineLimit
        )
    }

    var isAwaitingInitialDeviceList: Bool {
        switch deviceListState {
        case .pending, .restoring: return true
        case .received, .failed: return false
        }
    }

    private func initialDeviceListFailed() {
        guard isAwaitingInitialDeviceList else { return }
        deviceListState = .failed
        if createDraftDeviceId == nil, let device = selectedCreateDevice, let scope = localSearchScope {
            createDraftDeviceId = device.deviceId
            loadCachedAgents(on: device, scope: scope)
        }
    }

    enum DesktopStatusRefreshOutcome: Equatable {
        case online
        case stillOffline
        case stillSyncOnly
        case stillUnavailable(String?)
        case networkOffline
        case failed(String)
    }

    var homeDesktopAvailability: RemoteDesktopHomeAvailability {
        let serverCanCreate = capabilities.map {
            $0.supportsProtocolV1 && $0.features.sessionControl && $0.features.textInput
        } ?? false
        return RemoteDesktopHomeAvailability.resolve(
            device: selectedCreateDevice,
            isNetworkAvailable: isNetworkAvailable,
            isLoadingDevices: isBootstrapInProgress || isAwaitingInitialDeviceList,
            isDeviceListFailed: deviceListState == .failed,
            serverCanCreateSession: serverCanCreate,
            presence: presenceDisplay
        )
    }

    var hasOtherAvailableDesktop: Bool {
        let currentId = selectedCreateDevice?.deviceId
        return devices.contains { $0.deviceId != currentId && $0.isAvailableForHomeTask }
    }

    var selectedCreateDevice: RemoteDesktopDevice? {
        // Selection reflects connected/readable computers, even while offline.
        // Whether a task can be sent is checked separately in createSession.
        if case .restoring(let preferred) = deviceListState {
            let id = createDraftDeviceId ?? preferred
            return devices.first { $0.deviceId == id && $0.hasReadAccess }
        }
        let deviceId = RemoteDeviceSelection.resolvedDeviceId(
            current: createDraftDeviceId, devices: devices
        )
        return devices.first(where: { $0.deviceId == deviceId })
    }

    func supportsAgentCatalog(on device: RemoteDesktopDevice) -> Bool {
        capabilities?.capabilities.contains("agent_catalog_v1") == true
            && device.capabilities.contains("agent_catalog_v1") && device.hasReadAccess
    }

    func supportsSessionAgent(on device: RemoteDesktopDevice) -> Bool {
        capabilities?.capabilities.contains("session_agent_v1") == true
            && device.capabilities.contains("session_agent_v1") && device.hasReadAccess
    }

    func filterableAgents(on device: RemoteDesktopDevice) -> [AgentFilter] {
        var names = historyAgentFilters.names(on: device.deviceId)
        var kinds: [String: String] = [:]
        for item in agentCatalogs[device.deviceId]?.items ?? [] {
            names[item.agentId] = item.name
            kinds[item.agentId] = item.kind
        }
        var filters = names.map {
            AgentFilter(
                id: $0.key,
                name: RemoteAgentPresentation.displayName(agentId: $0.key, name: $0.value, kind: kinds[$0.key])
            )
        }
        if let selected = selectedAgentFilterId, names[selected] == nil {
            let fallbackName = RemoteAgentPresentation.isMainAgent(agentId: selected)
                ? RemoteAgentPresentation.displayName(agentId: selected, name: nil)
                : L10n.source("当前 Agent")
            filters.append(AgentFilter(id: selected, name: fallbackName))
        }
        return filters
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func supportsAgentSelection(on device: RemoteDesktopDevice) -> Bool {
        guard let capabilities = capabilities else { return false }
        return canCreateSession(on: device)
            && ["session_agent_v1", "agent_catalog_v1", "agent_selection_v1"].allSatisfy {
                capabilities.capabilities.contains($0) && device.capabilities.contains($0)
            }
    }

    func mainAgent(on device: RemoteDesktopDevice) -> RemoteAgentCatalogItem? {
        guard let catalog = agentCatalogs[device.deviceId], catalog.syncStatus == "ready" else { return nil }
        return catalog.items.first(where: { $0.agentId == catalog.defaultAgentId })
            ?? catalog.items.first(where: \.isMainAgent)
    }

    func selectedAgent(on device: RemoteDesktopDevice) -> RemoteAgentCatalogItem? {
        guard let catalog = agentCatalogs[device.deviceId], catalog.syncStatus == "ready" else { return nil }
        if let selectedId = selectedAgentIds[device.deviceId] {
            return catalog.items.first(where: { $0.agentId == selectedId })
        }
        return mainAgent(on: device)
    }

    func selectedDefaultModelLabel(on device: RemoteDesktopDevice) -> String? {
        guard capabilities?.capabilities.contains("agent_model_label_v1") == true,
              device.capabilities.contains("agent_model_label_v1"),
              let label = selectedAgent(on: device)?.defaultModelLabel?
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !label.isEmpty else { return nil }
        return label
    }

    func availableModels(on device: RemoteDesktopDevice) -> [RemoteModelCatalogItem] {
        RemoteInputModelSelection.catalogModels(
            modelCatalog: modelCatalogs[device.deviceId],
            inputCapabilities: inputCapabilitiesByDevice[device.deviceId]
        )
        .filter { $0.available }
    }

    func createModelPresentation(
        on device: RemoteDesktopDevice
    ) -> RemoteInputModelSelection.CreateModelPresentation {
        let supportsV2 = supportsInputV2(on: device, purpose: .createSession)
        let selectedKey = selectedCreateModelKey(on: device)
        let resolution = supportsV2 ? effectiveCreateModelResolution(selectedKey: selectedKey, on: device) : nil
        return RemoteInputModelSelection.createModelPresentation(
            supportsInputV2: supportsV2,
            isLoadingInputCapabilities: !device.isSyncOnly
                && loadingInputCapabilitiesDeviceIds.contains(device.deviceId),
            isAwaitingBootstrap: isBootstrapInProgress || isAwaitingInitialDeviceList,
            isNetworkAvailable: isNetworkAvailable,
            deviceAdvertisesInputV2: !device.isSyncOnly
                && device.capabilities.contains("input_schema_v2")
                && device.capabilities.contains("model_selection_v1"),
            hasInputCapabilities: inputCapabilitiesByDevice[device.deviceId] != nil,
            hasInputMetadataError: inputMetadataErrors[device.deviceId] != nil,
            isLoadingModels: loadingModelCatalogDeviceIds.contains(device.deviceId),
            isLoadingAgents: loadingAgentCatalogDeviceIds.contains(device.deviceId),
            selectedKey: selectedKey,
            hasReadyAgentCatalog: agentCatalogs[device.deviceId]?.syncStatus == "ready",
            resolution: resolution
        )
    }

    func isLoadingCreateModelMetadata(on device: RemoteDesktopDevice) -> Bool {
        createModelPresentation(on: device).isLoading
    }

    /// Presentation only; selection, defaults and preparation must use availableModels.
    func modelPickerItems(on device: RemoteDesktopDevice) -> [RemoteModelCatalogItem] {
        RemoteInputModelSelection.catalogModels(
            modelCatalog: modelCatalogs[device.deviceId],
            inputCapabilities: inputCapabilitiesByDevice[device.deviceId]
        )
        .filter { $0.isVisibleInPicker }
    }

    func effectiveCreateModelResolution(
        selectedKey: String, on device: RemoteDesktopDevice
    ) -> RemoteInputModelSelection.CreateResolution? {
        RemoteInputModelSelection.resolveCreateModel(
            selectedKey: selectedKey,
            agentDefault: selectedAgent(on: device)?.defaultInput,
            mainAgentDefault: mainAgent(on: device)?.defaultInput,
            models: availableModels(on: device)
        )
    }

    func effectiveCreateModelResolution(
        on device: RemoteDesktopDevice
    ) -> RemoteInputModelSelection.CreateResolution? {
        effectiveCreateModelResolution(selectedKey: selectedCreateModelKey(on: device), on: device)
    }

    func selectedAgentDefaultModel(on device: RemoteDesktopDevice) -> RemoteModelCatalogItem? {
        effectiveCreateModelResolution(selectedKey: "__inherit_agent__", on: device)?.model
    }

    func effectiveCreateModel(on device: RemoteDesktopDevice) -> RemoteModelCatalogItem? {
        effectiveCreateModelResolution(on: device)?.model
    }

    func effectiveSessionModel(
        for session: RemoteSessionSummary, on device: RemoteDesktopDevice
    ) -> RemoteModelCatalogItem? {
        RemoteInputModelSelection.effectiveSessionModel(
            selectedKey: selectedSessionModelKey(sessionId: session.sessionId),
            sessionModel: session.inputModel,
            models: availableModels(on: device)
        )
    }

    func usesInputV2(on device: RemoteDesktopDevice, purpose: RemoteCommandType) -> Bool {
        guard supportsInputV2(on: device, purpose: purpose),
              let input = inputCapabilitiesByDevice[device.deviceId] else { return false }
        switch purpose {
        case .createSession: return input.purposes.createSession.supported && input.purposes.createSession.available
        case .sendMessage: return input.purposes.sendMessage.supported && input.purposes.sendMessage.available
        default: return false
        }
    }

    func supportsInputV2(on device: RemoteDesktopDevice, purpose: RemoteCommandType) -> Bool {
        guard capabilities?.negotiatedProjectionVersion.map({ $0 >= .v2 }) == true,
              let input = inputCapabilitiesByDevice[device.deviceId],
              input.inputSchemaVersions.contains(2), input.features.textInput,
              input.features.modelSelection else { return false }
        switch purpose {
        case .createSession: return input.purposes.createSession.supported
        case .sendMessage: return input.purposes.sendMessage.supported
        default: return false
        }
    }

    func supportsAttachmentUpload(on device: RemoteDesktopDevice, purpose: RemoteCommandType) -> Bool {
        guard supportsInputV2(on: device, purpose: purpose),
              capabilities?.features.fileUpload == true,
              capabilities?.capabilities.contains("input_attachments_v1") == true,
              device.capabilities.contains("input_attachments_v1"),
              let input = inputCapabilitiesByDevice[device.deviceId] else { return false }
        return input.features.fileUpload && input.capabilities.contains("input_attachments_v1")
    }

    private func logAttachmentUploadGateRejection(
        on device: RemoteDesktopDevice, purpose: RemoteCommandType
    ) {
        let input = inputCapabilitiesByDevice[device.deviceId]
        let purposeCapability: RemoteInputPurposeCapability?
        switch purpose {
        case .createSession:
            purposeCapability = input?.purposes.createSession
        case .sendMessage:
            purposeCapability = input?.purposes.sendMessage
        default:
            purposeCapability = nil
        }
        os_log(
            "Remote attachment upload gate rejected; purpose=%{public}@ projection=%{public}d server_file_upload=%{public}@ server_capability=%{public}@ device_capability=%{public}@ input_metadata=%{public}@ input_schema_v2=%{public}@ input_file_upload=%{public}@ input_capability=%{public}@ purpose_supported=%{public}@ purpose_available=%{public}@",
            log: AppLog.remote, type: .error,
            purpose.rawValue,
            capabilities?.negotiatedProjectionVersion?.rawValue ?? 0,
            capabilities?.features.fileUpload == true ? "true" : "false",
            capabilities?.capabilities.contains("input_attachments_v1") == true ? "true" : "false",
            device.capabilities.contains("input_attachments_v1") ? "true" : "false",
            input == nil ? "false" : "true",
            input?.inputSchemaVersions.contains(2) == true ? "true" : "false",
            input?.features.fileUpload == true ? "true" : "false",
            input?.capabilities.contains("input_attachments_v1") == true ? "true" : "false",
            purposeCapability?.supported == true ? "true" : "false",
            purposeCapability?.available == true ? "true" : "false"
        )
    }

    func supportsArtifactDownload(for session: RemoteSessionSummary) -> Bool {
        guard let capabilities = capabilities,
              capabilities.negotiatedProjectionVersion.map({ $0 >= .v4 }) == true,
              capabilities.features.artifactDownload,
              capabilities.capabilities.contains("file_sync_v1"),
              capabilities.capabilities.contains("artifact_versions_v1"),
              let device = devices.first(where: {
                  $0.deviceId == session.deviceId && $0.hasReadAccess
              }),
              device.capabilities.contains("file_sync_v1"),
              filePoliciesByDevice[session.deviceId]?.features.artifactDownload == true else {
            return false
        }
        return true
    }

    func supportsInputAttachmentDownload(for session: RemoteSessionSummary) -> Bool {
        guard let capabilities = capabilities,
              capabilities.negotiatedProjectionVersion.map({ $0 >= .v4 }) == true,
              capabilities.features.artifactDownload,
              capabilities.capabilities.contains("file_sync_v1"),
              let device = devices.first(where: {
                  $0.deviceId == session.deviceId && $0.hasReadAccess
              }),
              device.capabilities.contains("file_sync_v1"),
              filePoliciesByDevice[session.deviceId]?.features.artifactDownload == true else {
            return false
        }
        return true
    }

    var negotiatedProjectionVersion: Int? { capabilities?.negotiatedProjectionVersion?.rawValue }

    func inputMetadataStatus(on device: RemoteDesktopDevice, purpose: RemoteCommandType) -> String? {
        guard capabilities?.negotiatedProjectionVersion.map({ $0 >= .v2 }) == true else {
            return L10n.source("服务端当前使用 projection 1，暂不支持模型选择。")
        }
        guard capabilities?.capabilities.contains("input_schema_v2") == true,
              capabilities?.capabilities.contains("model_selection_v1") == true,
              capabilities?.features.modelSelection == true else {
            return L10n.source("当前服务端环境尚未开启模型选择能力。")
        }
        if device.isSyncOnly {
            return L10n.text("remote.syncOnly.inputGuide")
        }
        guard device.capabilities.contains("input_schema_v2"),
              device.capabilities.contains("model_selection_v1") else {
            return L10n.source("当前电脑尚未完成新版输入能力注册，请重启桌面客户端后重试。")
        }
        guard let input = inputCapabilitiesByDevice[device.deviceId] else {
            return inputMetadataErrors[device.deviceId] == nil
                ? L10n.source("正在同步模型能力…")
                : L10n.source("模型能力同步失败，点击重试。")
        }
        guard input.inputSchemaVersions.contains(2), input.features.modelSelection else {
            return L10n.source("模型选择能力尚未生效，请刷新后重试。")
        }
        let capability = purpose == .createSession
            ? input.purposes.createSession : input.purposes.sendMessage
        guard capability.supported else { return L10n.source("当前电脑不支持此处选择模型。") }
        if !capability.available {
            return L10n.source("模型选择暂不可用，请确认电脑在线、Agent 和模型目录已同步。")
        }
        return nil
    }

    func selectedCreateModelKey(on device: RemoteDesktopDevice) -> String {
        selectedCreateModelKeys[device.deviceId] ?? "__inherit_agent__"
    }

    func selectedSessionModelKey(sessionId: String) -> String {
        selectedSessionModelKeys[sessionId] ?? "__keep_session__"
    }

    func selectCreateModel(_ key: String, on device: RemoteDesktopDevice) {
        guard key == "__inherit_agent__" || availableModels(on: device).contains(where: { $0.id == key }) else { return }
        selectedCreateModelKeys[device.deviceId] = key
        selectedCreateThinking[device.deviceId] = defaultThinking(for: key, on: device)
        let model = effectiveCreateModel(on: device)
        AppAnalytics.record(.model, [.page: "new_task", .selectionMode: key == "__inherit_agent__" ? "inherit" : "selected",
                                     .modelSource: model?.source.rawValue ?? "unknown"])
        os_log("Remote model selection changed; context=create mode=%{public}@ model=%{public}@ supports_image=%{public}@",
               log: AppLog.renderer, type: .info,
               key == "__inherit_agent__" ? "inherit" : "selected",
               model?.displayName ?? "unavailable",
               model?.inputCapabilities.image == true ? "true" : "false")
    }

    func selectSessionModel(_ key: String, sessionId: String, device: RemoteDesktopDevice) {
        guard key == "__keep_session__" || availableModels(on: device).contains(where: { $0.id == key }) else { return }
        sessionModelDraftSubmissions.selectionChanged(sessionId: sessionId)
        selectedSessionModelKeys[sessionId] = key
        selectedSessionThinking[sessionId] = defaultThinking(for: key, on: device)
        AppAnalytics.record(.model, [.page: "conversation", .selectionMode: key == "__keep_session__" ? "keep" : "selected",
                                     .modelSource: availableModels(on: device).first(where: { $0.id == key })?.source.rawValue ?? "unknown"])
        os_log("Remote model selection changed; context=session mode=%{public}@",
               log: AppLog.renderer, type: .info, key == "__keep_session__" ? "keep" : "selected")
    }

    func thinkingOptions(for modelKey: String, on device: RemoteDesktopDevice) -> [String] {
        availableModels(on: device).first(where: { $0.id == modelKey })?.thinking.options ?? []
    }

    func selectCreateThinking(_ value: String, on device: RemoteDesktopDevice) {
        guard thinkingOptions(for: selectedCreateModelKey(on: device), on: device).contains(value) else { return }
        selectedCreateThinking[device.deviceId] = value
        os_log("Remote thinking selection changed; context=create", log: AppLog.renderer, type: .info)
    }

    func selectSessionThinking(_ value: String, sessionId: String, device: RemoteDesktopDevice) {
        guard thinkingOptions(for: selectedSessionModelKey(sessionId: sessionId), on: device).contains(value) else { return }
        sessionModelDraftSubmissions.selectionChanged(sessionId: sessionId)
        selectedSessionThinking[sessionId] = value
        os_log("Remote thinking selection changed; context=session", log: AppLog.renderer, type: .info)
    }

    func refreshDesktopStatus(
        for deviceId: String? = nil,
        completion: ((DesktopStatusRefreshOutcome) -> Void)? = nil
    ) {
        guard isActive else { return }
        guard isNetworkAvailable else {
            completion?(.networkOffline)
            return
        }
        if case .protocolBlocked = coordinator.state {
            NotificationCenter.default.post(name: .remoteProtocolRetryRequested, object: nil)
            completion?(.stillUnavailable(nil))
            return
        }
        guard let context = context else {
            if let user = user {
                coordinator.synchronize(for: user, force: true)
            }
            completion?(.stillUnavailable(nil))
            return
        }
        guard !isRefreshingDesktopStatus else { return }
        isRefreshingDesktopStatus = true
        let expectedConnectivityRevision = connectivityRevision
        let targetId = deviceId ?? selectedCreateDevice?.deviceId
        deviceListGeneration += 1
        let deviceGeneration = deviceListGeneration
        AppAnalytics.record(.device, [.operation: "refresh", .entry: "status_banner"])
        service.fetchDevices(user: context.user, localDevice: context.localDevice) { [weak self] result in
            guard let self else { return }
            self.isRefreshingDesktopStatus = false
            guard self.isActive,
                  self.connectivityRevision == expectedConnectivityRevision,
                  self.context?.scope == context.scope else { return }
            switch result {
            case .failure(let error):
                completion?(.failed(Self.message(for: error)))
            case .success(let list):
                if self.deviceListGeneration == deviceGeneration {
                    self.applyFetchedDeviceList(list, context: context, triggerAutoDetailRecovery: true)
                }
                let resolvedTargetId = targetId ?? self.selectedCreateDevice?.deviceId
                guard let resolvedTargetId else {
                    completion?(.stillUnavailable(nil))
                    return
                }
                guard let updated = self.devices.first(where: { $0.deviceId == resolvedTargetId }) else {
                    completion?(.stillUnavailable(L10n.source("设备已移除")))
                    return
                }
                if updated.isAvailableForHomeTask && self.canCreateSession(on: updated) {
                    if updated.deviceId != self.selectedCreateDevice?.deviceId {
                        self.refreshInputMetadata(on: updated)
                    }
                    completion?(.online)
                } else if updated.isSyncOnly {
                    completion?(.stillSyncOnly)
                } else if updated.connectionStatus == "offline" {
                    completion?(.stillOffline)
                } else {
                    completion?(.stillUnavailable(nil))
                }
            }
        }
    }

    func refreshDeviceCapabilities(for deviceId: String, notifyIfStillSyncOnly: Bool = true) {
        guard isActive, let context = context else { return }
        guard isNetworkAvailable else {
            if notifyIfStillSyncOnly {
                detailCommandErrors.send(L10n.source("网络不可用，请检查网络连接。"))
            }
            return
        }
        guard !isRefreshingDeviceCapabilities else { return }
        isRefreshingDeviceCapabilities = true
        let expectedConnectivityRevision = connectivityRevision
        deviceListGeneration += 1
        let deviceGeneration = deviceListGeneration
        service.fetchDevices(user: context.user, localDevice: context.localDevice) { [weak self] result in
            guard let self else { return }
            self.isRefreshingDeviceCapabilities = false
            guard self.isActive,
                  self.connectivityRevision == expectedConnectivityRevision,
                  self.context?.scope == context.scope else { return }
            switch result {
            case .failure(let error):
                if notifyIfStillSyncOnly {
                    self.detailCommandErrors.send(Self.message(for: error))
                }
            case .success(let list):
                if self.deviceListGeneration == deviceGeneration {
                    self.applyFetchedDeviceList(list, context: context, triggerAutoDetailRecovery: true)
                }
                guard self.deviceListGeneration == deviceGeneration,
                      let updated = self.devices.first(where: { $0.deviceId == deviceId }) else { return }
                if updated.isSyncOnly {
                    if notifyIfStillSyncOnly {
                        self.detailCommandErrors.send(L10n.text("remote.syncOnly.stillDisabledToast"))
                    }
                } else if updated.hasReadAccess {
                    self.refreshInputMetadata(on: updated)
                }
            }
        }
    }

    func ensureCreateMetadataLoaded(on device: RemoteDesktopDevice) {
        guard isActive, let scope = context?.scope, device.hasReadAccess else { return }
        loadCachedAgents(on: device, scope: scope)
        if !loadingAgentCatalogDeviceIds.contains(device.deviceId),
           !inFlightAgentCatalogDeviceIds.contains(device.deviceId),
           agentCatalogs[device.deviceId]?.syncStatus != "ready"
            || agentCatalogErrors[device.deviceId] != nil {
            refreshAgents(on: device)
        }
        if device.connectionStatus == "online",
           !loadingInputCapabilitiesDeviceIds.contains(device.deviceId),
           !inFlightInputCapabilitiesDeviceIds.contains(device.deviceId),
           !loadingModelCatalogDeviceIds.contains(device.deviceId),
           !inFlightModelCatalogDeviceIds.contains(device.deviceId),
           !supportsInputV2(on: device, purpose: .createSession)
            || availableModels(on: device).isEmpty
            || inputMetadataErrors[device.deviceId] != nil {
            refreshInputMetadata(on: device)
        }
    }

    func refreshInputMetadata(on device: RemoteDesktopDevice, silent: Bool = false) {
        guard isActive,
              capabilities?.negotiatedProjectionVersion.map({ $0 >= .v2 }) == true,
              let context = context else {
            inFlightInputCapabilitiesDeviceIds.remove(device.deviceId)
            inFlightModelCatalogDeviceIds.remove(device.deviceId)
            if loadingInputCapabilitiesDeviceIds.contains(device.deviceId) {
                loadingInputCapabilitiesDeviceIds.remove(device.deviceId)
            }
            if loadingModelCatalogDeviceIds.contains(device.deviceId) {
                loadingModelCatalogDeviceIds.remove(device.deviceId)
            }
            return
        }
        let generation = (inputRequestGenerations[device.deviceId] ?? 0) + 1
        inputRequestGenerations[device.deviceId] = generation
        let scope = context.scope
        let epoch = metadataRequestEpoch
        if inputMetadataErrors[device.deviceId] != nil {
            inputMetadataErrors[device.deviceId] = nil
        }
        let exposeCapabilitiesLoading = !silent || inputCapabilitiesByDevice[device.deviceId] == nil
        let exposeModelsLoading = !silent || modelCatalogs[device.deviceId] == nil
        inFlightInputCapabilitiesDeviceIds.insert(device.deviceId)
        inFlightModelCatalogDeviceIds.insert(device.deviceId)
        if exposeCapabilitiesLoading && !loadingInputCapabilitiesDeviceIds.contains(device.deviceId) {
            loadingInputCapabilitiesDeviceIds.insert(device.deviceId)
        }
        if exposeModelsLoading && !loadingModelCatalogDeviceIds.contains(device.deviceId) {
            loadingModelCatalogDeviceIds.insert(device.deviceId)
        }
        fetchInputCapabilities(
            on: device, context: context, scope: scope, generation: generation, epoch: epoch, attempt: 0
        )
        fetchModelCatalog(
            on: device, context: context, scope: scope, generation: generation, epoch: epoch, attempt: 0
        )
    }

    private func fetchInputCapabilities(
        on device: RemoteDesktopDevice,
        context: Context,
        scope: RemoteOwnerScope,
        generation: Int,
        epoch: Int,
        attempt: Int
    ) {
        os_log("Remote input capabilities request started", log: AppLog.remote, type: .info)
        service.fetchInputCapabilities(deviceId: device.deviceId, user: context.user,
                                       localDevice: context.localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == scope,
                  self.metadataRequestEpoch == epoch,
                  self.inputRequestGenerations[device.deviceId] == generation else { return }
            switch result {
            case .failure(let error):
                if attempt < 2, let delay = RemoteSessionService.readRetryDelay(for: error, attempt: attempt) {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                        guard let self = self, self.isActive, self.context?.scope == scope,
                              self.metadataRequestEpoch == epoch,
                              self.inputRequestGenerations[device.deviceId] == generation else { return }
                        self.fetchInputCapabilities(
                            on: device, context: context, scope: scope,
                            generation: generation, epoch: epoch, attempt: attempt + 1
                        )
                    }
                    return
                }
                self.inFlightInputCapabilitiesDeviceIds.remove(device.deviceId)
                if self.loadingInputCapabilitiesDeviceIds.contains(device.deviceId) {
                    self.loadingInputCapabilitiesDeviceIds.remove(device.deviceId)
                }
                self.inputMetadataErrors[device.deviceId] = Self.message(for: error)
                os_log("Remote input capabilities request failed", log: AppLog.remote, type: .error)
            case .success(let value):
                self.inFlightInputCapabilitiesDeviceIds.remove(device.deviceId)
                if self.loadingInputCapabilitiesDeviceIds.contains(device.deviceId) {
                    self.loadingInputCapabilitiesDeviceIds.remove(device.deviceId)
                }
                guard value.deviceId == device.deviceId else { return }
                if self.inputCapabilitiesByDevice[device.deviceId]?.hasSameContent(as: value) != true {
                    self.inputCapabilitiesByDevice[device.deviceId] = value
                }
                if self.inputMetadataErrors[device.deviceId] != nil {
                    self.inputMetadataErrors[device.deviceId] = nil
                }
                self.serverClock.update(serverTime: value.serverTime)
                os_log("Remote input capabilities received; schema_v2=%{public}@ model_selection=%{public}@ file_upload=%{public}@ attachment_capability=%{public}@ create_supported=%{public}@ create_available=%{public}@ continue_supported=%{public}@ continue_available=%{public}@ models=%{public}d",
                       log: AppLog.remote, type: .info,
                       value.inputSchemaVersions.contains(2) ? "true" : "false",
                       value.features.modelSelection ? "true" : "false",
                       value.features.fileUpload ? "true" : "false",
                       value.capabilities.contains("input_attachments_v1") ? "true" : "false",
                       value.purposes.createSession.supported ? "true" : "false",
                       value.purposes.createSession.available ? "true" : "false",
                       value.purposes.sendMessage.supported ? "true" : "false",
                       value.purposes.sendMessage.available ? "true" : "false",
                       value.models.count)
            }
        }
    }

    private func fetchModelCatalog(
        on device: RemoteDesktopDevice,
        context: Context,
        scope: RemoteOwnerScope,
        generation: Int,
        epoch: Int,
        attempt: Int
    ) {
        service.fetchModels(deviceId: device.deviceId, user: context.user,
                            localDevice: context.localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == scope,
                  self.metadataRequestEpoch == epoch,
                  self.inputRequestGenerations[device.deviceId] == generation else { return }
            switch result {
            case .failure(let error):
                if attempt < 2, let delay = RemoteSessionService.readRetryDelay(for: error, attempt: attempt) {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                        guard let self = self, self.isActive, self.context?.scope == scope,
                              self.metadataRequestEpoch == epoch,
                              self.inputRequestGenerations[device.deviceId] == generation else { return }
                        self.fetchModelCatalog(
                            on: device, context: context, scope: scope,
                            generation: generation, epoch: epoch, attempt: attempt + 1
                        )
                    }
                    return
                }
                self.inFlightModelCatalogDeviceIds.remove(device.deviceId)
                if self.loadingModelCatalogDeviceIds.contains(device.deviceId) {
                    self.loadingModelCatalogDeviceIds.remove(device.deviceId)
                }
            case .success(let catalog):
                self.inFlightModelCatalogDeviceIds.remove(device.deviceId)
                if self.loadingModelCatalogDeviceIds.contains(device.deviceId) {
                    self.loadingModelCatalogDeviceIds.remove(device.deviceId)
                }
                guard catalog.deviceId == device.deviceId else { return }
                if self.modelCatalogs[device.deviceId]?.hasSameContent(as: catalog) != true {
                    self.modelCatalogs[device.deviceId] = catalog
                }
                self.serverClock.update(serverTime: catalog.serverTime)
                os_log("Remote model catalog received; count=%{public}d", log: AppLog.remote,
                       type: .info, catalog.items.count)
            }
        }
    }

    private func defaultThinking(for modelKey: String, on device: RemoteDesktopDevice) -> String {
        availableModels(on: device).first(where: { $0.id == modelKey })?.thinking.default ?? ""
    }

    func selectAgent(_ agentId: String, on device: RemoteDesktopDevice, entry: String = "agent_picker") {
        // Selecting a draft target must also work for historical Agents whose
        // catalog metadata is still loading. Submission validates availability.
        guard isActive, context != nil,
              selectedCreateDevice?.deviceId == device.deviceId, !agentId.isEmpty else { return }
        if selectedAgentIds[device.deviceId] != agentId,
           let item = agentCatalogs[device.deviceId]?.items.first(where: { $0.agentId == agentId }) {
            AppAnalytics.record(.agent, [.entry: entry, .agentKind: ["main", "custom", "built_in", "preset"].contains(item.kind) ? item.kind : "unknown"])
        }
        if let target = settingsConversation.target, target.deviceID != device.deviceId || target.agentID != agentId {
            settingsConversation.clear()
        }
        selectedAgentIds[device.deviceId] = agentId
        os_log("Remote new-task agent selected; history_filter_unchanged=true", log: AppLog.renderer, type: .info)
        if let scope = context?.scope {
            agentStore.saveSelectedAgentId(agentId, deviceId: device.deviceId, scope: scope)
        }
    }

    func refreshAgents(on device: RemoteDesktopDevice, silent: Bool = false) {
        guard isActive, let context = context else {
            inFlightAgentCatalogDeviceIds.remove(device.deviceId)
            if loadingAgentCatalogDeviceIds.contains(device.deviceId) {
                loadingAgentCatalogDeviceIds.remove(device.deviceId)
            }
            return
        }
        guard supportsAgentCatalog(on: device) else {
            inFlightAgentCatalogDeviceIds.remove(device.deviceId)
            if loadingAgentCatalogDeviceIds.contains(device.deviceId) {
                loadingAgentCatalogDeviceIds.remove(device.deviceId)
            }
            os_log(
                "Remote agent catalog skipped; server_capability=%{public}@ device_capability=%{public}@ read_access=%{public}@",
                log: AppLog.remote, type: .info,
                capabilities?.capabilities.contains("agent_catalog_v1") == true ? "true" : "false",
                device.capabilities.contains("agent_catalog_v1") ? "true" : "false",
                device.hasReadAccess ? "true" : "false"
            )
            return
        }
        let generation = (agentRequestGenerations[device.deviceId] ?? 0) + 1
        agentRequestGenerations[device.deviceId] = generation
        let scope = context.scope
        let epoch = metadataRequestEpoch
        inFlightAgentCatalogDeviceIds.insert(device.deviceId)
        let exposeLoading = !silent || agentCatalogs[device.deviceId] == nil
        if exposeLoading && !loadingAgentCatalogDeviceIds.contains(device.deviceId) {
            loadingAgentCatalogDeviceIds.insert(device.deviceId)
        }
        fetchAgentCatalog(
            on: device, context: context, scope: scope, generation: generation, epoch: epoch, attempt: 0
        )
    }

    private func fetchAgentCatalog(
        on device: RemoteDesktopDevice,
        context: Context,
        scope: RemoteOwnerScope,
        generation: Int,
        epoch: Int,
        attempt: Int
    ) {
        os_log("Remote agent catalog request started", log: AppLog.remote, type: .info)
        service.fetchAgents(deviceId: device.deviceId, user: context.user, localDevice: context.localDevice) { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == scope,
                  self.metadataRequestEpoch == epoch,
                  self.agentRequestGenerations[device.deviceId] == generation else { return }
            guard self.devices.contains(where: {
                $0.deviceId == device.deviceId && $0.grant == device.grant && self.supportsAgentCatalog(on: $0)
            }) else {
                self.inFlightAgentCatalogDeviceIds.remove(device.deviceId)
                self.loadingAgentCatalogDeviceIds.remove(device.deviceId)
                return
            }
            switch result {
            case .failure(let error):
                if attempt < 2, let delay = RemoteSessionService.readRetryDelay(for: error, attempt: attempt) {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                        guard let self = self, self.isActive, self.context?.scope == scope,
                              self.metadataRequestEpoch == epoch,
                              self.agentRequestGenerations[device.deviceId] == generation else { return }
                        self.fetchAgentCatalog(
                            on: device, context: context, scope: scope,
                            generation: generation, epoch: epoch, attempt: attempt + 1
                        )
                    }
                    return
                }
                self.inFlightAgentCatalogDeviceIds.remove(device.deviceId)
                if self.loadingAgentCatalogDeviceIds.contains(device.deviceId) {
                    self.loadingAgentCatalogDeviceIds.remove(device.deviceId)
                }
                if case let RemoteAPIError.server(status, code, _, _) = error {
                    os_log("Remote agent catalog request failed; http_status=%{public}d code=%{public}d",
                           log: AppLog.remote, type: .error, status, code)
                } else {
                    os_log("Remote agent catalog request failed; error_type=%{public}@",
                           log: AppLog.remote, type: .error, String(describing: type(of: error)))
                }
                if case let RemoteAPIError.server(_, code, _, _) = error, code == 47002 {
                    self.agentCatalogs.removeValue(forKey: device.deviceId)
                    self.selectedAgentIds.removeValue(forKey: device.deviceId)
                    self.agentStore.deleteAgentCatalog(deviceId: device.deviceId, scope: scope)
                }
                self.agentCatalogErrors[device.deviceId] = Self.message(for: error)
            case .success(let catalog):
                self.inFlightAgentCatalogDeviceIds.remove(device.deviceId)
                if self.loadingAgentCatalogDeviceIds.contains(device.deviceId) {
                    self.loadingAgentCatalogDeviceIds.remove(device.deviceId)
                }
                guard catalog.deviceId == device.deviceId else {
                    os_log("Remote agent catalog rejected; reason=device_mismatch", log: AppLog.remote, type: .error)
                    return
                }
                let unavailableCount = catalog.items.filter { !$0.canCreate }.count
                let disabledCount = catalog.items.filter { !$0.enabled }.count
                let workspaceUnavailableCount = catalog.items.filter { !$0.workspaceAvailable }.count
                let missingWorkspaceCount = catalog.items.filter { $0.defaultWorkspaceId == nil }.count
                os_log(
                    "Remote agent catalog received; sync_status=%{public}@ item_count=%{public}d unavailable_count=%{public}d disabled=%{public}d workspace_unavailable=%{public}d missing_workspace=%{public}d model_label_count=%{public}d model_capability=%{public}@",
                    log: AppLog.remote, type: .info, catalog.syncStatus, catalog.items.count,
                    unavailableCount, disabledCount, workspaceUnavailableCount, missingWorkspaceCount,
                    catalog.items.filter { $0.defaultModelLabel?.isEmpty == false }.count,
                    self.capabilities?.capabilities.contains("agent_model_label_v1") == true
                        && device.capabilities.contains("agent_model_label_v1") ? "true" : "false"
                )
                if catalog.syncStatus == "ready",
                   let current = self.agentCatalogs[device.deviceId],
                   current.syncStatus == "ready",
                   RemoteDecimalString.compare(catalog.catalogVersion, current.catalogVersion) == .orderedAscending {
                    return
                }
                RemoteSyncDiagnostics.record("agent_catalog_received selected=\(self.selectedCreateDevice?.deviceId == device.deviceId) ready=\(catalog.syncStatus == "ready") count=\(catalog.items.count) unavailable=\(unavailableCount)")
                let previousCatalog = self.agentCatalogs[device.deviceId]
                let previousAgentIDs = previousCatalog?.items.map(\.agentId)
                let changed = previousCatalog != catalog
                if changed {
                    self.agentCatalogs[device.deviceId] = catalog
                }
                if catalog.syncStatus == "ready", let previousAgentIDs {
                    let catalogIDs = Set(catalog.items.map(\.agentId))
                    let removedIDs = Set(previousAgentIDs).subtracting(catalogIDs)
                    if !removedIDs.isEmpty {
                        self.pruneRemovedAgents(removedIDs, on: device)
                    }
                }
                if self.selectedCreateDevice?.deviceId == device.deviceId,
                   previousAgentIDs != catalog.items.map(\.agentId) || self.activeAgentSpaceID != nil {
                    self.refreshActiveAgentSpaceIfNeeded()
                }
                if self.agentCatalogErrors[device.deviceId] != nil {
                    self.agentCatalogErrors[device.deviceId] = nil
                }
                if changed {
                    self.agentStore.saveAgentCatalog(catalog, scope: scope)
                }
            }
        }
    }

    private func pruneRemovedAgents(_ removedIDs: Set<String>, on device: RemoteDesktopDevice) {
        guard !removedIDs.isEmpty else { return }
        drawerAgentFilters.removeAgents(removedIDs, on: device.deviceId)
        historyAgentFilters.removeAgents(removedIDs, on: device.deviceId)
        if drawerAgentDeviceID == device.deviceId {
            for id in removedIDs {
                drawerAgentSessions.removeValue(forKey: id)
                drawerAgentCursors.removeValue(forKey: id)
                drawerAgentErrors.removeValue(forKey: id)
                drawerAgentRefreshNeeded.remove(id)
            }
        }
        // Never silently retarget a draft to the default agent after a conflict.
        if selectedDeviceId == device.deviceId,
           let filterId = selectedAgentFilterId,
           removedIDs.contains(filterId) {
            selectedAgentFilterId = nil
        }
    }

    /// When a complete, unfiltered session list is loaded for a computer whose Agent catalog
    /// is ready, any retained historical Agent with zero remaining sessions is gone and can be pruned.
    private func pruneDeletedHistoricalAgents(
        usingCompleteSessions items: [RemoteSessionSummary],
        scope: RecentSessionsScope,
        readableDeviceIds: Set<String>
    ) {
        let coveredDeviceIds: [String]
        switch scope {
        case .device(let deviceId):
            coveredDeviceIds = readableDeviceIds.contains(deviceId) ? [deviceId] : []
        case .allReadable:
            coveredDeviceIds = Array(readableDeviceIds)
        }
        for deviceId in coveredDeviceIds {
            guard let catalog = agentCatalogs[deviceId], catalog.syncStatus == "ready" else { continue }
            var allowedIDs = Set(catalog.items.map(\.agentId))
            for session in items where session.deviceId == deviceId {
                if let agentId = session.agent?.agentId {
                    allowedIDs.insert(agentId)
                }
            }
            drawerAgentFilters.retainAgents(allowedIDs, on: deviceId)
            historyAgentFilters.retainAgents(allowedIDs, on: deviceId)
            if drawerAgentDeviceID == deviceId {
                drawerAgentSessions = drawerAgentSessions.filter { allowedIDs.contains($0.key) }
                drawerAgentCursors = drawerAgentCursors.filter { allowedIDs.contains($0.key) }
                drawerAgentErrors = drawerAgentErrors.filter { allowedIDs.contains($0.key) }
                drawerAgentRefreshNeeded = drawerAgentRefreshNeeded.intersection(allowedIDs)
            }
        }
    }

    private func prepareForConversationCacheClear() {
        cacheResetInProgress = true
        // Optimistic conversations are pending user input, not history cache.
        guard activeSessionId?.hasPrefix("pending:") != true else { return }
        deferredCacheSession = detail?.session ?? routedSession
        // Sending temporarily empties the composer while its saved draft remains
        // available for recovery. Maintenance must not overwrite that saved input.
        if !detailDraftText.isEmpty { persistDetailDraft() }
        if let sessionID = activeSessionId { realtime.unsubscribe(sessionId: sessionID) }
        detailGeneration += 1
        stopDetailRefresh()
        cancelDetailMutations()
        sessionReadRequestGate.invalidate()
        clearMemoryDetailCache()
        clearPendingFallbackCache()
        wasDetailRestoredFromCache = false
        clearEventBuffer()
        replyContentRequestGate.cancelAll()
        replyContentStates = [:]
        snapshotInFlight = false
        gapInFlight = false
        historyPagination.reset()
        isLoadingDetail = false
        isRecheckingDetailDevice = false
        isRefreshingDeviceCapabilities = false
        manualRecheckSessionId = nil
        detailErrorCode = nil
        isLoadingHistory = false
        isResolvingShortHistory = false
        isShowingCachedData = false
        isShowingPartialData = false
        isCurrentControlReady = false
        detail = nil
        activeSessionId = nil
        activeSessionDeviceId = nil
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        artifacts = []
        artifactTransferStates = [:]
        attachmentTransferStates = [:]
        // Keep route, composer text, optimistic submissions and command/recovery state.
        // Returning from storage (or explicitly opening another session) loads on demand.
    }

    private func resumeClearedConversationIfVisible() {
        guard !cacheResetInProgress, !isReadCovered, isActive,
              let session = deferredCacheSession,
              displayedReadSessionID == session.sessionId else { return }
        deferredCacheSession = nil
        open(session)
    }

    private func memoryCacheKey(sessionId: String, scope: RemoteOwnerScope) -> String {
        "\(scope.namespaceKey)|\(sessionId)"
    }

    private func storeMemoryDetailCache(_ cache: RemoteSessionCache, scope: RemoteOwnerScope) {
        let key = memoryCacheKey(sessionId: cache.session.sessionId, scope: scope)
        memoryDetailCache[key] = cache
        memoryDetailOrder.removeAll { $0 == key }
        memoryDetailOrder.append(key)
        while memoryDetailOrder.count > memoryDetailCacheLimit {
            let evicted = memoryDetailOrder.removeFirst()
            memoryDetailCache.removeValue(forKey: evicted)
        }
    }

    private func cachedMemoryDetail(sessionId: String, scope: RemoteOwnerScope) -> RemoteSessionCache? {
        let key = memoryCacheKey(sessionId: sessionId, scope: scope)
        guard let cached = memoryDetailCache[key],
              cached.storageEpoch == store.conversationCacheEpoch else {
            memoryDetailCache.removeValue(forKey: key)
            memoryDetailOrder.removeAll { $0 == key }
            return nil
        }
        return cached
    }

    private func forgetMemoryDetailCache(sessionId: String) {
        let suffix = "|\(sessionId)"
        let keys = memoryDetailCache.keys.filter { $0.hasSuffix(suffix) }
        for key in keys {
            memoryDetailCache.removeValue(forKey: key)
            memoryDetailOrder.removeAll { $0 == key }
        }
    }

    private func forgetMemoryDetailCache(deviceId: String) {
        let keys = memoryDetailCache.compactMap { $0.value.session.deviceId == deviceId ? $0.key : nil }
        for key in keys {
            memoryDetailCache.removeValue(forKey: key)
            memoryDetailOrder.removeAll { $0 == key }
        }
    }

    private func clearMemoryDetailCache() {
        memoryDetailCache.removeAll()
        memoryDetailOrder.removeAll()
    }

    private func clearPendingFallbackCache() {
        pendingFallbackCache = nil
        pendingFallbackWorkItem?.cancel()
        pendingFallbackWorkItem = nil
    }

    private func schedulePendingFallbackPromotion(generation: Int, cache: RemoteSessionCache) {
        clearPendingFallbackCache()
        pendingFallbackCache = (generation, cache)
        let work = DispatchWorkItem { [weak self] in
            guard let self,
                  self.detailGeneration == generation,
                  self.detail == nil,
                  self.activeSessionId == cache.session.sessionId,
                  let pending = self.pendingFallbackCache,
                  pending.generation == generation else { return }
            self.pendingFallbackCache = nil
            self.pendingFallbackWorkItem = nil
            self.auditArtifactBlocks(in: pending.cache)
            self.wasDetailRestoredFromCache = true
            self.detail = pending.cache
            self.detailSynchronizationState = .syncing
            self.isShowingCachedData = true
        }
        pendingFallbackWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: work)
    }

    private func promotePendingFallbackCacheIfNeeded(sessionId: String) {
        guard detail == nil,
              let pending = pendingFallbackCache,
              pending.generation == detailGeneration,
              pending.cache.session.sessionId == sessionId else { return }
        clearPendingFallbackCache()
        auditArtifactBlocks(in: pending.cache)
        wasDetailRestoredFromCache = true
        detail = pending.cache
        isShowingCachedData = true
    }

    func open(_ session: RemoteSessionSummary) {
        guard !cacheResetInProgress else { return }
        deferredCacheSession = nil
        guard isActive, let context = context else { return }
        if activeSessionId == session.sessionId && (isLoadingDetail || detail != nil) { return }
        if let current = detail?.session.sessionId, current != session.sessionId {
            persistDetailDraft()
            realtime.unsubscribe(sessionId: current)
        }
        detailGeneration += 1
        historyRecheck = nil
        historyRecheckPages = 0
        shouldRevalidateHistory = true
        // Replies from the previous generation are ignored. Its in-flight reads
        // must not block the newly selected session.
        snapshotInFlight = false
        gapInFlight = false
        clearPendingFallbackCache()
        wasDetailRestoredFromCache = false
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        historyPagination.reset()
        isResolvingShortHistory = false
        isLoadingHistory = false
        stopDetailRefresh()
        clearEventBuffer()
        replyContentStates = [:]
        replyContentRequestGate.cancelAll()
        artifacts = []
        artifactTransferStates = [:]
        attachmentTransferStates = [:]
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        artifactListInFlight = false
        hydratedArtifactPolicyGeneration = nil
        hydratedUnmatchedArtifactKeys = []
        loggedArtifactDiagnostics = []
        refreshArtifactsAfterSnapshot = false
        areSnapshotDependentReadsSuspended = false
        questionResponseLocks = []
        detailSynchronizationState = .initial
        detail = nil
        approvalReadySessionId = nil
        isCurrentControlReady = false
        isShowingPartialData = false
        detailDraftText = ""
        activeSessionId = session.sessionId
        activeSessionDeviceId = session.deviceId
        isLoadingDetail = true
        isRecheckingDetailDevice = false
        manualRecheckSessionId = nil
        errorMessage = nil
        detailErrorCode = nil
        let generation = detailGeneration
        loadDraft(deviceId: session.deviceId, sessionKey: session.sessionId, generation: generation)
        if let device = devices.first(where: { $0.deviceId == session.deviceId }) {
            refreshInputMetadata(on: device)
        }
        refreshArtifactPolicyAndList(session: session, generation: generation)
        let isDesktopUnavailable = desktopUnavailableReason(for: session.deviceId) != nil
        if let memoryCached = cachedMemoryDetail(sessionId: session.sessionId, scope: context.scope) {
            if RemoteSessionCacheFreshness.canDisplayImmediately(
                cache: memoryCached,
                session: session,
                isNetworkAvailable: isNetworkAvailable,
                isDesktopOffline: isDesktopUnavailable
            ) {
                auditArtifactBlocks(in: memoryCached)
                wasDetailRestoredFromCache = true
                detail = memoryCached
                detailSynchronizationState = .syncing
                isShowingCachedData = true
            } else {
                schedulePendingFallbackPromotion(generation: generation, cache: memoryCached)
            }
            rebuildSnapshot(sessionId: session.sessionId, generation: generation)
        } else {
            // Begin the wire read alongside SQLite, but merge only after the
            // cache has supplied its sequence, history baseline and tombstones.
            let initialCache = DispatchGroup()
            initialCache.enter()
            store.loadSessionCache(sessionId: session.sessionId, scope: context.scope) { [weak self] result in
                defer { initialCache.leave() }
                guard let self, self.detailGeneration == generation, self.context?.scope == context.scope,
                      self.activeSessionId == session.sessionId, self.detail == nil else { return }
                if case .success(let cache?) = result {
                    self.storeMemoryDetailCache(cache, scope: context.scope)
                    if RemoteSessionCacheFreshness.canDisplayImmediately(
                        cache: cache,
                        session: session,
                        isNetworkAvailable: self.isNetworkAvailable,
                        isDesktopOffline: self.desktopUnavailableReason(for: session.deviceId) != nil
                    ) {
                        self.auditArtifactBlocks(in: cache)
                        self.wasDetailRestoredFromCache = true
                        self.detail = cache
                        self.detailSynchronizationState = .syncing
                        self.isShowingCachedData = true
                    } else {
                        self.schedulePendingFallbackPromotion(generation: generation, cache: cache)
                    }
                }
            }
            rebuildSnapshot(sessionId: session.sessionId, generation: generation, initialCache: initialCache)
        }
        os_log(
            "Remote session detail opened; session=%{public}@ device=%{public}@ latest_seq=%{public}@ control_version=%{public}@ input_version=%{public}@",
            log: AppLog.renderer,
            type: .info,
            diagnosticID(session.sessionId),
            diagnosticID(session.deviceId),
            session.latestSeq,
            session.controlVersion,
            session.inputVersion ?? "none"
        )
    }

    private func refreshAfterMessageReceipt(
        _ command: RemotePendingCommand, sessionId: String, fallbackDelay: TimeInterval = 2
    ) {
        guard activeSessionId == sessionId else { return }
        let plan = messageRefreshGate.plan(
            command, sessionId: sessionId, deviceId: activeSessionDeviceId, generation: detailGeneration,
            projected: command.status == .applied && detailHasMessage(commandId: command.commandId),
            readPending: snapshotInFlight || snapshotRetry.isWaiting(for: .init(sessionId: sessionId, generation: detailGeneration))
        )
        guard plan != .none else { return }
        // An applied receipt can arrive before its run. Keep the delayed check
        // even if we immediately read a snapshot to cover a missed live event.
        detailRefreshBoostUntil = Date().addingTimeInterval(120)
        scheduleDetailRefresh(after: fallbackDelay)
        if plan == .immediateAndDelayed { refreshReturningDetail(sessionId: sessionId) }
    }

    func refreshReturningDetail(sessionId: String) {
        guard activeSessionId == sessionId, detail?.session.sessionId == sessionId,
              !snapshotInFlight else { return }
        rebuildSnapshot(sessionId: sessionId, generation: detailGeneration, resubscribe: false, silent: true)
    }

    func closeDetail() {
        deferredCacheSession = nil
        clearPendingFallbackCache()
        wasDetailRestoredFromCache = false
        detailSynchronizationState = .initial
        persistDetailDraft()
        stopDetailRefresh()
        if let sessionId = detail?.session.sessionId { realtime.unsubscribe(sessionId: sessionId) }
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        detail = nil
        approvalReadySessionId = nil
        isCurrentControlReady = true
        isShowingPartialData = false
        activeSessionId = nil
        activeSessionDeviceId = nil
        navigationSessionId = nil
        routedSession = nil
        isLoadingDetail = false
        isRecheckingDetailDevice = false
        isRefreshingDeviceCapabilities = false
        manualRecheckSessionId = nil
        detailErrorCode = nil
        isLoadingHistory = false
        isResolvingShortHistory = false
        historyPagination.reset()
        snapshotInFlight = false
        gapInFlight = false
        clearEventBuffer()
        replyContentStates = [:]
        replyContentRequestGate.cancelAll()
        artifacts = []
        artifactTransferStates = [:]
        attachmentTransferStates = [:]
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        artifactListInFlight = false
        hydratedArtifactPolicyGeneration = nil
        hydratedUnmatchedArtifactKeys = []
        loggedArtifactDiagnostics = []
        refreshArtifactsAfterSnapshot = false
        areSnapshotDependentReadsSuspended = false
        detailDraftText = ""
        optimisticCreate = nil
        scheduleDeferredCatalogPublication()
        os_log("Remote session detail dismissed", log: AppLog.renderer, type: .info)
    }

    func closeDetail(ifShowing sessionId: String) {
        guard activeSessionId == sessionId else { return }
        closeDetail()
    }

    func retryDetail() {
        partialReadBackoff = RemotePartialReadBackoff()
        guard let sessionId = activeSessionId else { return }
        snapshotRetry.resetRateLimitBudget()
        if isActive, context != nil, isNetworkAvailable {
            errorMessage = nil
            detailErrorCode = nil
        }
        resetDeliveryCheck()
        shouldRevalidateHistory = true
        rebuildSnapshot(sessionId: sessionId, generation: detailGeneration)
        if let session = activeSessionSummary(for: sessionId) {
            refreshArtifactPolicyAndList(session: session, generation: detailGeneration)
        }
    }

    func recheckUnavailableDetail(for session: RemoteSessionSummary) {
        guard isActive, let context = context, activeSessionId == session.sessionId else { return }
        guard isNetworkAvailable else {
            detailCommandErrors.send(L10n.source("网络不可用，请检查网络连接。"))
            return
        }
        guard !isRecheckingDetailDevice, !snapshotInFlight else { return }
        isRecheckingDetailDevice = true
        manualRecheckSessionId = session.sessionId
        let generation = detailGeneration
        let expectedConnectivityRevision = connectivityRevision
        deviceListGeneration += 1
        let deviceGeneration = deviceListGeneration
        service.fetchDevices(user: context.user, localDevice: context.localDevice) { [weak self] result in
            guard let self else { return }
            guard self.isActive,
                  self.detailGeneration == generation,
                  self.activeSessionId == session.sessionId,
                  self.connectivityRevision == expectedConnectivityRevision,
                  self.context?.scope == context.scope else {
                self.isRecheckingDetailDevice = false
                self.isRefreshingDeviceCapabilities = false
                self.isRefreshingDesktopStatus = false
                self.manualRecheckSessionId = nil
                return
            }
            switch result {
            case .failure:
                self.snapshotRetry.cancel()
                self.rebuildSnapshot(sessionId: session.sessionId, generation: generation)
            case .success(let list):
                if self.deviceListGeneration == deviceGeneration {
                    self.applyFetchedDeviceList(list, context: context, triggerAutoDetailRecovery: false)
                }
                guard self.activeSessionId == session.sessionId,
                      self.detailGeneration == generation else {
                    self.isRecheckingDetailDevice = false
                    self.manualRecheckSessionId = nil
                    return
                }
                let updatedReason = self.desktopUnavailableReason(for: session.deviceId)
                if updatedReason == nil {
                    self.isRecheckingDetailDevice = false
                    self.manualRecheckSessionId = nil
                    self.errorMessage = nil
                    self.detailErrorCode = nil
                    self.snapshotRetry.cancel()
                    self.rebuildSnapshot(sessionId: session.sessionId, generation: generation)
                    self.refreshArtifactPolicyAndList(session: session, generation: generation)
                } else if updatedReason == .retired {
                    self.isRecheckingDetailDevice = false
                    self.manualRecheckSessionId = nil
                } else {
                    // Still offline/disabled, but check once in case the server
                    // already has a synced projection ready to read.
                    self.snapshotRetry.cancel()
                    self.rebuildSnapshot(sessionId: session.sessionId, generation: generation)
                }
            }
        }
    }

    func loadMoreArtifacts() {
        guard !areSnapshotDependentReadsSuspended,
              let session = detail?.session, let cursor = artifactNextCursor else { return }
        loadArtifactPage(session: session, cursor: cursor, replacing: false, retryingStale: false)
    }

    func thumbnailKey(sessionId: String, artifactId: String, version: String) -> String {
        [context?.scope.namespaceKey ?? "", sessionId, artifactId, version].joined(separator: "|")
    }

    func loadThumbnail(
        key: String, sessionId: String, block: RemoteContentBlock, promoted: RemoteArtifact?,
        completion: @escaping (Result<UIImage, Error>) -> Void
    ) {
        thumbnailQueue.enqueue(key: key, start: { [weak self] finish in
            guard let self else { return }
            let decode: (Result<RemoteDownloadedArtifact, Error>) -> Void = { result in
                switch result {
                case .failure(let error): finish(.failure(error))
                case .success(let file):
                    DispatchQueue.global(qos: .userInitiated).async {
                        let image = (try? Data(contentsOf: file.url, options: .mappedIfSafe))
                            .flatMap { Self.previewImage(data: $0, maxPixels: 1_024) }
                        DispatchQueue.main.async {
                            if let image { finish(.success(image)) }
                            else { finish(.failure(RemoteArtifactFileError.invalidResponse)) }
                        }
                    }
                }
            }
            if let promoted {
                self.openArtifact(promoted, purpose: .content, completion: decode)
            } else {
                self.openArtifact(block, sessionId: sessionId, latest: false, completion: decode)
            }
        }, completion: completion)
    }

    func artifactState(artifactId: String, version: String) -> RemoteArtifactTransferState? {
        artifactTransferStates[artifactId + "@" + version]
    }

    func artifactState(for block: RemoteContentBlock) -> RemoteArtifactTransferState? {
        guard let artifactId = block.artifactId else { return nil }
        if let version = block.artifactVersion,
           let exact = artifactTransferStates[artifactId + "@" + version] {
            return exact
        }
        if let pending = artifactTransferStates[artifactId + "@pending"] {
            return pending
        }
        let prefix = artifactId + "@"
        if let downloading = artifactTransferStates.first(where: {
            if $0.key.hasPrefix(prefix), case .downloading = $0.value { return true }
            return false
        }) {
            return downloading.value
        }
        return artifactTransferStates.first(where: { $0.key.hasPrefix(prefix) })?.value
    }

    func openArtifact(
        _ block: RemoteContentBlock, sessionId: String, latest: Bool = false, purpose: RemoteArtifactPurpose = .content,
        completion: @escaping (Result<RemoteDownloadedArtifact, Error>) -> Void
    ) {
        let session = detail?.session
        let sessionMatches = session?.sessionId == sessionId
        let downloadSupported = session.map(supportsArtifactDownload(for:)) == true
        DiagnosticLog.record("artifact_open session=\(DiagnosticLog.artifactField(diagnosticID(sessionId))) artifact=\(DiagnosticLog.artifactField(diagnosticID(block.artifactId))) availability=\(DiagnosticLog.artifactField(block.availability)) reason=\(DiagnosticLog.artifactField(block.reason)) suspended=\(areSnapshotDependentReadsSuspended) session_matches=\(sessionMatches) download_supported=\(downloadSupported)", category: .remote)
        os_log(
            "Remote artifact open requested; source=message latest=%{public}@ suspended=%{public}@ type=%{public}@ availability=%{public}@ reason=%{public}@ has_artifact_id=%{public}@ has_version=%{public}@ reference_mode=%{public}@ session_matches=%{public}@ download_supported=%{public}@",
            log: AppLog.remote, type: .info,
            latest ? "true" : "false",
            areSnapshotDependentReadsSuspended ? "true" : "false",
            block.type,
            block.availability ?? "missing",
            block.reason ?? "missing",
            block.artifactId == nil ? "false" : "true",
            block.artifactVersion == nil ? "false" : "true",
            block.referenceMode ?? "missing",
            sessionMatches ? "true" : "false",
            downloadSupported ? "true" : "false"
        )
        guard !areSnapshotDependentReadsSuspended,
              block.type == "artifact", block.availability == "ready",
              let artifactId = block.artifactId,
              let session = session, sessionMatches, downloadSupported else {
            os_log("Remote artifact open rejected; source=message", log: AppLog.remote, type: .error)
            completion(.failure(RemoteSessionServiceError.artifactDownloadUnavailable)); return
        }
        let requestedVersion = latest ? nil
            : (block.referenceMode == "pinned" ? block.artifactVersion : nil)
        fetchAndDownloadArtifact(
            session: session, artifactId: artifactId,
            requestedVersion: requestedVersion, purpose: purpose, pinnedName: requestedVersion == nil ? nil : block.name,
            completion: completion
        )
    }

    func openInputAttachment(
        _ block: RemoteContentBlock, sessionId: String, messageId: String,
        completion: @escaping (Result<URL, Error>) -> Void
    ) {
        guard !areSnapshotDependentReadsSuspended,
              let context = context, let session = detail?.session,
              session.sessionId == sessionId,
              block.type == "attachment", block.availability == "ready",
              let assetId = block.assetId, let version = block.version,
              supportsInputAttachmentDownload(for: session) else {
            completion(.failure(RemoteSessionServiceError.attachmentDownloadUnavailable)); return
        }
        let key = messageId + "@" + assetId + "@" + version
        let readGeneration = fileReadGeneration
        service.fetchInputAttachmentMetadata(
            assetId: assetId, sessionId: sessionId, messageId: messageId,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self else { return }
            guard self.activeSessionId == sessionId,
                  self.fileReadGeneration == readGeneration else {
                completion(.failure(RemoteSessionServiceError.contentChanged))
                return
            }
            switch result {
            case .failure(let error):
                if Self.isArtifactAccessDenied(error) {
                    self.service.clearArtifactFiles(scope: context.scope, sessionId: sessionId)
                }
                completion(.failure(error))
            case .success(let asset):
                self.attachmentTransferStates[key] = .downloading(
                    receivedBytes: 0, totalBytes: asset.validatedSize ?? 0
                )
                self.service.downloadInputAttachment(
                    block: block, asset: asset, sessionId: sessionId,
                    messageId: messageId, scope: context.scope,
                    user: context.user, localDevice: context.localDevice,
                    progress: { [weak self] received, total in
                        guard let self = self,
                              self.fileReadGeneration == readGeneration else { return }
                        self.attachmentTransferStates[key] = .downloading(
                            receivedBytes: received, totalBytes: total
                        )
                    }, completion: { [weak self] result in
                        guard let self = self else { return }
                        guard self.activeSessionId == sessionId,
                              self.fileReadGeneration == readGeneration else {
                            completion(.failure(RemoteSessionServiceError.contentChanged))
                            return
                        }
                        switch result {
                        case .success(let url): self.attachmentTransferStates[key] = .ready(url)
                        case .failure(let error):
                            if Self.isArtifactAccessDenied(error) {
                                self.service.clearArtifactFiles(
                                    scope: context.scope, sessionId: sessionId
                                )
                            }
                            self.attachmentTransferStates[key] = .failed(Self.message(for: error))
                        }
                        completion(result)
                    }
                )
            }
        }
    }

    func openArtifact(
        _ artifact: RemoteArtifact, purpose: RemoteArtifactPurpose = .content,
        completion: @escaping (Result<RemoteDownloadedArtifact, Error>) -> Void
    ) {
        let session = detail?.session
        let sessionMatches = session.map { artifact.sessionId == $0.sessionId } == true
        let downloadSupported = session.map(supportsArtifactDownload(for:)) == true
        os_log(
            "Remote artifact open requested; source=manifest suspended=%{public}@ availability=%{public}@ sync_state=%{public}@ has_latest=%{public}@ session_matches=%{public}@ download_supported=%{public}@",
            log: AppLog.remote, type: .info,
            areSnapshotDependentReadsSuspended ? "true" : "false",
            artifact.availability,
            artifact.syncState,
            artifact.latest == nil ? "false" : "true",
            sessionMatches ? "true" : "false",
            downloadSupported ? "true" : "false"
        )
        guard !areSnapshotDependentReadsSuspended,
              let session = session, sessionMatches, downloadSupported else {
            os_log("Remote artifact open rejected; source=manifest", log: AppLog.remote, type: .error)
            completion(.failure(RemoteSessionServiceError.artifactDownloadUnavailable)); return
        }
        fetchAndDownloadArtifact(
            session: session, artifactId: artifact.artifactId,
            requestedVersion: nil, purpose: purpose, completion: completion
        )
    }

    private func invalidateFileAccess(scope: RemoteOwnerScope, session: RemoteSessionSummary? = nil) {
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        service.cancelFileReads()
        service.clearArtifactFiles(scope: scope, sessionId: session?.sessionId)
        attachmentImageLoads.removeAll()
        attachmentImageFailures.removeAll()
        attachmentImageCache.removeAllObjects()
        ConversationInlineImageCache.shared.reset()
        attachmentImageRevision &+= 1
        if let session { filePoliciesByDevice.removeValue(forKey: session.deviceId) }
        else { filePoliciesByDevice.removeAll() }
        artifactListInFlight = false
        queuedArtifactRefreshGeneration = nil
        isLoadingArtifacts = false
        artifacts = []
        artifactTransferStates = [:]
        attachmentTransferStates = [:]
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
    }

    private func refreshArtifactPolicyAndList(
        session: RemoteSessionSummary, generation: Int, silent: Bool = false
    ) {
        guard !recheckingFileAccess, let context = context, activeSessionId == session.sessionId else { return }
        let device = devices.first(where: { $0.deviceId == session.deviceId })
        // Advancing artifactRequestGeneration while a list is loading would
        // invalidate the only completion capable of releasing its in-flight flag.
        if artifactListInFlight {
            queuedArtifactRefreshGeneration = generation
            return
        }
        queuedArtifactRefreshGeneration = nil
        let projectionReady = capabilities?.negotiatedProjectionVersion.map({ $0 >= .v4 }) == true
        let serverDownload = capabilities?.features.artifactDownload == true
        let serverFileSync = capabilities?.capabilities.contains("file_sync_v1") == true
        let deviceFileSync = device?.capabilities.contains("file_sync_v1") == true
        let deviceReadAccess = device?.hasReadAccess == true
        guard projectionReady, serverDownload, serverFileSync, deviceFileSync, deviceReadAccess else {
            os_log(
                "Remote artifact download gate rejected; projection_ready=%{public}@ server_download=%{public}@ server_file_sync=%{public}@ device_file_sync=%{public}@ device_read_access=%{public}@",
                log: AppLog.remote, type: .error,
                projectionReady ? "true" : "false",
                serverDownload ? "true" : "false",
                serverFileSync ? "true" : "false",
                deviceFileSync ? "true" : "false",
                deviceReadAccess ? "true" : "false"
            )
            return
        }
        artifactRequestGeneration += 1
        let requestGeneration = artifactRequestGeneration
        service.fetchFilePolicy(
            deviceId: session.deviceId, user: context.user,
            localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.artifactRequestGeneration == requestGeneration,
                  self.activeSessionId == session.sessionId else { return }
            guard case .success(let policy) = result else {
                if case .failure(let error) = result, Self.isArtifactAccessDenied(error) {
                    self.invalidateFileAccess(scope: context.scope, session: session)
                }
                os_log("Remote artifact file policy unavailable", log: AppLog.remote, type: .error)
                if self.isLoadingArtifacts { self.isLoadingArtifacts = false }
                return
            }
            os_log(
                "Remote artifact file policy received; artifact_download=%{public}@ type_count=%{public}d download_remaining_valid=%{public}@",
                log: AppLog.remote, type: .info,
                policy.features.artifactDownload ? "true" : "false",
                policy.types.count,
                Int64(policy.usage.downloadRemainingBytes) == nil ? "false" : "true"
            )
            guard policy.features.artifactDownload else {
                self.invalidateFileAccess(scope: context.scope, session: session)
                os_log("Remote artifact file policy rejected download", log: AppLog.remote, type: .error)
                if self.isLoadingArtifacts { self.isLoadingArtifacts = false }
                return
            }
            if self.filePoliciesByDevice[session.deviceId]?.hasSameContent(as: policy) != true {
                self.filePoliciesByDevice[session.deviceId] = policy
            }
            os_log(
                "Remote artifact capability resolved; artifact_versions=%{public}@ device_read_access=%{public}@ download_supported=%{public}@",
                log: AppLog.remote, type: .info,
                self.capabilities?.capabilities.contains("artifact_versions_v1") == true ? "true" : "false",
                self.devices.first(where: { $0.deviceId == session.deviceId })?.hasReadAccess == true
                    ? "true" : "false",
                self.supportsArtifactDownload(for: session) ? "true" : "false"
            )
            if self.capabilities?.capabilities.contains("artifact_versions_v1") == true {
                self.loadArtifactPage(
                    session: session, cursor: nil, replacing: true,
                    retryingStale: false, requestGeneration: requestGeneration, silent: silent
                )
            } else {
                if self.isLoadingArtifacts { self.isLoadingArtifacts = false }
            }
        }
    }

    private func loadArtifactPage(
        session: RemoteSessionSummary, cursor: String?, replacing: Bool,
        retryingStale: Bool, requestGeneration: Int? = nil, silent: Bool = false
    ) {
        guard !isLoadingArtifacts, !artifactListInFlight, let context = context,
              activeSessionId == session.sessionId,
              supportsArtifactDownload(for: session) else { return }
        artifactListInFlight = true
        if !silent && !isLoadingArtifacts { isLoadingArtifacts = true }
        let generation = detailGeneration
        let artifactGeneration = requestGeneration ?? artifactRequestGeneration
        service.fetchArtifacts(
            sessionId: session.sessionId, cursor: cursor,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.artifactRequestGeneration == artifactGeneration,
                  self.activeSessionId == session.sessionId else { return }
            self.artifactListInFlight = false
            defer {
                if self.queuedArtifactRefreshGeneration == generation, !self.artifactListInFlight {
                    self.refreshArtifactPolicyAndList(session: session, generation: generation, silent: true)
                }
            }
            if self.isLoadingArtifacts { self.isLoadingArtifacts = false }
            switch result {
            case .success(let page):
                os_log(
                    "Remote artifact list received; item_count=%{public}d has_next=%{public}@ replacing=%{public}@",
                    log: AppLog.remote, type: .info,
                    page.items.count,
                    page.nextCursor == nil ? "false" : "true",
                    replacing ? "true" : "false"
                )
                self.auditArtifactManifests(page.items)
                guard page.items.allSatisfy({ $0.sessionId == session.sessionId }) else {
                    os_log("Remote artifact list rejected; reason=session_mismatch", log: AppLog.remote, type: .error)
                    if !silent {
                        self.errorMessage = L10n.source("产物清单校验失败，请刷新后重试。")
                    }
                    return
                }
                let merged = replacing
                    ? Self.mergedArtifacts([], page.items)
                    : Self.mergedArtifacts(self.artifacts, page.items)
                if self.artifacts != merged {
                    self.artifacts = merged
                }
                self.artifactNextCursor = page.nextCursor
                self.artifactSnapshotRevision = page.snapshotRevision
            case .failure(let error):
                os_log(
                    "Remote artifact list failed; error_type=%{public}@ has_cursor=%{public}@ retrying_stale=%{public}@",
                    log: AppLog.remote, type: .error,
                    String(describing: type(of: error)),
                    cursor == nil ? "false" : "true",
                    retryingStale ? "true" : "false"
                )
                if cursor != nil, !retryingStale, Self.isFileListStale(error) {
                    self.artifactNextCursor = nil
                    self.artifactSnapshotRevision = nil
                    if !self.artifacts.isEmpty { self.artifacts = [] }
                    self.loadArtifactPage(
                        session: session, cursor: nil, replacing: true,
                        retryingStale: true, requestGeneration: artifactGeneration, silent: silent
                    )
                } else if Self.isArtifactAccessDenied(error) {
                    self.invalidateFileAccess(scope: context.scope, session: session)
                } else if !silent {
                    self.errorMessage = Self.message(for: error)
                }
            }
        }
    }

    private func resetDeliveryCheck() {
        deliveryRefresh?.cancel()
        deliveryRefresh = nil
        deliveryRunId = nil
        deliveryBudget = RemoteTerminalDelivery()
        if finalReplyPending { finalReplyPending = false }
    }

    private func requestDeliveryRevalidation() {
        resetDeliveryCheck()
        shouldRevalidateHistory = true
        refreshArtifactsAfterSnapshot = true
        hydratedUnmatchedArtifactKeys.removeAll()
    }

    private func checkTerminalDelivery(refreshOnTransition: Bool = false) {
        guard let cache = detail, cache.session.sessionId == activeSessionId,
              let run = cache.session.run, run.status == "succeeded" else {
            resetDeliveryCheck()
            return
        }
        if deliveryRunId != run.runId {
            resetDeliveryCheck()
            deliveryRunId = run.runId
            if refreshOnTransition, isNetworkAvailable, isReadForeground {
                refreshArtifactPolicyAndList(session: cache.session, generation: detailGeneration, silent: true)
            }
        }
        let awaitingReply = RemoteTerminalDelivery.needsReply(cache)
        if finalReplyPending != awaitingReply { finalReplyPending = awaitingReply }
        guard awaitingReply || RemoteTerminalDelivery.needsManifest(cache, artifacts: artifacts) else {
            deliveryRefresh?.cancel()
            deliveryRefresh = nil
            return
        }
        let retryDelay = awaitingReply ? deliveryBudget.nextDelay : deliveryBudget.nextManifestDelay
        guard deliveryRefresh == nil, let delay = retryDelay, isActive,
              isReadForeground, isNetworkAvailable, let scope = context?.scope else { return }
        let generation = detailGeneration
        let session = cache.session
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.detailGeneration == generation, self.context?.scope == scope,
                  self.activeSessionId == session.sessionId, self.deliveryRunId == run.runId else { return }
            self.deliveryRefresh = nil
            guard self.isActive, self.isReadForeground, self.isNetworkAvailable, let current = self.detail,
                  current.session.run?.runId == run.runId, current.session.run?.status == "succeeded" else { return }
            self.deliveryBudget.didRequest()
            if self.finalReplyCheckExpired { self.objectWillChange.send() }
            if RemoteTerminalDelivery.needsReply(current) {
                self.scheduleDetailRefresh(after: 0.1)
            }
            if !self.artifactListInFlight, RemoteTerminalDelivery.needsManifest(current, artifacts: self.artifacts) {
                self.refreshArtifactPolicyAndList(session: current.session, generation: generation, silent: true)
            }
            self.checkTerminalDelivery()
        }
        deliveryRefresh = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func syncMissingArtifactManifestsIfNeeded(in cache: RemoteSessionCache, generation: Int) {
        guard isActive, detailGeneration == generation,
              activeSessionId == cache.session.sessionId,
              !cache.session.sessionId.hasPrefix("pending:") else { return }
        var pendingBlocks: [RemoteContentBlock] = []
        for item in cache.messages {
            guard case .message(let message) = item else { continue }
            for block in message.blocks where block.type == "artifact" && block.availability != "ready" {
                if let artifactId = block.artifactId, !artifactId.isEmpty {
                    pendingBlocks.append(block)
                }
            }
        }
        guard !pendingBlocks.isEmpty else { return }
        if filePoliciesByDevice[cache.session.deviceId] == nil {
            guard hydratedArtifactPolicyGeneration != generation else { return }
            hydratedArtifactPolicyGeneration = generation
            refreshArtifactPolicyAndList(session: cache.session, generation: generation, silent: true)
            return
        }
        guard !areSnapshotDependentReadsSuspended,
              supportsArtifactDownload(for: cache.session) else { return }
        let unmatched = Set(pendingBlocks.compactMap { block -> String? in
            guard let id = block.artifactId, !id.isEmpty,
                  RemoteArtifact.matchingManifest(for: block, sessionId: cache.session.sessionId, in: artifacts) == nil else {
                return nil
            }
            return id
        })
        guard !unmatched.isEmpty, !unmatched.isSubset(of: hydratedUnmatchedArtifactKeys) else { return }
        hydratedUnmatchedArtifactKeys.formUnion(unmatched)
        loadArtifactPage(
            session: cache.session, cursor: nil, replacing: true,
            retryingStale: false, silent: true
        )
    }

    private func fetchAndDownloadArtifact(
        session: RemoteSessionSummary, artifactId: String, requestedVersion: String?, purpose: RemoteArtifactPurpose, pinnedName: String? = nil,
        completion: @escaping (Result<RemoteDownloadedArtifact, Error>) -> Void
    ) {
        guard let context = context else {
            os_log("Remote artifact detail rejected; reason=missing_context", log: AppLog.remote, type: .error)
            completion(.failure(RemoteSessionServiceError.artifactDownloadUnavailable))
            return
        }
        os_log(
            "Remote artifact detail requested; requested_version=%{public}@",
            log: AppLog.remote, type: .info,
            requestedVersion == nil ? "latest" : "pinned"
        )
        let readGeneration = fileReadGeneration
        let pendingKey = artifactId + "@pending"
        artifactTransferStates[pendingKey] = .downloading(receivedBytes: 0, totalBytes: 0)
        service.fetchArtifact(
            sessionId: session.sessionId, artifactId: artifactId,
            version: requestedVersion, user: context.user,
            localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self else { return }
            self.artifactTransferStates.removeValue(forKey: pendingKey)
            guard self.activeSessionId == session.sessionId,
                  self.fileReadGeneration == readGeneration else {
                completion(.failure(RemoteSessionServiceError.contentChanged))
                return
            }
            switch result {
            case .failure(let error):
                os_log(
                    "Remote artifact detail failed; error_type=%{public}@",
                    log: AppLog.remote, type: .error,
                    String(describing: type(of: error))
                )
                if Self.isArtifactAccessDenied(error) {
                    self.service.clearArtifactFiles(scope: context.scope, sessionId: session.sessionId)
                }
                completion(.failure(error))
            case .success(let artifact):
                os_log(
                    "Remote artifact detail received; availability=%{public}@ sync_state=%{public}@ reason=%{public}@ has_latest=%{public}@ has_selected=%{public}@",
                    log: AppLog.remote, type: .info,
                    artifact.availability,
                    artifact.syncState,
                    artifact.reason ?? "missing",
                    artifact.latest == nil ? "false" : "true",
                    artifact.selectedVersion == nil ? "false" : "true"
                )
                guard artifact.artifactId == artifactId,
                      artifact.sessionId == session.sessionId,
                      let version = artifact.selected(requestedVersion: requestedVersion),
                      requestedVersion == nil || version.artifactVersion == requestedVersion else {
                    os_log("Remote artifact detail rejected; reason=metadata_mismatch", log: AppLog.remote, type: .error)
                    completion(.failure(RemoteArtifactFileError.invalidMetadata)); return
                }
                self.artifacts = Self.mergedArtifacts(self.artifacts, [artifact])
                let key = artifactId + "@" + version.artifactVersion
                let compatible = purpose == .preview ? version.compatibleVersion : nil
                let previewSize = compatible?.validatedSize ?? (purpose != .content ? version.previewBundle.flatMap { Int64($0.sizeBytes) } : nil)
                self.artifactTransferStates[key] = .downloading(
                    receivedBytes: 0, totalBytes: previewSize ?? version.validatedSize ?? 0
                )
                os_log(
                    "Remote artifact download started; size_valid=%{public}@ digest_valid=%{public}@ mime_type=%{public}@",
                    log: AppLog.remote, type: .info,
                    version.validatedSize == nil ? "false" : "true",
                    version.hasValidDigest ? "true" : "false",
                    version.mimeType
                )
                self.service.downloadArtifact(
                    sessionId: session.sessionId, artifact: artifact, version: version, purpose: purpose,
                    scope: context.scope, user: context.user,
                    localDevice: context.localDevice,
                    progress: { [weak self] received, total in
                        guard let self = self,
                              self.fileReadGeneration == readGeneration else { return }
                        self.artifactTransferStates[key] = .downloading(
                            receivedBytes: received, totalBytes: total
                        )
                    }, completion: { [weak self] result in
                        guard let self = self else { return }
                        guard self.activeSessionId == session.sessionId,
                              self.fileReadGeneration == readGeneration else {
                            completion(.failure(RemoteSessionServiceError.contentChanged))
                            return
                        }
                        switch result {
                        case .success(let url):
                            os_log("Remote artifact download completed; success=true", log: AppLog.remote, type: .info)
                            self.artifactTransferStates[key] = .ready(url)
                        case .failure(let error):
                            os_log(
                                "Remote artifact download completed; success=false error_type=%{public}@",
                                log: AppLog.remote, type: .error,
                                String(describing: type(of: error))
                            )
                            if Self.isArtifactAccessDenied(error) {
                                self.service.clearArtifactFiles(
                                    scope: context.scope, sessionId: session.sessionId
                                )
                            }
                            self.artifactTransferStates[key] = .failed(Self.message(for: error))
                        }
                        completion(result.map {
                            var file = RemoteDownloadedArtifact(url: $0, version: version, artifactName: artifact.name, pinnedName: pinnedName)
                            if compatible != nil {
                                file.loadOriginal = { [weak self] done in
                                    guard let self, self.activeSessionId == session.sessionId, self.fileReadGeneration == readGeneration else {
                                        done(.failure(RemoteSessionServiceError.contentChanged)); return
                                    }
                                    self.fetchAndDownloadArtifact(session: session, artifactId: artifactId,
                                        requestedVersion: version.artifactVersion, purpose: .content, pinnedName: pinnedName) {
                                        done($0.map(\.url))
                                    }
                                }
                            }
                            return file
                        })
                    }
                )
            }
        }
    }

    private static func mergedArtifacts(
        _ current: [RemoteArtifact], _ incoming: [RemoteArtifact]
    ) -> [RemoteArtifact] {
        var values = Dictionary(uniqueKeysWithValues: current.map { ($0.artifactId, $0) })
        for candidate in incoming {
            guard let existing = values[candidate.artifactId] else {
                values[candidate.artifactId] = candidate; continue
            }
            if RemoteDecimalString.compare(existing.revision, candidate.revision) != .orderedDescending {
                values[candidate.artifactId] = candidate
            }
        }
        return Array(values.values).sorted {
            if $0.updatedAt == $1.updatedAt { return $0.artifactId < $1.artifactId }
            return $0.updatedAt > $1.updatedAt
        }
    }

    private static func isFileListStale(_ error: Error) -> Bool {
        guard case let RemoteAPIError.server(_, _, _, details) = error else { return false }
        return details?.reason == "FILE_LIST_STALE"
    }

    private static func requiresSnapshotReset(_ error: Error) -> Bool {
        guard case let RemoteAPIError.server(_, code, _, _) = error else { return false }
        return code == 47008 || code == 47015
    }

    private static func isArtifactAccessDenied(_ error: Error) -> Bool {
        guard case let RemoteAPIError.server(status, _, _, details) = error else { return false }
        return status == 403 || details?.reason == "FILE_ACCESS_DENIED"
    }

    /// A best-effort priority hint never advances the event cursor or replaces the visible transcript.
    func requestEarlierHistory() {
        guard isActive, isReadForeground, isNetworkAvailable, !isShowingCachedData, !historyPageInFlight,
              let context, let cache = detail, activeSessionId == cache.session.sessionId,
              cache.session.historyCoverage?.state == .syncing,
              connectionStatus(for: cache.session.deviceId) == "online" else { return }
        let sessionId = cache.session.sessionId
        if let last = lastHistoryHint, last.session == sessionId, Date().timeIntervalSince(last.time) < 15 { return }
        lastHistoryHint = (sessionId, Date())
        let token = sessionReadRequestGate.token
        let generation = detailGeneration
        service.fetchMessages(sessionId: sessionId, beforeCursor: nil, limit: 1, prioritizeHistory: true,
                              user: context.user, localDevice: context.localDevice) { [weak self] _ in
            guard let self, self.detailGeneration == generation, self.sessionReadRequestGate.isCurrent(token),
                  self.activeSessionId == sessionId else { return }
            self.scheduleDetailRefresh(after: 1.5)
        }
    }

    @discardableResult
    func loadEarlierMessages() -> Bool {
        startEarlierMessageLoad(automatically: false)
    }

    @discardableResult
    private func startEarlierMessageLoad(automatically: Bool) -> Bool {
        guard isActive, isReadForeground, isNetworkAvailable, !isShowingCachedData,
              !areSnapshotDependentReadsSuspended, !historyPageInFlight,
              // A silent refresh leaves the pull control enabled. Its result
              // still commits first, then the pending page rechecks its cursor.
              (!snapshotInFlight || (!automatically && !isLoadingDetail)),
              !isApplyingEvent, !gapInFlight,
              let context, let cache = detail, activeSessionId == cache.session.sessionId,
              let cursor = cache.messagesBeforeCursor, !cursor.isEmpty else { return false }
        if !automatically {
            guard historyPagination.retryRemaining() == 0 else { return false }
            historyPagination.resumeManually()
        }
        guard !historyPagination.isBlocked else { return false }
        historyContinuation?.cancel()
        historyContinuation = nil
        let request = historyPage.start()
        isLoadingHistory = true
        isResolvingShortHistory = automatically
        errorMessage = nil
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        let sessionId = cache.session.sessionId
        os_log("Remote message history request started; automatic=%{public}@ messages=%{public}ld",
               log: AppLog.renderer, type: .info, automatically ? "true" : "false", cache.messages.count)
        service.fetchMessages(
            sessionId: sessionId, beforeCursor: cursor, prioritizeHistory: !automatically,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.detail?.session.sessionId == sessionId,
                  self.historyPage.active == request else { return }
            // A refresh may move the cursor while a page is in flight.
            // Defer both success and errors until the detail is stable.
            self.pendingHistoryPage = { [weak self] in
                guard let self, self.historyPage.active == request else { return }
                guard self.detail?.messagesBeforeCursor == cursor else {
                    self.finishHistoryPage()
                    self.resumeDetailWork()
                    return
                }
                self.receiveHistoryPage(result, cursor: cursor, sessionId: sessionId,
                                        generation: generation, readToken: readToken, automatically: automatically)
            }
            self.resumeDetailWork(historyDelay: nil)
        }
        return true
    }

    private func receiveHistoryPage(
        _ result: Result<RemoteMessagePage, Error>, cursor: String, sessionId: String, generation: Int,
        readToken: RemoteSessionReadRequestGate.Token, automatically: Bool
    ) {
        switch result {
        case .failure(let error):
            finishHistoryPage()
            if Self.requiresSnapshotReset(error) {
                if historyPagination.requestCursorReset() {
                    rebuildSnapshot(sessionId: sessionId, generation: generation,
                                    invalidatingDependentReads: true)
                } else {
                    errorMessage = Self.message(for: error)
                    resumeDetailWork(historyDelay: nil)
                }
            } else {
                errorMessage = Self.message(for: error)
                if !automatically { detailHistoryErrors.send(Self.message(for: error)) }
                let wait = RemoteSessionService.readRetryDelay(for: error, attempt: historyPagination.failures)
                let delay = historyPagination.retryDelay(minimum: wait.map { $0 + .random(in: 0...0.35) } ?? 0)
                resumeDetailWork(historyDelay: delay)
            }
        case .success(let page):
            // Reject cycles before publishing or committing the candidate and cursor.
            if historyPagination.rejectsPage(cursor: cursor, next: page.beforeCursor) {
                finishHistoryPage()
                errorMessage = L10n.source("会话内容已更新，请重新打开。")
                resumeDetailWork(historyDelay: nil)
                return
            }
            applyEarlierMessagePage(page, cursor: cursor, sessionId: sessionId,
                                    generation: generation, readToken: readToken)
        }
    }

    private func applyEarlierMessagePage(
        _ page: RemoteMessagePage, cursor: String, sessionId: String, generation: Int,
        readToken: RemoteSessionReadRequestGate.Token
    ) {
        guard detailGeneration == generation, sessionReadRequestGate.isCurrent(readToken),
              detail?.session.sessionId == sessionId else { return }
        historyPage.beginCommit()
        self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
            let safeItems = page.items.filter { item in
                guard let tombstone = current.messageTombstones[item.id] else { return true }
                return RemoteDecimalString.compare(tombstone, item.revision) == .orderedAscending
            }
            current.messages = RemoteSessionMerge.messages(current.messages, incoming: safeItems)
            current.tools = RemoteSessionMerge.tools(current.tools, incoming: page.tools)
            current.messagesBeforeCursor = page.beforeCursor.flatMap { $0.isEmpty ? nil : $0 }
            if let cursor = page.toolsNextCursor { current.toolsNextCursor = cursor }
        }) { [weak self] published in
            guard let self else { return }
            let delay: TimeInterval?
            if published {
                if let check = self.historyRecheck, let committed = self.detail,
                   self.devices.first(where: { $0.deviceId == committed.session.deviceId })?.grant == check.grant {
                    // Called only after persistSessionCache commits both the page and cursor.
                    check.recordCommittedPage(committed, pageSeq: page.orderChanged == true ? "" : page.readSeq)
                    self.historyRecheckPages += 1
                }
                if page.orderChanged == true {
                    // Continue before the signed anchor. Reconcile insertions above it without discarding loaded pages.
                    self.shouldRevalidateHistory = true
                    self.scheduleDetailRefresh(after: 1.5)
                }
                let more = self.historyPagination.didLoad(cursor: cursor, next: page.beforeCursor)
                if !more { self.historyRepairGeneration = nil }
                delay = more && self.shouldPrefetchHistory ? 0.25 : nil
                if self.historyPagination.isBlocked {
                    self.errorMessage = L10n.source("会话内容已更新，请重新打开。")
                }
            } else {
                delay = self.historyPagination.retryDelay()
            }
            os_log("Remote message history page finished; count=%{public}ld published=%{public}@ more=%{public}@ blocked=%{public}@",
                   log: AppLog.renderer, type: published ? .info : .error,
                   page.items.count, published ? "true" : "false",
                   delay == nil ? "false" : "true", self.historyPagination.isBlocked ? "true" : "false")
            self.finishHistoryPage(continuing: delay != nil && published)
            self.resumeDetailWork(historyDelay: delay)
        }
    }

    private func cancelHistoryLoading(preservingRecoveryBudget: Bool = false) {
        historyContinuation?.cancel()
        historyContinuation = nil
        historyPagination.reset(preservingRecoveryBudget: preservingRecoveryBudget)
        finishHistoryPage()
    }

    private func finishHistoryPage(continuing: Bool = false) {
        historyPage.finish()
        pendingHistoryPage = nil
        isLoadingHistory = continuing
        if !continuing { isResolvingShortHistory = false }
    }

    /// Release one page at a time so queued snapshots and live events run between
    /// pages, even for very long histories. No UI row-count or eight-page cutoff.
    private func resumeDetailWork(historyDelay: TimeInterval? = 0.05) {
        guard !detailMutationInFlight else { return }
        if snapshotInvalidationQueued, !snapshotInFlight, !isApplyingEvent, !historyPage.isCommitting,
           let sessionId = activeSessionId {
            snapshotRefreshQueued = false
            snapshotInvalidationQueued = false
            rebuildSnapshot(sessionId: sessionId, generation: detailGeneration,
                            invalidatingDependentReads: true)
            return
        }
        if !isApplyingEvent, !snapshotInFlight, !pendingDetailMutations.isEmpty {
            let mutation = pendingDetailMutations.removeFirst()
            mutation()
            return
        }
        if !isApplyingEvent, !snapshotInFlight, let page = pendingHistoryPage {
            pendingHistoryPage = nil
            page()
            return
        }
        if snapshotRefreshQueued, !snapshotInFlight, !historyPage.isCommitting, !isApplyingEvent,
           let sessionId = activeSessionId {
            snapshotRefreshQueued = false
            let invalidate = snapshotInvalidationQueued
            snapshotInvalidationQueued = false
            rebuildSnapshot(sessionId: sessionId, generation: detailGeneration,
                            invalidatingDependentReads: invalidate)
            return
        }
        drainEvents()
        if let historyDelay { scheduleHistoryContinuation(after: historyDelay) }
    }

    // Load only enough turns to fill a cold conversation. User scrolls
    // explicitly request more, while a re-opened gap still traverses sparse pages.
    private var shouldPrefetchHistory: Bool {
        guard let cache = detail else { return false }
        if historyRecheck != nil && historyRecheckPages >= RemoteHistoryRecheck.pageBudget { return false }
        return historyPagination.failures > 0 || RemoteHistoryPagination.prefetch(
            cache.messages, repairing: historyRecheck != nil || historyRepairGeneration == detailGeneration)
    }

    private func scheduleHistoryContinuation(after delay: TimeInterval = 0.05) {
        guard shouldPrefetchHistory else {
            // A new reply can end a recheck between pages. The snapshot
            // canceled its timer, so no later callback will clear the spinner.
            historyContinuation?.cancel()
            historyContinuation = nil
            if isLoadingHistory, !historyPageInFlight, pendingHistoryPage == nil, !historyPage.isCommitting {
                isLoadingHistory = false
                isResolvingShortHistory = false
            }
            return
        }
        guard historyContinuation == nil, !historyPagination.isBlocked, isActive, isReadForeground,
              isNetworkAvailable, !isShowingCachedData, !areSnapshotDependentReadsSuspended,
              detail?.messagesBeforeCursor?.isEmpty == false else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken) else { return }
            self.historyContinuation = nil
            if !self.startEarlierMessageLoad(automatically: true) {
                // Events, snapshots and gap reads resume history when they finish.
                if !self.snapshotInFlight && !self.historyPageInFlight {
                    self.scheduleHistoryContinuation(after: 0.25)
                }
            }
        }
        historyContinuation = work
        DispatchQueue.main.asyncAfter(deadline: .now() + max(delay, historyPagination.retryRemaining()), execute: work)
    }

    func loadMessageReference(_ reference: RemoteMessageReference) {
        guard !areSnapshotDependentReadsSuspended,
              let context = context, let cache = detail else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchMessage(
            sessionId: cache.session.sessionId, messageId: reference.messageId,
            minimumRevision: reference.revision, user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.detail != nil else { return }
            switch result {
            case .failure(let error):
                if Self.requiresSnapshotReset(error) {
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else {
                    self.errorMessage = Self.message(for: error)
                }
            case .success(let value):
                self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
                    if let message = value.message {
                        let mayRestore = current.messageTombstones[message.messageId].map {
                            RemoteDecimalString.compare($0, message.revision) == .orderedAscending
                        } ?? true
                        if mayRestore {
                            current.messageTombstones.removeValue(forKey: message.messageId)
                            current.messages = RemoteSessionMerge.messages(current.messages, incoming: [.message(message)])
                        }
                        current.tools = RemoteSessionMerge.tools(current.tools, incoming: value.tools)
                    } else if value.tombstone != nil {
                        current.messages.removeAll { $0.id == reference.messageId }
                    }
                })
            }
        }
    }

    func replyContentState(
        for reference: RemoteReplyContentReference, sessionId: String
    ) -> RemoteReplyContentLoadState? {
        replyContentStates[replyContentKey(reference, sessionId: sessionId)]
    }

    func loadReplyContent(
        _ block: RemoteContentBlock, sessionId: String, messageId: String, retry: Bool = false
    ) {
        guard !areSnapshotDependentReadsSuspended,
              let reference = block.contentRef, let blockId = block.blockId,
              let context = context, activeSessionId == sessionId else { return }
        let limits = RemoteReplyContentValidator.Limits(server: capabilities?.limits)
        let key = replyContentKey(reference, sessionId: sessionId)
        if !retry, replyContentStates[key] != nil { return }
        if let size = RemoteReplyContentValidator.canonicalDecimal(
            reference.sizeBytes, minimum: 0, maximum: nil
        ), size > limits.contentBytes {
            replyContentStates[key] = .failed(L10n.source("正文过大，请在电脑查看。"))
            return
        }
        guard RemoteReplyContentValidator.validatesReference(reference, limits: limits),
              RemoteReplyContentValidator.validIdentifier(messageId),
              RemoteReplyContentValidator.validIdentifier(blockId) else {
            replyContentStates[key] = .failed(L10n.source("正文引用无效，请在电脑查看。"))
            return
        }
        let requestToken = replyContentRequestGate.begin(
            sessionId: sessionId, contentId: reference.contentId
        )
        let stalePrefix = [sessionId, reference.contentId, ""].joined(separator: ":")
        replyContentStates.keys.filter { $0.hasPrefix(stalePrefix) && $0 != key }
            .forEach { replyContentStates.removeValue(forKey: $0) }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        replyContentStates[key] = .loading("")
        service.fetchReplyContentVersion(
            sessionId: sessionId, reference: reference,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.activeSessionId == sessionId,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.replyContentRequestGate.isCurrent(requestToken) else { return }
            switch result {
            case .failure(let error):
                self.handleReplyContentFailure(
                    error, sessionId: sessionId, key: key, generation: generation
                )
            case .success(let metadata):
                guard RemoteReplyContentValidator.validatesMetadata(
                    metadata, reference: reference, messageId: messageId,
                    blockId: blockId, limits: limits
                ) else {
                    self.replyContentStates[key] = .failed(L10n.source("正文校验失败，请重试。"))
                    return
                }
                let assembly = RemoteReplyContentAssembly(
                    reference: reference, metadata: metadata, limits: limits
                )
                self.loadReplyContentChunks(
                    reference, sessionId: sessionId,
                    cursor: nil, assembly: assembly, key: key,
                    context: context, generation: generation,
                    readToken: readToken, requestToken: requestToken
                )
            }
        }
    }

    private func loadReplyContentChunks(
        _ reference: RemoteReplyContentReference, sessionId: String,
        cursor: String?,
        assembly: RemoteReplyContentAssembly, key: String,
        context: Context, generation: Int,
        readToken: RemoteSessionReadRequestGate.Token,
        requestToken: RemoteReplyContentRequestGate.Token
    ) {
        service.fetchReplyContentChunks(
            sessionId: sessionId, reference: reference, cursor: cursor,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.activeSessionId == sessionId,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.replyContentRequestGate.isCurrent(requestToken) else { return }
            switch result {
            case .failure(let error):
                self.handleReplyContentFailure(
                    error, sessionId: sessionId, key: key, generation: generation
                )
            case .success(let page):
                var updatedAssembly = assembly
                guard let progress = updatedAssembly.apply(page) else {
                    self.replyContentStates[key] = .failed(L10n.source("正文校验失败，请重试。"))
                    return
                }
                switch progress {
                case .more(let nextCursor, let partial):
                    self.replyContentStates[key] = .loading(partial)
                    self.loadReplyContentChunks(
                        reference, sessionId: sessionId,
                        cursor: nextCursor, assembly: updatedAssembly, key: key,
                        context: context, generation: generation,
                        readToken: readToken, requestToken: requestToken
                    )
                case .complete(let text):
                    self.replyContentStates[key] = .loaded(text)
                }
            }
        }
    }

    private func handleReplyContentFailure(
        _ error: Error, sessionId: String, key: String, generation: Int
    ) {
        if (error as? RemoteAPIError)?.requiresReplyContentReconciliation == true {
            replyContentStates[key] = .failed(L10n.source("正文权限或版本已变化，请重试。"))
            rebuildSnapshot(
                sessionId: sessionId, generation: generation,
                invalidatingDependentReads: true
            )
            refresh()
        } else {
            replyContentStates[key] = .failed(L10n.source("正文加载失败，请重试。"))
        }
    }

    private func replyContentKey(
        _ reference: RemoteReplyContentReference, sessionId: String
    ) -> String {
        [sessionId, reference.contentId, reference.version].joined(separator: ":")
    }

    func loadRemainingTools() {
        if !service.readViewUnavailable,
           capabilities?.capabilities.contains("partial_read_view_v1") == true,
           capabilities?.negotiatedProjectionVersion?.supportsQuestionResponse == true {
            loadRemainingReadView(.tools)
            return
        }
        guard !areSnapshotDependentReadsSuspended,
              let context = context, let cache = detail,
              let cursor = cache.toolsNextCursor else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchTools(
            sessionId: cache.session.sessionId, cursor: cursor,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.detail != nil else { return }
            switch result {
            case .failure(let error):
                if Self.requiresSnapshotReset(error) {
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else {
                    self.errorMessage = Self.message(for: error)
                }
            case .success(let page):
                self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
                    current.tools = RemoteSessionMerge.tools(current.tools, incoming: page.items)
                    current.toolsNextCursor = page.nextCursor
                })
            }
        }
    }

    func loadRemainingApprovals() {
        if !service.readViewUnavailable,
           capabilities?.capabilities.contains("partial_read_view_v1") == true,
           capabilities?.negotiatedProjectionVersion?.supportsQuestionResponse == true {
            loadRemainingReadView(.approvals)
            return
        }
        guard !areSnapshotDependentReadsSuspended,
              let context = context, let cache = detail,
              let cursor = cache.approvalsNextCursor else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchPendingApprovals(
            sessionId: cache.session.sessionId, cursor: cursor,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.detail != nil else { return }
            switch result {
            case .failure(let error):
                if Self.requiresSnapshotReset(error) {
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else {
                    self.errorMessage = Self.message(for: error)
                }
            case .success(let page):
                self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
                    current.approvals = RemoteSessionMerge.approvals(current.approvals, incoming: page.items)
                    current.approvalsNextCursor = page.nextCursor
                })
            }
        }
    }

    func loadRemainingQuestions() {
        if !service.readViewUnavailable,
           capabilities?.capabilities.contains("partial_read_view_v1") == true,
           capabilities?.negotiatedProjectionVersion?.supportsQuestionResponse == true {
            loadRemainingReadView(.questions)
            return
        }
        guard capabilities?.negotiatedProjectionVersion?.supportsQuestionResponse == true,
              !areSnapshotDependentReadsSuspended,
              let context, let cache = detail,
              let cursor = cache.questionsNextCursor else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchPendingQuestions(
            sessionId: cache.session.sessionId, cursor: cursor,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.detail != nil else { return }
            switch result {
            case .failure(let error):
                if Self.requiresSnapshotReset(error) {
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else {
                    self.errorMessage = Self.message(for: error)
                }
            case .success(let page):
                self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
                    current.questions = RemoteQuestionMerge.merge(current.questions, incoming: page.items)
                    current.questionsNextCursor = page.nextCursor
                })
            }
        }
    }

    private enum ReadViewPageKind: Equatable { case tools, approvals, questions }

    private func loadRemainingReadView(_ kind: ReadViewPageKind) {
        guard !areSnapshotDependentReadsSuspended, let context, let cache = detail else { return }
        let cursor: String?
        switch kind {
        case .tools: cursor = cache.toolsNextCursor
        case .approvals: cursor = cache.approvalsNextCursor
        case .questions: cursor = cache.questionsNextCursor
        }
        guard let cursor else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchReadView(
            sessionId: cache.session.sessionId,
            toolsCursor: kind == .tools ? cursor : nil,
            approvalsCursor: kind == .approvals ? cursor : nil,
            questionsCursor: kind == .questions ? cursor : nil,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  let current = self.detail else { return }
            switch result {
            case .failure(let error):
                if self.service.disableReadViewIfUnsupported(error) {
                    os_log("Remote renderer read fallback; source=pagination rebuilding=true",
                           log: AppLog.renderer, type: .info)
                    self.isCurrentControlReady = false
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else if Self.requiresSnapshotReset(error) {
                    self.rebuildSnapshot(
                        sessionId: cache.session.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                } else { self.errorMessage = Self.message(for: error) }
            case .success(let view):
                guard view.viewVersion == "1",
                      view.identity.sessionId == current.session.sessionId,
                      view.identity.deviceId == current.session.deviceId else { return }
                self.isCurrentControlReady = view.decisionsReady
                if !view.approvalsReady {
                    self.approvalReadySessionId = nil
                    if kind == .approvals {
                        self.scheduleDetailRefresh(after: self.partialReadRetryDelay(view), replacingDeadline: true)
                        return
                    }
                }
                self.persistAndPublish(generation: generation, readToken: readToken, update: { current in
                    switch kind {
                    case .tools:
                        current.tools = RemoteSessionMerge.tools(current.tools, incoming: view.tools.items)
                        current.toolsNextCursor = view.tools.nextCursor
                    case .approvals:
                        current.approvals = RemoteSessionMerge.approvals(
                            current.approvals, incoming: view.decisions.approvals
                        )
                        current.approvalsNextCursor = view.decisions.approvalsNextCursor
                    case .questions:
                        current.questions = RemoteQuestionMerge.merge(
                            current.questions, incoming: view.decisions.questions
                        )
                        current.questionsNextCursor = view.decisions.questionsNextCursor
                    }
                })
            }
        }
    }

    var createEligibleDevices: [RemoteDesktopDevice] {
        devices.filter(canCreateSession(on:))
    }

    func canChooseInitialPermission(on device: RemoteDesktopDevice) -> Bool {
        let capability = "session.create_permission_preset"
        return canCreateSession(on: device) && device.capabilities.contains(capability)
            && capabilities?.capabilities.contains(capability) == true
    }

    func canCreateSession(on device: RemoteDesktopDevice) -> Bool {
        guard let capabilities = capabilities else { return false }
        return capabilities.supportsProtocolV1
            && capabilities.features.sessionControl && capabilities.features.textInput
            && device.isAvailableForHomeTask
    }

    @Published private(set) var inputVersionConflict: RemoteInputVersionConflict?

    // Refresh read models only. The rejected draft and staged files belong to
    // the original target and require a new, explicit submit after review.
    private func refreshAfterCatalogConflict(_ conflict: RemoteCatalogConflict, deviceId: String) {
        guard isActive, isNetworkAvailable, let device = devices.first(where: { $0.deviceId == deviceId && $0.hasReadAccess }) else { return }
        if conflict == .agent || supportsAgentCatalog(on: device) { refreshAgents(on: device) }
        refreshInputMetadata(on: device)
    }

    private func syncRejectedInput(_ request: RemoteInputPreparationRequest, deviceId: String) {
        guard let sessionId = request.sessionId, activeSessionId == sessionId,
              detail?.session.deviceId == deviceId, detail?.session.sessionId == sessionId,
              let input = request.expectedInputVersion, let control = request.expectedControlVersion else { return }
        inputVersionConflict = RemoteInputVersionConflict(
            sessionId: sessionId, deviceId: deviceId, inputVersion: input, controlVersion: control
        )
        rebuildSnapshot(sessionId: sessionId, generation: detailGeneration, silent: true)
    }

    func retryInputVersionSync() {
        guard let conflict = inputVersionConflict, conflict.needsManualRetry,
              activeSessionId == conflict.sessionId, isNetworkAvailable else { return }
        inputVersionConflict?.restart()
        rebuildSnapshot(sessionId: conflict.sessionId, generation: detailGeneration, silent: true)
    }

    /// Restart the bounded snapshot retries on an explicit send. Only the first
    /// newer snapshot may release this send. On timeout the draft stays editable.
    func refreshBeforeResend(_ completion: @escaping (Bool) -> Void) -> AnyCancellable {
        let generation = detailGeneration
        let sessionId = activeSessionId
        inputVersionConflict?.restart()
        let refreshed = $inputVersionConflict.filter { $0 == nil }.map { _ in true }
        let deadline = Just(false).delay(for: .seconds(10), scheduler: DispatchQueue.main)
        let subscription = refreshed.merge(with: deadline).first()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] ready in
                guard let self, self.isActive, self.detailGeneration == generation,
                      self.activeSessionId == sessionId else { return completion(false) }
                if !ready {
                    self.detailCommandErrors.send(L10n.text("conversation.inputConflict.timeout"))
                }
                completion(ready)
            }
        if let sessionId { refreshReturningDetail(sessionId: sessionId) }
        return subscription
    }

    var canContinueCurrentSession: Bool {
        guard isNetworkAvailable, isCurrentControlReady, !isSubmittingCommand,
              let session = detail?.session,
              optimisticCreate?.sessionId != session.sessionId,
              let device = devices.first(where: { $0.deviceId == session.deviceId }),
              let capabilities = capabilities,
              capabilities.features.sessionControl, capabilities.features.textInput,
              device.isReadyForControl, device.capabilities.contains("session.continue"),
              RemoteDecimalString.normalized(session.controlVersion) != nil else { return false }
        if pendingCommands.values.contains(where: {
            ($0.request.sessionId ?? $0.response?.sessionId) == session.sessionId
                && [.createSession, .sendMessage].contains($0.request.type)
                && !$0.status.isTerminal
                && !commandIsRepresentedInDetail($0, sessionId: session.sessionId)
        }) { return false }
        guard let run = session.run else { return true }
        return Self.isTerminalRun(run.status)
    }

    var canCancelCurrentRun: Bool { canStopRun(for: nil) }

    func canStopRun(for expiredQuestion: RemoteQuestion?) -> Bool {
        guard isNetworkAvailable, isCurrentControlReady, !isSubmittingCommand,
              let session = detail?.session, let run = currentRunForControl,
              let device = devices.first(where: { $0.deviceId == session.deviceId }),
              let capabilities = capabilities,
              capabilities.features.sessionControl, device.isReadyForControl,
              device.capabilities.contains("run.cancel") else { return false }
        if let question = expiredQuestion {
            guard question.runId == run.runId, detail?.questions.contains(question) == true,
                  question.isPendingForDisplay, responseState(for: question) == .expired else { return false }
        }
        return RemoteRunControlResolver.canRequestStop(status: run.status, hasExpiredQuestion: expiredQuestion != nil)
            && !isStoppingCurrentRun
    }

    func isChangingPermission(in target: RemoteSessionSummary) -> Bool {
        for request in [submittingPermission, awaitingPermissionSnapshot] {
            if request?.sessionId == target.sessionId && request?.deviceId == target.deviceId { return true }
        }
        return pendingCommands.values.contains {
            $0.request.type == .setPermissionPreset && $0.request.sessionId == target.sessionId
                && $0.request.deviceId == target.deviceId && !$0.status.isTerminal
        }
    }

    func showsPermissionPreset(in target: RemoteSessionSummary) -> Bool {
        guard let session = detail?.session,
              let device = devices.first(where: { $0.deviceId == session.deviceId }),
              let capabilities = capabilities,
              capabilities.features.sessionControl,
              capabilities.capabilities.contains("session.permission_preset"),
              device.isReadyForControl,
              device.capabilities.contains("session.permission_preset"),
              RemoteDecimalString.normalized(session.controlVersion) != nil else { return false }
        return device.connectionBlockReason == nil && session.sessionId == activeSessionId
            && session.sessionId == target.sessionId && session.deviceId == target.deviceId
            && session.controlVersion == target.controlVersion && session.permissionPreset != nil
            && session.permissionPreset == target.permissionPreset
    }

    func canSetPermissionPreset(in target: RemoteSessionSummary) -> Bool {
        isNetworkAvailable && isCurrentControlReady && !isSubmittingCommand && !areSnapshotDependentReadsSuspended
            && showsPermissionPreset(in: target) && !isChangingPermission(in: target)
    }

    func setPermissionPreset(_ preset: RemotePermissionPreset, in target: RemoteSessionSummary) {
        guard target.sessionId == activeSessionId, let session = detail?.session,
              session.sessionId == target.sessionId, session.deviceId == target.deviceId,
              session.permissionPreset != preset else { return }
        guard canSetPermissionPreset(in: target), let context, let capabilities else {
            detailCommandErrors.send(L10n.source("会话内容已更新，正在同步最新状态，请稍后重试。"))
            scheduleDetailRefresh(after: 1)
            return
        }
        let request = RemoteCommandRequest.setPermissionPreset(
            deviceId: session.deviceId, sessionId: session.sessionId,
            controlVersion: session.controlVersion, preset: preset,
            expiresAt: serverClock.expiration(for: .setPermissionPreset)
        )
        submittingPermission = request
        submit(request, context: context, maxTextBytes: capabilities.limits.maxTextBytes)
    }

    var showsCurrentRunStopControl: Bool {
        guard let status = currentRunForControl?.status else { return false }
        return RemoteRunControlResolver.canRequestStop(status: status) || status == "cancelling"
    }

    var isStoppingCurrentRun: Bool {
        guard let run = currentRunForControl else { return false }
        if run.status == "cancelling" || cancelSubmissions[detail?.session.sessionId ?? ""] == run.runId { return true }
        return pendingCommands.values.contains {
            $0.request.type == .cancelRun && $0.request.sessionId == detail?.session.sessionId
                && $0.runId == run.runId
                && RemoteRunControlResolver.stopBlocksRetry(commandStatus: $0.status, runStatus: run.status)
        }
    }

    private var currentRunForControl: RemoteSessionRun? {
        guard let session = detail?.session else { return nil }
        return RemoteRunControlResolver.currentRun(
            sessionId: session.sessionId,
            projectedRun: session.run,
            pendingCommands: Array(pendingCommands.values)
        )
    }

    // Invalidate the current card exactly at expiry even without a new WS event.
    private func updateDecisionDeadlines() {
        decisionExpiry?.cancel()
        decisionExpiry = nil
        guard let cache = detail, isReadForeground else { return }
        let now = serverClock.now()
        let approvals = cache.approvals.filter { $0.status == "pending" }.compactMap { $0.expiresAt }
        let questions = cache.questions.filter { $0.status == "pending" }.map { $0.expiresAt }
        guard let deadline = (approvals + questions).compactMap(RemoteCommandDate.date).filter({ $0 > now }).min() else { return }
        let work = DispatchWorkItem { [weak self] in
            self?.objectWillChange.send()
            self?.updateDecisionDeadlines()
        }
        decisionExpiry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + deadline.timeIntervalSince(now), execute: work)
    }

    func canRespond(to approval: RemoteApproval) -> Bool {
        guard isNetworkAvailable, isCurrentControlReady, !areSnapshotDependentReadsSuspended,
              !isSubmittingCommand, let session = detail?.session,
              approvalReadySessionId == session.sessionId,
              RemotePendingDecisionVisibility.isOwnedByLiveRun(approval.runId, currentRun: session.run),
              session.run?.status != "timed_out",
              let device = devices.first(where: { $0.deviceId == session.deviceId }),
              let capabilities = capabilities else { return false }
        let hasPendingCommand = pendingCommands.values.contains { value in
            value.request.type == .approvalResponse
                && value.status != .rejected && value.status != .expired
                && value.request.payload.approvalId == approval.approvalId
        }
        return RemoteApprovalControlPolicy.canRespond(
            to: approval,
            serverCapabilities: capabilities.capabilities,
            desktopCapabilities: device.capabilities,
            sessionControlEnabled: capabilities.features.sessionControl,
            remoteApprovalEnabled: capabilities.features.remoteApproval,
            deviceReadyForControl: device.isReadyForControl,
            currentRunId: session.run?.runId,
            hasPendingLocalCommand: hasPendingCommand,
            now: serverClock.now()
        )
    }

    func approvalStatusText(for approval: RemoteApproval) -> String {
        switch approval.resolution?.phase {
        case .submitting: return L10n.source("正在提交")
        case .unknown: return L10n.source("正在核对处理结果")
        case .finished:
            return approval.resolution?.confirmedDecision == .approve
                ? L10n.source("已允许")
                : L10n.source("已拒绝")
        case .unsupported, .none: return L10n.source("当前环境暂不支持手机审批")
        case .idle:
            if let command = pendingCommands.values.first(where: {
                $0.request.type == .approvalResponse
                    && $0.status != .rejected && $0.status != .expired
                    && $0.request.payload.approvalId == approval.approvalId
            }) {
                return command.status == .applied || command.status == .reconciling
                    ? L10n.source("正在核对处理结果") : L10n.source("正在提交")
            }
            if approval.requiresLocalAction { return L10n.source("请在电脑处理") }
            guard let session = detail?.session, approval.runId == session.run?.runId,
                  RemotePendingDecisionVisibility.isOwnedByLiveRun(approval.runId, currentRun: session.run),
                  session.run?.status != "timed_out",
                  let expiresAt = approval.expiresAt.flatMap(RemoteCommandDate.date),
                  expiresAt > serverClock.now()
            else { return L10n.source("审批已失效") }
            return L10n.source("当前环境暂不支持手机审批")
        }
    }

    func persistDetailDraft() {
        guard let context = context, let session = detail?.session else { return }
        guard !session.sessionId.hasPrefix("pending:") else { return }
        commandStore.saveDraft(
            RemoteDraft(
                deviceId: session.deviceId, sessionKey: session.sessionId,
                text: detailDraftText, updatedAt: Date()
            ),
            scope: context.scope, completion: nil
        )
    }

    @discardableResult
    func sendCurrentMessage(
        text rawText: String? = nil,
        attachments: [RemoteUploadAttachment] = [], analytics attempt: AnalyticsOperation? = nil,
        onCommandCreated: ((String) -> Void)? = nil,
        onAccepted: ((RemotePendingCommand) -> Void)? = nil,
        onError: ((String) -> Void)? = nil
    ) -> Bool {
        guard isActive, canContinueCurrentSession, let context = context,
              let capabilities = capabilities, let session = detail?.session else { return false }
        let text = (rawText ?? detailDraftText).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !attachments.isEmpty else { return false }
        let analytics = attempt ?? AppAnalytics.begin(.inputSubmit, [.conversationState: "continue",
            .attachmentCount: String(attachments.count)])
        var analyticsAccepted = false
        defer { analytics.record(stage: "local_result", outcome: analyticsAccepted ? "accepted" : "blocked") }
        persistDetailDraft()
        // Keep the persisted draft while the optimistic message is on screen.
        // A failure restores it only if the user has not started another draft.
        let submittedDraft = detailDraftText.trimmingCharacters(in: .whitespacesAndNewlines) == text
            ? detailDraftText : text
        var didClearSubmittedDraft = false
        let clearSubmittedDraft = { [weak self] in
            guard let self = self,
                  self.activeSessionId == session.sessionId,
                  self.detailDraftText.trimmingCharacters(in: .whitespacesAndNewlines) == text else { return }
            self.detailDraftText = ""
            didClearSubmittedDraft = true
        }
        let restoreOnError: (String) -> Void = { [weak self] message in
            if let self = self, didClearSubmittedDraft, self.context?.scope == context.scope,
               self.activeSessionId == session.sessionId, self.detailDraftText.isEmpty {
                self.detailDraftText = submittedDraft
                self.persistDetailDraft()
            }
            onError?(message)
        }
        let acceptSubmission: (RemotePendingCommand) -> Void = { [weak self] command in
            if let self = self, self.context?.scope == context.scope, !command.status.isTerminal {
                self.submittedMessageDrafts[command.commandId] = submittedDraft
            }
            onAccepted?(command)
        }
        if let device = devices.first(where: { $0.deviceId == session.deviceId }),
           usesInputV2(on: device, purpose: .sendMessage) {
            if !attachments.isEmpty && !supportsAttachmentUpload(on: device, purpose: .sendMessage) {
                logAttachmentUploadGateRejection(on: device, purpose: .sendMessage)
                let message = L10n.source("当前环境尚未开启附件上传，请保留附件稍后重试。")
                errorMessage = message
                onError?(message)
                return false
            }
            if let message = attachmentLimitError(attachments, on: device) {
                errorMessage = message
                onError?(message)
                return false
            }
            if attachments.contains(where: { $0.intent == .image }),
               effectiveSessionModel(for: session, on: device)?.inputCapabilities.image != true {
                let modelName = effectiveSessionModel(for: session, on: device)?.displayName
                    ?? L10n.source("当前模型")
                os_log("Remote image input rejected locally; purpose=send_message model=%{public}@ supports_image=false",
                       log: AppLog.remote, type: .error, modelName)
                let message = L10n.source("%@ 不支持图片输入，请更换为标有“可读图”的模型或移除图片。", modelName)
                errorMessage = message
                onError?(message)
                return false
            }
            clearSubmittedDraft()
            prepareAndSendMessage(text: text, session: session, device: device,
                                  inputVersion: session.inputVersion ?? "0", context: context,
                                  attachments: attachments,
                                  maxTextBytes: capabilities.limits.maxTextBytes,
                                  onCommandCreated: onCommandCreated,
                                  onAccepted: acceptSubmission, onError: restoreOnError)
            analyticsAccepted = true
            return true
        }
        if !attachments.isEmpty {
            let message = L10n.source("当前电脑仅支持旧版文本输入，无法发送附件。")
            errorMessage = message
            onError?(message)
            return false
        }
        let request = RemoteCommandRequest.sendMessage(
            deviceId: session.deviceId, sessionId: session.sessionId,
            controlVersion: session.controlVersion, text: text,
            expiresAt: serverClock.expiration(for: .sendMessage)
        )
        onCommandCreated?(request.commandId)
        trackSettingsCommand(request, agentID: session.agent?.agentId ?? "main")
        clearSubmittedDraft()
        submit(request, context: context, maxTextBytes: capabilities.limits.maxTextBytes, completion: { [weak self] value in
            guard let self = self else { return }
            if value.status == .rejected || value.status == .expired {
                let message = Self.commandFailureMessage(
                    value.response?.error,
                    fallback: L10n.source("消息未能发送，请检查电脑状态后重试。")
                )
                self.errorMessage = message
                restoreOnError(message)
                return
            }
            self.refreshAfterMessageReceipt(value, sessionId: session.sessionId)
            acceptSubmission(value)
        }, failure: restoreOnError)
        analyticsAccepted = true
        return true
    }

    func createSession(on device: RemoteDesktopDevice) {
        let text = newTaskText
        _ = createSession(on: device, text: text, onAccepted: { [weak self] _ in
            guard let self = self else { return }
            if self.newTaskText.trimmingCharacters(in: .whitespacesAndNewlines)
                == text.trimmingCharacters(in: .whitespacesAndNewlines) {
                self.newTaskText = ""
            }
        })
    }

    @discardableResult
    func createSession(on device: RemoteDesktopDevice, text rawText: String,
                       initialPermissionPreset: RemotePermissionPreset? = nil,
                       attachments: [RemoteUploadAttachment] = [], analytics attempt: AnalyticsOperation? = nil,
                       onAccepted: ((RemotePendingCommand) -> Void)? = nil,
                       onError: ((String) -> Void)? = nil) -> Bool {
        guard isNetworkAvailable else {
            attempt?.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "network_offline"])
            os_log("Remote command blocked locally; purpose=create_session reason=network_unavailable",
                   log: AppLog.remote, type: .info)
            errorMessage = L10n.source("网络不可用，请检查网络连接。")
            return false
        }
        // Resolve the latest device state before the generic capability guard so an
        // offline or sync-only submission never falls back to a stale or unrelated error.
        if let currentDevice = devices.first(where: { $0.deviceId == device.deviceId }) {
            if currentDevice.connectionStatus != "online" {
                attempt?.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "device_offline"])
                errorMessage = L10n.source("电脑当前离线，请上线后重试。")
                return false
            }
            if currentDevice.isSyncOnly {
                attempt?.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "sync_only"])
                errorMessage = L10n.text("remote.syncOnly.createGuide")
                return false
            }
        }
        guard isActive, !isSubmittingCommand,
              selectedCreateDevice?.deviceId == device.deviceId,
              let latest = devices.first(where: { $0.deviceId == device.deviceId }),
              canCreateSession(on: latest), initialPermissionPreset == nil || canChooseInitialPermission(on: latest), let context = context,
              let capabilities = capabilities else { return false }
        let device = latest
        let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !attachments.isEmpty else { return false }
        let analytics = attempt ?? AppAnalytics.begin(.inputSubmit, [.conversationState: "new",
            .attachmentCount: String(attachments.count)])
        var analyticsAccepted = false
        defer { analytics.record(stage: "local_result", outcome: analyticsAccepted ? "accepted" : "blocked") }
        commandStore.saveDraft(
            RemoteDraft(deviceId: device.deviceId, sessionKey: "__new__", text: text, updatedAt: Date()),
            scope: context.scope, completion: nil
        )
        let selectionEnabled = supportsAgentSelection(on: device)
        let selectedId = selectedAgentIds[device.deviceId]
        if selectedId != nil && selectedId != "main" && !selectionEnabled {
            errorMessage = L10n.source("Agent 选择能力暂不可用，请刷新后重试。")
            return false
        }
        if selectedId != nil && selectedId != "main" && selectedAgent(on: device) == nil {
            errorMessage = agentCatalogs[device.deviceId]?.syncStatus == "ready"
                ? L10n.source("电脑尚未同步所选 Agent 的新建任务配置。请在电脑端确认该 Agent 可用并完成同步后重试。")
                : L10n.source("Agent 目录尚未同步完成，请稍后重试。")
            refreshAgents(on: device)
            return false
        }
        let agent = selectionEnabled ? selectedAgent(on: device) : nil
        if agent != nil && agent?.canCreate != true {
            errorMessage = L10n.source("所选 Agent 当前不可用于新任务。")
            return false
        }
        if usesInputV2(on: device, purpose: .createSession) {
            guard let agent = agent else {
                errorMessage = L10n.source("Agent 目录仍在同步，请稍后再试。")
                refreshAgents(on: device)
                return false
            }
            guard effectiveCreateModel(on: device) != nil else {
                errorMessage = L10n.source("请选择模型后再发送。")
                onError?(errorMessage ?? L10n.source("请选择模型后再发送。"))
                return false
            }
            if !attachments.isEmpty && !supportsAttachmentUpload(on: device, purpose: .createSession) {
                logAttachmentUploadGateRejection(on: device, purpose: .createSession)
                errorMessage = L10n.source("当前环境尚未开启附件上传，请保留附件稍后重试。")
                onError?(errorMessage ?? L10n.source("附件上传暂不可用。"))
                return false
            }
            if let message = attachmentLimitError(attachments, on: device) {
                errorMessage = message
                onError?(message)
                return false
            }
            if attachments.contains(where: { $0.intent == .image }),
               effectiveCreateModel(on: device)?.inputCapabilities.image != true {
                let modelName = effectiveCreateModel(on: device)?.displayName ?? L10n.source("当前模型")
                os_log("Remote image input rejected locally; purpose=create_session model=%{public}@ supports_image=false",
                       log: AppLog.remote, type: .error, modelName)
                errorMessage = L10n.source("%@ 不支持图片输入，请更换为标有“可读图”的模型或移除图片。", modelName)
                onError?(errorMessage ?? L10n.source("当前模型不支持图片输入。"))
                return false
            }
            prepareAndCreateSession(text: text, device: device, agent: agent, initialPermissionPreset: initialPermissionPreset, context: context,
                                    attachments: attachments,
                                    maxTextBytes: capabilities.limits.maxTextBytes,
                                    onAccepted: onAccepted, onError: onError)
            analyticsAccepted = true
            return true
        }
        if !attachments.isEmpty {
            errorMessage = L10n.source("当前电脑仅支持旧版文本输入，无法发送附件。")
            onError?(errorMessage ?? L10n.source("附件上传暂不可用。"))
            return false
        }
        var request = RemoteCommandRequest.createSession(
            deviceId: device.deviceId, text: text,
            agentId: agent?.agentId, expectedAgentVersion: agent?.version,
            expiresAt: serverClock.expiration(for: .createSession)
        )
        request.initialPermissionPreset = initialPermissionPreset
        trackSettingsCommand(request, agentID: agent?.agentId ?? "main")
        showOptimisticSession(text: text, attachmentCount: attachments.count, device: device, agent: agent)
        submit(request, context: context, maxTextBytes: capabilities.limits.maxTextBytes,
               completion: { [weak self] value in
            guard let self = self else { return }
            if value.status == .rejected || value.status == .expired {
                let message = value.response?.error?.message
                    ?? L10n.source("新任务未能执行，请检查电脑状态后重试。")
                self.errorMessage = message
                self.dismissOptimisticSession()
                onError?(message)
                return
            }
            guard let response = value.response, let sessionId = response.sessionId else {
                if !value.status.isTerminal {
                    self.bindOptimisticCreateCommand(value.commandId, deviceId: device.deviceId)
                    onAccepted?(value)
                    return
                }
                let message = L10n.source("服务端未返回会话信息，请稍后重试。")
                self.errorMessage = message
                self.dismissOptimisticSession()
                onError?(message)
                return
            }
            if let expectedAgentId = agent?.agentId,
               let executionTarget = response.executionTarget,
               executionTarget.agentId != expectedAgentId {
                let message = L10n.source("服务端确认的执行 Agent 与所选不一致，请核对任务状态。")
                self.errorMessage = message
                self.dismissOptimisticSession()
                onError?(message)
                return
            }
            self.showTemporarySession(command: value, device: device, sessionId: sessionId)
            onAccepted?(value)
        }, failure: { [weak self] message in
            self?.dismissOptimisticSession()
            onError?(message)
        })
        analyticsAccepted = true
        return true
    }

    private func attachmentLimitError(
        _ attachments: [RemoteUploadAttachment], on device: RemoteDesktopDevice
    ) -> String? {
        guard !attachments.isEmpty,
              let limits = inputCapabilitiesByDevice[device.deviceId]?.limits else { return nil }
        let attachmentLimits = limits.attachments
        let countLimit = min(limits.maxAttachments, attachmentLimits?.maxCount ?? Int.max)
        guard attachments.count <= countLimit else {
            return L10n.source("附件数量超过当前电脑允许的上限。")
        }
        let total = attachments.reduce(Int64(0)) { $0 + $1.sizeBytes }
        if let value = attachmentLimits?.maxTotalUploadBytes,
           let maximum = Int64(value), total > maximum {
            return L10n.source("附件总大小超过当前电脑允许的上限。")
        }
        if let value = attachmentLimits?.maxFileBytes,
           let maximum = Int64(value), attachments.contains(where: { $0.sizeBytes > maximum }) {
            return L10n.source("单个附件大小超过当前电脑允许的上限。")
        }
        let images = attachments.filter { $0.intent == .image }
        if let allowed = attachmentLimits?.supportedImageMimeTypes, !allowed.isEmpty,
           images.contains(where: { !allowed.contains($0.mimeType) }) {
            return L10n.source("所选图片格式不受当前电脑支持。")
        }
        if let value = attachmentLimits?.maxImageFrameBytes,
           let maximum = Int64(value) {
            let encodedBytes = images.reduce(Int64(0)) { $0 + 4 * (($1.sizeBytes + 2) / 3) }
            if encodedBytes > maximum {
                return L10n.source("图片总大小超过当前电脑允许的上限。")
            }
        }
        return nil
    }

    private func makeRecoveryAttachments(
        _ attachments: [RemoteUploadAttachment]
    ) throws -> ([RemoteUploadAttachment], [RemoteInputRecoveryAttachment]) {
        var staged: [RemoteUploadAttachment] = []
        do {
            for attachment in attachments {
                let value = try attachment.stagedForRecovery()
                staged.append(value)
            }
            return (staged, try staged.map { try RemoteInputRecoveryAttachment(attachment: $0) })
        } catch {
            staged.forEach { stagedAttachment in
                if !attachments.contains(stagedAttachment) { stagedAttachment.cleanup() }
            }
            throw error
        }
    }

    private func request(
        _ request: RemoteInputPreparationRequest,
        replacingAttachments attachments: [RemotePreparationAttachment]
    ) -> RemoteInputPreparationRequest {
        RemoteInputPreparationRequest(
            preparationId: request.preparationId,
            inputSchemaVersion: request.inputSchemaVersion,
            purpose: request.purpose,
            draftId: request.draftId,
            sessionId: request.sessionId,
            expectedControlVersion: request.expectedControlVersion,
            expectedInputVersion: request.expectedInputVersion,
            input: RemotePreparationInput(
                text: request.input.text,
                agent: request.input.agent,
                model: request.input.model,
                options: request.input.options,
                attachments: attachments
            )
        )
    }

    private func saveRecovery(
        _ record: RemoteInputRecoveryRecord,
        context: Context,
        completion: ((Bool) -> Void)? = nil
    ) {
        recoveryRecord = record
        recoveryStore.saveInputRecovery(record, scope: context.scope) { [weak self] result in
            guard let self = self, self.context?.scope == context.scope else { return }
            switch result {
            case .success: completion?(true)
            case .failure:
                self.errorMessage = L10n.source("无法保存输入恢复状态，请稍后重试。")
                completion?(false)
            }
        }
    }

    private func uploadRecoveryAttachments(
        _ record: RemoteInputRecoveryRecord,
        staged: [RemoteUploadAttachment],
        context: Context,
        progress: @escaping (Int64, Int64) -> Void,
        completion: @escaping (Result<RemoteInputRecoveryRecord, Error>) -> Void
    ) {
        recoveryRecord = record
        service.uploadInputAttachments(
            deviceId: record.deviceId, draftId: record.draftId,
            attachments: staged, recovery: record.attachments,
            user: context.user, localDevice: context.localDevice,
            progress: progress,
            checkpoint: { [weak self] index, policyVersion, asset in
                guard let self = self, var current = self.recoveryRecord,
                      current.draftId == record.draftId,
                      current.attachments.indices.contains(index) else { return }
                current.attachments[index].policyVersion = policyVersion
                current.attachments[index].asset = asset
                current.updatedAt = Date()
                self.saveRecovery(current, context: context)
            },
            completion: { [weak self] result in
                guard let self = self, self.context?.scope == context.scope else { return }
                switch result {
                case .failure(let error):
                    self.publishRecoveryPrompt(
                        record: self.recoveryRecord ?? record,
                        message: L10n.source("附件上传未完成，可稍后从已确认分片继续。"),
                        canContinue: true
                    )
                    completion(.failure(error))
                case .success(let uploaded):
                    var current = self.recoveryRecord ?? record
                    current.request = self.request(current.request, replacingAttachments: uploaded)
                    current.updatedAt = Date()
                    self.saveRecovery(current, context: context) { saved in
                        if saved { completion(.success(current)) }
                        else { completion(.failure(RemoteStoreError.unavailable)) }
                    }
                }
            }
        )
    }

    private func publishRecoveryPrompt(
        record: RemoteInputRecoveryRecord, message: String, canContinue: Bool
    ) {
        guard canContinue else {
            if let context = context {
                errorMessage = message
                if record.command == nil { retainRejectedDraft(record, context: context) }
                else {
                    recoveryRecord = record
                    inputRecoveryPrompt = InputRecoveryPrompt(id: record.draftId,
                        title: L10n.source("结果待核对"), message: message, canContinue: false)
                }
            }
            else {
                recoveryRecord = nil
                inputRecoveryPrompt = nil
            }
            return
        }
        recoveryRecord = record
        inputRecoveryPrompt = InputRecoveryPrompt(
            id: record.draftId,
            title: record.isCreateSession
                ? L10n.source("恢复未完成的新任务")
                : L10n.source("恢复未发送的消息"),
            message: message,
            canContinue: canContinue
        )
    }

    private func clearRecovery(_ record: RemoteInputRecoveryRecord, context: Context) {
        recoveryStore.deleteInputRecovery(
            draftId: record.draftId, scope: context.scope, cleanupFiles: true
        )
        if recoveryRecord?.draftId == record.draftId {
            recoveryRecord = nil
            inputRecoveryPrompt = nil
        }
        inputPreparationStatus = nil
        isSubmittingCommand = false
    }

    private func validateRecoverySelection(
        _ record: RemoteInputRecoveryRecord, device: RemoteDesktopDevice
    ) -> Bool {
        let purpose: RemoteCommandType = record.isCreateSession ? .createSession : .sendMessage
        guard usesInputV2(on: device, purpose: purpose) else { return false }
        if record.request.input.model.mode == .selected {
            guard let modelRef = record.request.input.model.modelRef,
                  let version = record.request.input.model.expectedVersion,
                  availableModels(on: device).contains(where: {
                      $0.modelRef == modelRef && $0.version == version
                  }) else { return false }
        }
        if let agent = record.request.input.agent {
            guard agentCatalogs[device.deviceId]?.items.contains(where: {
                $0.agentId == agent.agentId && $0.version == agent.expectedVersion && $0.enabled
            }) == true else { return false }
        }
        return true
    }

    private func createRecoveredPreparation(
        _ record: RemoteInputRecoveryRecord,
        device: RemoteDesktopDevice,
        context: Context
    ) {
        isSubmittingCommand = true
        inputRecoveryPrompt = nil
        inputPreparationStatus = L10n.source("正在核对输入准备")
        service.createInputPreparation(
            deviceId: device.deviceId, request: record.request,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.context?.scope == context.scope else { return }
            self.isSubmittingCommand = false
            self.inputPreparationStatus = nil
            switch result {
            case .failure(let error):
                self.errorMessage = Self.message(for: error)
                if let conflict = RemoteCatalogConflict.resolve(error) {
                    self.refreshAfterCatalogConflict(conflict, deviceId: record.deviceId)
                    self.retainRejectedDraft(record, context: context)
                    return
                }
                if case RemoteAPIError.server(_, 47004, _, _) = error {
                    self.retainRejectedDraft(record, context: context)
                    return
                }
                self.publishRecoveryPrompt(
                    record: self.recoveryRecord ?? record,
                    message: L10n.source("输入准备状态尚未确认，可再次核对。"),
                    canContinue: true
                )
            case .success(let receipt):
                self.savePreparationReceipt(
                    receipt, draftId: record.draftId, context: context
                ) { saved in
                    guard saved, let current = self.recoveryRecord else { return }
                    self.publishPromptForRecoveredReceipt(receipt, record: current)
                }
            }
        }
    }

    private func publishPromptForRecoveredReceipt(
        _ receipt: RemoteInputPreparationReceipt,
        record: RemoteInputRecoveryRecord
    ) {
        switch receipt.status {
        case "ready" where receipt.inputDigest?.isEmpty == false:
            publishRecoveryPrompt(
                record: record,
                message: L10n.source("附件和输入已准备完成。确认后才会启动任务。"),
                canContinue: true
            )
        case "accepted", "preparing":
            publishRecoveryPrompt(
                record: record,
                message: L10n.source("电脑仍在准备输入；这里只核对状态，不会自动启动任务。"),
                canContinue: true
            )
        case "bound":
            publishRecoveryPrompt(
                record: record,
                message: L10n.source("输入已绑定原 commandId，正在核对原命令。"),
                canContinue: record.command != nil
            )
            reconcilePendingCommands(resetBackoff: true)
        default:
            publishRecoveryPrompt(
                record: record,
                message: Self.preparationFailureMessage(receipt.reason),
                canContinue: false
            )
        }
    }

    private func submitReadyRecovery(
        _ record: RemoteInputRecoveryRecord,
        receipt: RemoteInputPreparationReceipt,
        device: RemoteDesktopDevice,
        context: Context
    ) {
        guard let digest = receipt.inputDigest else { return }
        var command: RemoteCommandRequest
        if record.isCreateSession {
            command = .preparedCreateSession(
                deviceId: record.deviceId, preparationId: receipt.preparationId,
                inputDigest: digest, expiresAt: serverClock.expiration(for: .createSession)
            )
            command.initialPermissionPreset = record.initialPermissionPreset
        } else {
            guard let sessionId = record.request.sessionId,
                  let controlVersion = record.request.expectedControlVersion,
                  let inputVersion = record.request.expectedInputVersion else {
                publishRecoveryPrompt(
                    record: record,
                    message: L10n.source("原会话版本信息不完整，请重新发送。"),
                    canContinue: false
                )
                return
            }
            command = .preparedSendMessage(
                deviceId: record.deviceId, sessionId: sessionId,
                controlVersion: controlVersion, inputVersion: inputVersion,
                preparationId: receipt.preparationId, inputDigest: digest,
                expiresAt: serverClock.expiration(for: .sendMessage)
            )
        }
        submitRecoveredCommand(
            command, draftId: record.draftId, context: context,
            maxTextBytes: inputCapabilitiesByDevice[device.deviceId]?.limits.maxTextBytes
                ?? capabilities?.limits.maxTextBytes ?? 0,
            completion: { [weak self] value in
                guard let self = self else { return }
                if record.isCreateSession,
                   let sessionId = value.response?.sessionId {
                    self.showTemporarySession(command: value, device: device, sessionId: sessionId)
                } else if let sessionId = record.request.sessionId,
                          self.activeSessionId == sessionId {
                    self.scheduleDetailRefresh(after: 1)
                }
            }
        )
    }

    private func restoreInputRecoveries(context: Context) {
        guard restoredRecoveryScope != context.scope else { return }
        rejectedDrafts = []
        restoredRecoveryScope = context.scope
        recoveryGeneration += 1
        let generation = recoveryGeneration
        recoveryStore.loadInputRecoveries(scope: context.scope) { [weak self] result in
            guard let self = self, self.isActive, self.recoveryGeneration == generation,
                  self.context?.scope == context.scope else { return }
            guard case .success(let records) = result else { return }
            self.rejectedDrafts = records.filter { $0.draftOnly == true }
            guard let record = records.first(where: { $0.draftOnly != true }),
                  self.recoveryRecord == nil || self.recoveryRecord?.draftId == record.draftId else { return }
            self.recoveryRecord = record
            guard let commandId = record.commandId else {
                self.reconcileRecoveredAssets(record, index: 0, context: context, generation: generation)
                return
            }
            // The app may have stopped after persisting a local rejection but before
            // converting its input into a draft. The command journal wins in that gap.
            self.commandStore.loadCommand(commandId: commandId, scope: context.scope) { [weak self] result in
                guard let self, self.isActive, self.recoveryGeneration == generation,
                      self.context?.scope == context.scope, self.recoveryRecord?.draftId == record.draftId else { return }
                if case .success(let command?) = result, command.request == record.command {
                    switch command.status {
                    case .rejected, .expired:
                        self.retainRejectedDraft(record, context: context)
                        return
                    case .applied where command.response != nil:
                        self.clearRecovery(record, context: context)
                        return
                    case .queuedLocal where command.firstSubmittedAt == nil && command.response == nil:
                        if let deadline = RemoteCommandDate.date(command.request.expiresAt),
                           deadline <= Date().addingTimeInterval(self.serverClock.offset) {
                            self.retainRejectedDraft(record, context: context)
                            return
                        }
                        self.publishRecoveryPrompt(record: record, message: L10n.text("remote.command.neverSubmitted"),
                                                   canContinue: true)
                        return
                    default: break
                    }
                }
                // A command ID is enough to check a receipt. Stale or missing
                // attachments must not force a second upload or block that check.
                self.reconcileRecoveredPreparation(record, context: context, generation: generation)
            }
        }
    }

    private func reconcileRecoveredAssets(
        _ record: RemoteInputRecoveryRecord,
        index: Int,
        context: Context,
        generation: Int
    ) {
        guard recoveryGeneration == generation, context.scope == self.context?.scope else { return }
        guard index < record.attachments.count else {
            var updated = record
            let ready = updated.attachments.compactMap { attachment -> RemotePreparationAttachment? in
                guard let asset = attachment.asset, asset.status == "ready" else { return nil }
                return RemotePreparationAttachment(
                    assetId: asset.assetId, version: asset.version, intent: attachment.intent
                )
            }
            if ready.count == updated.attachments.count,
               updated.request.input.attachments != ready {
                updated.request = request(updated.request, replacingAttachments: ready)
                updated.updatedAt = Date()
                saveRecovery(updated, context: context) { [weak self] saved in
                    if saved { self?.reconcileRecoveredPreparation(updated, context: context, generation: generation) }
                }
            } else {
                reconcileRecoveredPreparation(updated, context: context, generation: generation)
            }
            return
        }
        guard let assetId = record.attachments[index].asset?.assetId else {
            reconcileRecoveredAssets(record, index: index + 1, context: context, generation: generation)
            return
        }
        service.fetchInputAsset(
            assetId: assetId, user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.recoveryGeneration == generation,
                  self.context?.scope == context.scope else { return }
            var updated = record
            if case .success(let asset) = result,
               asset.assetId == assetId,
               asset.sha256 == updated.attachments[index].sha256,
               asset.sizeBytes == updated.attachments[index].sizeBytes {
                updated.attachments[index].asset = asset
                updated.updatedAt = Date()
                self.saveRecovery(updated, context: context)
            }
            self.reconcileRecoveredAssets(
                updated, index: index + 1, context: context, generation: generation
            )
        }
    }

    private func reconcileRecoveredPreparation(
        _ record: RemoteInputRecoveryRecord,
        context: Context,
        generation: Int
    ) {
        guard recoveryGeneration == generation else { return }
        if record.command != nil {
            publishRecoveryPrompt(
                record: record,
                message: L10n.text("remote.command.checkOriginal"),
                canContinue: true
            )
            reconcilePendingCommands(resetBackoff: true)
            return
        }
        service.fetchInputPreparation(
            preparationId: record.request.preparationId,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.recoveryGeneration == generation,
                  self.context?.scope == context.scope else { return }
            switch result {
            case .success(let receipt):
                self.savePreparationReceipt(
                    receipt, draftId: record.draftId, context: context
                ) { saved in
                    guard saved, let current = self.recoveryRecord else { return }
                    self.publishPromptForRecoveredReceipt(receipt, record: current)
                }
            case .failure(let error):
                let attachmentsReady = record.attachments.allSatisfy { $0.asset?.status == "ready" }
                let isMissing: Bool
                if case let RemoteAPIError.server(status, _, _, _) = error {
                    isMissing = status == 404
                } else { isMissing = false }
                self.publishRecoveryPrompt(
                    record: record,
                    message: isMissing
                        ? (attachmentsReady
                            ? L10n.source("输入尚未创建；确认后将复用原 preparationId。")
                            : L10n.source("附件上传未完成；确认后将复用原 uploadRequestId 续传。"))
                        : L10n.source("暂时无法核对恢复状态，请稍后重试。"),
                    canContinue: isMissing
                )
            }
        }
    }

    private func prepareAndCreateSession(
        text: String, device: RemoteDesktopDevice, agent: RemoteAgentCatalogItem?,
        initialPermissionPreset: RemotePermissionPreset?,
        context: Context, attachments: [RemoteUploadAttachment], maxTextBytes: Int,
        onAccepted: ((RemotePendingCommand) -> Void)?, onError: ((String) -> Void)?
    ) {
        guard let input = inputCapabilitiesByDevice[device.deviceId], text.utf8.count <= input.limits.maxTextBytes else {
            let message = L10n.source("输入内容过长，请精简后重试。")
            errorMessage = message; onError?(message); return
        }
        let modelKey = selectedCreateModelKey(on: device)
        guard let resolution = effectiveCreateModelResolution(on: device) else {
            let message = modelKey == "__inherit_agent__"
                ? L10n.source("当前 Agent 没有可用的默认模型，请先选择一个模型。")
                : RemoteInputSelectionError.modelUnavailable.localizedDescription
            errorMessage = message; onError?(message)
            if modelKey != "__inherit_agent__" {
                refreshInputMetadata(on: device)
            }
            return
        }
        let selection: (model: RemotePreparationModel, thinking: String?)
        do {
            selection = try RemoteInputModelSelection.createPreparation(
                resolution: resolution,
                selectedThinking: selectedCreateThinking[device.deviceId],
                models: availableModels(on: device)
            )
        } catch {
            errorMessage = error.localizedDescription
            onError?(error.localizedDescription)
            refreshInputMetadata(on: device)
            return
        }
        let draftId = UUID().uuidString.lowercased()
        let staged: [RemoteUploadAttachment]
        let recoveryAttachments: [RemoteInputRecoveryAttachment]
        do { (staged, recoveryAttachments) = try makeRecoveryAttachments(attachments) }
        catch {
            let message = L10n.source("无法保存附件恢复副本，请重新选择附件。")
            errorMessage = message; onError?(message); return
        }
        let request = RemoteInputPreparationRequest(
            preparationId: UUID().uuidString.lowercased(), inputSchemaVersion: 2,
            purpose: "create_session", draftId: draftId,
            sessionId: nil, expectedControlVersion: nil, expectedInputVersion: nil,
            input: RemotePreparationInput(
                text: text,
                agent: agent.map { RemotePreparationAgent(agentId: $0.agentId, expectedVersion: $0.version) },
                model: selection.model, options: RemotePreparationOptions(thinkingLevel: selection.thinking), attachments: []
            )
        )
        let record = RemoteInputRecoveryRecord(
            draftId: draftId, deviceId: device.deviceId, sessionKey: "__new__",
            request: request, attachments: recoveryAttachments,
            preparation: nil, command: nil, initialPermissionPreset: initialPermissionPreset, updatedAt: Date()
        )
        showOptimisticSession(text: text, attachmentCount: attachments.count, device: device, agent: agent)
        let fail: (String) -> Void = { [weak self] message in
            self?.dismissOptimisticSession()
            onError?(message)
        }
        isSubmittingCommand = true
        saveRecovery(record, context: context) { [weak self] saved in
            guard let self = self else { return }
            guard saved else {
                self.isSubmittingCommand = false
                fail(L10n.source("无法保存输入恢复状态，请稍后重试。"))
                return
            }
            guard !staged.isEmpty else {
                self.beginCreatePreparation(
                    request, initialPermissionPreset: initialPermissionPreset, device: device, context: context, recoveryDraftId: draftId,
                    maxTextBytes: maxTextBytes, onAccepted: onAccepted, onError: fail
                )
                return
            }
            self.inputPreparationStatus = L10n.source("上传附件 %lld%%", 0)
            os_log("Remote input attachment upload started; count=%{public}d", log: AppLog.remote,
                   type: .info, staged.count)
            self.uploadRecoveryAttachments(
                record, staged: staged, context: context,
                progress: { [weak self] completed, total in
                    guard total > 0 else { return }
                    self?.inputPreparationStatus = L10n.source(
                        "上传附件 %lld%%",
                        min(100, Int(completed * 100 / total))
                    )
                }, completion: { [weak self] result in
                    guard let self = self else { return }
                    switch result {
                    case .failure(let error):
                        self.isSubmittingCommand = false
                        self.inputPreparationStatus = nil
                        let message = Self.message(for: error)
                        self.errorMessage = message; fail(message)
                    case .success(let uploadedRecord):
                        self.beginCreatePreparation(
                            uploadedRecord.request, initialPermissionPreset: initialPermissionPreset, device: device, context: context,
                            recoveryDraftId: draftId, maxTextBytes: maxTextBytes,
                            onAccepted: onAccepted, onError: fail
                        )
                    }
                }
            )
        }
    }

    private func beginCreatePreparation(
        _ request: RemoteInputPreparationRequest, initialPermissionPreset: RemotePermissionPreset?, device: RemoteDesktopDevice, context: Context,
        recoveryDraftId: String,
        maxTextBytes: Int, onAccepted: ((RemotePendingCommand) -> Void)?,
        onError: ((String) -> Void)?
    ) {
        beginPreparation(request, device: device, context: context, recoveryDraftId: recoveryDraftId) { [weak self] receipt in
            guard let self = self, let digest = receipt.inputDigest else { return }
            var command = RemoteCommandRequest.preparedCreateSession(
                deviceId: device.deviceId, preparationId: receipt.preparationId,
                inputDigest: digest, expiresAt: self.serverClock.expiration(for: .createSession)
            )
            command.initialPermissionPreset = initialPermissionPreset
            self.trackSettingsCommand(command, agentID: request.input.agent?.agentId ?? "main")
            self.submitRecoveredCommand(command, draftId: recoveryDraftId, context: context,
                                        maxTextBytes: maxTextBytes, completion: { [weak self] value in
                guard let self = self else { return }
                if value.status == .rejected || value.status == .expired {
                    let message = Self.commandFailureMessage(
                        value.response?.error,
                        fallback: L10n.source("新任务未能执行，请检查电脑状态后重试。")
                    )
                    self.errorMessage = message; onError?(message); return
                }
                if let sessionId = value.response?.sessionId {
                    self.showTemporarySession(command: value, device: device, sessionId: sessionId)
                } else if !value.status.isTerminal {
                    self.bindOptimisticCreateCommand(value.commandId, deviceId: device.deviceId)
                }
                onAccepted?(value)
            }, failure: onError)
        } onFailure: { [weak self] message in
            self?.errorMessage = message
            onError?(message)
        }
    }

    private func prepareAndSendMessage(
        text: String, session: RemoteSessionSummary, device: RemoteDesktopDevice,
        inputVersion: String, context: Context, attachments: [RemoteUploadAttachment],
        maxTextBytes: Int,
        onCommandCreated: ((String) -> Void)? = nil,
        onAccepted: ((RemotePendingCommand) -> Void)?,
        onError: ((String) -> Void)?
    ) {
        guard let input = inputCapabilitiesByDevice[device.deviceId], text.utf8.count <= input.limits.maxTextBytes else {
            attachments.forEach { $0.cleanup() }
            let message = L10n.source("输入内容过长，请精简后重试。")
            errorMessage = message
            onError?(message)
            return
        }
        let key = selectedSessionModelKey(sessionId: session.sessionId)
        let selection: (model: RemotePreparationModel, thinking: String?)
        do {
            selection = try RemoteInputModelSelection.preparation(
                selectedKey: key, create: false, thinking: selectedSessionThinking[session.sessionId],
                models: availableModels(on: device)
            )
        } catch {
            errorMessage = error.localizedDescription
            onError?(error.localizedDescription)
            refreshInputMetadata(on: device)
            return
        }
        let draftId = UUID().uuidString.lowercased()
        let staged: [RemoteUploadAttachment]
        let recoveryAttachments: [RemoteInputRecoveryAttachment]
        do { (staged, recoveryAttachments) = try makeRecoveryAttachments(attachments) }
        catch {
            let message = L10n.source("无法保存附件恢复副本，请重新选择附件。")
            errorMessage = message; onError?(message); return
        }
        let request = RemoteInputPreparationRequest(
            preparationId: UUID().uuidString.lowercased(), inputSchemaVersion: 2,
            purpose: "send_message", draftId: draftId,
            sessionId: session.sessionId, expectedControlVersion: session.controlVersion,
            expectedInputVersion: inputVersion,
            input: RemotePreparationInput(
                text: text, agent: nil,
                model: selection.model,
                options: RemotePreparationOptions(thinkingLevel: selection.thinking), attachments: []
            )
        )
        let record = RemoteInputRecoveryRecord(
            draftId: draftId, deviceId: device.deviceId, sessionKey: session.sessionId,
            request: request, attachments: recoveryAttachments,
            preparation: nil, command: nil, updatedAt: Date()
        )
        sessionModelDraftSubmissions.begin(request)
        let begin: (RemoteInputRecoveryRecord) -> Void = { [weak self] current in
            guard let self = self else { return }
            self.beginPreparation(
                current.request, device: device, context: context,
                recoveryDraftId: draftId
            ) { [weak self] receipt in
                guard let self = self, let digest = receipt.inputDigest else { return }
                let command = RemoteCommandRequest.preparedSendMessage(
                    deviceId: session.deviceId, sessionId: session.sessionId,
                    controlVersion: session.controlVersion, inputVersion: inputVersion,
                    preparationId: receipt.preparationId, inputDigest: digest,
                    expiresAt: self.serverClock.expiration(for: .sendMessage)
                )
                onCommandCreated?(command.commandId)
                self.submitRecoveredCommand(
                    command, draftId: draftId, context: context, maxTextBytes: maxTextBytes,
                    completion: { [weak self] value in
                    guard let self = self else { return }
                    if value.status == .rejected || value.status == .expired {
                        if Self.isInputVersionConflict(value.response?.error) {
                            self.syncRejectedInput(current.request, deviceId: device.deviceId)
                        }
                        let message = Self.commandFailureMessage(
                            value.response?.error,
                            fallback: L10n.source("消息未能发送，请检查电脑状态后重试。")
                        )
                        if self.inputVersionConflict == nil { self.errorMessage = message }
                        onError?(message)
                        return
                    }
                    self.refreshAfterMessageReceipt(value, sessionId: session.sessionId)
                    onAccepted?(value)
                }, failure: onError)
            } onFailure: { [weak self] message in
                if self?.inputVersionConflict == nil {
                    self?.errorMessage = message
                    self?.detailCommandErrors.send(message)
                }
                onError?(message)
            }
        }
        isSubmittingCommand = true
        saveRecovery(record, context: context) { [weak self] saved in
            guard let self = self else { return }
            guard saved else {
                self.isSubmittingCommand = false
                onError?(L10n.source("无法保存输入恢复状态，请稍后重试。"))
                return
            }
            guard !staged.isEmpty else { begin(record); return }
            self.inputPreparationStatus = L10n.source("上传附件 %lld%%", 0)
            os_log("Remote message attachment upload started; count=%{public}d", log: AppLog.remote,
                   type: .info, staged.count)
            self.uploadRecoveryAttachments(
                record, staged: staged, context: context,
                progress: { [weak self] completed, total in
                    guard total > 0 else { return }
                    self?.inputPreparationStatus = L10n.source(
                        "上传附件 %lld%%",
                        min(100, Int(completed * 100 / total))
                    )
                }, completion: { [weak self] result in
                    guard let self = self else { return }
                    switch result {
                    case .success(let current): begin(current)
                    case .failure(let error):
                        self.isSubmittingCommand = false
                        self.inputPreparationStatus = nil
                        let message = Self.message(for: error)
                        self.errorMessage = message
                        self.detailCommandErrors.send(message)
                        onError?(message)
                    }
                }
            )
        }
    }

    private func beginPreparation(
        _ request: RemoteInputPreparationRequest, device: RemoteDesktopDevice, context: Context,
        recoveryDraftId: String,
        onReady: @escaping (RemoteInputPreparationReceipt) -> Void,
        onFailure: @escaping (String) -> Void
    ) {
        let generation = preparationLifecycle.begin(request.preparationId)
        isSubmittingCommand = true
        inputPreparationStatus = L10n.source("正在准备输入")
        schedulePreparationTimeout(
            request.preparationId, generation: generation, context: context,
            recoveryDraftId: recoveryDraftId, onFailure: onFailure
        )
        os_log("Remote input preparation started; purpose=%{public}@", log: AppLog.remote,
               type: .info, request.purpose)
        service.createInputPreparation(deviceId: device.deviceId, request: request,
                                       user: context.user, localDevice: context.localDevice) { [weak self] result in
            guard let self = self, self.preparationLifecycle.isCurrent(generation),
                  self.context?.scope == context.scope else { return }
            switch result {
            case .failure(let error):
                self.isSubmittingCommand = false
                self.inputPreparationStatus = nil
                self.preparationLifecycle.finish(generation)
                self.preparationRefreshAction = nil
                self.preparationPollScheduleGeneration += 1
                if let conflict = RemoteCatalogConflict.resolve(error) {
                    self.refreshAfterCatalogConflict(conflict, deviceId: device.deviceId)
                    if let record = self.recoveryRecord, record.draftId == recoveryDraftId {
                        self.retainRejectedDraft(record, context: context)
                    }
                } else if case let RemoteAPIError.server(_, 47004, _, details) = error {
                    if let record = self.recoveryRecord, record.draftId == recoveryDraftId {
                        self.retainRejectedDraft(record, context: context)
                    }
                    if let id = request.sessionId, id == self.activeSessionId {
                        self.scheduleDetailRefresh(after: max(1, Double(details?.retryAfterMs ?? 0) / 1_000))
                    }
                } else if let record = self.recoveryRecord, record.draftId == recoveryDraftId {
                    self.publishRecoveryPrompt(
                        record: record,
                        message: L10n.source("输入准备状态尚未确认，可稍后继续核对。"),
                        canContinue: true
                    )
                }
                onFailure(Self.message(for: error))
            case .success(let receipt):
                // Receipt persistence can be slow; account for server validity
                // before the storage callback, while keeping submission gated on it.
                self.preparationLifecycle.updateDeadline(receipt, generation: generation)
                self.savePreparationReceipt(receipt, draftId: recoveryDraftId, context: context) { saved in
                    guard self.preparationLifecycle.isCurrent(generation),
                          self.context?.scope == context.scope else { return }
                    guard saved else {
                        self.isSubmittingCommand = false
                        self.inputPreparationStatus = nil
                        self.preparationLifecycle.finish(generation)
                        self.preparationRefreshAction = nil
                        self.preparationPollScheduleGeneration += 1
                        onFailure(L10n.source("无法保存输入恢复状态，请稍后重试。"))
                        return
                    }
                    self.consumePreparation(
                        receipt, generation: generation, context: context,
                        recoveryDraftId: recoveryDraftId,
                        onReady: onReady, onFailure: onFailure
                    )
                }
            }
        }
    }

    private func savePreparationReceipt(
        _ receipt: RemoteInputPreparationReceipt,
        draftId: String,
        context: Context,
        completion: @escaping (Bool) -> Void
    ) {
        guard var record = recoveryRecord, record.draftId == draftId else {
            completion(false); return
        }
        record.preparation = receipt
        record.updatedAt = Date()
        saveRecovery(record, context: context, completion: completion)
    }

    private func consumePreparation(
        _ receipt: RemoteInputPreparationReceipt, generation: Int, context: Context,
        recoveryDraftId: String,
        onReady: @escaping (RemoteInputPreparationReceipt) -> Void,
        onFailure: @escaping (String) -> Void
    ) {
        guard preparationLifecycle.isCurrent(generation) else { return }
        inputPreparationStatus = L10n.source("正在准备输入")
        serverClock.update(serverTime: receipt.serverTime)
        os_log("Remote input preparation updated; status=%{public}@ version=%{public}@ reason=%{public}@",
               log: AppLog.remote, type: .info,
               receipt.status, receipt.statusVersion, receipt.reason ?? "none")
        if receipt.status == "ready", receipt.inputDigest?.isEmpty == false {
            guard preparationLifecycle.finish(generation) else { return }
            inputPreparationStatus = nil
            preparationRefreshAction = nil
            preparationPollScheduleGeneration += 1
            onReady(receipt)
            return
        }
        if receipt.isTerminalFailure || receipt.status == "bound" {
            guard preparationLifecycle.finish(generation) else { return }
            isSubmittingCommand = false
            inputPreparationStatus = nil
            preparationRefreshAction = nil
            preparationPollScheduleGeneration += 1
            if let record = recoveryRecord, record.draftId == recoveryDraftId {
                if receipt.isTerminalFailure, let conflict = RemoteCatalogConflict.resolve(code: nil, reason: receipt.reason) {
                    refreshAfterCatalogConflict(conflict, deviceId: record.deviceId)
                    retainRejectedDraft(record, context: context)
                    onFailure(conflict.message)
                    return
                }
                if receipt.isTerminalFailure, receipt.reason == RemoteInputPreparationFailure.versionConflict {
                    syncRejectedInput(record.request, deviceId: record.deviceId)
                }
                publishRecoveryPrompt(
                    record: record,
                    message: receipt.status == "bound"
                        ? L10n.source("输入已绑定原命令，正在核对命令状态。")
                        : Self.preparationFailureMessage(receipt.reason),
                    canContinue: receipt.status == "bound"
                )
            }
            onFailure(Self.preparationFailureMessage(receipt.reason))
            return
        }
        preparationRefreshAction = { [weak self] in
            self?.schedulePreparationPoll(
                receipt.preparationId, generation: generation, context: context,
                recoveryDraftId: recoveryDraftId, after: 0,
                onReady: onReady, onFailure: onFailure
            )
        }
        schedulePreparationPoll(
            receipt.preparationId, generation: generation, context: context,
            recoveryDraftId: recoveryDraftId, after: 1,
            onReady: onReady, onFailure: onFailure
        )
    }

    private func schedulePreparationPoll(
        _ preparationId: String, generation: Int, context: Context,
        recoveryDraftId: String, after delay: TimeInterval,
        onReady: @escaping (RemoteInputPreparationReceipt) -> Void,
        onFailure: @escaping (String) -> Void
    ) {
        preparationPollScheduleGeneration += 1
        let scheduleGeneration = preparationPollScheduleGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self,
                  self.preparationPollScheduleGeneration == scheduleGeneration,
                  self.preparationLifecycle.isCurrent(generation),
                  self.isActive, self.context?.scope == context.scope else { return }
            self.pollPreparation(
                preparationId, generation: generation, context: context,
                recoveryDraftId: recoveryDraftId,
                onReady: onReady, onFailure: onFailure
            )
        }
    }

    private func schedulePreparationTimeout(
        _ preparationId: String, generation: Int, context: Context,
        recoveryDraftId: String, delay: TimeInterval = 30, onFailure: @escaping (String) -> Void
    ) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self, self.preparationLifecycle.isCurrent(generation),
                  self.preparationLifecycle.activeId == preparationId,
                  self.context?.scope == context.scope else { return }
            let remaining = self.preparationLifecycle.remainingWait(generation)
            if remaining > 0 {
                self.schedulePreparationTimeout(
                    preparationId, generation: generation, context: context,
                    recoveryDraftId: recoveryDraftId, delay: remaining, onFailure: onFailure
                )
                return
            }
            self.preparationLifecycle.finish(generation)
            self.preparationPollScheduleGeneration += 1
            self.preparationRefreshAction = nil
            self.inputPreparationStatus = nil
            self.isSubmittingCommand = false
            let message = L10n.source("电脑准备输入超时，草稿已保留，请稍后重试。")
            if let record = self.recoveryRecord, record.draftId == recoveryDraftId {
                self.publishRecoveryPrompt(record: record, message: message, canContinue: true)
            }
            os_log("Remote input preparation timed out", log: AppLog.remote, type: .error)
            // A local wait limit does not prove failure. Keep the preparation so
            // recovery can GET the original receipt without racing a late ready.
            onFailure(message)
        }
    }

    private func pollPreparation(
        _ preparationId: String, generation: Int, context: Context,
        recoveryDraftId: String,
        onReady: @escaping (RemoteInputPreparationReceipt) -> Void,
        onFailure: @escaping (String) -> Void
    ) {
        guard preparationLifecycle.beginPoll(generation) else { return }
        service.fetchInputPreparation(preparationId: preparationId, user: context.user,
                                      localDevice: context.localDevice) { [weak self] result in
            guard let self = self, self.preparationLifecycle.isCurrent(generation),
                  self.context?.scope == context.scope else { return }
            switch result {
            case .failure(let error):
                self.isSubmittingCommand = false
                self.inputPreparationStatus = nil
                self.preparationLifecycle.finish(generation)
                self.preparationRefreshAction = nil
                self.preparationPollScheduleGeneration += 1
                onFailure(Self.message(for: error))
            case .success(let next):
                self.preparationLifecycle.updateDeadline(next, generation: generation)
                self.savePreparationReceipt(next, draftId: recoveryDraftId, context: context) { saved in
                    guard self.preparationLifecycle.isCurrent(generation),
                          self.context?.scope == context.scope else { return }
                    self.preparationLifecycle.endPoll(generation)
                    guard saved else {
                        self.isSubmittingCommand = false
                        self.inputPreparationStatus = nil
                        self.preparationLifecycle.finish(generation)
                        self.preparationRefreshAction = nil
                        self.preparationPollScheduleGeneration += 1
                        onFailure(L10n.source("无法保存输入恢复状态，请稍后重试。"))
                        return
                    }
                    self.consumePreparation(
                        next, generation: generation, context: context,
                        recoveryDraftId: recoveryDraftId,
                        onReady: onReady, onFailure: onFailure
                    )
                }
            }
        }
    }

    func persistNewTaskDraft(deviceId: String) {
        guard let context = context else { return }
        commandStore.saveDraft(
            RemoteDraft(
                deviceId: deviceId, sessionKey: "__new__", text: newTaskText,
                updatedAt: Date()
            ),
            scope: context.scope, completion: nil
        )
    }

    /// The switcher has a newer authoritative device snapshot than the task list may have.
    @discardableResult
    func selectCreateDeviceFromSwitcher(_ device: RemoteDesktopDevice) -> Bool {
        guard isActive, let scope = context?.scope, device.hasReadAccess else { return false }
        // A selection from a newer device list invalidates reads started before the switch.
        deviceListGeneration += 1
        if let index = devices.firstIndex(where: { $0.deviceId == device.deviceId }) {
            devices[index] = device
        } else {
            devices.append(device)
        }
        deviceConnectionStatuses[device.deviceId] = device.connectionStatus
        presenceDisplay.update(devices, now: ProcessInfo.processInfo.systemUptime)
        schedulePresenceConfirmation()
        if createDraftDeviceId != device.deviceId {
            selectCreateDevice(device)
        } else {
            if let user = user {
                devicePreferences.saveSelectedDeviceId(device.deviceId, ownerKey: RemoteAuthService.ownerKey(for: user))
            }
            loadCachedAgents(on: device, scope: scope)
            refreshAgents(on: device)
            if device.connectionStatus == "online" {
                refreshInputMetadata(on: device)
            }
        }
        return true
    }

    func selectCreateDevice(_ device: RemoteDesktopDevice) {
        guard let scope = context?.scope else { return }
        if let target = settingsConversation.target, target.deviceID != device.deviceId { settingsConversation.clear() }
        os_log("Remote home execution computer selected", log: AppLog.renderer, type: .info)
        createDraftGeneration += 1
        let draftGeneration = createDraftGeneration
        if createDraftDeviceId != device.deviceId {
            if let previousDeviceId = createDraftDeviceId { persistNewTaskDraft(deviceId: previousDeviceId) }
            newTaskText = ""
        }
        createDraftDeviceId = device.deviceId
        if let user = user {
            devicePreferences.saveSelectedDeviceId(device.deviceId, ownerKey: RemoteAuthService.ownerKey(for: user))
        }
        loadCachedAgents(on: device, scope: scope)
        if selectedAgentIds[device.deviceId] == nil {
            agentStore.loadSelectedAgentId(deviceId: device.deviceId, scope: scope) { [weak self] result in
                guard let self = self, self.isActive, self.context?.scope == scope,
                      self.createDraftGeneration == draftGeneration,
                      self.createDraftDeviceId == device.deviceId,
                      self.selectedAgentIds[device.deviceId] == nil else { return }
                if case .success(let agentId?) = result {
                    self.selectedAgentIds[device.deviceId] = agentId
                }
            }
        }
        refreshAgents(on: device)
        if device.connectionStatus == "online" {
            refreshInputMetadata(on: device)
        }
        commandStore.loadDraft(
            deviceId: device.deviceId, sessionKey: "__new__",
            scope: scope
        ) { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == scope,
                  self.createDraftGeneration == draftGeneration,
                  self.createDraftDeviceId == device.deviceId, self.newTaskText.isEmpty else { return }
            if case .success(let draft) = result {
                self.newTaskText = draft?.text ?? ""
                os_log("Remote new-task draft restored; has_text=%{public}@", log: AppLog.renderer,
                       type: .debug, self.newTaskText.isEmpty ? "false" : "true")
            }
        }
    }

    func cancelCurrentRun() { stopRun(for: nil) }

    func stopRun(for expiredQuestion: RemoteQuestion?) {
        guard canStopRun(for: expiredQuestion), let context = context,
              let capabilities = capabilities, let session = detail?.session,
              let run = currentRunForControl else { return }
        if pendingCommands.values.contains(where: {
            $0.request.type == .cancelRun && $0.request.sessionId == detail?.session.sessionId
                && $0.runId == run.runId
                && RemoteRunControlResolver.stopBlocksRetry(commandStatus: $0.status, runStatus: run.status)
        }) { return }
        let request = RemoteCommandRequest.cancelRun(
            deviceId: session.deviceId, sessionId: session.sessionId,
            runId: run.runId, expiresAt: serverClock.expiration(for: .cancelRun),
            controlVersion: capabilities.capabilities.contains("history_independent_cancel_v1")
                ? session.controlVersion : nil
        )
        cancelSubmissions[session.sessionId] = run.runId
        os_log("Remote stop requested; command=%{public}@ session=%{public}@ run=%{public}@ protocol=%{public}@",
               log: AppLog.renderer, type: .info, diagnosticID(request.commandId),
               diagnosticID(session.sessionId), diagnosticID(run.runId),
               request.expectedControlVersion == nil ? "v1" : "v4")
        submit(
            request,
            context: context,
            maxTextBytes: capabilities.limits.maxTextBytes,
            completion: { [weak self] _ in
                self?.finishCancelSubmission(sessionId: session.sessionId, runId: run.runId)
            },
            failure: { [weak self] _ in
                self?.finishCancelSubmission(sessionId: session.sessionId, runId: run.runId)
            }
        )
    }

    private func finishCancelSubmission(sessionId: String, runId: String) {
        // An older stop must not clear a newer run's lock or refresh another task.
        if cancelSubmissions[sessionId] == runId {
            cancelSubmissions.removeValue(forKey: sessionId)
        }
        os_log("Remote stop submission finished; session=%{public}@ run=%{public}@ visible=%{public}@",
               log: AppLog.renderer, type: .info, diagnosticID(sessionId), diagnosticID(runId),
               activeSessionId == sessionId ? "true" : "false")
        if activeSessionId == sessionId { scheduleDetailRefresh(after: 0.2) }
    }

    func respond(to approval: RemoteApproval, decision: RemoteApprovalDecision) {
        guard detail?.approvals.contains(approval) == true, canRespond(to: approval), let context = context,
              let capabilities = capabilities, let session = detail?.session else { return }
        guard let expiresAt = approval.expiresAt.flatMap(RemoteCommandDate.date) else { return }
        let request = RemoteCommandRequest.respondToApproval(
            deviceId: session.deviceId, sessionId: session.sessionId,
            approval: approval, decision: decision,
            expiresAt: serverClock.expiration(for: .approvalResponse, noLaterThan: expiresAt)
        )
        submit(request, context: context, maxTextBytes: capabilities.limits.maxTextBytes)
    }

    func localDeadline(for question: RemoteQuestion) -> Date? {
        RemoteCommandDate.date(question.expiresAt)?.addingTimeInterval(-serverClock.offset)
    }

    func responseState(for question: RemoteQuestion, at localNow: Date = Date()) -> RemoteQuestionResponseState {
        let session = detail?.session
        let hasPendingAnswer = questionResponseLocks.contains(question.questionId) || pendingCommands.values.contains {
            $0.request.type == .questionResponse && !$0.status.isTerminal
                && $0.request.payload.questionId == question.questionId
        }
        if !hasPendingAnswer, question.resolution.phase == .idle,
           session?.run?.status == "timed_out" || !RemotePendingDecisionVisibility.isOwnedByLiveRun(question.runId, currentRun: session?.run) {
            return .expired
        }
        return .resolve(
            question: question, now: serverClock.now(localNow: localNow), networkAvailable: isNetworkAvailable,
            controlReady: isCurrentControlReady, currentRunId: session?.run?.runId,
            device: devices.first { $0.deviceId == session?.deviceId },
            serverSupportsAnswers: capabilities.map {
                $0.negotiatedProjectionVersion?.supportsQuestionResponse == true
                    && $0.capabilities.contains("question_response_v1") && $0.features.sessionControl
            },
            hasPendingAnswer: hasPendingAnswer, isSubmittingCommand: isSubmittingCommand
        )
    }

    func respond(
        to question: RemoteQuestion, action: RemoteQuestionAction,
        answers: [String: [String]]
    ) {
        guard detail?.questions.contains(question) == true,
              responseState(for: question) == .ready, let context, let capabilities,
              let session = detail?.session,
              question.accepts(action: action, answers: answers) else { return }
        os_log(
            "Remote question command prepared; action=%{public}@ item_count=%{public}d",
            log: AppLog.remote, type: .info, action.rawValue, question.questions.count
        )
        questionResponseLocks.insert(question.questionId)
        let commandExpiry = RemoteCommandDate.date(serverClock.expiration(for: .questionResponse)) ?? Date()
        let questionExpiry = RemoteCommandDate.date(question.expiresAt) ?? commandExpiry
        let request = RemoteCommandRequest.respondToQuestion(
            deviceId: session.deviceId, sessionId: session.sessionId,
            question: question, action: action, answers: answers,
            expiresAt: RemoteCommandDate.string(min(commandExpiry, questionExpiry))
        )
        let questionId = question.questionId
        let sessionId = session.sessionId
        let generation = detailGeneration
        submit(
            request, context: context, maxTextBytes: capabilities.limits.maxTextBytes,
            completion: { [weak self] command in
                guard let self = self else { return }
                if command.status == .rejected || command.status == .expired {
                    self.questionResponseLocks.remove(questionId)
                } else {
                    self.scheduleQuestionResolutionVerification(
                        questionId: questionId, sessionId: sessionId,
                        generation: generation, attempt: 0
                    )
                }
            },
            failure: { [weak self] _ in
                self?.questionResponseLocks.remove(questionId)
            }
        )
    }

    func pendingCommands(for sessionId: String) -> [RemotePendingCommand] {
        pendingCommands.values.filter {
            $0.request.type != .cancelRun
                && ($0.request.sessionId ?? $0.response?.sessionId) == sessionId
                && !commandIsRepresentedInDetail($0, sessionId: sessionId)
                && $0.commandId != optimisticCreate?.commandId
        }.sorted { $0.updatedAt < $1.updatedAt }
    }

    private func scheduleQuestionResolutionVerification(
        questionId: String, sessionId: String, generation: Int, attempt: Int
    ) {
        guard questionResponseLocks.contains(questionId), activeSessionId == sessionId,
              detailGeneration == generation else { return }
        guard attempt < 12 else {
            questionResponseLocks.remove(questionId)
            detailCommandErrors.send(L10n.source("暂未确认问题处理结果，请稍后重试"))
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self = self,
                  self.questionResponseLocks.contains(questionId),
                  self.activeSessionId == sessionId,
                  self.detailGeneration == generation else { return }
            self.rebuildSnapshot(
                sessionId: sessionId, generation: generation, resubscribe: false
            )
            self.scheduleQuestionResolutionVerification(
                questionId: questionId, sessionId: sessionId,
                generation: generation, attempt: attempt + 1
            )
        }
    }

    private func reconcileQuestionResponseLocks(with cache: RemoteSessionCache) {
        guard !questionResponseLocks.isEmpty else { return }
        let pendingIds = Set(
            cache.questions.filter(\.isPendingForDisplay).map(\.questionId)
        )
        let retained = questionResponseLocks.intersection(pendingIds)
        guard retained != questionResponseLocks else { return }
        questionResponseLocks = retained
        os_log(
            "Remote question resolution confirmed; remaining=%{public}d",
            log: AppLog.remote, type: .info, retained.count
        )
    }

    var deviceFilters: [(String, String)] {
        RemoteSessionDeviceFilters.options(devices: devices, sessions: sessions)
    }

    var canLoadMore: Bool { nextCursor != nil }
    var canLoadMoreArtifacts: Bool { artifactNextCursor != nil }

    func connectionStatus(for deviceId: String) -> String? {
        devices.first(where: { $0.deviceId == deviceId })?.connectionStatus
            ?? deviceConnectionStatuses[deviceId]
    }

    // For labels and notices only. Access, controls and cache recovery use the raw device.
    func presentationConnectionStatus(for deviceId: String) -> String? {
        guard let device = devices.first(where: { $0.deviceId == deviceId }) else {
            return deviceConnectionStatuses[deviceId]
        }
        return presenceDisplay.sessionStatus(for: device)
    }

    func desktopUnavailableReason(
        for deviceId: String,
        errorCode: Int? = nil
    ) -> RemoteSessionDesktopUnavailableReason? {
        RemoteSessionDesktopUnavailableReason.resolve(
            device: devices.first(where: { $0.deviceId == deviceId }),
            connectionStatus: connectionStatus(for: deviceId),
            errorCode: errorCode
        )
    }

    private func activeSessionSummary(for sessionId: String) -> RemoteSessionSummary? {
        if let current = detail?.session, current.sessionId == sessionId {
            return current
        }
        if let routed = routedSession, routed.sessionId == sessionId {
            return routed
        }
        if let listed = sessions.first(where: { $0.sessionId == sessionId }) {
            return listed
        }
        if let recent = recentSessions.first(where: { $0.sessionId == sessionId }) {
            return recent
        }
        for group in drawerAgentSessions.values {
            if let item = group.first(where: { $0.sessionId == sessionId }) {
                return item
            }
        }
        return nil
    }

    func attachmentImage(for block: RemoteContentBlock, messageId: String) -> UIImage? {
        guard let key = attachmentImageKey(for: block, messageId: messageId) else { return nil }
        return attachmentImageCache.object(forKey: key as NSString)
    }

    func loadAttachmentImage(
        _ block: RemoteContentBlock, sessionId: String, messageId: String
    ) {
        guard !recheckingFileAccess, block.canLoadAttachmentImage, activeSessionId == sessionId,
              let assetId = block.assetId,
              let key = attachmentImageKey(for: block, messageId: messageId),
              attachmentImageCache.object(forKey: key as NSString) == nil,
              !attachmentImageLoads.contains(key),
              attachmentImageFailures[key].map({ Date().timeIntervalSince($0) >= 30 }) ?? true,
              let context = context else { return }
        attachmentImageLoads.insert(key)
        service.fetchInputAttachmentPreview(
            assetId: assetId, sessionId: sessionId, messageId: messageId,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self else { return }
            self.attachmentImageLoads.remove(key)
            guard self.context?.scope == context.scope, self.activeSessionId == sessionId else { return }
            guard case .success(let data) = result,
                  let image = Self.previewImage(data: data) else {
                self.attachmentImageFailures[key] = Date()
                if self.attachmentImageFailures.count > 256 {
                    let cutoff = Date().addingTimeInterval(-300)
                    self.attachmentImageFailures = self.attachmentImageFailures.filter { $0.value >= cutoff }
                }
                os_log("Remote image attachment preview failed", log: AppLog.remote, type: .info)
                return
            }
            let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
            self.attachmentImageCache.setObject(image, forKey: key as NSString, cost: cost)
            self.attachmentImageFailures.removeValue(forKey: key)
            self.attachmentImageRevision &+= 1
        }
    }

    private func attachmentImageKey(for block: RemoteContentBlock, messageId: String) -> String? {
        guard let assetId = block.assetId, let scope = context?.scope, let sessionId = activeSessionId else { return nil }
        return [scope.namespaceKey, sessionId, messageId, assetId, block.version ?? block.assetVersion ?? "1"].joined(separator: "|")
    }

    private static func previewImage(data: Data, maxPixels: Int = 2_048) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options),
              let image = CGImageSourceCreateThumbnailAtIndex(
                source, 0,
                [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: maxPixels
                ] as CFDictionary
              ) else { return nil }
        return UIImage(cgImage: image)
    }

    private func submitSessionDeletion(
        _ pending: RemotePendingSessionDeletion, context: Context, analytics: AnalyticsUserAction? = nil
    ) {
        os_log(
            "Remote session deletion request submitted; action=%{public}@",
            log: AppLog.remote, type: .info, pending.request.action
        )
        service.requestSessionDeletion(
            sessionId: pending.sessionId, request: pending.request,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            analytics?.finish(result) { $0.sessionId == pending.sessionId }
            guard let self, self.context?.scope == context.scope else { return }
            if self.submittingDeletionSessionId == pending.sessionId {
                self.submittingDeletionSessionId = nil
            }
            self.isDeletingSession = false
            switch result {
            case .failure(let error):
                self.cancelDeletionLoadingTimeout(for: pending.sessionId)
                if Self.isUncertainDeletionSubmissionError(error) {
                    self.reportDeletionError(error.localizedDescription, sessionId: pending.sessionId)
                    self.scheduleDeletionReconciliation(after: 2)
                    os_log("Remote session deletion request result unknown", log: AppLog.remote, type: .error)
                } else {
                    self.abandonPendingDeletion(
                        pending, context: context, message: error.localizedDescription
                    )
                    os_log("Remote session deletion request rejected", log: AppLog.remote, type: .error)
                    if case let RemoteAPIError.server(status, _, _, _) = error {
                        if [403, 404, 409].contains(status) {
                            self.refresh()
                            if self.activeSessionId == pending.sessionId {
                                self.scheduleDetailRefresh(after: 0, replacingDeadline: true)
                            }
                        }
                        if status == 409 {
                            self.reconcileSessionDeletions(resetDelay: true)
                        }
                    }
                }
            case .success(let operation):
                guard operation.sessionId == pending.sessionId, operation.deviceId == pending.request.deviceId else {
                    self.abandonPendingDeletion(
                        pending, context: context,
                        message: L10n.source("服务返回的删除任务不匹配，请刷新后重试。")
                    )
                    os_log("Remote session deletion response rejected; reason=session_mismatch", log: AppLog.remote, type: .error)
                    return
                }
                self.applyDeletionOperation(operation, pending: pending, context: context)
            }
        }
    }

    private func handleDeletionActionResult(
        _ result: Result<RemoteSessionDeletionOperation, Error>, expected: RemoteSessionDeletionOperation, context: Context
    ) {
        let sessionId = expected.sessionId
        switch result {
        case .failure(let error):
            cancelDeletionLoadingTimeout(for: sessionId)
            reportDeletionError(error.localizedDescription, sessionId: sessionId)
            scheduleDeletionReconciliation(after: 2)
            os_log("Remote session deletion action failed", log: AppLog.remote, type: .error)
        case .success(let operation):
            guard operation.operationId == expected.operationId, operation.sessionId == sessionId,
                  operation.deviceId == expected.deviceId else {
                reportDeletionError(L10n.source("服务返回的删除任务不匹配，请刷新后重试。"), sessionId: sessionId)
                scheduleDeletionReconciliation(after: 2)
                return
            }
            // A poll started before a terminal action must not restore the removed pending record.
            if operation.isTerminal, deletionPollInFlight {
                deletionPollGeneration &+= 1
                deletionPollInFlight = false
                deletionReconcileQueued = false
                scheduleDeletionReconciliation(after: 5)
            }
            applyDeletionOperation(operation, pending: pendingDeletion(for: operation), context: context)
        }
    }

    private func pendingDeletion(for operation: RemoteSessionDeletionOperation) -> RemotePendingSessionDeletion? {
        pendingDeletions.values.first { $0.operation?.operationId == operation.operationId }
            ?? pendingDeletions.values.first { $0.operation == nil && $0.sessionId == operation.sessionId }
    }

    private func applyDeletionOperation(
        _ operation: RemoteSessionDeletionOperation,
        pending: RemotePendingSessionDeletion?,
        context: Context
    ) {
        if let current = deletionOperations[operation.operationId],
           RemoteDecimalString.compare(operation.stateVersion, current.stateVersion) == .orderedAscending {
            os_log("Remote session deletion stale state ignored", log: AppLog.remote, type: .debug)
            return
        }
        let previousState = deletionOperations[operation.operationId]?.state
        if deletionOperations[operation.operationId] != operation {
            deletionOperations[operation.operationId] = operation
        }
        if let review = deletionReview, review.operationId == operation.operationId,
           !operation.matchesReview(review) || !operation.needsReview {
            deletionReview = nil
        }
        if deletionReview == nil, operation.state == "needs_confirmation", previousState != operation.state,
           operation.needsReview, activeSessionId == operation.sessionId || listDeletionSessionId == operation.sessionId,
           currentListSession(operation.sessionId)?.deviceId == operation.deviceId {
            reviewDeletion(operation)
        }
        os_log(
            "Remote session deletion state updated; state=%{public}@ actionable=%{public}@",
            log: AppLog.remote, type: .info, operation.state,
            operation.canConfirm || operation.canWithdraw ? "true" : "false"
        )

        if !operation.isTerminal, var record = pending, record.operation != operation {
            record.operation = operation
            record.updatedAt = Date()
            pendingDeletions[record.request.requestId] = record
            deletionStore.updateSessionDeletion(record, scope: context.scope, completion: nil)
        }

        switch operation.state {
        case "completed":
            let shouldShowSuccess = activeSessionId == operation.sessionId || listDeletionSessionId == operation.sessionId
            cancelDeletionLoadingTimeout(for: operation.sessionId)
            deletionLoadingDismissed.remove(operation.sessionId)
            deletionRequests.removeValue(forKey: operation.sessionId)
            removeDeletedSessionFromPresentation(
                operation.sessionId, operationState: operation.state
            )
            store.deleteSession(sessionId: operation.sessionId, scope: context.scope, confirmed: true)
            service.clearArtifactFiles(scope: context.scope, sessionId: operation.sessionId)
            removePendingDeletions(
                operationId: operation.operationId,
                sessionId: operation.sessionId,
                pending: pending,
                context: context
            )
            for item in deletionOperations.values where item.sessionId == operation.sessionId {
                deletionOperations.removeValue(forKey: item.operationId)
            }
            if listDeletionSessionId == operation.sessionId { listDeletionSessionId = nil }
            os_log("Remote session deletion completed; cache_cleared=true", log: AppLog.remote, type: .info)
            if shouldShowSuccess { deletionFeedback.send(L10n.source("任务已删除")) }
            refresh()
        case "cancelled":
            cancelDeletionLoadingTimeout(for: operation.sessionId)
            removePendingDeletions(
                operationId: operation.operationId,
                sessionId: nil,
                pending: pending,
                context: context
            )
            deletionOperations.removeValue(forKey: operation.operationId)
            if !hasActiveDeletionState(for: operation.sessionId) {
                deletionRequests.removeValue(forKey: operation.sessionId)
                deletionLoadingDismissed.remove(operation.sessionId)
                if listDeletionSessionId == operation.sessionId { listDeletionSessionId = nil }
            }
            os_log("Remote session deletion cancelled", log: AppLog.remote, type: .info)
            refresh()
        case "failed", "expired":
            cancelDeletionLoadingTimeout(for: operation.sessionId)
            removePendingDeletions(
                operationId: operation.operationId,
                sessionId: nil,
                pending: pending,
                context: context
            )
            deletionOperations.removeValue(forKey: operation.operationId)
            if !hasActiveDeletionState(for: operation.sessionId) {
                deletionRequests.removeValue(forKey: operation.sessionId)
            }
            reportDeletionError(deletionOperationMessage(operation), sessionId: operation.sessionId)
            if !hasActiveDeletionState(for: operation.sessionId) {
                deletionLoadingDismissed.remove(operation.sessionId)
                if listDeletionSessionId == operation.sessionId { listDeletionSessionId = nil }
            }
            os_log("Remote session deletion terminated; state=%{public}@", log: AppLog.remote, type: .info, operation.state)
            refresh()
        default:
            if operation.state == "needs_confirmation", previousState != "needs_confirmation" {
                cancelDeletionLoadingTimeout(for: operation.sessionId)
                if deletionReview?.operationId != operation.operationId {
                    reportDeletionError(L10n.source("任务状态已变化，删除尚未完成。"), sessionId: operation.sessionId)
                }
            }
            if operation.state == "blocked", previousState != "blocked" {
                cancelDeletionLoadingTimeout(for: operation.sessionId)
                reportDeletionError(deletionOperationMessage(operation), sessionId: operation.sessionId)
            }
            if isDeletionLoading(for: operation.sessionId) {
                scheduleDeletionLoadingTimeout(for: operation.sessionId)
            } else {
                cancelDeletionLoadingTimeout(for: operation.sessionId)
            }
            if !deletionPollInFlight {
                scheduleDeletionReconciliation(after: operation.pollDelay)
            }
        }
    }

    private func removeDeletedSessionFromPresentation(
        _ sessionId: String, operationState: String
    ) {
        // A deferred catalog or an in-flight page can still contain the deleted row.
        listGeneration += 1
        listRequestInFlight = false
        isLoadingList = false
        deferredCatalog?.sessions.removeAll { $0.sessionId == sessionId }
        cachedRecentOverflow.removeAll { $0.sessionId == sessionId }
        // Pending deletion can be withdrawn; preserve its original read state.
        if operationState == "completed" { forgetReadSession(sessionID: sessionId) }
        forgetMemoryDetailCache(sessionId: sessionId)
        locallyCreatedSessionIDs.remove(sessionId)
        recentSessions.removeAll { $0.sessionId == sessionId }
        removeSessionFromRecentCache(sessionId)
        for agentID in Array(drawerAgentSessions.keys) {
            drawerAgentSessions[agentID]?.removeAll { $0.sessionId == sessionId }
        }
        invalidateDrawerAgentRequests()
        recentGeneration += 1
        recentRefreshQueued = false
        recentRequestInFlight = false
        isLoadingRecentSessions = false
        let isShowingDeletedSession = activeSessionId == sessionId
            || navigationSessionId == sessionId
            || detail?.session.sessionId == sessionId
        if isShowingDeletedSession {
            // Clear the detail route before removing its source row so the catalog
            // remains the visible layer throughout the update.
            closeDetail()
            os_log(
                "Remote deleted session returning to catalog; operation_state=%{public}@",
                log: AppLog.renderer, type: .info, operationState
            )
            DispatchQueue.main.async { [weak self] in
                self?.sessions.removeAll { $0.sessionId == sessionId }
            }
        } else {
            sessions.removeAll { $0.sessionId == sessionId }
        }
    }

    private func deletionOperationMessage(_ operation: RemoteSessionDeletionOperation) -> String {
        switch operation.state {
        case "needs_confirmation": return L10n.source("电脑上出现了新的活动，请确认是否按最新状态停止并删除任务。")
        case "blocked": return L10n.source("删除暂时受阻，尚未完成。")
        case "reconciling": return L10n.source("正在核对电脑上的删除结果，请勿重复发起。")
        case "failed", "expired": return L10n.source("删除未能完成，请重试。")
        default: return L10n.source("删除请求已受理，电脑将自动执行，无需在电脑上确认。")
        }
    }

    private func removePendingDeletions(
        operationId: String?,
        sessionId: String?,
        pending: RemotePendingSessionDeletion?,
        context: Context
    ) {
        var requestIds = Set<String>()
        if let pending { requestIds.insert(pending.request.requestId) }
        for (requestId, record) in pendingDeletions {
            if let operationId, record.operation?.operationId == operationId {
                requestIds.insert(requestId)
            } else if let sessionId, record.sessionId == sessionId {
                requestIds.insert(requestId)
            }
        }
        for requestId in requestIds {
            deletionStore.deleteSessionDeletion(requestId: requestId, scope: context.scope)
            pendingDeletions.removeValue(forKey: requestId)
        }
    }

    private func hasActiveDeletionState(for sessionId: String) -> Bool {
        submittingDeletionSessionId == sessionId
            || pendingDeletions.values.contains(where: { $0.sessionId == sessionId })
            || deletionOperations.values.contains(where: { $0.sessionId == sessionId && !$0.isTerminal })
    }

    private func abandonPendingDeletion(
        _ pending: RemotePendingSessionDeletion,
        context: Context,
        message: String?
    ) {
        cancelDeletionLoadingTimeout(for: pending.sessionId)
        if let message {
            reportDeletionError(message, sessionId: pending.sessionId)
        }
        deletionStore.deleteSessionDeletion(requestId: pending.request.requestId, scope: context.scope)
        pendingDeletions.removeValue(forKey: pending.request.requestId)
        if deletionRequests[pending.sessionId]?.requestId == pending.request.requestId
            || !hasActiveDeletionState(for: pending.sessionId) {
            deletionRequests.removeValue(forKey: pending.sessionId)
        }
        if !hasActiveDeletionState(for: pending.sessionId) {
            deletionLoadingDismissed.remove(pending.sessionId)
            if listDeletionSessionId == pending.sessionId { listDeletionSessionId = nil }
        }
    }

    private func abandonMissingDeletionOperation(
        operationId: String,
        sessionId: String,
        pending: RemotePendingSessionDeletion?,
        context: Context
    ) {
        cancelDeletionLoadingTimeout(for: sessionId)
        reportDeletionError(L10n.source("删除未能完成，请重试。"), sessionId: sessionId)
        removePendingDeletions(
            operationId: operationId,
            sessionId: nil,
            pending: pending,
            context: context
        )
        deletionOperations.removeValue(forKey: operationId)
        if deletionReview?.operationId == operationId { deletionReview = nil }
        if !hasActiveDeletionState(for: sessionId) {
            deletionRequests.removeValue(forKey: sessionId)
            deletionLoadingDismissed.remove(sessionId)
            if listDeletionSessionId == sessionId { listDeletionSessionId = nil }
        }
        refresh()
    }

    private func scheduleDeletionLoadingTimeout(for sessionId: String, after delay: TimeInterval = 15) {
        guard isActive, deletionLoadingTimers[sessionId] == nil else { return }
        deletionLoadingTimers[sessionId] = Timer.scheduledTimer(
            withTimeInterval: max(1, delay), repeats: false
        ) { [weak self] _ in
            self?.handleDeletionLoadingTimeout(for: sessionId)
        }
    }

    private func cancelDeletionLoadingTimeout(for sessionId: String) {
        deletionLoadingTimers.removeValue(forKey: sessionId)?.invalidate()
    }

    private func cancelAllDeletionLoadingTimeouts() {
        for timer in deletionLoadingTimers.values { timer.invalidate() }
        deletionLoadingTimers.removeAll()
    }

    private func handleDeletionLoadingTimeout(for sessionId: String) {
        deletionLoadingTimers.removeValue(forKey: sessionId)?.invalidate()
        guard isDeletionLoading(for: sessionId) else { return }
        let message: String
        if let operation = deletionOperations.values.first(where: { $0.sessionId == sessionId && !$0.isTerminal }) {
            message = deletionOperationMessage(operation)
        } else {
            message = L10n.source("正在确认删除请求的处理结果，请稍候。")
        }
        reportDeletionError(message, sessionId: sessionId)
        os_log("Remote session deletion loading timed out; continuing background reconciliation", log: AppLog.remote, type: .info)
    }

    private func restoreSessionDeletions(context: Context) {
        deletionStore.loadUnresolvedSessionDeletions(scope: context.scope) { [weak self] result in
            guard let self, self.context?.scope == context.scope else { return }
            if case .success(let records) = result {
                var activeRecords: [RemotePendingSessionDeletion] = []
                for record in records {
                    if let operation = record.operation {
                        if operation.isTerminal {
                            self.deletionStore.deleteSessionDeletion(
                                requestId: record.request.requestId, scope: context.scope
                            )
                            continue
                        }
                        self.deletionOperations[operation.operationId] = operation
                    }
                    activeRecords.append(record)
                }
                for record in activeRecords {
                    if self.pendingDeletions[record.request.requestId] == nil {
                        self.pendingDeletions[record.request.requestId] = record
                    }
                    if self.deletionRequests[record.sessionId] == nil {
                        self.deletionRequests[record.sessionId] = record.request
                    }
                }
                for sessionId in Set(activeRecords.map(\.sessionId)) {
                    if self.isDeletionLoading(for: sessionId) {
                        self.scheduleDeletionLoadingTimeout(for: sessionId)
                    }
                }
                os_log(
                    "Remote session deletions restored; count=%{public}d",
                    log: AppLog.remote, type: .info, activeRecords.count
                )
                self.reconcileSessionDeletions(resetDelay: true)
            }
        }
    }

    private func reconcileSessionDeletions(resetDelay: Bool) {
        guard isActive, isNetworkAvailable, let context,
              capabilities?.capabilities.contains("session_delete_v1") == true else { return }
        let cooldown = deletionRetryNotBefore - ProcessInfo.processInfo.systemUptime
        if cooldown > 0 {
            scheduleDeletionReconciliation(after: cooldown)
            return
        }
        if deletionPollInFlight {
            if resetDelay { deletionReconcileQueued = true }
            return
        }
        deletionPollTimer?.invalidate()
        deletionPollTimer = nil
        deletionPollInFlight = true
        deletionReconcileQueued = false
        deletionPollGeneration &+= 1
        let pollGeneration = deletionPollGeneration

        var visited = Set<String>()
        var listed = Set<String>()
        let service = self.service
        func readPage(_ cursor: String?) {
            service.fetchUnresolvedSessionDeletions(
                cursor: cursor, limit: 50, user: context.user, localDevice: context.localDevice
            ) { [weak self] result in
                guard let self, self.deletionPollGeneration == pollGeneration,
                      self.context?.scope == context.scope else { return }
                switch result {
                case .failure(let error):
                    self.observeDeletionReadLimit(error)
                    self.deletionPollInFlight = false
                    self.scheduleDeletionReconciliation(after: 5)
                case .success(let page):
                    self.serverClock.update(serverTime: page.serverTime)
                    for operation in page.items where listed.insert(operation.operationId).inserted {
                        self.applyDeletionOperation(
                            operation, pending: self.pendingDeletion(for: operation), context: context
                        )
                    }
                    if let next = page.nextUnseenCursor(&visited) {
                        readPage(next)
                    } else {
                        self.reconcileMissingDeletions(listed: listed, context: context,
                                                       pollGeneration: pollGeneration, resetDelay: resetDelay)
                    }
                }
            }
        }
        readPage(nil)
    }

    // Disappearance from the unresolved list is not a receipt. Only probe missing IDs,
    // after the last page, so a delayed list response cannot undo a terminal GET.
    private func reconcileMissingDeletions(
        listed: Set<String>, context: Context, pollGeneration: Int, resetDelay: Bool
    ) {
        let pendingRecords = Array(pendingDeletions.values).filter { record in
            if let id = record.operation?.operationId { return !listed.contains(id) }
            return submittingDeletionSessionId != record.sessionId
        }
        let polledOperationIds = Set(pendingRecords.compactMap { $0.operation?.operationId })
        let unlinkedOperations = deletionOperations.values.filter {
            !$0.isTerminal && !listed.contains($0.operationId) && !polledOperationIds.contains($0.operationId)
        }

        var remaining = 1 + pendingRecords.count + unlinkedOperations.count
        let finish: () -> Void = { [weak self] in
            guard let self, self.deletionPollGeneration == pollGeneration else { return }
            remaining -= 1
            guard remaining == 0 else { return }
            self.deletionPollInFlight = false
            if self.deletionReconcileQueued {
                self.deletionReconcileQueued = false
                self.reconcileSessionDeletions(resetDelay: true)
                return
            }
            if self.pendingDeletions.values.contains(where: { $0.operation == nil }) {
                self.scheduleDeletionReconciliation(after: resetDelay ? 2 : 5)
            } else if let delay = self.deletionOperations.values.map(\.pollDelay).min() {
                self.scheduleDeletionReconciliation(after: delay)
            }
        }

        finish()
        for record in pendingRecords {
            if let operationId = record.operation?.operationId {
                service.fetchSessionDeletion(
                    operationId: operationId, user: context.user,
                    localDevice: context.localDevice
                ) { [weak self] result in
                    guard let self, self.deletionPollGeneration == pollGeneration,
                          self.context?.scope == context.scope else {
                        finish()
                        return
                    }
                    switch result {
                    case .success(let operation):
                        guard operation.operationId == operationId, operation.sessionId == record.sessionId,
                              operation.deviceId == record.request.deviceId else { break }
                        self.applyDeletionOperation(operation, pending: record, context: context)
                    case .failure(let error) where Self.isMissingDeletion(error):
                        self.abandonMissingDeletionOperation(
                            operationId: operationId, sessionId: record.sessionId,
                            pending: record, context: context
                        )
                        if self.activeSessionId == record.sessionId {
                            self.scheduleDetailRefresh(after: 0, replacingDeadline: true)
                        }
                        os_log("Remote session deletion operation missing; cleaned up", log: AppLog.remote, type: .info)
                    case .failure(let error):
                        self.observeDeletionReadLimit(error)
                    }
                    finish()
                }
            } else {
                service.fetchSessionDeletionRequest(
                    requestId: record.request.requestId, user: context.user,
                    localDevice: context.localDevice
                ) { [weak self] result in
                    guard let self, self.deletionPollGeneration == pollGeneration,
                          self.context?.scope == context.scope else {
                        finish()
                        return
                    }
                    switch result {
                    case .success(let operation):
                        guard operation.sessionId == record.sessionId,
                              operation.deviceId == record.request.deviceId else { break }
                        self.applyDeletionOperation(operation, pending: record, context: context)
                    case .failure(let error) where Self.isMissingDeletion(error):
                        let current = self.pendingDeletions[record.request.requestId]
                        let hasKnownOperation = current?.operation != nil
                            || self.deletionOperations.values.contains { $0.sessionId == record.sessionId && !$0.isTerminal }
                        if self.submittingDeletionSessionId != record.sessionId, !hasKnownOperation {
                            self.abandonPendingDeletion(
                                record, context: context,
                                message: L10n.source("删除未能完成，请重试。")
                            )
                            self.refresh()
                            if self.activeSessionId == record.sessionId {
                                self.scheduleDetailRefresh(after: 0, replacingDeadline: true)
                            }
                            os_log("Remote session deletion request missing on server; cleaned up", log: AppLog.remote, type: .info)
                        }
                    case .failure(let error):
                        self.observeDeletionReadLimit(error)
                    }
                    finish()
                }
            }
        }

        for operation in unlinkedOperations {
            service.fetchSessionDeletion(
                operationId: operation.operationId, user: context.user,
                localDevice: context.localDevice
            ) { [weak self] result in
                guard let self, self.deletionPollGeneration == pollGeneration,
                      self.context?.scope == context.scope else {
                    finish()
                    return
                }
                switch result {
                case .success(let updated):
                    guard updated.operationId == operation.operationId, updated.sessionId == operation.sessionId,
                          updated.deviceId == operation.deviceId else { break }
                    self.applyDeletionOperation(
                        updated, pending: self.pendingDeletion(for: updated), context: context
                    )
                case .failure(let error) where Self.isMissingDeletion(error):
                    self.abandonMissingDeletionOperation(
                        operationId: operation.operationId, sessionId: operation.sessionId,
                        pending: self.pendingDeletion(for: operation), context: context
                    )
                    if self.activeSessionId == operation.sessionId {
                        self.scheduleDetailRefresh(after: 0, replacingDeadline: true)
                    }
                    os_log("Remote unlinked session deletion operation missing; cleaned up", log: AppLog.remote, type: .info)
                case .failure(let error):
                    self.observeDeletionReadLimit(error)
                }
                finish()
            }
        }
    }

    static func isUncertainDeletionSubmissionError(_ error: Error) -> Bool {
        RemoteAPIError.isUncertainDeletionSubmission(error)
    }

    static func isMissingDeletion(_ error: Error) -> Bool {
        RemoteAPIError.isMissingSessionDeletion(error)
    }

    private func observeDeletionReadLimit(_ error: Error) {
        guard let delay = RemoteSessionService.readRetryDelay(for: error, attempt: 0) else { return }
        deletionRetryNotBefore = max(deletionRetryNotBefore, ProcessInfo.processInfo.systemUptime + max(5, delay))
    }

    private func scheduleDeletionReconciliation(after delay: TimeInterval) {
        deletionPollTimer?.invalidate()
        guard isActive, isNetworkAvailable else { return }
        let cooldown = deletionRetryNotBefore - ProcessInfo.processInfo.systemUptime
        deletionPollTimer = Timer.scheduledTimer(withTimeInterval: max(1, delay, cooldown), repeats: false) {
            [weak self] _ in self?.reconcileSessionDeletions(resetDelay: false)
        }
    }

    private func handleBootstrap(_ state: RemoteBootstrapState) {
        guard isActive, let user = user else {
            isBootstrapInProgress = false
            return
        }
        switch state {
        case .authenticating, .checkingCapabilities, .registeringDevice:
            isBootstrapInProgress = true
            return
        default:
            isBootstrapInProgress = false
        }
        switch state {
        case .ready(let capabilities, let localDevice):
            guard let registration = localDevice.registration else { return }
            os_log(
                "Remote capabilities received; projection=%{public}d agent_summary=%{public}@ agent_catalog=%{public}@ agent_selection=%{public}@ input_schema_v2=%{public}@ model_selection=%{public}@ file_upload=%{public}@ attachment_capability=%{public}@ model_label=%{public}@",
                log: AppLog.remote, type: .info,
                capabilities.negotiatedProjectionVersion?.rawValue ?? 0,
                capabilities.capabilities.contains("session_agent_v1") ? "true" : "false",
                capabilities.capabilities.contains("agent_catalog_v1") ? "true" : "false",
                capabilities.capabilities.contains("agent_selection_v1") ? "true" : "false",
                capabilities.capabilities.contains("input_schema_v2") ? "true" : "false",
                capabilities.capabilities.contains("model_selection_v1") ? "true" : "false",
                capabilities.features.fileUpload ? "true" : "false",
                capabilities.capabilities.contains("input_attachments_v1") ? "true" : "false",
                capabilities.capabilities.contains("agent_model_label_v1") ? "true" : "false"
            )
            os_log(
                "Remote realtime capabilities; partial_read_view=%{public}@ live_projections=%{public}@",
                log: AppLog.remote, type: .info,
                capabilities.capabilities.contains("partial_read_view_v1") ? "true" : "false",
                capabilities.capabilities.contains("live_projections_v3") ? "true" : "false"
            )
            self.capabilities = capabilities
            self.service.sessionReadsEnabled = capabilities.capabilities.contains(RemoteReadReceipt.capability)
            readTracker.allowsRemoteReads = service.sessionReadsEnabled
            if !service.sessionReadsEnabled { readTracker.cancelReadUpload() }
            RemoteSyncDiagnostics.record("credits_bootstrap environment=\(AppConfiguration.environment.rawValue) supported=\(capabilities.capabilities.contains("task_credits_v1")) reader6=\(capabilities.projectionVersions?.contains(6) == true)")
            RemoteSyncDiagnostics.record("settings_bootstrap environment=\(AppConfiguration.environment.rawValue) server_supported=\(capabilities.capabilities.contains("agent_settings_v1"))")
            if let projection = capabilities.negotiatedProjectionVersion {
                self.service.configureProjection(projection)
                self.commandService.configureProjection(projection)
            }
            self.serverClock.update(serverTime: capabilities.serverTime)
            let newContext = Context(
                user: user, localDevice: localDevice,
                scope: .init(
                    userId: registration.userId,
                    scopeKey: registration.scopeKey,
                    mobileDeviceId: registration.deviceId,
                    syncTarget: registration.syncTarget
                )
            )
            let previousScope = context?.scope
            let scopeChanged = previousScope != newContext.scope
            let matchesPersistedScope = previousScope == nil && persistedSearchScope == newContext.scope
            if scopeChanged { settingsConversation.clear() }
            context = newContext
            persistedSearchScope = newContext.scope
            readTracker.configure(scope: newContext.scope)
            readTracker.flushReads()
            // A reused socket may already have delivered its subscription notification.
            if service.sessionReadsEnabled {
                let version = readTracker.reconciliationVersion
                realtime.inspectPhase { [weak self] phase in
                    guard let self, phase == .connected, self.context?.scope == newContext.scope,
                          self.readTracker.reconciliationVersion == version else { return }
                    self.readTracker.reconcileReads()
                }
            }
            restoreInputRecoveries(context: newContext)
            if scopeChanged {
                if !matchesPersistedScope { deviceListState = .pending }
                backgroundSync.cancel()
                backgroundActivity = RemoteBackgroundSessionActivity()
                unreadBadge.prepareForTaskCompletion(hasWork: false)
                catalogRefreshCoalescer.cancel()
                catalogRefreshQueued = false
                hasLoadedList = false
                recentRefreshQueued = false
                recentRequestInFlight = false
                isLoadingRecentSessions = false
                if !matchesPersistedScope {
                    invalidateDrawerAgentRequests(clear: true)
                    historyAgentFilters = RemoteHistoryAgentFilters()
                    recentGeneration += 1
                    recentSessions = []
                    activeRecentScope = nil
                    recentLoadedScope = nil
                    recentSessionsCacheByScope = [:]
                    hasMoreRecentSessions = false
                }
                refresh()
                if !matchesPersistedScope || (sessions.isEmpty && recentSessions.isEmpty) {
                    loadCachedCatalog(
                        scope: newContext.scope,
                        ownerKey: RemoteAuthService.ownerKey(for: user)
                    )
                }
                if !matchesPersistedScope || devices.isEmpty {
                    loadCachedDevicesAndAgents(
                        scope: newContext.scope,
                        ownerKey: RemoteAuthService.ownerKey(for: user)
                    )
                }
                if let selectedDevice = selectedCreateDevice {
                    loadCachedAgents(on: selectedDevice, scope: newContext.scope)
                    refreshAgents(on: selectedDevice)
                    refreshInputMetadata(on: selectedDevice)
                }
                reconcilePendingCommands(resetBackoff: true)
                restoreSessionDeletions(context: newContext)
            } else {
                if sessions.isEmpty && !isLoadingList && !listRequestInFlight {
                    refresh()
                } else {
                    refreshRecentSessions()
                    if let selectedDevice = selectedCreateDevice {
                        ensureCreateMetadataLoaded(on: selectedDevice)
                    }
                }
                if !pendingDeletions.isEmpty || !deletionOperations.isEmpty {
                    reconcileSessionDeletions(resetDelay: true)
                }
            }
        case .protocolBlocked:
            service.sessionReadsEnabled = false
            readTracker.cancelReadUpload()
            initialDeviceListFailed()
            capabilities = nil
            listRequestInFlight = false
            isLoadingList = false
            errorMessage = RemoteProtocolEnvironment.message
            catalogErrorMessage = RemoteProtocolEnvironment.message
        case .failed(let message), .unavailable(let message):
            if coordinator.requiresRegistration(for: user) {
                suspendForSyncTargetRefresh()
                resetState()
            }
            service.sessionReadsEnabled = false
            readTracker.cancelReadUpload()
            initialDeviceListFailed()
            listRequestInFlight = false
            isLoadingList = false
            errorMessage = message
            catalogErrorMessage = message
        default: break
        }
    }

    private func loadPersistedCatalog(user: LoginUser, ownerKey: String) {
        do {
            let localDevice = try credentials.localDevice(for: ownerKey)
            guard let registration = localDevice.registration else { return }
            let scope = RemoteOwnerScope(
                userId: registration.userId,
                scopeKey: registration.scopeKey,
                mobileDeviceId: registration.deviceId,
                syncTarget: registration.syncTarget
            )
            persistedSearchScope = scope
            readTracker.configure(scope: scope)
            loadCachedCatalog(scope: scope, ownerKey: ownerKey)
            loadCachedDevicesAndAgents(scope: scope, ownerKey: ownerKey)
        } catch {
            os_log(
                "Remote cached catalog context unavailable; error_type=%{public}@",
                log: AppLog.remote,
                type: .error,
                String(describing: type(of: error))
            )
        }
    }

    private func loadCachedDevicesAndAgents(scope: RemoteOwnerScope, ownerKey: String) {
        let persistedDeviceId = createDraftDeviceId ?? devicePreferences.selectedDeviceId(ownerKey: ownerKey)
        if let persistedDeviceId, agentCatalogs[persistedDeviceId] == nil {
            let epoch = metadataRequestEpoch
            let generation = agentRequestGenerations[persistedDeviceId]
            agentStore.loadAgentCatalog(deviceId: persistedDeviceId, scope: scope) { [weak self] result in
                guard let self = self,
                      self.isActive,
                      self.user.map({ RemoteAuthService.ownerKey(for: $0) }) == ownerKey,
                      self.context == nil || self.context?.scope == scope,
                      self.metadataRequestEpoch == epoch,
                      self.agentRequestGenerations[persistedDeviceId] == generation,
                      self.deviceListState != .received || self.devices.contains(where: {
                          $0.deviceId == persistedDeviceId && self.supportsAgentCatalog(on: $0)
                      }),
                      self.agentCatalogs[persistedDeviceId] == nil else { return }
                if case .success(let catalog?) = result, catalog.deviceId == persistedDeviceId {
                    self.agentCatalogs[persistedDeviceId] = catalog
                    if self.selectedCreateDevice?.deviceId == persistedDeviceId {
                        self.refreshActiveAgentSpaceIfNeeded()
                    }
                }
            }
        }

        deviceSnapshotStore.loadDeviceSnapshot(scope: scope) { [weak self] result in
            guard let self = self,
                  self.isActive,
                  self.user.map({ RemoteAuthService.ownerKey(for: $0) }) == ownerKey,
                  self.localSearchScope == scope,
                  self.deviceListState != .received,
                  self.devices.isEmpty else { return }
            guard case .success(let cachedDevices) = result, !cachedDevices.isEmpty else { return }
            let preferredId = self.createDraftDeviceId ?? self.devicePreferences.selectedDeviceId(ownerKey: ownerKey)
            if self.isAwaitingInitialDeviceList, let preferredId {
                // Only the live list can confirm that the saved computer needs a replacement.
                self.deviceListState = .restoring(preferredId)
            }
            self.devices = cachedDevices
            if let preferredDevice = cachedDevices.first(where: { $0.deviceId == preferredId && $0.hasReadAccess })
                ?? self.selectedCreateDevice {
                if self.createDraftDeviceId == nil {
                    self.createDraftDeviceId = preferredDevice.deviceId
                }
                self.loadCachedAgents(on: preferredDevice, scope: scope)
                if self.context?.scope == scope {
                    self.ensureCreateMetadataLoaded(on: preferredDevice)
                }
            }
        }
    }

    private func loadCachedCatalog(scope: RemoteOwnerScope, ownerKey: String) {
        let expectedDeviceId = selectedDeviceId
        let expectedAgentId = selectedAgentFilterId
        let generation = listGeneration
        let expectedRecentGeneration = recentGeneration
        let expectedRecentScope = drawerRecentScope
        store.loadSessionCatalog(scope: scope) { [weak self] result in
            guard let self = self,
                  self.isActive,
                  self.user.map({ RemoteAuthService.ownerKey(for: $0) }) == ownerKey,
                  self.context == nil || self.context?.scope == scope else { return }
            guard case .success(let rows) = result else { return }
            let readable = Set(self.devices.filter(\.hasReadAccess).map(\.deviceId))
            let cached = self.deviceListState == .received ? rows.filter { readable.contains($0.deviceId) } : rows
            if self.recentGeneration == expectedRecentGeneration,
               self.recentNetworkPublishedGeneration != expectedRecentGeneration, self.recentSessions.isEmpty,
               self.drawerRecentScope == expectedRecentScope {
                self.activeRecentScope = expectedRecentScope
                let all: [RemoteSessionSummary]
                switch expectedRecentScope {
                case .allReadable:
                    all = RemoteRecentSessionPolicy.visibleSessionsAcrossDevices(cached, limit: cached.count)
                case .device(let deviceId):
                    all = RemoteRecentSessionPolicy.visibleSessions(cached, deviceId: deviceId, limit: cached.count)
                }
                let page = all.prefix(RemoteRecentSessionPolicy.drawerTimelineLimit)
                self.recentSessions = Array(page)
                self.cachedRecentOverflow = all.dropFirst(page.count)
                self.hasMoreRecentSessions = !self.cachedRecentOverflow.isEmpty
                self.logRecentDiagnostic("cache_published")
            }
            if self.listGeneration == generation, self.listNetworkPublishedGeneration != generation,
               self.selectedDeviceId == expectedDeviceId,
               self.selectedAgentFilterId == expectedAgentId, self.sessions.isEmpty {
                let visibleSessions = cached.filter {
                    (expectedDeviceId == nil || $0.deviceId == expectedDeviceId)
                        && (expectedAgentId == nil || $0.agent?.agentId == expectedAgentId)
                }
                guard !visibleSessions.isEmpty else { return }
                self.historyAgentFilters.observe(visibleSessions)
                self.drawerAgentFilters.observe(visibleSessions)
                self.refreshActiveAgentSpaceIfNeeded()
                self.logCatalogDiagnostic("cache_publish old=\(self.sessions.count) new=\(visibleSessions.count)")
                self.sessions = visibleSessions
                self.isShowingCachedData = true
            }
        }
    }

    private func loadSessionPage(
        cursor: String?, replacing: Bool, context: Context, refreshDevices: Bool = true
    ) {
        let startedAt = ProcessInfo.processInfo.systemUptime
        listGeneration += 1
        let generation = listGeneration
        logCatalogDiagnostic("request_started request=\(generation) replacing=\(replacing) paginated=\(cursor != nil)")
        let silentBackgroundRefresh = replacing
            && hasLoadedList
            && RemoteSessionCatalogPublicationPolicy.shouldDefer(
                activeSessionId: activeSessionId,
                navigationSessionId: navigationSessionId,
                isCatalogVisible: isHistoryCatalogVisible
            )
        listRequestInFlight = true
        if !silentBackgroundRefresh && !isLoadingList { isLoadingList = true }
        if replacing && catalogErrorMessage != nil { catalogErrorMessage = nil }
        let readVersion = readTracker.reconciliationVersion
        let deviceId = selectedDeviceId
        let agentId = selectedAgentFilterId
        let defaultAgent = deviceId.flatMap { agentCatalogs[$0]?.defaultAgentId } ?? "main"
        RemoteSessionListResponse.readWindow(keeping: [], after: cursor) { [weak self] next, reply in
            guard let self, self.isActive, self.context?.scope == context.scope,
                  self.listGeneration == generation else { return }
            self.service.fetchSessions(
                deviceId: deviceId, agentId: agentId, cursor: next,
                user: context.user, localDevice: context.localDevice
            ) { result in
                reply(result.map { page in
                    let device = self.devices.first { $0.deviceId == deviceId }
                    let multiAgent = device.map { self.requiresAgentIdentity(on: $0) } ?? true
                    let items = page.items.filter { item in
                        guard deviceId == nil || item.deviceId == deviceId else { return false }
                        guard let agentId else { return true }
                        return RemoteDrawerAgentAttribution.belongs(
                            item, to: agentId, defaultAgentId: defaultAgent, supportsMultiAgent: multiAgent)
                    }
                    return RemoteSessionListResponse(items: items, nextCursor: page.nextCursor, serverTime: page.serverTime)
                })
            }
        } completion: { [weak self] window in
            let result = window.map { RemoteSessionListResponse(items: $0.items, nextCursor: $0.nextCursor, serverTime: $0.lastPage.serverTime) }
            guard let self = self else { return }
            RemoteSyncDiagnostics.record("catalog_response request=\(generation) current=\(self.listGeneration) active=\(self.isActive) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
            guard self.isActive, self.context?.scope == context.scope,
                  self.listGeneration == generation else {
                self.logCatalogDiagnostic("response_ignored request=\(generation)")
                return
            }
            defer {
                if self.catalogRefreshQueued {
                    self.catalogRefreshQueued = false
                    self.refreshSessionCatalogIfNeeded()
                }
            }
            self.listRequestInFlight = false
            switch result {
            case .failure(let error):
                self.logCatalogDiagnostic("request_failed request=\(generation)")
                if self.isLoadingList { self.isLoadingList = false }
                let message = Self.message(for: error)
                if self.catalogErrorMessage != message { self.catalogErrorMessage = message }
                os_log("Remote session catalog refresh failed", log: AppLog.remote, type: .error)
            case .success(let resultPage):
                let page = resultPage.authorized(for: self.deviceListState == .received ? self.devices : nil)
                os_log("Remote session agent summaries received; session_count=%{public}d agent_count=%{public}d",
                       log: AppLog.remote, type: .info, page.items.count,
                       page.items.filter { $0.agent != nil }.count)
                self.observeReadState(page.items, serverTime: page.serverTime, catalogVersion: readVersion)
                self.listNetworkPublishedGeneration = generation
                self.historyAgentFilters.observe(page.items)
                self.drawerAgentFilters.observe(page.items)
                self.refreshActiveAgentSpaceIfNeeded()
                // An empty response is also a loaded result. Background refreshes
                // must not replace it with the initial loading screen.
                if !self.hasLoadedList { self.hasLoadedList = true }
                let currentSessions = self.deferredCatalog?.sessions ?? self.sessions
                let combined = replacing ? page.items : currentSessions + page.items
                let updatedSessions = Self.deduplicated(combined)
                self.logCatalogDiagnostic("response_received request=\(generation) replacing=\(replacing) received=\(page.items.count) old=\(self.sessions.count) new=\(updatedSessions.count) has_next=\(page.nextCursor != nil)")
                let deferred = RemoteSessionCatalogPublicationPolicy.shouldDefer(
                    activeSessionId: self.activeSessionId,
                    navigationSessionId: self.navigationSessionId,
                    isCatalogVisible: self.isHistoryCatalogVisible
                )
                if deferred {
                    self.logCatalogDiagnostic("publication_deferred request=\(generation)")
                    self.deferredCatalog = DeferredCatalog(
                        sessions: updatedSessions,
                        nextCursor: page.nextCursor
                    )
                    os_log(
                        "Remote session catalog publication deferred while detail is active; count=%{public}ld",
                        log: AppLog.renderer,
                        type: .debug,
                        updatedSessions.count
                    )
                } else {
                    // Publish the collection mutation before related flags so SwiftUI List
                    // observes a valid item-count transition on older OS versions.
                    self.logCatalogDiagnostic("network_publish request=\(generation) old=\(self.sessions.count) new=\(updatedSessions.count)")
                    self.deferredCatalog = nil
                    if self.sessions != updatedSessions { self.sessions = updatedSessions }
                    self.nextCursor = page.nextCursor
                }
                if self.isLoadingList { self.isLoadingList = false }
                if !deferred && self.isShowingCachedData { self.isShowingCachedData = false }
                self.logCatalogDiagnostic("request_finished request=\(generation)")
                if self.catalogErrorMessage != nil { self.catalogErrorMessage = nil }
                self.refreshDetailIfCatalogIsAhead(updatedSessions)
                if self.selectedDeviceId == nil {
                    self.store.replaceSessionCatalog(
                        page.items, scope: context.scope, replacingFirstPage: replacing,
                        startingRank: replacing ? 0 : max(0, updatedSessions.count - page.items.count), completion: nil
                    )
                } else {
                    self.store.saveSessionSummaries(page.items, scope: context.scope, completion: nil)
                }
                os_log("Remote session catalog refreshed; count=%{public}ld first_page=%{public}@", log: AppLog.remote, type: .info, page.items.count, replacing ? "true" : "false")
            }
        }
        if replacing && refreshDevices {
            deviceListGeneration += 1
            let deviceGeneration = deviceListGeneration
            service.fetchDevices(user: context.user, localDevice: context.localDevice) { [weak self] result in
                guard let self = self else { return }
                RemoteSyncDiagnostics.record("catalog_devices_response request=\(deviceGeneration) current=\(self.deviceListGeneration) active=\(self.isActive) duration_ms=\(RemoteSyncDiagnostics.elapsed(since: startedAt))")
                guard self.isActive, self.deviceListGeneration == deviceGeneration,
                      self.context?.scope == context.scope else { return }
                switch result {
                case .failure(let error):
                    self.initialDeviceListFailed()
                    if case let RemoteAPIError.server(status, code, _, _) = error {
                        os_log("Remote devices request failed; http_status=%{public}d code=%{public}d",
                               log: AppLog.remote, type: .error, status, code)
                    } else {
                        os_log("Remote devices request failed; error_type=%{public}@",
                               log: AppLog.remote, type: .error, String(describing: type(of: error)))
                    }
                case .success(let list):
                    self.applyFetchedDeviceList(list, context: context, triggerAutoDetailRecovery: true)
                }
            }
        }
    }

    private func resetPresenceDisplay() {
        presenceConfirmationGeneration &+= 1
        presenceConfirmationTimer?.invalidate()
        presenceConfirmationTimer = nil
        presenceDisplay = RemoteDesktopPresenceDisplay()
    }

    private func schedulePresenceConfirmation() {
        guard presenceDisplay.needsConfirmation else {
            presenceConfirmationGeneration &+= 1
            presenceConfirmationTimer?.invalidate()
            presenceConfirmationTimer = nil
            return
        }
        // Repeated status hints cannot postpone confirmation, or start parallel probes.
        guard presenceConfirmationTimer == nil, isActive, isNetworkAvailable else { return }
        presenceConfirmationTimer = Timer.scheduledTimer(
            withTimeInterval: RemoteDesktopPresenceDisplay.confirmationDelay, repeats: false
        ) { [weak self] _ in
            guard let self, self.isActive, self.isNetworkAvailable, let context = self.context else { return }
            let generation = self.presenceConfirmationGeneration
            let deviceGeneration = self.deviceListGeneration
            self.presenceConfirmationTimer = Timer.scheduledTimer(
                withTimeInterval: RemoteDesktopPresenceDisplay.maximumHold - RemoteDesktopPresenceDisplay.confirmationDelay,
                repeats: false
            ) { [weak self] _ in
                guard let self, self.presenceConfirmationGeneration == generation else { return }
                self.presenceConfirmationGeneration &+= 1
                self.presenceConfirmationTimer = nil
                self.presenceDisplay.confirmationFailed()
            }
            self.service.fetchDevices(user: context.user, localDevice: context.localDevice) { [weak self] result in
                guard let self, self.presenceConfirmationGeneration == generation else { return }
                self.presenceConfirmationTimer?.invalidate()
                self.presenceConfirmationTimer = nil
                guard self.isActive, self.isNetworkAvailable, self.context?.scope == context.scope,
                      self.deviceListGeneration == deviceGeneration, case .success(let list) = result else {
                    self.presenceDisplay.confirmationFailed()
                    return
                }
                self.applyFetchedDeviceList(list, context: context, triggerAutoDetailRecovery: true,
                                            confirmingPresence: true)
            }
        }
    }

    private func applyFetchedDeviceList(
        _ list: RemoteDesktopList,
        context: Context,
        triggerAutoDetailRecovery: Bool,
        confirmingPresence: Bool = false
    ) {
        let resumeFileAccess = recheckingFileAccess
        if resumeFileAccess { recheckingFileAccess = false }
        let list = list.preservingMetadata(from: devices)
        var display = presenceDisplay
        display.update(list.items, now: ProcessInfo.processInfo.systemUptime)
        if display != presenceDisplay { presenceDisplay = display }
        schedulePresenceConfirmation()
        os_log("Remote devices received; count=%{public}d", log: AppLog.remote,
               type: .info, list.items.count)
        for (index, device) in list.items.enumerated() {
            os_log(
                "Remote device capabilities; index=%{public}d online=%{public}@ read_access=%{public}@ agent_summary=%{public}@ agent_catalog=%{public}@ agent_selection=%{public}@ input_schema_v2=%{public}@ model_selection=%{public}@ attachment_capability=%{public}@ model_label=%{public}@",
                log: AppLog.remote, type: .info, index,
                device.connectionStatus == "online" ? "true" : "false",
                device.hasReadAccess ? "true" : "false",
                device.capabilities.contains("session_agent_v1") ? "true" : "false",
                device.capabilities.contains("agent_catalog_v1") ? "true" : "false",
                device.capabilities.contains("agent_selection_v1") ? "true" : "false",
                device.capabilities.contains("input_schema_v2") ? "true" : "false",
                device.capabilities.contains("model_selection_v1") ? "true" : "false",
                device.capabilities.contains("input_attachments_v1") ? "true" : "false",
                device.capabilities.contains("agent_model_label_v1") ? "true" : "false"
            )
        }
        let previousDevices = devices
        let previousStatuses = deviceConnectionStatuses
        let previousDraftDeviceId = createDraftDeviceId
        let devicesInteractiveStateChanged = devices.count != list.items.count
            || !zip(devices, list.items).allSatisfy { $0.hasSameInteractiveState(as: $1) }
        if devicesInteractiveStateChanged {
            devices = list.items
        }
        if deviceListState != .received { deviceListState = .received }
        deviceSnapshotStore.replaceDeviceSnapshot(list, scope: context.scope)
        serverClock.update(serverTime: list.serverTime)
        let ownerKey = RemoteAuthService.ownerKey(for: context.user)
        let persistedDeviceId = devicePreferences.selectedDeviceId(ownerKey: ownerKey)
        let resolvedPersistedDeviceId = RemoteDeviceSelection.resolvedDeviceId(
            current: persistedDeviceId ?? previousDraftDeviceId, devices: list.items
        )
        if persistedDeviceId != nil,
           persistedDeviceId != resolvedPersistedDeviceId {
            devicePreferences.saveSelectedDeviceId(
                resolvedPersistedDeviceId, ownerKey: ownerKey
            )
            if selectedDeviceId == persistedDeviceId {
                DispatchQueue.main.async { [weak self] in
                    self?.selectDevice(resolvedPersistedDeviceId)
                }
            }
        }
        if let resolvedDeviceId = resolvedPersistedDeviceId,
           createDraftDeviceId != resolvedDeviceId,
           let preferredDevice = list.items.first(where: {
               $0.deviceId == resolvedDeviceId && $0.hasReadAccess
           }) {
            selectCreateDevice(preferredDevice)
        }
        if createDraftDeviceId == nil,
           let firstDevice = selectedCreateDevice {
            selectCreateDevice(firstDevice)
        }
        // Selecting a different computer already requests its metadata.
        if let selectedDevice = selectedCreateDevice,
           previousDraftDeviceId == createDraftDeviceId,
           !confirmingPresence || devicesInteractiveStateChanged {
            loadCachedAgents(on: selectedDevice, scope: context.scope)
            refreshAgents(on: selectedDevice, silent: true)
            if selectedDevice.connectionStatus == "online" {
                refreshInputMetadata(on: selectedDevice, silent: true)
            }
        }
        let readableIds = Set(list.items.filter { $0.hasReadAccess }.map(\.deviceId))
        if let check = historyRecheck, let active = detail,
           list.items.first(where: { $0.deviceId == active.session.deviceId })?.grant != check.grant {
            historyRecheck = nil
            shouldRevalidateHistory = true
            if readableIds.contains(active.session.deviceId) {
                rebuildSnapshot(sessionId: active.session.sessionId, generation: detailGeneration,
                                invalidatingDependentReads: true)
            }
        }
        // A missing device invalidates pending reads but is not evidence to discard a draft.
        for id in Set(previousDevices.map(\.deviceId)).union(agentCatalogs.keys).subtracting(readableIds) {
            agentRequestGenerations[id, default: 0] += 1
            agentCatalogs.removeValue(forKey: id)
            selectedAgentIds.removeValue(forKey: id)
            inFlightAgentCatalogDeviceIds.remove(id)
            loadingAgentCatalogDeviceIds.remove(id)
        }
        for device in list.items where !device.hasReadAccess {
            forgetReadDevice(deviceID: device.deviceId)
            agentStore.deleteAgentCatalog(deviceId: device.deviceId, scope: context.scope)
            rejectedDrafts.removeAll { $0.deviceId == device.deviceId }
            recoveryStore.deleteInputRecoveries(
                deviceId: device.deviceId, scope: context.scope, cleanupFiles: true
            )
            agentCatalogs.removeValue(forKey: device.deviceId)
            selectedAgentIds.removeValue(forKey: device.deviceId)
            inFlightInputCapabilitiesDeviceIds.remove(device.deviceId)
            inFlightModelCatalogDeviceIds.remove(device.deviceId)
            inFlightAgentCatalogDeviceIds.remove(device.deviceId)
            loadingInputCapabilitiesDeviceIds.remove(device.deviceId)
            loadingModelCatalogDeviceIds.remove(device.deviceId)
            loadingAgentCatalogDeviceIds.remove(device.deviceId)
        }
        let catalogSessions = sessions + (deferredCatalog?.sessions ?? []) + recentSessions
        var inaccessibleIds = Set(catalogSessions.map(\.deviceId)).subtracting(readableIds)
        if let activeSessionDeviceId, !readableIds.contains(activeSessionDeviceId) {
            inaccessibleIds.insert(activeSessionDeviceId)
        }
        // Detail may have been opened from search or a different drawer filter.
        if let active = detail, !readableIds.contains(active.session.deviceId) {
            inaccessibleIds.insert(active.session.deviceId)
            invalidateFileAccess(scope: context.scope, session: active.session)
        }
        for deviceId in inaccessibleIds {
            filePoliciesByDevice.removeValue(forKey: deviceId)
            for session in catalogSessions where session.deviceId == deviceId {
                service.clearArtifactFiles(
                    scope: context.scope, sessionId: session.sessionId
                )
            }
            store.deleteSessions(deviceId: deviceId, scope: context.scope)
            recoveryStore.deleteInputRecoveries(
                deviceId: deviceId, scope: context.scope, cleanupFiles: true
            )
            agentStore.deleteAgentCatalog(deviceId: deviceId, scope: context.scope)
            agentCatalogs.removeValue(forKey: deviceId)
            selectedAgentIds.removeValue(forKey: deviceId)
        }
        if !inaccessibleIds.isEmpty {
            deferredCatalog?.sessions.removeAll { inaccessibleIds.contains($0.deviceId) }
            sessions.removeAll { inaccessibleIds.contains($0.deviceId) }
            cachedRecentOverflow.removeAll { inaccessibleIds.contains($0.deviceId) }
        }
        recentSessions.removeAll { !readableIds.contains($0.deviceId) }
        pruneRecentCache(retaining: readableIds)
        if case .device(let scopedId) = drawerRecentScope, !readableIds.contains(scopedId) {
            drawerRecentScope = .allReadable
        }
        if case .device(let loadedDeviceId) = recentLoadedScope, !readableIds.contains(loadedDeviceId) {
            recentLoadedScope = nil
        }
        if let drawerDeviceID = drawerAgentDeviceID, !readableIds.contains(drawerDeviceID) {
            invalidateDrawerAgentRequests(clear: true)
        }
        historyAgentFilters.retainDevices(readableIds)
        drawerAgentFilters.retainDevices(readableIds)
        if activeRecentScope != drawerRecentScope || (recentLoadedScope != drawerRecentScope && !readableIds.isEmpty) {
            refreshRecentSessions()
        }
        let nextConnectionStatuses = Dictionary(
            uniqueKeysWithValues: list.items.map { ($0.deviceId, $0.connectionStatus) }
        )
        if deviceConnectionStatuses != nextConnectionStatuses {
            deviceConnectionStatuses = nextConnectionStatuses
        }
        if let activeDevice = activeSessionDeviceId ?? detail?.session.deviceId,
           inaccessibleIds.contains(activeDevice) {
            if let activeSessionId { realtime.unsubscribe(sessionId: activeSessionId) }
            closeDetail()
            catalogErrorMessage = L10n.source("这台电脑的访问授权已失效。")
            return
        }
        guard let activeSessionId,
              let activeDeviceId = activeSessionDeviceId ?? detail?.session.deviceId,
              !inaccessibleIds.contains(activeDeviceId),
              readableIds.contains(activeDeviceId) else { return }

        if resumeFileAccess, let session = activeSessionSummary(for: activeSessionId) {
            refreshArtifactPolicyAndList(session: session, generation: detailGeneration)
        }

        let previousActiveDevice = previousDevices.first(where: { $0.deviceId == activeDeviceId })
        if let updatedActiveDevice = list.items.first(where: { $0.deviceId == activeDeviceId }),
           (previousActiveDevice?.isSyncOnly == true || previousActiveDevice?.connectionStatus != "online"),
           updatedActiveDevice.connectionStatus == "online",
           !updatedActiveDevice.isSyncOnly,
           updatedActiveDevice.deviceId != selectedCreateDevice?.deviceId {
            refreshInputMetadata(on: updatedActiveDevice)
        }

        let wasUnavailable = RemoteSessionDesktopUnavailableReason.resolve(
            device: previousDevices.first(where: { $0.deviceId == activeDeviceId }),
            connectionStatus: previousStatuses[activeDeviceId]
        ) != nil
        let updatedUnavailable = desktopUnavailableReason(for: activeDeviceId)
        if updatedUnavailable != nil {
            if detail == nil,
               detailSynchronizationState.isWaitingForRead,
               snapshotRetry.isWaiting(for: .init(sessionId: activeSessionId, generation: detailGeneration)) {
                stopDetailRefresh()
                isLoadingDetail = false
                promotePendingFallbackCacheIfNeeded(sessionId: activeSessionId)
            }
            return
        }
        guard triggerAutoDetailRecovery,
              wasUnavailable || detailErrorCode == 47001,
              detail == nil || isShowingCachedData || errorMessage != nil || detailSynchronizationState == .interrupted else {
            return
        }
        isRecheckingDetailDevice = false
        manualRecheckSessionId = nil
        if detail == nil {
            errorMessage = nil
            detailErrorCode = nil
        }
        os_log("Remote active detail auto-recovery triggered; reason=desktop_online session=%{public}@",
               log: AppLog.remote, type: .info, diagnosticID(activeSessionId))
        rebuildSnapshot(
            sessionId: activeSessionId,
            generation: detailGeneration,
            invalidatingDependentReads: detail != nil
        )
        if let session = activeSessionSummary(for: activeSessionId) {
            refreshArtifactPolicyAndList(session: session, generation: detailGeneration)
        }
    }

    private func invalidateSnapshotDependentReads() {
        approvalReadySessionId = nil
        cancelHistoryLoading(preservingRecoveryBudget: true)
        historyRepairGeneration = nil
        historyRecheck = nil
        isApplyingEvent = false
        sessionReadRequestGate.invalidate()
        cancelDetailMutations()
        areSnapshotDependentReadsSuspended = true
        gapInFlight = false
        replyContentRequestGate.cancelAll()
        replyContentStates = replyContentStates.filter { _, state in
            if case .loading = state { return false }
            return true
        }
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        artifactListInFlight = false
        hydratedArtifactPolicyGeneration = nil
        hydratedUnmatchedArtifactKeys = []
        if isLoadingArtifacts { isLoadingArtifacts = false }
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
        refreshArtifactsAfterSnapshot = true
        if var current = detail {
            current.messagesBeforeCursor = nil
            current.toolsNextCursor = nil
            current.approvalsNextCursor = nil
            current.questionsNextCursor = nil
            detail = current
        }
    }

    private func clearManualRecheckIfNeeded(sessionId: String, notifyIfStillUnavailable: Bool) {
        guard manualRecheckSessionId == sessionId else { return }
        manualRecheckSessionId = nil
        isRecheckingDetailDevice = false
        guard notifyIfStillUnavailable, detail == nil, activeSessionId == sessionId else { return }
        guard let deviceId = activeSessionDeviceId ?? activeSessionSummary(for: sessionId)?.deviceId,
              let reason = desktopUnavailableReason(for: deviceId, errorCode: detailErrorCode) else { return }
        switch reason {
        case .offline:
            detailCommandErrors.send(L10n.source("电脑仍未上线"))
        case .remoteDisabled:
            detailCommandErrors.send(L10n.source("电脑端仍未开启远程控制"))
        case .retired:
            break
        }
    }

    private func rebuildSnapshot(
        sessionId: String, generation: Int, resubscribe: Bool = true,
        invalidatingDependentReads: Bool = false, preservingHistory: Bool = true,
        silent: Bool = false, initialCache: DispatchGroup? = nil
    ) {
        // Optimistic IDs exist only on this phone; reads begin after command acknowledgement.
        guard !sessionId.hasPrefix("pending:") else {
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            return
        }
        guard isNetworkAvailable else {
            isLoadingDetail = false
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            return
        }
        guard isActive, activeSessionId == sessionId,
              let context = context, detailGeneration == generation else {
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            return
        }
        if let failed = failedCreateCommand(for: sessionId) {
            isLoadingDetail = false
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            errorMessage = failed.response?.error?.message
                ?? L10n.source("新任务未能执行，草稿已保留。")
            stopDetailRefresh()
            return
        }
        if detailMutationInFlight || isApplyingEvent || historyPage.isCommitting {
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            snapshotRefreshQueued = true
            snapshotInvalidationQueued = snapshotInvalidationQueued || invalidatingDependentReads
            return
        }
        historyContinuation?.cancel()
        historyContinuation = nil
        if invalidatingDependentReads {
            invalidateSnapshotDependentReads()
        }
        if service.readViewUnavailable, snapshotReadBaselineGeneration != generation,
           !areSnapshotDependentReadsSuspended {
            // A previous detail may have disabled read-view. Never send cached
            // read-view cursors to legacy pagination while loading this detail.
            isCurrentControlReady = false
            invalidateSnapshotDependentReads()
        }
        if snapshotRetry.coalesceIfWaiting(
            for: .init(sessionId: sessionId, generation: generation),
            intent: .init(resubscribe: resubscribe, preservingHistory: preservingHistory, silent: silent)
        ) {
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            RemoteSyncDiagnostics.record("snapshot_retry_coalesced")
            return
        }
        if snapshotInFlight {
            clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: false)
            if resubscribe { snapshotRefreshQueued = true }
            return
        }
        snapshotInFlight = true
        let expectedConnectivityRevision = connectivityRevision
        let hasRenderedLiveDetail = detail?.session.sessionId == sessionId
            && !isShowingCachedData
            && errorMessage == nil
            && detailSynchronizationState != .interrupted
        if !(silent && hasRenderedLiveDetail) && !isLoadingDetail {
            isLoadingDetail = true
        }
        let apply: (Result<RemoteSessionService.SessionRead, Error>) -> Void = { [weak self] result in
            guard let self, self.detailGeneration == generation else { return }
            guard self.connectivityRevision == expectedConnectivityRevision else {
                if self.isLoadingDetail { self.isLoadingDetail = false }
                os_log("Remote snapshot reply ignored; reason=connectivity_changed",
                       log: AppLog.remote, type: .info)
                self.finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: false)
                return
            }
            if case .success = result { self.snapshotRetry.resetRateLimitBudget() }
            switch result {
            case .failure(let error):
                if self.approvalReadySessionId != nil { self.approvalReadySessionId = nil }
                if self.isLoadingDetail { self.isLoadingDetail = false }
                self.handleDetailFailure(
                    error, sessionId: sessionId, preservingHistory: preservingHistory,
                    resubscribe: resubscribe || self.snapshotRefreshQueued
                )
                self.finishSnapshotRefresh(
                    sessionId: sessionId, generation: generation, didApplySnapshot: false
                )
            case .success(.snapshot(let snapshot)):
                let expectedDeviceId = self.activeSessionDeviceId ?? self.detail?.session.deviceId
                    ?? self.sessions.first(where: { $0.sessionId == sessionId })?.deviceId
                guard snapshot.session.sessionId == sessionId,
                      expectedDeviceId == nil || expectedDeviceId == snapshot.session.deviceId else {
                    if self.isLoadingDetail { self.isLoadingDetail = false }
                    self.isCurrentControlReady = false
                    self.detailSynchronizationState = .interrupted
                    self.errorMessage = L10n.source("会话内容已更新，请重新打开。")
                    os_log("Remote renderer snapshot rejected; reason=identity_mismatch",
                           log: AppLog.renderer, type: .error)
                    self.finishSnapshotRefresh(
                        sessionId: sessionId, generation: generation, didApplySnapshot: false
                    )
                    return
                }
                guard self.acceptSnapshotRead(snapshot.snapshotSeq, sessionId: sessionId, generation: generation) else { return }
                self.serverClock.update(serverTime: snapshot.serverTime)
                self.applyFullSnapshot(
                    snapshot, sessionId: sessionId, generation: generation,
                    resubscribe: resubscribe, scope: context.scope,
                    preservingHistory: preservingHistory
                )
            case .success(.view(let view)):
                guard view.viewVersion == "1", view.identity.sessionId == sessionId,
                      let expectedDeviceId = self.activeSessionDeviceId ?? self.detail?.session.deviceId
                        ?? self.sessions.first(where: { $0.sessionId == sessionId })?.deviceId ?? view.session?.deviceId,
                      view.identity.deviceId == expectedDeviceId,
                      view.session.map({ $0.sessionId == sessionId && $0.deviceId == expectedDeviceId }) ?? true else {
                    if self.approvalReadySessionId != nil { self.approvalReadySessionId = nil }
                    if self.isLoadingDetail { self.isLoadingDetail = false }
                    self.errorMessage = L10n.source("会话内容已更新，请重新打开。")
                    self.finishSnapshotRefresh(
                        sessionId: sessionId, generation: generation, didApplySnapshot: false
                    )
                    return
                }
                guard self.acceptSnapshotRead(view.readSeq, sessionId: sessionId, generation: generation) else { return }
                self.snapshotReadBaselineGeneration = nil
                self.serverClock.update(serverTime: view.serverTime)
                if !view.approvalsReady && self.approvalReadySessionId != nil {
                    self.approvalReadySessionId = nil
                }
                if self.isCurrentControlReady != view.decisionsReady {
                    self.isCurrentControlReady = view.decisionsReady
                }
                if let snapshot = view.completeSnapshot {
                    self.applyFullSnapshot(
                        snapshot, sessionId: sessionId, generation: generation,
                        resubscribe: resubscribe, scope: context.scope, fromReadView: true,
                        preservingHistory: preservingHistory
                    )
                } else {
                    self.applyPartialReadView(
                        view, sessionId: sessionId, generation: generation,
                        resubscribe: resubscribe, scope: context.scope,
                        preservingHistory: preservingHistory
                    )
                }
            }
        }
        service.fetchSessionRead(
            sessionId: sessionId,
            allowsPartialRead: capabilities?.capabilities.contains("partial_read_view_v1") == true,
            user: context.user, localDevice: context.localDevice,
            onFallback: { [weak self] in
                guard let self, self.detailGeneration == generation else { return }
                os_log("Remote renderer read fallback; source=detail rebuilding=true",
                       log: AppLog.renderer, type: .info)
                self.isCurrentControlReady = false
                self.invalidateSnapshotDependentReads()
            }
        ) { result in
            if let initialCache {
                initialCache.notify(queue: .main) { apply(result) }
            } else {
                apply(result)
            }
        }
    }

    private func acceptSnapshotRead(_ seq: String, sessionId: String, generation: Int) -> Bool {
        let fallback = pendingFallbackCache?.generation == generation ? pendingFallbackCache?.cache : nil
        let previous = detail ?? fallback
        let applied = previous?.storageEpoch == store.conversationCacheEpoch ? previous?.lastAppliedSeq : nil
        guard RemoteSessionCache.acceptsRead(seq, after: applied) else {
            ignoreStaleSnapshot(sessionId: sessionId, generation: generation)
            return false
        }
        return true
    }

    private func ignoreStaleSnapshot(sessionId: String, generation: Int) {
        if isLoadingDetail { isLoadingDetail = false }
        promotePendingFallbackCacheIfNeeded(sessionId: sessionId)
        finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: false)
        let delay = partialReadBackoff.delay(version: [sessionId, "stale"], retryAfterMs: nil)
        scheduleDetailRefresh(after: delay)
    }

    private func applyPartialReadView(
        _ view: RemoteSessionReadView, sessionId: String, generation: Int,
        resubscribe: Bool, scope: RemoteOwnerScope, preservingHistory: Bool = false
    ) {
        let incomingSession = view.sessionForMerge
        guard let baseSession = detail?.session ?? incomingSession else {
            isLoadingDetail = false
            finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: false)
            let isDesktopUnavailable = activeSessionDeviceId.flatMap { desktopUnavailableReason(for: $0) } != nil
            if !isDesktopUnavailable {
                scheduleDetailRefresh(after: partialReadRetryDelay(view), replacingDeadline: true)
            }
            return
        }
        var cache = detail ?? RemoteSessionCache(
            session: baseSession, messages: [], tools: [], approvals: [], questions: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, questionsNextCursor: nil,
            lastAppliedSeq: view.readSeq, cacheGeneration: 0, storageEpoch: store.conversationCacheEpoch
        )
        if let session = incomingSession { cache.session = cache.session.merged(with: session) }
        var historyWindow = cache
        historyWindow.messages = view.messages.items
        historyWindow.messagesBeforeCursor = view.messages.beforeCursor
        historyWindow.lastAppliedSeq = view.readSeq
        if preservingHistory, !areSnapshotDependentReadsSuspended, let previous = detail {
            historyWindow.retainEarlierHistory(from: previous.historyBaseline(
                revalidating: shouldRevalidateHistory, freshCursor: view.messages.beforeCursor,
                coverage: cache.session.historyCoverage
            ))
        }
        cache.messages = RemoteSessionMerge.messages(
            cache.messages,
            incoming: view.messages.items.filter { item in
                guard let deleted = cache.messageTombstones[item.id] else { return true }
                return RemoteDecimalString.compare(item.revision, deleted) == .orderedDescending
            },
            preferIncomingOnSameRevision: true
        )
        cache.tools = RemoteSessionMerge.tools(cache.tools, incoming: view.tools.items)
        cache.approvals = RemoteSessionMerge.approvals(
            cache.approvals, incoming: view.decisions.approvals, replacingPending: view.approvalsReady
        )
        cache.questions = RemoteQuestionMerge.merge(cache.questions, incoming: view.decisions.questions)
        // Retain the oldest loaded cursor only for an overlapping routine refresh.
        cache.messagesBeforeCursor = historyWindow.messagesBeforeCursor
        cache.toolsNextCursor = view.tools.nextCursor ?? cache.toolsNextCursor
        cache.approvalsNextCursor = view.approvalsReady ? view.decisions.approvalsNextCursor
            : (view.decisions.approvalsNextCursor ?? cache.approvalsNextCursor)
        cache.questionsNextCursor = view.decisions.questionsNextCursor ?? cache.questionsNextCursor
        let connectivity = connectivityRevision
        let publishPartialState: (RemoteSessionCache, Bool) -> Void = { [weak self] publishedCache, didChangeContent in
            guard let self else { return }
            if self.isLoadingDetail { self.isLoadingDetail = false }
            let nextApprovalReadySessionId = view.approvalsReady && self.connectivityRevision == connectivity ? sessionId : nil
            if self.approvalReadySessionId != nextApprovalReadySessionId {
                self.approvalReadySessionId = nextApprovalReadySessionId
            }
            self.clearPendingFallbackCache()
            self.partialReadReply = nil
            if let session = incomingSession, view.sessionState == "complete", session.latestSeq == view.readSeq,
               let reply = RemoteSessionReadState.latestReplyOnPage(view.messages.items) {
                self.partialReadReply = (session, reply)
            }
            if !self.isShowingPartialData { self.isShowingPartialData = true }
            if publishedCache.messagesBeforeCursor != self.detail?.messagesBeforeCursor {
                if self.detail != nil && publishedCache.messagesBeforeCursor != nil {
                    self.historyRepairGeneration = generation
                }
                self.historyPagination.reset(preservingRecoveryBudget: true)
            }
            if publishedCache.messagesBeforeCursor == nil { self.historyRepairGeneration = nil }
            if didChangeContent {
                self.detail = publishedCache
            } else {
                self.markDisplayedDetailRead()
            }
            self.reconcileQuestionResponseLocks(with: publishedCache)
            self.reconcileOptimisticCreate(in: publishedCache)
            self.removeCommandsRepresented(in: publishedCache)
            self.clearDetailRefreshBoostIfSettled(publishedCache)
            if self.isShowingCachedData { self.isShowingCachedData = false }
            if self.errorMessage != nil { self.errorMessage = nil }
            if self.detailErrorCode != nil { self.detailErrorCode = nil }
            if self.detailSynchronizationState != .syncing { self.detailSynchronizationState = .syncing }
            self.areSnapshotDependentReadsSuspended = false
            self.syncMissingArtifactManifestsIfNeeded(in: publishedCache, generation: generation)
            if resubscribe || !self.realtime.hasActiveSubscription(for: sessionId) {
                self.realtime.subscribe(sessionId: sessionId, afterSeq: publishedCache.lastAppliedSeq)
            }
        }
        if let existing = detail, !isShowingCachedData,
           existing.storageEpoch == store.conversationCacheEpoch,
           existing.hasSameContent(as: cache) {
            publishPartialState(existing, false)
            finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: false)
            resumeConversationHistoryIfNeeded()
            scheduleDetailRefresh(after: partialReadRetryDelay(view), replacingDeadline: true)
            return
        }
        cache.cacheGeneration += 1
        store.persistSessionCache(cache, scope: scope) { [weak self] result in
            guard let self, self.detailGeneration == generation else { return }
            if case .success = result {
                publishPartialState(cache, true)
            } else if case .failure(.staleSnapshot) = result {
                self.ignoreStaleSnapshot(sessionId: sessionId, generation: generation)
                return
            } else if case .failure(let error) = result {
                if self.isLoadingDetail { self.isLoadingDetail = false }
                self.detailSynchronizationState = .interrupted
                self.errorMessage = error.localizedDescription
            }
            self.finishSnapshotRefresh(
                sessionId: sessionId, generation: generation, didApplySnapshot: false
            )
            self.resumeConversationHistoryIfNeeded()
            self.scheduleDetailRefresh(after: self.partialReadRetryDelay(view), replacingDeadline: true)
        }
    }

    private var partialReadBackoff = RemotePartialReadBackoff()

    private func partialReadRetryDelay(_ view: RemoteSessionReadView) -> TimeInterval {
        partialReadBackoff.delay(version: [view.identity.sessionId, view.readSeq, view.readerGeneration,
            view.activeSnapshotVersion, view.controlCheckpointVersion, view.sessionState, view.control.state,
            view.decisions.state, view.displayState], retryAfterMs: view.control.retryAfterMs,
            activeInterval: RemoteDetailRefreshPolicy.interval(run: view.session?.run, messages: view.messages.items,
                awaitingProjection: optimisticCreate?.sessionId == view.identity.sessionId))
    }

    private func applyFullSnapshot(
        _ snapshot: RemoteSessionSnapshot, sessionId: String, generation: Int,
        resubscribe: Bool, scope: RemoteOwnerScope, fromReadView: Bool = false,
        preservingHistory: Bool = false
    ) {
        if preservingHistory, !areSnapshotDependentReadsSuspended,
           let previous = detail, previous.session.sessionId == sessionId,
           !isShowingCachedData, !isShowingPartialData,
           detailSynchronizationState == .ready, isCurrentControlReady,
           approvalReadySessionId == sessionId, errorMessage == nil, detailErrorCode == nil,
           pendingFallbackCache == nil, optimisticCreate?.sessionId != sessionId,
           !refreshArtifactsAfterSnapshot, !shouldRevalidateHistory,
           previous.storageEpoch == store.conversationCacheEpoch {
            let projected = RemoteSessionCache.projectedSnapshot(
                snapshot, preservingHistoryFrom: previous, storageEpoch: previous.storageEpoch
            )
            if projected.hasSameContent(as: previous) {
                if isLoadingDetail { isLoadingDetail = false }
                snapshotReadBaselineGeneration = fromReadView ? nil : generation
                observeReadState([previous.session], serverTime: snapshot.serverTime)
                removeCommandsRepresented(in: previous)
                clearDetailRefreshBoostIfSettled(previous)
                syncMissingArtifactManifestsIfNeeded(in: previous, generation: generation)
                discardBufferedEvents(through: previous.lastAppliedSeq)
                let shouldResubscribe = resubscribe || !realtime.hasActiveSubscription(for: previous.session.sessionId)
                if shouldResubscribe {
                    realtime.subscribe(sessionId: previous.session.sessionId, afterSeq: previous.lastAppliedSeq)
                }
                finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: true)
                return
            }
        }
        var roleCounts = [String: Int]()
        for item in snapshot.messages.items {
            guard case .message(let message) = item else {
                if case .reference(let reference) = item {
                    os_log(
                        "Remote snapshot item; session=%{public}@ message=%{public}@ kind=reference revision=%{public}@ ui_visible=true",
                        log: AppLog.remote,
                        type: .info,
                        self.diagnosticID(sessionId),
                        self.diagnosticID(reference.messageId),
                        reference.revision
                    )
                }
                continue
            }
            roleCounts[message.role, default: 0] += 1
            let blockTypes = message.blocks.map(\.type).joined(separator: ",")
            let isToolOnly = !message.blocks.isEmpty
                && message.blocks.allSatisfy { $0.type == "tool" }
            os_log(
                "Remote snapshot item; session=%{public}@ message=%{public}@ role=%{public}@ status=%{public}@ revision=%{public}@ run=%{public}@ command=%{public}@ content_state=%{public}@ blocks=%{public}@ preview_empty=%{public}@ ui_visible=%{public}@",
                log: AppLog.remote,
                type: .info,
                self.diagnosticID(sessionId),
                self.diagnosticID(message.messageId),
                message.role,
                message.status,
                message.revision,
                self.diagnosticID(message.runId),
                self.diagnosticID(message.commandId),
                message.contentState,
                blockTypes.isEmpty ? "none" : blockTypes,
                message.preview.isEmpty ? "true" : "false",
                (message.role != "tool" && !isToolOnly) ? "true" : "false"
            )
        }
        os_log(
            "Remote snapshot received; session=%{public}@ control_version=%{public}@ input_version=%{public}@ seq=%{public}@ user=%{public}d assistant=%{public}d tool=%{public}d notice=%{public}d",
            log: AppLog.remote,
            type: .info,
            self.diagnosticID(sessionId),
            snapshot.session.controlVersion,
            snapshot.session.inputVersion ?? "none",
            snapshot.snapshotSeq,
            roleCounts["user", default: 0],
            roleCounts["assistant", default: 0],
            roleCounts["tool", default: 0],
            roleCounts["notice", default: 0]
        )
        RemoteSyncDiagnostics.record("credits_snapshot supported=\(supportsTaskCredits(on: snapshot.session.deviceId)) task_present=\(snapshot.session.taskUsage != nil) turns_present=\(snapshot.messages.items.contains { if case .message(let message) = $0 { return message.turnUsage != nil }; return false })")
        let expectedConnectivityRevision = connectivityRevision
        let fallback = pendingFallbackCache?.generation == generation ? pendingFallbackCache?.cache : nil
        let previous = preservingHistory && !areSnapshotDependentReadsSuspended ? (detail ?? fallback) : nil
        let revalidating = shouldRevalidateHistory || isShowingCachedData || fallback != nil
        var resumeCheck = false
        if revalidating {
            historyRecheck = nil
            historyRecheckPages = 0
            if let previous, previous.storageEpoch == store.conversationCacheEpoch,
               deviceListState == .received, let projection = capabilities?.negotiatedProjectionVersion,
               let device = devices.first(where: { $0.deviceId == snapshot.session.deviceId && $0.hasReadAccess }),
               let check = RemoteHistoryRecheck(scope: scope, grant: device.grant, snapshot: snapshot, projection: projection) {
                historyRecheck = check
                // A speculative recheck ends when its sequence changes. Do not
                // turn it into an unbounded repair of a proven history gap.
                resumeCheck = check.canResume(previous)
                historyPagination.reset(preservingRecoveryBudget: true)
            }
        } else if historyRecheck?.readSeq != snapshot.snapshotSeq {
            historyRecheck = nil
        }
        let history = previous?.historyBaseline(
            revalidating: revalidating && !resumeCheck,
            freshCursor: snapshot.messages.beforeCursor, coverage: snapshot.session.historyCoverage
        )
        self.store.replaceSessionSnapshot(
            snapshot, scope: scope, preservingHistoryFrom: history
        ) { [weak self] stored in
            guard let self = self, self.detailGeneration == generation else { return }
            guard self.connectivityRevision == expectedConnectivityRevision else {
                if self.isLoadingDetail { self.isLoadingDetail = false }
                os_log("Remote cached snapshot publication skipped; reason=connectivity_changed",
                       log: AppLog.remote, type: .info)
                self.finishSnapshotRefresh(sessionId: sessionId, generation: generation, didApplySnapshot: false)
                return
            }
            if self.isLoadingDetail { self.isLoadingDetail = false }
            let didApplySnapshot: Bool
            switch stored {
            case .failure(.staleSnapshot):
                self.ignoreStaleSnapshot(sessionId: sessionId, generation: generation)
                return
            case .failure(let error):
                didApplySnapshot = false
                self.detailSynchronizationState = .interrupted
                self.errorMessage = error.localizedDescription
            case .success(let cache):
                self.clearPendingFallbackCache()
                self.snapshotReadBaselineGeneration = fromReadView ? nil : generation
                didApplySnapshot = true
                if self.approvalReadySessionId != sessionId { self.approvalReadySessionId = sessionId }
                if !self.isCurrentControlReady { self.isCurrentControlReady = true }
                if self.detailSynchronizationState != .ready { self.detailSynchronizationState = .ready }
                if self.isShowingPartialData { self.isShowingPartialData = false }
                self.auditArtifactBlocks(in: cache)
                self.observeReadState([cache.session], serverTime: snapshot.serverTime)
                // A discarded baseline has no cursor to compare. Its first page
                // is a cold open, not evidence of a gap across the entire history.
                if self.historyRecheck == nil, let previous,
                   cache.messagesBeforeCursor != nil,
                   cache.messagesBeforeCursor == snapshot.messages.beforeCursor,
                   previous.messagesBeforeCursor != cache.messagesBeforeCursor {
                    self.historyRepairGeneration = generation
                }
                if cache.messagesBeforeCursor != (self.detail ?? fallback)?.messagesBeforeCursor {
                    self.historyPagination.reset(preservingRecoveryBudget: true)
                }
                if cache.messagesBeforeCursor == nil {
                    self.historyRepairGeneration = nil
                    self.historyRecheck = nil
                }
                let publishedCache: RemoteSessionCache
                if let existing = self.detail, existing.hasSameContent(as: cache) {
                    publishedCache = existing
                    self.storeMemoryDetailCache(existing, scope: scope)
                } else {
                    publishedCache = cache
                    self.detail = cache
                }
                self.reconcileQuestionResponseLocks(with: publishedCache)
                self.reconcileOptimisticCreate(in: publishedCache)
                self.removeCommandsRepresented(in: publishedCache)
                self.clearDetailRefreshBoostIfSettled(publishedCache)
                self.syncMissingArtifactManifestsIfNeeded(in: publishedCache, generation: generation)
                if self.isShowingCachedData { self.isShowingCachedData = false }
                if self.errorMessage != nil { self.errorMessage = nil }
                if self.detailErrorCode != nil { self.detailErrorCode = nil }
                self.discardBufferedEvents(through: publishedCache.lastAppliedSeq)
                let shouldResubscribe = resubscribe || !self.realtime.hasActiveSubscription(for: publishedCache.session.sessionId)
                if shouldResubscribe {
                    self.realtime.subscribe(sessionId: publishedCache.session.sessionId, afterSeq: publishedCache.lastAppliedSeq)
                }
                os_log(
                    "Remote session snapshot applied; session=%{public}@ seq=%{public}@ messages=%{public}ld resubscribed=%{public}@",
                    log: AppLog.remote, type: .info,
                    self.diagnosticID(sessionId), publishedCache.lastAppliedSeq,
                    publishedCache.messages.count, shouldResubscribe ? "true" : "false"
                )
                os_log(
                    "Remote renderer state published; source=snapshot session=%{public}@ seq=%{public}@ messages=%{public}ld",
                    log: AppLog.renderer, type: .info,
                    self.diagnosticID(sessionId), publishedCache.lastAppliedSeq,
                    publishedCache.messages.count
                )
            }
            self.finishSnapshotRefresh(
                sessionId: sessionId, generation: generation,
                didApplySnapshot: didApplySnapshot
            )
        }
    }

    private func finishSnapshotRefresh(
        sessionId: String, generation: Int, didApplySnapshot: Bool
    ) {
        snapshotInFlight = false
        clearManualRecheckIfNeeded(sessionId: sessionId, notifyIfStillUnavailable: true)
        if let session = detail?.session, session.sessionId == sessionId {
            RemoteListDiagnostics.record("detail_control session=\(diagnosticID(sessionId)) run=\(diagnosticID(session.run?.runId)) run_status=\(session.run?.status ?? "none") ready=\(isCurrentControlReady) submitting=\(isSubmittingCommand) can_send=\(canContinueCurrentSession) can_stop=\(canCancelCurrentRun)")
        }
        if snapshotRetry.isWaiting(for: .init(sessionId: sessionId, generation: generation)) {
            // The server-directed retry already covers queued reads. Continue applying
            // live events while waiting, without creating another snapshot timer.
            snapshotRefreshQueued = false
            resumeDetailWork(historyDelay: nil)
            return
        }
        if snapshotRefreshQueued {
            snapshotRefreshQueued = false
            let invalidate = snapshotInvalidationQueued
            snapshotInvalidationQueued = false
            DispatchQueue.main.async { [weak self] in
                self?.rebuildSnapshot(sessionId: sessionId, generation: generation,
                                      invalidatingDependentReads: invalidate)
            }
        } else {
            if didApplySnapshot {
                areSnapshotDependentReadsSuspended = false
                shouldRevalidateHistory = false
                updateDecisionDeadlines()
                checkTerminalDelivery()
                if let detail, RemoteDetailRefreshPolicy.canCancelRoutinePoll(after: detail) {
                    detailRefresh.cancelRoutinePoll()
                }
                resumeConversationHistoryIfNeeded()
            }
            if didApplySnapshot, refreshArtifactsAfterSnapshot,
               let session = detail?.session, session.sessionId == sessionId {
                refreshArtifactsAfterSnapshot = false
                refreshArtifactPolicyAndList(session: session, generation: generation)
            }
            resumeDetailWork()
            if let session = detail?.session, inputVersionConflict?.resolved(by: session) == true {
                inputVersionConflict = nil
            }
            if let delay = inputVersionConflict?.nextRetryDelay() {
                scheduleDetailRefresh(after: delay)
            } else {
                scheduleDetailRefresh()
            }
        }
    }

    private func resumeConversationHistoryIfNeeded() {
        guard detail?.messagesBeforeCursor?.isEmpty == false, !historyPagination.isBlocked else {
            finishHistoryPage()
            return
        }
        scheduleHistoryContinuation()
    }

    /// Keeps diagnostics correlatable without writing full backend identifiers to device logs.
    private func diagnosticID(_ value: String?) -> String {
        guard let value = value, !value.isEmpty else { return "none" }
        return String(value.suffix(8))
    }

    private func discardBufferedEvents(through seq: String) {
        let stale = bufferedEvents.keys.filter {
            RemoteDecimalString.compare($0, seq) != .orderedDescending
        }
        for key in stale {
            if let (_, size) = bufferedEvents.removeValue(forKey: key) { bufferedBytes -= size }
        }
    }

    private func refreshDetailIfCatalogIsAhead(_ sessions: [RemoteSessionSummary]) {
        guard let active = detail, activeSessionId == active.session.sessionId,
              let summary = sessions.first(where: { $0.sessionId == active.session.sessionId }),
              RemoteDetailRefreshPolicy.catalogIsAhead(summary, of: active) else { return }
        os_log("Remote session catalog is ahead of active detail; scheduling snapshot",
               log: AppLog.remote, type: .info)
        scheduleDetailRefresh(after: 1)
    }

    func requestProjectionRefreshIfNeeded(sessionId: String) {
        guard isActive, activeSessionId == sessionId, !sessionId.hasPrefix("pending:") else { return }
        scheduleDetailRefresh(after: 1.5)
    }

    private func scheduleDetailRefresh(after delay: TimeInterval? = nil, replacingDeadline: Bool = false) {
        guard isActive, let sessionId = activeSessionId,
              !sessionId.hasPrefix("pending:"),
              !snapshotRetry.isWaiting(for: .init(sessionId: sessionId, generation: detailGeneration)) else { return }
        let awaitingOptimisticCreate = optimisticCreate?.sessionId == sessionId
        let runInterval = RemoteDetailRefreshPolicy.interval(
            run: detail?.session.run,
            messages: detail?.messages ?? [],
            awaitingProjection: awaitingOptimisticCreate
        )
        let boosted = detailRefreshBoostUntil.map { $0 > Date() } ?? false
        guard delay != nil || runInterval != nil || boosted else { return }
        let interval = delay ?? runInterval ?? 6
        detailRefresh.request(
            for: .init(sessionId: sessionId, generation: detailGeneration), after: interval,
            replacingDeadline: replacingDeadline, routine: delay == nil
        )
    }

    private func clearDetailRefreshBoostIfSettled(_ cache: RemoteSessionCache) {
        guard detailRefreshBoostUntil != nil else { return }
        let sessionId = cache.session.sessionId
        let hasPendingRunCommand = pendingCommands.values.contains { command in
            (command.request.sessionId ?? command.response?.sessionId) == sessionId
                && [.createSession, .sendMessage].contains(command.request.type)
                && !command.status.isTerminal
                && !commandIsRepresentedInDetail(command, sessionId: sessionId)
        }
        if RemoteDetailRefreshPolicy.shouldClearRefreshBoost(
            run: cache.session.run,
            messages: cache.messages,
            awaitingProjection: optimisticCreate?.sessionId == sessionId,
            hasPendingRunCommand: hasPendingRunCommand
        ) {
            detailRefreshBoostUntil = nil
        }
    }

    private func performDetailRefresh(for key: RemoteDetailRefreshScheduler.Key) {
        guard isActive, activeSessionId == key.sessionId, detailGeneration == key.generation else { return }
        guard UIApplication.shared.applicationState == .active else {
            scheduleDetailRefresh(after: 15)
            return
        }
        if snapshotInFlight {
            scheduleDetailRefresh(after: 3)
            return
        }
        os_log("Remote session fallback snapshot requested", log: AppLog.remote, type: .info)
        rebuildSnapshot(
            sessionId: key.sessionId, generation: key.generation,
            resubscribe: false, preservingHistory: true, silent: true
        )
    }

    private func stopDetailRefresh() {
        partialReadBackoff = RemotePartialReadBackoff()
        snapshotRetry.cancel()
        detailRefresh.cancel()
        detailRefreshBoostUntil = nil
        snapshotRefreshQueued = false
        snapshotInvalidationQueued = false
        cancelHistoryLoading()
        isApplyingEvent = false
    }

    private func receiveEvent(_ data: Data?) {
        guard let data = data, data.count <= 1_048_576,
              let event = try? JSONDecoder().decode(RemoteSessionEvent.self, from: data) else {
            DiagnosticLog.record("session_event_invalid_payload", category: .remote)
            os_log("Remote session WebSocket event dropped; reason=invalid_payload", log: AppLog.remote, type: .error)
            return
        }
        guard let cache = detail, event.sessionId == cache.session.sessionId else {
            DiagnosticLog.sampled("session_event_drop reason=inactive_session", key: .sessionDrop)
            os_log("Remote session WebSocket event dropped; reason=inactive_session type=%{public}@ seq=%{public}@",
                   log: AppLog.remote, type: .debug, event.eventType, event.seq)
            return
        }
        os_log("Remote session WebSocket event received; type=%{public}@ seq=%{public}@ cached_seq=%{public}@",
               log: AppLog.remote, type: .info, event.eventType, event.seq, cache.lastAppliedSeq)
        DiagnosticLog.sampled("session_event_received session=\(diagnosticID(event.sessionId)) bytes=\(data.count)", key: .sessionReceive)
        if event.eventType == "message.delta" {
            os_log(
                "Remote message delta received; seq=%{public}@ payload_bytes=%{public}d",
                log: AppLog.remote, type: .info, event.seq, data.count
            )
        }
        guard RemoteDecimalString.compare(event.seq, cache.lastAppliedSeq) == .orderedDescending else {
            DiagnosticLog.sampled("session_event_drop reason=stale_seq", key: .sessionDrop)
            os_log("Remote session WebSocket event dropped; reason=stale_seq", log: AppLog.remote, type: .debug)
            return
        }
        if bufferedEvents[event.seq] == nil {
            bufferedEvents[event.seq] = (event, data.count)
            bufferedBytes += data.count
        }
        guard bufferedEvents.count <= 200, bufferedBytes <= 1_048_576 else {
            DiagnosticLog.record("session_event_buffer_overflow count=\(bufferedEvents.count) bytes=\(bufferedBytes)", category: .remote)
            os_log("Remote session event buffer exceeded budget; rebuilding", log: AppLog.remote, type: .error)
            clearEventBuffer()
            rebuildSnapshot(
                sessionId: event.sessionId, generation: detailGeneration,
                invalidatingDependentReads: true
            )
            return
        }
        drainEvents()
    }

    private func drainEvents() {
        guard !snapshotInFlight, !gapInFlight, !detailMutationInFlight,
              !historyPage.isCommitting, !isApplyingEvent, let cache = detail,
              let next = RemoteDecimalString.successor(of: cache.lastAppliedSeq) else { return }
        guard let (event, size) = bufferedEvents.removeValue(forKey: next) else {
            if bufferedEvents.keys.contains(where: { RemoteDecimalString.compare($0, next) == .orderedDescending }) {
                fillGap(afterSeq: cache.lastAppliedSeq)
            } else if replayRecovery?.sessionId == cache.session.sessionId,
                      replayRecovery?.generation == detailGeneration {
                replayRecovery = nil
                realtime.resumeSubscriptionAfterReplay(
                    sessionId: cache.session.sessionId, lastAppliedSeq: cache.lastAppliedSeq
                )
            }
            return
        }
        bufferedBytes -= size
        isApplyingEvent = true
        switch RemoteSessionEventReducer.reduce(event, into: cache) {
        case .applied(let updated): commitEvent(updated, event: event)
        case .needsMessage(let id, let revision): resolveMessageReference(event: event, messageId: id, revision: revision)
        case .rebuild, .invalid:
            isApplyingEvent = false
            DiagnosticLog.record("session_event_rebuild_required", category: .remote)
            os_log("Remote session event requires snapshot rebuild; event_type=%{public}@", log: AppLog.remote, type: .info, event.eventType)
            rebuildSnapshot(
                sessionId: event.sessionId, generation: detailGeneration,
                invalidatingDependentReads: true
            )
        case .deleted:
            handleDeletedSession(event.sessionId)
        }
    }

    private func commitEvent(_ cache: RemoteSessionCache, event: RemoteSessionEvent) {
        guard let context = context else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        store.persistSessionEvent(event, resultingCache: cache, scope: context.scope) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken) else { return }
            self.isApplyingEvent = false
            switch result {
            case .failure:
                DiagnosticLog.record("session_event_persist_failed", category: .remote)
                os_log(
                    "Remote session event persistence failed; type=%{public}@ seq=%{public}@ action=rebuild_snapshot",
                    log: AppLog.remote, type: .error, event.eventType, event.seq
                )
                self.rebuildSnapshot(
                    sessionId: cache.session.sessionId, generation: generation,
                    invalidatingDependentReads: true
                )
            case .success:
                self.observeReadState([cache.session], serverTime: "")
                self.backgroundActivity.recordProgress(sessionID: cache.session.sessionId, seq: event.seq)
                self.detail = cache
                self.reconcileQuestionResponseLocks(with: cache)
                if event.eventType == "run.updated", let run = cache.session.run {
                    let suppressedStreamingCount = cache.messages.reduce(into: 0) { count, item in
                        guard case .message(let message) = item,
                              message.status == "streaming",
                              !RemoteActivityPresentation.showsStreamingIndicator(
                                  for: message, run: run
                              ) else { return }
                        count += 1
                    }
                    if suppressedStreamingCount > 0 {
                        os_log(
                            "Remote renderer suppressed stale streaming indicators; run_status=%{public}@ count=%{public}d",
                            log: AppLog.renderer, type: .info,
                            run.status, suppressedStreamingCount
                        )
                    }
                }
                self.reconcileOptimisticCreate(in: cache)
                self.removeCommandsRepresented(in: cache)
                self.clearDetailRefreshBoostIfSettled(cache)
                if event.eventType == "run.updated" || event.eventType.hasPrefix("message.") {
                    self.checkTerminalDelivery(refreshOnTransition: event.eventType == "run.updated")
                }
                // A stream can begin after an idle snapshot, when no timer exists.
                self.scheduleDetailRefresh()
                if event.eventType == "artifact.changed",
                   let artifactId = event.payload.artifactId,
                   let revision = event.payload.revision {
                    if self.filePoliciesByDevice[cache.session.deviceId] == nil,
                       self.hydratedArtifactPolicyGeneration != generation {
                        self.hydratedArtifactPolicyGeneration = generation
                        self.refreshArtifactPolicyAndList(
                            session: cache.session, generation: generation, silent: true
                        )
                    } else {
                        self.refreshArtifactFromEvent(
                            sessionId: cache.session.sessionId,
                            artifactId: artifactId, revision: revision
                        )
                    }
                } else if event.eventType == "message.upsert" || event.eventType == "message.ref" {
                    self.syncMissingArtifactManifestsIfNeeded(in: cache, generation: generation)
                }
                DiagnosticLog.sampled("session_event_applied session=\(self.diagnosticID(cache.session.sessionId)) seq=\(cache.lastAppliedSeq) messages=\(cache.messages.count) buffered=\(self.bufferedEvents.count)", key: .sessionApply)
                self.realtime.acknowledge(sessionId: cache.session.sessionId, lastAppliedSeq: cache.lastAppliedSeq)
                os_log("Remote session WebSocket event applied; type=%{public}@ seq=%{public}@",
                       log: AppLog.remote, type: .info, event.eventType, event.seq)
                os_log(
                    "Remote renderer state published; source=websocket type=%{public}@ seq=%{public}@ messages=%{public}ld",
                    log: AppLog.renderer, type: .debug,
                    event.eventType, event.seq, cache.messages.count
                )
                self.resumeDetailWork()
            }
        }
    }

    private func refreshArtifactFromEvent(
        sessionId: String, artifactId: String, revision: String
    ) {
        guard let context = context, activeSessionId == sessionId,
              artifacts.first(where: { $0.artifactId == artifactId }).map({
                  RemoteDecimalString.compare($0.revision, revision) == .orderedAscending
              }) ?? true else { return }
        let generation = detailGeneration
        let requestGeneration = artifactRequestGeneration
        service.fetchArtifact(
            sessionId: sessionId, artifactId: artifactId,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.artifactRequestGeneration == requestGeneration,
                  self.activeSessionId == sessionId else { return }
            switch result {
            case .success(let artifact):
                guard artifact.sessionId == sessionId, artifact.artifactId == artifactId,
                      RemoteDecimalString.compare(artifact.revision, revision) != .orderedAscending else {
                    return
                }
                let merged = Self.mergedArtifacts(self.artifacts, [artifact])
                if self.artifacts != merged {
                    self.artifacts = merged
                }
            case .failure(let error):
                if Self.isArtifactAccessDenied(error) {
                    self.service.clearArtifactFiles(scope: context.scope, sessionId: sessionId)
                    self.artifacts.removeAll { $0.artifactId == artifactId }
                }
            }
        }
    }

    private func resolveMessageReference(event: RemoteSessionEvent, messageId: String, revision: String) {
        guard let context = context, let cache = detail else { return }
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        service.fetchMessage(
            sessionId: event.sessionId, messageId: messageId, minimumRevision: revision,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  var updated = self.detail else { return }
            switch result {
            case .failure:
                self.isApplyingEvent = false
                self.rebuildSnapshot(
                    sessionId: event.sessionId, generation: generation,
                    invalidatingDependentReads: true
                )
            case .success(let value):
                if let message = value.message,
                   RemoteDecimalString.compare(message.revision, revision) != .orderedAscending {
                    updated.messageTombstones.removeValue(forKey: messageId)
                    updated.messages = RemoteSessionMerge.messages(updated.messages, incoming: [.message(message)])
                    updated.tools = RemoteSessionMerge.tools(updated.tools, incoming: value.tools)
                } else if let tombstone = value.tombstone,
                          RemoteDecimalString.compare(tombstone.revision, revision) != .orderedAscending {
                    updated.messages.removeAll { $0.id == messageId }
                    updated.messageTombstones[messageId] = tombstone.revision
                } else {
                    self.isApplyingEvent = false
                    self.rebuildSnapshot(
                        sessionId: event.sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                    return
                }
                updated.lastAppliedSeq = event.seq
                self.commitEvent(updated, event: event)
            }
        }
        _ = cache
    }

    private func fillGap(afterSeq: String) {
        guard !gapInFlight, let context = context, let sessionId = detail?.session.sessionId else { return }
        gapInFlight = true
        let generation = detailGeneration
        let readToken = sessionReadRequestGate.token
        os_log(
            "Remote session event gap detected; after_seq=%{public}@ buffered_events=%{public}ld buffered_bytes=%{public}ld",
            log: AppLog.remote, type: .info,
            afterSeq, bufferedEvents.count, bufferedBytes
        )
        fetchGapPage(
            sessionId: sessionId, afterSeq: afterSeq, context: context,
            generation: generation, readToken: readToken
        )
    }

    private func fetchGapPage(
        sessionId: String, afterSeq: String, context: Context, generation: Int,
        readToken: RemoteSessionReadRequestGate.Token
    ) {
        service.fetchEvents(
            sessionId: sessionId, afterSeq: afterSeq,
            user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken) else { return }
            switch result {
            case .failure(let error):
                let errorKind: String
                if case let RemoteAPIError.server(status, code, _, _) = error {
                    errorKind = "server_\(status)_\(code)"
                } else if case let RemoteAPIError.transport(urlError) = error {
                    errorKind = "transport_\(urlError.errorCode)"
                } else {
                    errorKind = "client"
                }
                os_log(
                    "Remote session event gap fetch failed; after_seq=%{public}@ error_kind=%{public}@ action=rebuild_snapshot",
                    log: AppLog.remote, type: .error,
                    afterSeq, errorKind
                )
                self.gapInFlight = false
                self.rebuildSnapshot(
                    sessionId: sessionId, generation: generation,
                    invalidatingDependentReads: true
                )
            case .success(let page):
                os_log(
                    "Remote session event gap page received; items=%{public}ld has_more=%{public}@ next_after_seq=%{public}@",
                    log: AppLog.remote, type: .info,
                    page.items.count, page.hasMore ? "true" : "false", page.nextAfterSeq
                )
                for event in page.items where self.bufferedEvents[event.seq] == nil {
                    let estimated = (try? JSONEncoder().encode(event).count) ?? 8_192
                    self.bufferedEvents[event.seq] = (event, estimated)
                    self.bufferedBytes += estimated
                }
                guard self.bufferedEvents.count <= 200, self.bufferedBytes <= 1_048_576 else {
                    self.gapInFlight = false
                    self.clearEventBuffer()
                    self.rebuildSnapshot(
                        sessionId: sessionId, generation: generation,
                        invalidatingDependentReads: true
                    )
                    return
                }
                if page.hasMore,
                   RemoteDecimalString.compare(page.nextAfterSeq, afterSeq) == .orderedDescending {
                    self.fetchGapPage(
                        sessionId: sessionId, afterSeq: page.nextAfterSeq,
                        context: context, generation: generation, readToken: readToken
                    )
                } else {
                    self.gapInFlight = false
                    if let cache = self.detail,
                       let next = RemoteDecimalString.successor(of: cache.lastAppliedSeq),
                       self.bufferedEvents[next] == nil,
                       self.bufferedEvents.keys.contains(where: { RemoteDecimalString.compare($0, next) == .orderedDescending }) {
                        os_log(
                            "Remote session event gap unfillable; after_seq=%{public}@ next_seq=%{public}@ action=rebuild_snapshot",
                            log: AppLog.remote, type: .error, afterSeq, next
                        )
                        self.clearEventBuffer()
                        self.rebuildSnapshot(
                            sessionId: sessionId, generation: generation,
                            invalidatingDependentReads: true
                        )
                        return
                    }
                    self.drainEvents()
                }
            }
        }
    }

    private func receiveResync(_ request: RemoteSocketResyncRequired?) {
        guard let request = request else {
            os_log("Remote session resync dropped; reason=missing_payload",
                   log: AppLog.remote, type: .error)
            return
        }
        guard request.sessionId == detail?.session.sessionId else {
            os_log("Remote session resync dropped; reason=inactive_session code=%{public}d server_reason=%{public}@",
                   log: AppLog.remote, type: .debug, request.code ?? 0, request.reason)
            return
        }
        os_log("Remote session resync handling; code=%{public}d reason=%{public}@",
               log: AppLog.remote, type: .info, request.code ?? 0, request.reason)
        if request.code == 47010 || request.reason == "SESSION_DELETED" {
            handleDeletedSession(request.sessionId)
        } else if request.code == 47002 || request.reason == "ACCESS_REVOKED" {
            handleRevokedAccess(sessionId: request.sessionId)
            refresh()
        } else if request.reason == "REPLAY_LIMIT", let seq = detail?.lastAppliedSeq {
            replayRecovery = (request.sessionId, detailGeneration)
            fillGap(afterSeq: seq)
        } else {
            rebuildSnapshot(
                sessionId: request.sessionId, generation: detailGeneration,
                invalidatingDependentReads: true
            )
        }
    }

    private func refreshAfterNetworkRecovery(sessionId: String) {
        // A transport interruption alone does not invalidate an authorized, complete
        // window. Retain its rows while checking the new head and cursor. Reject
        // outstanding page responses from before the disconnect.
        let preserveWindow = detail.map { cache in
            cache.session.sessionId == sessionId && cache.session.deviceId == activeSessionDeviceId
                && cache.storageEpoch == store.conversationCacheEpoch
                && cache.lastAppliedSeq == cache.session.latestSeq
                && deviceListState == .received
                && devices.contains { $0.deviceId == cache.session.deviceId && $0.hasReadAccess }
                && !isShowingCachedData && !isShowingPartialData && !areSnapshotDependentReadsSuspended
                && !historyPage.isCommitting && !detailMutationInFlight && !isApplyingEvent
        } ?? false
        if preserveWindow {
            cancelHistoryLoading(preservingRecoveryBudget: true)
            requestDeliveryRevalidation()
        }
        rebuildSnapshot(sessionId: sessionId, generation: detailGeneration,
                        invalidatingDependentReads: !preserveWindow)
    }

    private func restoreActiveSubscription() {
        guard isActive else {
            os_log("Remote realtime connected notification ignored; reason=view_model_inactive",
                   log: AppLog.remote, type: .debug)
            return
        }
        guard let cache = detail else {
            os_log("Remote realtime connected; active_session=false",
                   log: AppLog.remote, type: .info)
            return
        }
        requestDeliveryRevalidation()
        // A socket reconnect alone does not invalidate the loaded history window.
        // Reconcile a settled live detail like a routine poll, including resubscription.
        let preserveWindow = detailSynchronizationState == .ready
            && !isShowingCachedData && !isShowingPartialData && !areSnapshotDependentReadsSuspended
            && cache.storageEpoch == store.conversationCacheEpoch
            && cache.lastAppliedSeq == cache.session.latestSeq
            && RemoteDetailRefreshPolicy.interval(run: cache.session.run, messages: cache.messages,
                awaitingProjection: optimisticCreate?.sessionId == cache.session.sessionId) == nil
        rebuildSnapshot(
            sessionId: cache.session.sessionId, generation: detailGeneration,
            invalidatingDependentReads: !preserveWindow, silent: preserveWindow
        )
    }

    private func persistAndPublish(
        generation: Int, readToken: RemoteSessionReadRequestGate.Token,
        update: @escaping (inout RemoteSessionCache) -> Void,
        completion: ((Bool) -> Void)? = nil
    ) {
        guard let context, let sessionId = detail?.session.sessionId else { return }
        pendingDetailMutations.append { [weak self] in
            guard let self else { return }
            guard self.detailGeneration == generation,
                  self.sessionReadRequestGate.isCurrent(readToken),
                  self.context?.scope == context.scope,
                  var cache = self.detail, cache.session.sessionId == sessionId else {
                self.resumeDetailWork()
                return
            }
            update(&cache)
            self.detailMutationInFlight = true
            self.store.persistSessionCache(cache, scope: context.scope) { [weak self] result in
                guard let self, self.detailGeneration == generation,
                      self.sessionReadRequestGate.isCurrent(readToken) else { return }
                self.detailMutationInFlight = false
                switch result {
                case .success:
                    self.auditArtifactBlocks(in: cache)
                    self.observeReadState([cache.session], serverTime: "")
                    self.detail = cache
                    self.reconcileQuestionResponseLocks(with: cache)
                    self.reconcileOptimisticCreate(in: cache)
                    completion?(true)
                case .failure(let error):
                    self.errorMessage = error.localizedDescription
                    os_log("Remote cached detail publication failed; error_type=%{public}@",
                           log: AppLog.remote, type: .error, String(describing: type(of: error)))
                    completion?(false)
                }
                self.resumeDetailWork()
            }
        }
        resumeDetailWork()
    }

    private func cancelDetailMutations() {
        pendingDetailMutations.removeAll()
        detailMutationInFlight = false
    }

    private func auditArtifactBlocks(in cache: RemoteSessionCache) {
        var artifactCount = 0
        for item in cache.messages {
            guard case .message(let message) = item else { continue }
            for block in message.blocks where block.type == "artifact" {
                artifactCount += 1
                let key = [message.messageId, block.id, block.availability ?? "nil", block.reason ?? "nil"]
                    .joined(separator: "|")
                guard loggedArtifactDiagnostics.insert(key).inserted else { continue }
                DiagnosticLog.record("artifact_block session=\(DiagnosticLog.artifactField(diagnosticID(cache.session.sessionId))) msg_ref=\(DiagnosticLog.artifactField(diagnosticID(message.messageId))) artifact=\(DiagnosticLog.artifactField(diagnosticID(block.artifactId))) availability=\(DiagnosticLog.artifactField(block.availability)) reason=\(DiagnosticLog.artifactField(block.reason)) has_version=\(block.artifactVersion != nil) reference_mode=\(DiagnosticLog.artifactField(block.referenceMode)) download_supported=\(supportsArtifactDownload(for: cache.session))", category: .remote)
                os_log(
                    "Remote artifact block observed; availability=%{public}@ reason=%{public}@ has_artifact_id=%{public}@ has_version=%{public}@ reference_mode=%{public}@ metadata_readable=%{public}@",
                    log: AppLog.remote, type: block.availability == "ready" ? .info : .error,
                    block.availability ?? "missing",
                    block.reason ?? "missing",
                    block.artifactId == nil ? "false" : "true",
                    block.artifactVersion == nil ? "false" : "true",
                    block.referenceMode ?? "missing",
                    block.artifactId != nil
                        && (block.referenceMode != "pinned" || block.artifactVersion != nil)
                        ? "true" : "false"
                )
            }
        }
        let summaryKey = "block-summary|\(cache.session.sessionId)|\(artifactCount)"
        if loggedArtifactDiagnostics.insert(summaryKey).inserted {
            os_log(
                "Remote artifact block summary; artifact_count=%{public}d message_count=%{public}d",
                log: AppLog.remote, type: .info, artifactCount, cache.messages.count
            )
        }
    }

    private func auditArtifactManifests(_ artifacts: [RemoteArtifact]) {
        for artifact in artifacts {
            let key = ["manifest", artifact.artifactId, artifact.revision, artifact.availability,
                       artifact.syncState].joined(separator: "|")
            guard loggedArtifactDiagnostics.insert(key).inserted else { continue }
            let selected = artifact.selectedVersion ?? artifact.latest
            DiagnosticLog.record("artifact_manifest session=\(DiagnosticLog.artifactField(diagnosticID(artifact.sessionId))) artifact=\(DiagnosticLog.artifactField(diagnosticID(artifact.artifactId))) availability=\(DiagnosticLog.artifactField(artifact.availability)) sync_state=\(DiagnosticLog.artifactField(artifact.syncState)) reason=\(DiagnosticLog.artifactField(artifact.reason)) has_latest=\(artifact.latest != nil) has_pending=\(artifact.pendingArtifactVersion != nil) size_valid=\(selected?.validatedSize != nil) digest_valid=\(selected?.hasValidDigest == true)", category: .remote)
            os_log(
                "Remote artifact manifest observed; availability=%{public}@ sync_state=%{public}@ reason=%{public}@ has_latest=%{public}@ has_selected=%{public}@ has_pending=%{public}@ size_valid=%{public}@ digest_valid=%{public}@",
                log: AppLog.remote, type: artifact.availability == "ready" ? .info : .error,
                artifact.availability,
                artifact.syncState,
                artifact.reason ?? "missing",
                artifact.latest == nil ? "false" : "true",
                artifact.selectedVersion == nil ? "false" : "true",
                artifact.pendingArtifactVersion == nil ? "false" : "true",
                selected?.validatedSize == nil ? "false" : "true",
                selected?.hasValidDigest == true ? "true" : "false"
            )
        }
    }

    private func reconcileOptimisticCreate(in cache: RemoteSessionCache) {
        guard optimisticCreate?.sessionId == cache.session.sessionId else { return }
        let hasProjectedResponse = cache.messages.contains { item in
            guard case .message(let message) = item else { return false }
            if message.role == "assistant" || message.role == "tool" { return true }
            return message.status == "error" || message.blocks.contains { $0.type == "error" }
        }
        let runIsTerminal = cache.session.run.map {
            Self.isTerminalRun($0.status) || $0.status == "timed_out"
        } ?? (cache.session.localStatus == "error")
        guard hasProjectedResponse || runIsTerminal else { return }
        os_log(
            "Remote optimistic create reconciled; session=%{public}@ reason=%{public}@",
            log: AppLog.renderer,
            type: .info,
            diagnosticID(cache.session.sessionId),
            hasProjectedResponse ? "projected_response" : "terminal_run"
        )
        optimisticCreate = nil
    }

    private func handleDeletedSession(_ sessionId: String) {
        if deletionPrompt(for: sessionId) != nil {
            // The read projection may disappear before desktop deletion finishes.
            // Only the deletion operation's completed state can close this detail.
            isLoadingDetail = false
            reconcileSessionDeletions(resetDelay: true)
            return
        }
        if let context = context {
            store.deleteSession(sessionId: sessionId, scope: context.scope, confirmed: true)
            service.clearArtifactFiles(scope: context.scope, sessionId: sessionId)
        }
        realtime.unsubscribe(sessionId: sessionId)
        removeDeletedSessionFromPresentation(sessionId, operationState: "completed")
        errorMessage = L10n.source("该会话已删除或当前账号无权访问。")
        catalogErrorMessage = errorMessage
    }

    private func handleRevokedAccess(sessionId: String) {
        let deviceId = detail?.session.deviceId ?? activeSessionDeviceId
            ?? (sessions + recentSessions).first(where: { $0.sessionId == sessionId })?.deviceId
        if let context = context, let deviceId = deviceId {
            for session in sessions where session.deviceId == deviceId {
                service.clearArtifactFiles(scope: context.scope, sessionId: session.sessionId)
            }
            if let activeSessionId = detail?.session.sessionId {
                service.clearArtifactFiles(scope: context.scope, sessionId: activeSessionId)
            }
            forgetReadDevice(deviceID: deviceId)
            forgetMemoryDetailCache(deviceId: deviceId)
            store.deleteSessions(deviceId: deviceId, scope: context.scope)
            recoveryStore.deleteInputRecoveries(
                deviceId: deviceId, scope: context.scope, cleanupFiles: true
            )
            agentStore.deleteAgentCatalog(deviceId: deviceId, scope: context.scope)
            agentCatalogs.removeValue(forKey: deviceId)
            historyAgentFilters.removeDevice(deviceId)
            drawerAgentFilters.removeDevice(deviceId)
            selectedAgentIds.removeValue(forKey: deviceId)
            sessions.removeAll { $0.deviceId == deviceId }
            recentSessions.removeAll { $0.deviceId == deviceId }
            listGeneration += 1
            listRequestInFlight = false
            isLoadingList = false
            deferredCatalog?.sessions.removeAll { $0.deviceId == deviceId }
            cachedRecentOverflow.removeAll { $0.deviceId == deviceId }
            let remainingReadable = Set(devices.filter { $0.hasReadAccess && $0.deviceId != deviceId }.map(\.deviceId))
            pruneRecentCache(retaining: remainingReadable, invalidatingAllReadable: true)
            if recentLoadedScope == .device(deviceId) || recentLoadedScope == .allReadable {
                recentLoadedScope = nil
            }
            if drawerRecentScope == .device(deviceId) {
                drawerRecentScope = .allReadable
            }
            if drawerAgentDeviceID == deviceId { invalidateDrawerAgentRequests(clear: true) }
            recentGeneration += 1
            recentRequestInFlight = false
            isLoadingRecentSessions = false
        }
        realtime.unsubscribe(sessionId: sessionId)
        closeDetail()
        errorMessage = L10n.source("这台电脑的访问授权已失效。")
        catalogErrorMessage = errorMessage
    }

    private func handleDetailFailure(
        _ error: Error, sessionId: String, preservingHistory: Bool, resubscribe: Bool = true
    ) {
        // A throttled refresh does not invalidate an already displayed conversation.
        // Keep accepting live events and retry only the read, never the command.
        if case let RemoteAPIError.server(429, code, _, details) = error,
           code == 47011 || code == -1,
           details?.retryable != false,
           !["mobile_connections", "device_reconnect_cooldown", "device_connection_closing"].contains(details?.limitKind ?? ""),
           let detail, detail.session.sessionId == sessionId, !detail.messages.isEmpty,
           !isShowingCachedData, detailSynchronizationState == .ready || detailSynchronizationState == .syncing,
           snapshotRetry.waitForRateLimit(
               for: .init(sessionId: sessionId, generation: detailGeneration),
               retryAfterMs: details?.retryAfterMs,
               intent: .init(resubscribe: resubscribe, preservingHistory: preservingHistory, silent: true)
           ) {
            detailRefresh.cancel()
            RemoteSyncDiagnostics.record("snapshot_rate_limited retry_after_ms=\(details?.retryAfterMs ?? 0)")
            return
        }
        let code: Int?
        let details: RemoteErrorDetails?
        if case let RemoteAPIError.server(_, value, _, context) = error {
            code = value
            details = context
        } else {
            code = nil
            details = nil
        }
        detailErrorCode = code
        detailSynchronizationState = .afterReadFailure(
            code: code, reason: details?.reason, reasonDetail: details?.reasonDetail
        )
        os_log("Remote detail read state changed; code=%{public}d syncing=%{public}@",
               log: AppLog.renderer, type: .info, code ?? 0,
               detailSynchronizationState.isWaitingForRead ? "true" : "false")
        if case let RemoteAPIError.server(_, code, _, details) = error, code == 47014 {
            isCurrentControlReady = false
            if let failed = failedCreateCommand(for: sessionId) {
                isLoadingDetail = false
                errorMessage = failed.response?.error?.message
                    ?? L10n.source("新任务未能执行，草稿已保留。")
                stopDetailRefresh()
                return
            }
            if let deviceId = activeSessionDeviceId ?? activeSessionSummary(for: sessionId)?.deviceId,
               desktopUnavailableReason(for: deviceId) != nil {
                isLoadingDetail = false
                errorMessage = nil
                stopDetailRefresh()
                promotePendingFallbackCacheIfNeeded(sessionId: sessionId)
                return
            }
            if errorMessage != nil { errorMessage = nil }
            if detail == nil || detail?.messages.isEmpty == true {
                if !isLoadingDetail { isLoadingDetail = true }
            }
            detailRefresh.cancel()
            RemoteSyncDiagnostics.record("snapshot_retry_wait retry_after_ms=\(details?.retryAfterMs ?? 1_000)")
            snapshotRetry.wait(
                for: .init(sessionId: sessionId, generation: detailGeneration),
                retryAfterMs: details?.retryAfterMs,
                intent: .init(resubscribe: true, preservingHistory: preservingHistory)
            )
        } else if case let RemoteAPIError.server(_, code, _, _) = error, code == 47002 {
            clearPendingFallbackCache()
            handleRevokedAccess(sessionId: sessionId)
        } else if case let RemoteAPIError.server(_, code, _, _) = error, code == 47010 {
            clearPendingFallbackCache()
            handleDeletedSession(sessionId)
        } else {
            promotePendingFallbackCacheIfNeeded(sessionId: sessionId)
            errorMessage = Self.message(for: error)
        }
    }

    private func logCatalogDiagnostic(_ event: String) {
        RemoteListDiagnostics.record("catalog \(event) generation=\(listGeneration) count=\(sessions.count) loading=\(isLoadingList) has_next=\(nextCursor != nil) active=\(isActive) detail=\(activeSessionId != nil) routed=\(navigationSessionId != nil) device_filter=\(selectedDeviceId != nil) agent_filter=\(selectedAgentFilterId != nil) network=\(isNetworkAvailable)")
    }

    private func applyCatalogRefresh(_ plan: RemoteCatalogRefreshPlan) {
        guard isActive, context != nil else { return }
        RemoteSyncDiagnostics.record("catalog_refresh_batch full=\(plan.fullRefresh) sessions=\(plan.sessions) agents=\(plan.agentDeviceIds.count) input=\(plan.inputDeviceIds.count)")
        if plan.fullRefresh { refresh() }
        else if plan.sessions {
            refreshSessionCatalogIfNeeded()
            refreshRecentSessions()
        } else if !plan.sessionIdsByDevice.isEmpty {
            refreshChangedSessionCatalogs(plan.sessionIdsByDevice)
        }
        // The full refresh covers the selected creation computer after revalidating
        // devices. Other currently used computers still need their targeted hints.
        let followedIds = Set([selectedCreateDevice?.deviceId, selectedDeviceId,
                               drawerAgentDeviceID, detail?.session.deviceId].compactMap { $0 })
        for device in devices where device.hasReadAccess && followedIds.contains(device.deviceId) {
            if plan.fullRefresh && device.deviceId == selectedCreateDevice?.deviceId { continue }
            if plan.agentDeviceIds.contains(device.deviceId) { refreshAgents(on: device) }
            if plan.inputDeviceIds.contains(device.deviceId) { refreshInputMetadata(on: device) }
        }
    }

    private func refreshChangedSessionCatalogs(_ changes: [String: Set<String>]) {
        // Hints are invalidations, not authoritative summaries. Use cached identity only
        // to select lists; fetch authoritative pages to preserve ordering and cursors.
        var known: [String: RemoteSessionSummary] = [:]
        let cached = sessions + recentSessions + (deferredCatalog?.sessions ?? [])
            + drawerAgentSessions.values.flatMap { $0 }
        for item in cached { known[item.sessionId] = item }
        if let summary = detail?.session { known[summary.sessionId] = summary }

        let historyChanged = changes.contains { deviceId, ids in
            guard selectedDeviceId == nil || selectedDeviceId == deviceId else { return false }
            guard let agentId = selectedAgentFilterId else { return true }
            return ids.contains { id in
                guard let summary = known[id], summary.deviceId == deviceId,
                      let knownAgent = summary.agent?.agentId else { return true }
                return knownAgent == agentId
            }
        }
        if historyChanged { refreshSessionCatalogIfNeeded() }
        let readableIds = Set(devices.filter(\.hasReadAccess).map(\.deviceId))
        let recentAffected: Bool = {
            switch drawerRecentScope {
            case .allReadable:
                return changes.keys.contains(where: { readableIds.contains($0) })
            case .device(let deviceId):
                return changes[deviceId] != nil
            }
        }()
        if recentAffected {
            // Recent tasks are shared across agents; never fan this refresh out to all groups.
            refreshRecentSessions(refreshAgentGroups: false)
        }
        guard let device = currentDrawerAgentDevice, let ids = changes[device.deviceId] else { return }
        var affectedAgents = Set<String>()
        for id in ids {
            guard let summary = known[id], summary.deviceId == device.deviceId,
                  let agentId = summary.agent?.agentId else {
                // A newly created/unseen task cannot be assigned from the hint alone.
                // Retain full group reconciliation, bounded by the notification window.
                refreshDrawerAgentSessions(on: device)
                return
            }
            affectedAgents.insert(agentId)
        }
        for agentId in affectedAgents.sorted() {
            if loadingDrawerAgentIDs.contains(agentId) {
                // A page already in flight may predate this hint. Reconcile after it
                // finishes rather than invalidating pagination or losing the change.
                catalogRefreshCoalescer.enqueue(.init(sessionIdsByDevice: [device.deviceId: ids]))
            } else {
                fetchDrawerAgentSessions(agentId, on: device, replacing: true)
            }
        }
    }

    private func refreshSessionCatalogIfNeeded() {
        guard isActive, let context = context else { return }
        if isLoadingList || listRequestInFlight {
            catalogRefreshQueued = true
            return
        }
        loadSessionPage(cursor: nil, replacing: true, context: context, refreshDevices: false)
    }

    private func scheduleDeferredCatalogPublication() {
        guard deferredCatalog != nil else { return }
        logCatalogDiagnostic("deferred_publication_scheduled")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self = self,
                  self.isActive,
                  !RemoteSessionCatalogPublicationPolicy.shouldDefer(
                    activeSessionId: self.activeSessionId, navigationSessionId: self.navigationSessionId,
                    isCatalogVisible: self.isHistoryCatalogVisible),
                  let deferred = self.deferredCatalog else { return }
            self.logCatalogDiagnostic("deferred_publish old=\(self.sessions.count) new=\(deferred.sessions.count)")
            self.deferredCatalog = nil
            self.sessions = deferred.sessions
            self.nextCursor = deferred.nextCursor
            os_log(
                "Deferred remote session catalog published; count=%{public}ld",
                log: AppLog.renderer,
                type: .debug,
                deferred.sessions.count
            )
        }
    }

    private func clearEventBuffer() {
        bufferedEvents.removeAll(keepingCapacity: false)
        bufferedBytes = 0
    }

    private func resetState() {
        clearMemoryDetailCache()
        clearPendingFallbackCache()
        wasDetailRestoredFromCache = false
        settingsConversation.clear()
        deferredCacheSession = nil
        cacheResetInProgress = false
        persistedSearchScope = nil
        backgroundSync.cancel()
        backgroundActivity = RemoteBackgroundSessionActivity()
        unreadBadge.prepareForTaskCompletion(hasWork: false)
        service.sessionReadsEnabled = false
        readTracker.allowsRemoteReads = true
        readTracker.reset()
        displayedReadSessionID = nil
        catalogRefreshCoalescer.cancel()
        catalogRefreshQueued = false
        deviceListGeneration += 1
        resetPresenceDisplay()
        isHistoryCatalogVisible = false
        hasLoadedList = false
        stopDetailRefresh()
        listGeneration += 1
        createDraftGeneration += 1
        recentGeneration += 1
        recentRefreshQueued = false
        recentSessions = []
        hasMoreRecentSessions = false
        drawerRecentScope = .allReadable
        activeRecentScope = nil
        recentLoadedScope = nil
        recentSessionsCacheByScope = [:]
        isBootstrapInProgress = false
        drawerAgentGeneration += 1
        drawerAgentDeviceID = nil
        drawerAgentSessions = [:]
        drawerAgentCursors = [:]
        drawerAgentErrors = [:]
        loadingDrawerAgentIDs = []
        activeAgentSpaceID = nil
        recentSessionsError = nil
        listRequestInFlight = false
        recentRequestInFlight = false
        isLoadingRecentSessions = false
        routedSession = nil
        sessions = []
        historyAgentFilters = RemoteHistoryAgentFilters()
        drawerAgentFilters = RemoteHistoryAgentFilters()
        detail = nil
        selectedDeviceId = nil
        selectedAgentFilterId = nil
        navigationSessionId = nil
        nextCursor = nil
        deferredCatalog = nil
        activeSessionId = nil
        activeSessionDeviceId = nil
        isLoadingList = false
        isLoadingDetail = false
        isRecheckingDetailDevice = false
        isRefreshingDeviceCapabilities = false
        isRefreshingDesktopStatus = false
        manualRecheckSessionId = nil
        isLoadingHistory = false
        isResolvingShortHistory = false
        historyPagination.reset()
        isShowingCachedData = false
        errorMessage = nil
        detailErrorCode = nil
        catalogErrorMessage = nil
        deviceConnectionStatuses = [:]
        deviceListState = .pending
        devices = []
        agentCatalogs = [:]
        selectedAgentIds = [:]
        agentCatalogErrors = [:]
        agentRequestGenerations = [:]
        inputCapabilitiesByDevice = [:]
        modelCatalogs = [:]
        metadataRequestEpoch &+= 1
        inFlightInputCapabilitiesDeviceIds = []
        inFlightModelCatalogDeviceIds = []
        inFlightAgentCatalogDeviceIds = []
        loadingInputCapabilitiesDeviceIds = []
        loadingModelCatalogDeviceIds = []
        loadingAgentCatalogDeviceIds = []
        inputMetadataErrors = [:]
        selectedCreateModelKeys = [:]
        selectedSessionModelKeys = [:]
        sessionModelDraftSubmissions = RemoteSessionModelDraftSubmissions()
        selectedCreateThinking = [:]
        selectedSessionThinking = [:]
        inputRequestGenerations = [:]
        preparationLifecycle.invalidate()
        preparationPollScheduleGeneration += 1
        inputPreparationStatus = nil
        preparationRefreshAction = nil
        isSubmittingCommand = false
        recoveryGeneration += 1
        restoredRecoveryScope = nil
        recoveryRecord = nil
        rejectedDrafts = []
        inputRecoveryPrompt = nil
        pendingCommands = [:]
        submittingPermission = nil
        awaitingPermissionSnapshot = nil
        submittedMessageDrafts = [:]
        pendingDeletions = [:]
        deletionRequests = [:]
        listDeletionSessionId = nil
        deletionOperations = [:]
        deletionRetryNotBefore = 0
        deletionLoadingDismissed = []
        deletionActionsInFlight = []
        deletionReview = nil
        submittingDeletionSessionId = nil
        isDeletingSession = false
        deletionPollTimer?.invalidate()
        deletionPollTimer = nil
        deletionPollGeneration &+= 1
        deletionPollInFlight = false
        deletionReconcileQueued = false
        cancelAllDeletionLoadingTimeouts()
        optimisticCreate = nil
        locallyCreatedSessionIDs = []
        attachmentImageCache.removeAllObjects()
        attachmentImageLoads.removeAll()
        attachmentImageFailures.removeAll()
        attachmentImageRevision = 0
        replyContentStates = [:]
        sessionReadRequestGate.invalidate()
        cancelDetailMutations()
        replyContentRequestGate.cancelAll()
        artifacts = []
        artifactTransferStates = [:]
        attachmentTransferStates = [:]
        artifactListInFlight = false
        hydratedArtifactPolicyGeneration = nil
        hydratedUnmatchedArtifactKeys = []
        isLoadingArtifacts = false
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
        artifactRequestGeneration += 1
        fileReadGeneration += 1
        refreshArtifactsAfterSnapshot = false
        areSnapshotDependentReadsSuspended = false
        filePoliciesByDevice = [:]
        recheckingFileAccess = false
        cancelSubmissions.removeAll()
        detailDraftText = ""
        newTaskText = ""
        capabilities = nil
        commandPollTimer?.invalidate()
        commandPollTimer = nil
        commandPollAttempt = 0
        createDraftDeviceId = nil
        clearEventBuffer()
    }

    private func loadCachedAgents(on device: RemoteDesktopDevice, scope: RemoteOwnerScope) {
        let serverSupportsCatalog = capabilities?.capabilities.contains("agent_catalog_v1") ?? true
        guard serverSupportsCatalog,
              device.capabilities.contains("agent_catalog_v1"),
              device.hasReadAccess,
              agentCatalogs[device.deviceId] == nil else { return }
        let epoch = metadataRequestEpoch
        let generation = agentRequestGenerations[device.deviceId]
        agentStore.loadAgentCatalog(deviceId: device.deviceId, scope: scope) { [weak self] result in
            guard let self = self, self.isActive,
                  self.context == nil || self.context?.scope == scope,
                  self.metadataRequestEpoch == epoch,
                  self.agentRequestGenerations[device.deviceId] == generation,
                  self.agentCatalogs[device.deviceId] == nil,
                  self.devices.contains(where: {
                      $0.deviceId == device.deviceId && $0.grant == device.grant && $0.hasReadAccess
                  }) else { return }
            if case .success(let catalog?) = result, catalog.deviceId == device.deviceId {
                self.agentCatalogs[device.deviceId] = catalog
                if self.selectedCreateDevice?.deviceId == device.deviceId {
                    self.refreshActiveAgentSpaceIfNeeded()
                }
            }
        }
    }

    private func reconcilePermissionChange(_ command: RemotePendingCommand) {
        guard command.request.type == .setPermissionPreset, command.status.isTerminal,
              let id = command.request.sessionId, id == activeSessionId else { return }
        if command.status != .applied {
            detailCommandErrors.send(command.status == .expired
                ? L10n.source("权限切换超时，请重试") : L10n.source("权限切换失败，请重试"))
        } else {
            if let session = detail?.session, command.request.isPermissionReflected(in: session) { return }
            guard awaitingPermissionSnapshot?.commandId != command.commandId else { return }
            awaitingPermissionSnapshot = command.request
            // Retry reads only. The command has already been applied, so never replay the write.
            for delay in [2, 5, 10] {
                DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(delay)) { [weak self] in
                    guard let self, self.awaitingPermissionSnapshot?.commandId == command.commandId,
                          self.activeSessionId == id else { return }
                    if delay == 10 {
                        self.awaitingPermissionSnapshot = nil
                        self.detailCommandErrors.send(L10n.source("权限同步超时，请刷新会话"))
                    } else {
                        self.scheduleDetailRefresh(after: 0.1)
                    }
                }
            }
        }
        scheduleDetailRefresh(after: 1)
        rebuildSnapshot(sessionId: id, generation: detailGeneration, resubscribe: false, silent: true)
    }

    private func submit(
        _ request: RemoteCommandRequest,
        context: Context,
        maxTextBytes: Int,
        recovery: RemoteInputRecoveryRecord? = nil,
        mode: RemoteCommandService.Submission = .new,
        completion: ((RemotePendingCommand) -> Void)? = nil,
        failure: ((String) -> Void)? = nil
    ) {
        if request.type == .sendMessage, let session = detail?.session, session.sessionId == request.sessionId {
            trackSettingsCommand(request, agentID: session.agent?.agentId ?? "main")
        }
        // Stops are scoped to their session/run and can outlive detail navigation.
        // They must never acquire or release another task's composer submission lock.
        let blocksComposer = request.type != .cancelRun
        if blocksComposer {
            isSubmittingCommand = true
            errorMessage = nil
        }
        os_log(
            "Remote command submit requested; type=%{public}@ has_session=%{public}@",
            log: AppLog.remote, type: .info, request.type.rawValue,
            request.sessionId == nil ? "false" : "true"
        )
        commandService.submit(
            request, maxTextBytes: maxTextBytes, scope: context.scope,
            user: context.user, localDevice: context.localDevice, mode: mode
        ) { [weak self] result in
            guard let self = self, self.context?.scope == context.scope else { return }
            if blocksComposer { self.isSubmittingCommand = false }
            defer {
                if self.submittingPermission?.commandId == request.commandId { self.submittingPermission = nil }
            }
            switch result {
            case .success(let command):
                let mergedCommand = RemoteCommandReducer.mergeLocal(
                    command, into: self.pendingCommands[command.commandId])
                self.pendingCommands[command.commandId] = mergedCommand
                self.observeSettingsCommand(mergedCommand)
                self.sessionModelDraftSubmissions.observe(
                    commandId: command.commandId, status: mergedCommand.status
                )
                if let cache = self.detail { self.reconcileSessionModelDraft(in: cache) }
                os_log("Remote command response; type=%{public}@ status=%{public}@ error_code=%{public}d reason=%{public}@",
                       log: AppLog.remote, type: .info, command.request.type.rawValue,
                       command.status.rawValue, command.response?.error?.code ?? 0,
                       command.response?.error?.reason ?? "none")
                self.restoreDraftAfterTerminalFailure(mergedCommand)
                self.reconcilePermissionChange(mergedCommand)
                if [.approvalResponse, .questionResponse].contains(command.request.type),
                   command.status == .applied,
                   let sessionId = command.request.sessionId {
                    self.scheduleDetailRefresh(after: 1)
                    self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                }
                if mergedCommand.response?.error?.code == 47004, let sessionId = request.sessionId,
                   sessionId == self.activeSessionId {
                    self.scheduleDetailRefresh(after: 1)
                }
                completion?(mergedCommand)
                self.scheduleCommandPoll(resetBackoff: true)
            case .failure(let error):
                let message = Self.commandMessage(for: error)
                if let conflict = RemoteCatalogConflict.resolve(error) {
                    self.refreshAfterCatalogConflict(conflict, deviceId: request.deviceId)
                    if let recovery { self.retainRejectedDraft(recovery, context: context) }
                } else if case let RemoteAPIError.server(_, 47004, _, details) = error {
                    // Recovery after restart has no live composer callback. Keep its input
                    // and staged files separately from commands eligible for reconciliation.
                    if let recovery { self.retainRejectedDraft(recovery, context: context) }
                    if let id = request.sessionId, id == self.activeSessionId {
                        self.scheduleDetailRefresh(after: max(1, Double(details?.retryAfterMs ?? 0) / 1_000))
                    }
                }
                let targetsCurrentRun: Bool
                if case .cancelRun(let runId) = request.payload {
                    targetsCurrentRun = self.currentRunForControl?.runId == runId
                } else {
                    targetsCurrentRun = true
                }
                if request.type == .setPermissionPreset {
                    if request.sessionId == self.activeSessionId {
                        self.detailCommandErrors.send(self.isNetworkAvailable
                            ? L10n.source("权限切换失败，请重试") : L10n.source("网络不可用，请检查网络连接。"))
                    }
                } else if request.sessionId == self.activeSessionId && targetsCurrentRun {
                    self.detailCommandErrors.send(message)
                } else if blocksComposer, request.sessionId == nil {
                    self.errorMessage = message
                }
                failure?(message)
                if (blocksComposer || request.sessionId == self.activeSessionId),
                   case let RemoteAPIError.server(_, code, _, _) = error {
                    if code == 47005, let sessionId = request.sessionId {
                        self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                    } else if code == 47033, let sessionId = request.sessionId {
                        self.detailRefreshBoostUntil = Date().addingTimeInterval(120)
                        self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                    } else if code == 47002 {
                        self.refresh()
                    } else if code == 47007, let sessionId = request.sessionId {
                        self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                    }
                }
            }
        }
    }

    private func submitRecoveredCommand(
        _ request: RemoteCommandRequest,
        draftId: String,
        context: Context,
        maxTextBytes: Int,
        mode: RemoteCommandService.Submission = .new,
        completion: ((RemotePendingCommand) -> Void)? = nil,
        failure: ((String) -> Void)? = nil
    ) {
        guard var record = recoveryRecord, record.draftId == draftId, record.draftOnly != true else {
            failure?(L10n.source("输入恢复状态已变化，请重新确认草稿。"))
            return
        }
        record.command = request
        sessionModelDraftSubmissions.bind(
            preparationId: record.request.preparationId, commandId: request.commandId
        )
        record.updatedAt = Date()
        saveRecovery(record, context: context) { [weak self] saved in
            guard let self = self else { return }
            guard saved else {
                failure?(L10n.source("无法保存命令恢复状态，请稍后重试。"))
                return
            }
            self.submit(
                request, context: context, maxTextBytes: maxTextBytes, recovery: record, mode: mode,
                completion: { [weak self] command in
                    guard let self = self else { return }
                    if command.status == .reconciling && command.response == nil {
                        self.publishRecoveryPrompt(record: record,
                            message: L10n.text("remote.command.checkOriginal"), canContinue: true)
                        completion?(command)
                        return
                    }
                    if command.status == .rejected || command.status == .expired {
                        self.retainRejectedDraft(record, context: context)
                        failure?(Self.commandFailureMessage(command.response?.error,
                            fallback: L10n.source("消息未能发送，请检查电脑状态后重试。")))
                        return
                    }
                    self.recoveryStore.deleteInputRecovery(
                        draftId: draftId, scope: context.scope, cleanupFiles: true
                    )
                    if self.recoveryRecord?.draftId == draftId {
                        self.recoveryRecord = nil
                        self.inputRecoveryPrompt = nil
                    }
                    completion?(command)
                },
                failure: { [weak self] message in
                    guard let self = self else { return }
                    if let current = self.recoveryRecord, current.draftId == draftId {
                        self.publishRecoveryPrompt(
                            record: current,
                            message: L10n.text("remote.command.checkOriginal"),
                            canContinue: true
                        )
                    }
                    failure?(message)
                }
            )
        }
    }

    private func reconcilePendingCommands(resetBackoff: Bool) {
        guard isActive, let context = context else { return }
        commandService.recoverUnresolved(
            scope: context.scope, user: context.user, localDevice: context.localDevice
        ) { [weak self] result in
            guard let self = self, self.isActive, self.context?.scope == context.scope else { return }
            if case .success(let commands) = result {
                for command in commands {
                    let mergedCommand = RemoteCommandReducer.mergeLocal(
                        command, into: self.pendingCommands[command.commandId])
                    self.pendingCommands[command.commandId] = mergedCommand
                    self.observeSettingsCommand(mergedCommand)
                    self.sessionModelDraftSubmissions.observe(
                        commandId: command.commandId, status: mergedCommand.status
                    )
                    os_log("Remote command reconciled; type=%{public}@ status=%{public}@ error_code=%{public}d reason=%{public}@",
                           log: AppLog.remote, type: .info, command.request.type.rawValue,
                           command.status.rawValue, command.response?.error?.code ?? 0,
                           command.response?.error?.reason ?? "none")
                    self.restoreDraftAfterTerminalFailure(mergedCommand)
                    if let record = self.recoveryRecord, record.command == mergedCommand.request {
                        if mergedCommand.status == .rejected || mergedCommand.status == .expired {
                            self.retainRejectedDraft(record, context: context)
                        } else if mergedCommand.response != nil {
                            self.recoveryStore.deleteInputRecovery(draftId: record.draftId,
                                scope: context.scope, cleanupFiles: true)
                            self.recoveryRecord = nil
                            self.inputRecoveryPrompt = nil
                        }
                    }
                    self.reconcilePermissionChange(mergedCommand)
                    if command.request.type == .createSession {
                        if let optimistic = self.optimisticCreate,
                           optimistic.sessionId.hasPrefix("pending:"),
                           (optimistic.commandId == mergedCommand.commandId
                            || (optimistic.commandId == nil && optimistic.deviceId == mergedCommand.request.deviceId)) {
                            if mergedCommand.status == .rejected || mergedCommand.status == .expired {
                                self.errorMessage = Self.commandFailureMessage(
                                    mergedCommand.response?.error,
                                    fallback: L10n.source("新任务未能执行，请检查电脑状态后重试。")
                                )
                                self.dismissOptimisticSession()
                            } else if let sessionId = mergedCommand.response?.sessionId,
                                      let device = self.devices.first(where: { $0.deviceId == mergedCommand.request.deviceId }) {
                                self.showTemporarySession(command: mergedCommand, device: device, sessionId: sessionId)
                            }
                        } else if let sessionId = mergedCommand.response?.sessionId,
                                  self.activeSessionId == sessionId {
                            if !mergedCommand.status.isTerminal {
                                self.detailRefreshBoostUntil = Date().addingTimeInterval(120)
                                if !self.snapshotInFlight {
                                    self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                                }
                            } else if mergedCommand.status == .applied {
                                self.detailRefreshBoostUntil = Date().addingTimeInterval(120)
                                self.scheduleDetailRefresh(after: 1)
                                if !self.snapshotInFlight, self.optimisticCreate?.sessionId == sessionId {
                                    self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                                }
                            }
                        }
                    }
                    if command.request.type == .sendMessage, mergedCommand.status == .applied,
                       let sessionId = command.request.sessionId {
                        self.refreshAfterMessageReceipt(mergedCommand, sessionId: sessionId, fallbackDelay: 1)
                    }
                    if [.approvalResponse, .questionResponse].contains(command.request.type),
                       command.status == .applied,
                       let sessionId = command.request.sessionId,
                       sessionId == self.activeSessionId,
                       !self.snapshotInFlight {
                        self.rebuildSnapshot(sessionId: sessionId, generation: self.detailGeneration)
                    }
                }
                if let cache = self.detail { self.removeCommandsRepresented(in: cache) }

                if let activeSessionId = self.activeSessionId {
                    let recoveringInputCommands = self.pendingCommands.values.filter {
                        ($0.request.sessionId ?? $0.response?.sessionId) == activeSessionId
                            && [.createSession, .sendMessage].contains($0.request.type)
                            && !$0.status.isTerminal
                    }
                    if !recoveringInputCommands.isEmpty {
                        let hasRecentCommand = recoveringInputCommands.contains {
                            let submittedAt = $0.firstSubmittedAt ?? $0.updatedAt
                            return Date().timeIntervalSince(submittedAt) < 300
                        }
                        if hasRecentCommand {
                            self.detailRefreshBoostUntil = Date().addingTimeInterval(120)
                            self.scheduleDetailRefresh(after: 1)
                        } else if resetBackoff {
                            // On activation/recovery, fetch one authoritative snapshot even
                            // for an old reconciling command so late desktop output appears.
                            self.scheduleDetailRefresh(after: 1)
                        }
                    }
                }
            }
            self.scheduleCommandPoll(resetBackoff: resetBackoff)
        }
    }

    private func scheduleCommandPoll(resetBackoff: Bool) {
        commandPollTimer?.invalidate()
        commandPollTimer = nil
        let unresolved = pendingCommands.values.filter { !$0.status.isTerminal && $0.status != .queuedLocal }
        guard isActive, !unresolved.isEmpty else { commandPollAttempt = 0; return }
        if resetBackoff { commandPollAttempt = 0 }
        let delays: [TimeInterval] = [1, 2, 4, 8, 15]
        let minimum = unresolved.map { $0.nextReconcileAt?.timeIntervalSinceNow ?? 0 }.min() ?? 0
        let delay = max(minimum, delays[min(commandPollAttempt, delays.count - 1)])
        commandPollAttempt += 1
        commandPollTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [weak self] _ in
            self?.reconcilePendingCommands(resetBackoff: false)
        }
    }

    private func loadDraft(deviceId: String, sessionKey: String, generation: Int) {
        guard let context = context else { return }
        commandStore.loadDraft(deviceId: deviceId, sessionKey: sessionKey, scope: context.scope) { [weak self] result in
            guard let self = self,
                  self.detailGeneration == generation,
                  self.activeSessionId == sessionKey,
                  self.detailDraftText.isEmpty else { return }
            if case .success(let draft) = result { self.detailDraftText = draft?.text ?? "" }
        }
    }

    private func restoreDraftAfterTerminalFailure(_ command: RemotePendingCommand) {
        if command.status == .rejected, let error = command.response?.error,
           let conflict = RemoteCatalogConflict.resolve(code: error.code, reason: error.reason) {
            refreshAfterCatalogConflict(conflict, deviceId: command.request.deviceId)
        }
        let submittedDraft = command.status.isTerminal
            ? submittedMessageDrafts.removeValue(forKey: command.commandId) : nil
        guard command.status == .rejected || command.status == .expired,
              let text = submittedDraft ?? command.request.payload.text else { return }
        switch command.request.type {
        case .createSession:
            if newTaskText.isEmpty {
                createDraftDeviceId = command.request.deviceId
                newTaskText = text
            }
        case .sendMessage:
            if detail?.session.sessionId == command.request.sessionId, detailDraftText.isEmpty {
                detailDraftText = text
            }
        case .cancelRun, .approvalResponse, .questionResponse, .setPermissionPreset:
            break
        }
    }

    private func failedCreateCommand(for sessionId: String) -> RemotePendingCommand? {
        pendingCommands.values.first {
            $0.request.type == .createSession && $0.response?.sessionId == sessionId
                && ($0.status == .rejected || $0.status == .expired)
        }
    }

    private func showTemporarySession(
        command: RemotePendingCommand, device: RemoteDesktopDevice, sessionId: String
    ) {
        let now = RemoteCommandDate.string(Date())
        var temporaryAgent: RemoteAgentSummary?
        if case .createSession(_, _, let agentId?, _) = command.request.payload,
           let item = agentCatalogs[device.deviceId]?.items.first(where: { $0.agentId == agentId }) {
            temporaryAgent = RemoteAgentSummary(
                agentId: item.agentId, name: item.name, icon: item.icon,
                kind: item.kind, version: item.version, state: "available"
            )
        }
        if temporaryAgent == nil, optimisticCreate != nil {
            temporaryAgent = detail?.session.agent
        }
        let wasShowingOptimisticSession = optimisticCreate.map {
            activeSessionId == $0.sessionId && navigationSessionId == $0.sessionId
        } ?? false
        if var optimistic = optimisticCreate {
            optimistic.sessionId = sessionId
            optimistic.commandId = command.commandId
            optimisticCreate = optimistic
        }
        let summary = RemoteSessionSummary(
            sessionId: sessionId, deviceId: device.deviceId, deviceName: device.name,
            deviceHostName: device.hostName, deviceInstanceLabel: device.instanceLabel,
            devicePlatform: device.platform, deviceAppVersion: device.appVersion,
            deviceMetadataVersion: device.metadataVersion,
            title: L10n.source("新任务"),
            origin: "mobile",
            workspaceId: nil, preview: command.request.payload.text ?? "", createdAt: now,
            updatedAt: now, localStatus: "syncing", controlVersion: "0",
            inputVersion: nil, inputModel: nil, latestSeq: "0",
            syncStatus: "syncing", syncedAt: nil, run: nil, summaryTruncated: false,
            agent: temporaryAgent, deletionGuard: nil
        )
        sessions.removeAll { $0.sessionId == sessionId }
        sessions.insert(summary, at: 0)
        locallyCreatedSessionIDs.insert(sessionId)
        guard wasShowingOptimisticSession else {
            optimisticCreate = nil
            scheduleCommandPoll(resetBackoff: true)
            return
        }
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        snapshotRetry.cancel()
        detailRefresh.cancel()
        snapshotInFlight = false
        snapshotRefreshQueued = false
        clearEventBuffer()
        if !artifacts.isEmpty { artifacts = [] }
        artifactNextCursor = nil
        artifactSnapshotRevision = nil
        artifactRequestGeneration += 1
        artifactListInFlight = false
        hydratedArtifactPolicyGeneration = nil
        hydratedUnmatchedArtifactKeys = []
        if isLoadingArtifacts { isLoadingArtifacts = false }
        detailSynchronizationState = .syncing
        isCurrentControlReady = false
        isShowingPartialData = false
        detail = RemoteSessionCache(
            session: summary, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "0", cacheGeneration: 0, storageEpoch: store.conversationCacheEpoch
        )
        if !detailDraftText.isEmpty { persistDetailDraft() }
        activeSessionId = sessionId
        activeSessionDeviceId = device.deviceId
        navigationSessionId = sessionId
        // Mirror sendMessage's 120s refresh boost so an early empty snapshot (run == nil)
        // or a missed WebSocket event cannot leave a newly created task stuck waiting.
        detailRefreshBoostUntil = Date().addingTimeInterval(120)
        // An optimistic create does not pass through open(_:), which normally
        // loads the artifact policy and manifest. Refresh them after the first
        // real snapshot so newly generated files are tappable without leaving
        // and reopening the conversation.
        refreshArtifactsAfterSnapshot = true
        let generation = detailGeneration
        scheduleCommandPoll(resetBackoff: true)
        scheduleDetailRefresh(after: 2)
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.rebuildSnapshot(sessionId: sessionId, generation: generation)
        }
    }

    private func bindOptimisticCreateCommand(_ commandId: String, deviceId: String) {
        guard var optimistic = optimisticCreate,
              optimistic.sessionId.hasPrefix("pending:"),
              optimistic.deviceId == deviceId else { return }
        optimistic.commandId = commandId
        optimisticCreate = optimistic
    }

    private func showOptimisticSession(
        text: String, attachmentCount: Int, device: RemoteDesktopDevice,
        agent: RemoteAgentCatalogItem?
    ) {
        if !detailDraftText.isEmpty { persistDetailDraft() }
        detailDraftText = ""
        if let current = detail?.session.sessionId { realtime.unsubscribe(sessionId: current) }
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        stopDetailRefresh()
        snapshotInFlight = false
        snapshotRefreshQueued = false
        clearEventBuffer()
        let sessionId = "pending:\(UUID().uuidString.lowercased())"
        let now = RemoteCommandDate.string(Date())
        let temporaryAgent = agent.map {
            RemoteAgentSummary(
                agentId: $0.agentId, name: $0.name, icon: $0.icon,
                kind: $0.kind, version: $0.version, state: "available"
            )
        }
        let summary = RemoteSessionSummary(
            sessionId: sessionId, deviceId: device.deviceId, deviceName: device.name,
            deviceHostName: device.hostName, deviceInstanceLabel: device.instanceLabel,
            devicePlatform: device.platform, deviceAppVersion: device.appVersion,
            deviceMetadataVersion: device.metadataVersion,
            title: L10n.source("新任务"),
            origin: "mobile",
            workspaceId: nil, preview: text, createdAt: now, updatedAt: now,
            localStatus: "submitting", controlVersion: "0", inputVersion: nil,
            inputModel: nil, latestSeq: "0", syncStatus: "syncing", syncedAt: nil,
            run: nil, summaryTruncated: false, agent: temporaryAgent, deletionGuard: nil
        )
        optimisticCreate = OptimisticCreateState(
            sessionId: sessionId, deviceId: device.deviceId, text: text,
            attachmentCount: attachmentCount, commandId: nil
        )
        detailSynchronizationState = .initial
        isCurrentControlReady = false
        isShowingPartialData = false
        detail = RemoteSessionCache(
            session: summary, messages: [], tools: [], approvals: [], messageTombstones: [:],
            messagesBeforeCursor: nil, toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "0", cacheGeneration: 0, storageEpoch: store.conversationCacheEpoch
        )
        activeSessionId = sessionId
        activeSessionDeviceId = device.deviceId
        navigationSessionId = sessionId
        isLoadingDetail = false
        errorMessage = nil
        os_log("Remote optimistic session shown", log: AppLog.renderer, type: .info)
    }

    private func dismissOptimisticSession() {
        guard let optimistic = optimisticCreate else { return }
        optimisticCreate = nil
        guard activeSessionId == optimistic.sessionId else { return }
        detailGeneration += 1
        cancelDetailMutations()
        cancelHistoryLoading()
        isApplyingEvent = false
        stopDetailRefresh()
        snapshotInFlight = false
        snapshotRefreshQueued = false
        clearEventBuffer()
        detail = nil
        activeSessionId = nil
        activeSessionDeviceId = nil
        navigationSessionId = nil
        isLoadingDetail = false
        detailDraftText = ""
        os_log("Remote optimistic session dismissed", log: AppLog.renderer, type: .info)
    }

    private func detailHasMessage(commandId: String) -> Bool {
        detail?.messages.contains { item in
            if case .message(let value) = item { return value.commandId == commandId }
            return false
        } ?? false
    }

    private func commandIsRepresentedInDetail(
        _ command: RemotePendingCommand,
        sessionId: String
    ) -> Bool {
        if detailHasMessage(commandId: command.commandId) { return true }

        // Once a command is applied, it is no longer a pending conversation item.
        // Keep it in the command store for reconciliation, but do not leave a local
        // placeholder visible when an older desktop projection omitted commandId.
        if command.status == .applied { return true }

        guard let session = detail?.session, session.sessionId == sessionId else { return false }

        // Prefer run correlation from any synced user message. Looking only at the
        // session's current run misses older commands after a later turn has started.
        if let commandRunId = command.runId {
            if session.run?.runId == commandRunId { return true }
            let hasMatchingRunMessage = detail?.messages.contains { item in
                guard case .message(let message) = item else { return false }
                return message.role == "user" && message.runId == commandRunId
            } ?? false
            if hasMatchingRunMessage { return true }
        }

        // Some older desktop projections synced the real user message but omitted
        // both commandId and the command response runId. Match that projection only
        // within the command's launch window, using the known server clock offset.
        if case .preparedInput = command.request.payload,
           let submittedAt = command.firstSubmittedAt {
            let submittedServerTime = submittedAt.addingTimeInterval(serverClock.offset)
            let hasMatchingUnlinkedMessage = detail?.messages.contains { item in
                guard case .message(let message) = item,
                      message.role == "user", message.commandId == nil,
                      let createdAt = RemoteCommandDate.date(message.createdAt) else { return false }
                let interval = createdAt.timeIntervalSince(submittedServerTime)
                return interval >= -5 && interval <= 90
            } ?? false
            if hasMatchingUnlinkedMessage { return true }
        }

        // A prepared-input command can remain locally "reconciling" when the POST
        // response and later message correlation fields were both missed. Its launch
        // deadline is 60 seconds, so retire only the UI placeholder after a generous
        // grace period. The command stays persisted and continues background recovery.
        if case .preparedInput = command.request.payload {
            let submittedAt = command.firstSubmittedAt ?? command.updatedAt
            if Date().timeIntervalSince(submittedAt) > 120 { return true }
        }
        return false
    }

    private func reconcileSessionModelDraft(in cache: RemoteSessionCache) {
        let userCommandIds = Set(cache.messages.compactMap { item -> String? in
            guard case .message(let message) = item, message.role == "user" else { return nil }
            return message.commandId
        })
        let session = cache.session
        guard sessionModelDraftSubmissions.consumeIfSynced(
            sessionId: session.sessionId, inputVersion: session.inputVersion,
            inputModel: session.inputModel, userCommandIds: userCommandIds
        ) else { return }
        selectedSessionModelKeys.removeValue(forKey: session.sessionId)
        selectedSessionThinking.removeValue(forKey: session.sessionId)
    }

    private func removeCommandsRepresented(in cache: RemoteSessionCache) {
        reconcileSessionModelDraft(in: cache)
        let commandMessages = cache.messages.compactMap { item -> RemoteMessage? in
            guard case .message(let value) = item, value.commandId != nil else { return nil }
            return value
        }
        for message in commandMessages {
            guard let commandId = message.commandId else { continue }
            if let command = pendingCommands[commandId], let scope = context?.scope {
                // Keep create/send commands alive until the user turn itself is projected
                // so continuation reconciliation never loses command.runId prematurely.
                if [.createSession, .sendMessage].contains(command.request.type),
                   message.role != "user" {
                    continue
                }
                if commandRunIsNewerThanProjection(command, message: message, cache: cache) {
                    continue
                }
                guard command.request.deviceId == cache.session.deviceId,
                      (command.request.sessionId ?? command.response?.sessionId) == cache.session.sessionId else { continue }
                if [.createSession, .sendMessage].contains(command.request.type) {
                    let text = submittedMessageDrafts[commandId]
                        ?? message.blocks.first(where: { $0.type == "text" })?.text
                        ?? command.request.payload.text
                    if let text { commandStore.deleteSubmittedDraft(for: command, text: text, scope: scope) }
                }
            }
            pendingCommands.removeValue(forKey: commandId)
            submittedMessageDrafts.removeValue(forKey: commandId)
        }
    }

    private func commandRunIsNewerThanProjection(
        _ command: RemotePendingCommand,
        message: RemoteMessage,
        cache: RemoteSessionCache
    ) -> Bool {
        guard [.createSession, .sendMessage].contains(command.request.type),
              let commandRunId = command.runId,
              cache.session.run?.runId != commandRunId else { return false }
        let projectedRunUserOrdinal = cache.messages.compactMap { item -> String? in
            guard case .message(let value) = item,
                  value.role == "user", value.runId == cache.session.run?.runId else { return nil }
            return value.effectiveDisplayOrdinal
        }.max { RemoteDecimalString.compare($0, $1) == .orderedAscending }
        guard let projectedRunUserOrdinal else { return true }
        return RemoteDecimalString.compare(
            projectedRunUserOrdinal,
            message.effectiveDisplayOrdinal
        ) == .orderedAscending
    }

    private static func isTerminalRun(_ status: String) -> Bool {
        ["succeeded", "failed", "cancelled", "interrupted"].contains(status)
    }

    private static func commandMessage(for error: Error) -> String {
        if let conflict = RemoteCatalogConflict.resolve(error) { return conflict.message }
        if case let RemoteAPIError.server(_, code, message, details) = error {
            if code == 47019 && message == "Unknown run" {
                return L10n.source("暂未能停止任务，正在刷新状态，请稍后重试。")
            }
            switch code {
            case 47001: return L10n.source("电脑当前离线，请上线后重试。")
            case 47002: return L10n.source("远程控制授权已失效。")
            case 47003: return L10n.source("电脑当前尚未准备好。")
            case 47004: return L10n.text("remote.session.busy")
            case 47005: return L10n.source("会话状态已变化，请确认最新内容后再次提交。")
            case 47033: return L10n.source("会话内容已更新，正在同步最新状态，请稍后重试。")
            case 47006: return L10n.source("命令一致性校验失败，请重新发起操作。")
            case 47007: return L10n.source("该审批已处理或内容已变化。")
            case 47042:
                return L10n.source("所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。")
            default: if let detail = details?.reasonDetail, !detail.isEmpty { return detail }
            }
        }
        return (error as? LocalizedError)?.errorDescription
            ?? L10n.source("远程操作失败，请稍后重试。")
    }

    private static func commandFailureMessage(
        _ error: RemoteCommonError?, fallback: String
    ) -> String {
        guard let error = error else { return fallback }
        if error.code == 47004 { return L10n.text("remote.session.busy") }
        if isInputVersionConflict(error) {
            return L10n.source("会话内容已更新，正在同步最新状态，请稍后重试。")
        }
        if let conflict = RemoteCatalogConflict.resolve(code: error.code, reason: error.reason) { return conflict.message }
        return error.message.isEmpty ? fallback : error.message
    }

    private static func isInputVersionConflict(_ error: RemoteCommonError?) -> Bool {
        guard let error = error else { return false }
        return error.code == 47033 || error.reason == RemoteInputPreparationFailure.versionConflict
    }

    private static func preparationFailureMessage(_ reason: String?) -> String {
        RemoteInputPreparationFailure.message(for: reason)
    }

    private static func deduplicated(_ values: [RemoteSessionSummary]) -> [RemoteSessionSummary] {
        var ids = Set<String>()
        return values.filter { ids.insert($0.sessionId).inserted }
    }

    private static func message(for error: Error) -> String {
        if let conflict = RemoteCatalogConflict.resolve(error) { return conflict.message }
        if case let RemoteAPIError.server(_, code, _, details) = error {
            if code == 47001 {
                return L10n.source("电脑当前离线，请上线后重试。")
            }
            if code == 47042
                || details?.reason == "MODEL_VERSION_CONFLICT"
                || details?.reason == "MODEL_UNAVAILABLE" {
                return L10n.source("所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。")
            }
        }
        return (error as? LocalizedError)?.errorDescription
            ?? L10n.source("远程会话加载失败，请稍后重试。")
    }
}

private extension RemoteCommandPayload {
    var text: String? {
        switch self {
        case .createSession(let text, _, _, _), .sendMessage(let text): return text
        case .preparedInput: return ""
        case .cancelRun, .approvalResponse, .questionResponse, .setPermissionPreset: return nil
        }
    }

    var approvalId: String? {
        if case .approvalResponse(_, let approvalId, _, _, _) = self { return approvalId }
        return nil
    }

    var questionId: String? {
        if case .questionResponse(_, let questionId, _, _, _, _) = self { return questionId }
        return nil
    }
}
