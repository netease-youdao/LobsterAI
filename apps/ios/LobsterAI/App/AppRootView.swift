import Combine
import SwiftUI
import UIKit
import Toaster
import os.log

private struct OpenPurchasePageKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
    var openPurchasePage: () -> Void {
        get { self[OpenPurchasePageKey.self] }
        set { self[OpenPurchasePageKey.self] = newValue }
    }
}

struct AppRootView: View {
    private var monitorsCloudList: Bool {
        appIsActive && cloud.capabilities?.features.activityNotifications == true &&
            ((drawerContentActive && resolvedDrawerTaskFilter.includesCloud) || (navigation.showsHistory && historyUsesCloud) ||
             navigation.destination == .search || navigation.destination == .schedules)
    }
    @StateObject private var schedules = CloudScheduleStore()
    @State private var scheduleAgent: ScheduleAgentDraft?
    @State private var scheduleEntry: (identity: UUID, text: String)?
    private var scheduleSeed: String? {
        scheduleEntry?.identity == cloud.identityGeneration ? scheduleEntry?.text : nil
    }
    @StateObject private var cloud = CloudWorkspace()
    @ObservedObject private var appearance = AppAppearanceStore.shared
    @ObservedObject private var agentPinStore = DrawerAgentPinStore.shared
    @Environment(\.sizeCategory) private var systemSize
    @ObservedObject private var languageStore: AppLanguageStore
    // Own these models across consent-container updates (scene phase, language, defaults).
    // Recreating them loses active device/session state while the screen stays mounted.
    @StateObject private var homeViewModel: HomeViewModel
    @StateObject private var profileViewModel: ProfileViewModel
    @ObservedObject private var loginClient: LoginClient
    @StateObject private var remoteDevicesViewModel: RemoteDevicesViewModel
    @StateObject private var remoteSessionsViewModel: RemoteSessionsViewModel
    @ObservedObject private var remoteCoordinator: RemoteBootstrapCoordinator
    private let remoteRealtime: RemoteRealtimeCoordinator
    @State private var dailyCheckInStore: DailyCheckInStore?
    @State private var dailyCheckInOwner: String?
    @StateObject private var launchAdCoordinator: ColdLaunchAdCoordinator
    @State private var appUpdate = AppUpdateState()
    @State private var homeInteractionActive = false
    @State private var isShowingProfile = false
    @State private var profileEntry: ProfileEntry = .settings
    @State private var isShowingPurchase = false
    @State private var trialProductID: String?
    @State private var previewingTrial = false
    @StateObject private var promotions = MobilePromotions()
    @ObservedObject private var purchases = AppleIAPCoordinator.shared
    @Environment(\.openURL) private var openPromotionURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appIsActive = UIApplication.shared.applicationState == .active
    @State private var navigation = AppNavigationState()
    @State private var isDrawerPresented = false
    @State private var drawerContentActive = false
    @State private var sessionListMenu: RemoteSessionListMenuRequest?
    @State private var listDeleteConfirmation: SessionListTarget?
    @State private var isDeviceSwitcherPresented = false
    @State private var newTaskGeneration = 0
    @State private var navigationGeneration = UUID()
    @State private var navigationRequest = UUID()
    @State private var navigationOwner: String?
    @State private var searchEntryID = UUID()
    @State private var historyUsesCloud = false
    @State private var visitedComputerHistory = false
    @State private var visitedCloudHistory = false
    @State private var searchReturnCloudTask: CloudTaskSummary?
    @State private var searchReturnSession: RemoteSessionSummary?
    @State private var conversationAttachments: [String: [HomeAttachment]] = [:]
    @State private var conversationBlocksDrawerOpening = false
    @State private var protocolBlockAlert: RemoteProtocolBlockReason?
    @State private var isRetryingProtocolBlock = false
    @State private var isShowingManualDisconnectAlert = false
    @State private var drawerTaskFilter: DrawerTaskFilter = .all
    @State private var drawerSourceBeforeAgent: DrawerTaskFilter = .all
    @State private var drawerPreferredAgentDeviceID: String?

    init(
        languageStore: AppLanguageStore = .shared,
        homeViewModel: HomeViewModel = HomeViewModel(provider: MockHomeContentProvider()),
        profileViewModel: ProfileViewModel = ProfileViewModel(provider: APIProfileContentProvider()),
        loginClient: LoginClient = .shared,
        remoteCoordinator: RemoteBootstrapCoordinator = .shared,
        remoteRealtime: RemoteRealtimeCoordinator = .shared,
        remoteDevicesViewModel: RemoteDevicesViewModel? = nil,
        remoteSessionsViewModel: RemoteSessionsViewModel? = nil,
        coldLaunchAdProvider: ColdLaunchAdProviding = ColdLaunchAdRegistry.shared.provider,
        isColdLaunchAdEligible: Bool = true
    ) {
        self.languageStore = languageStore
        _homeViewModel = StateObject(wrappedValue: homeViewModel)
        _profileViewModel = StateObject(wrappedValue: profileViewModel)
        self.loginClient = loginClient
        _dailyCheckInStore = State(initialValue: DailyCheckInStore.makeIfEligible(for: loginClient.currentUser))
        _dailyCheckInOwner = State(initialValue: loginClient.currentUser.map { RemoteAuthService.ownerKey(for: $0) })
        _launchAdCoordinator = StateObject(wrappedValue: ColdLaunchAdCoordinator(
            provider: coldLaunchAdProvider,
            isColdLaunchEligible: isColdLaunchAdEligible,
            validateCreative: { ColdLaunchAdImageCache.shared.validateAndCache($0) }
        ))
        self.remoteCoordinator = remoteCoordinator
        self.remoteRealtime = remoteRealtime
        _remoteDevicesViewModel = StateObject(wrappedValue: remoteDevicesViewModel
            ?? RemoteDevicesViewModel(coordinator: remoteCoordinator))
        _remoteSessionsViewModel = StateObject(wrappedValue: remoteSessionsViewModel
            ?? RemoteSessionsViewModel(coordinator: remoteCoordinator, realtime: remoteRealtime))
    }

    private var recoveryIdentity: UUID? {
        guard appIsActive,
              cloud.isCloud || cloud.showsTaskDetail || cloud.pendingControl?.kind == .delete,
              cloud.pendingControl != nil || cloud.hasPendingTurn else { return nil }
        return cloud.identityGeneration
    }

    private var hasSessionListAction: Bool {
        sessionListMenu != nil || listDeleteConfirmation != nil || remoteSessionsViewModel.deletionReview != nil
    }

    private var listActionIsCurrent: Bool {
        switch listDeleteConfirmation ?? sessionListMenu?.target {
        case .computer(let session): return remoteSessionsViewModel.currentListSession(session.sessionId) != nil
        case .cloud(let id, let version, _):
            if listDeleteConfirmation != nil { return cloud.listDeletionReason(id: id, version: version) == nil }
            return cloud.tasks.contains { $0.id == id && $0.version == version }
        case nil: return true
        }
    }

    private var isSessionDeletionLoading: Bool {
        if let id = remoteSessionsViewModel.listDeletionSessionId,
           remoteSessionsViewModel.isDeletionLoading(for: id) { return true }
        guard navigation.showsConversation, !cloud.showsTaskDetail, let sessionId = remoteSessionsViewModel.navigationSessionId else { return false }
        return remoteSessionsViewModel.isDeletionLoading(for: sessionId)
    }

    @ViewBuilder private var sessionListActionLayer: some View {
        if let review = remoteSessionsViewModel.deletionReview {
            let session = remoteSessionsViewModel.currentListSession(review.sessionId)
            let canConfirm = remoteSessionsViewModel.canConfirmDeletion(review)
            let cancel = { remoteSessionsViewModel.cancelDeletionReview(review) }
            RemoteDeleteSessionDialog(
                cancelTitle: review.canWithdraw ? L10n.source("撤回申请") : L10n.source("关闭"),
                canConfirm: canConfirm,
                message: L10n.text(canConfirm ? "remote.deletion.review" : "remote.deletion.reviewUnavailable",
                                   String((session?.displayTitle ?? L10n.source("未命名会话")).prefix(80))),
                isRunning: review.confirmation?.requiredAction == "stop_and_delete",
                isSubmitting: remoteSessionsViewModel.deletionActionsInFlight.contains(review.operationId),
                cancel: cancel, confirm: { remoteSessionsViewModel.confirmDeletion(review) })
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape, cancel)
        } else if case .cloud(let id, let version, _) = listDeleteConfirmation {
            RemoteDeleteSessionDialog(message: L10n.text("cloud.delete.message"), isRunning: false,
                isSubmitting: cloud.sending, cancel: { listDeleteConfirmation = nil }, confirm: {
                    listDeleteConfirmation = nil
                    cloud.deleteFromList(id: id, version: version)
                })
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { listDeleteConfirmation = nil }
        } else if case .computer(let source) = listDeleteConfirmation,
           let session = remoteSessionsViewModel.currentListSession(source.sessionId) {
            RemoteDeleteSessionDialog(
                isRunning: RemoteSessionDeletionAccess.isRunActive(session.run),
                isSubmitting: remoteSessionsViewModel.isDeletingSession,
                cancel: { listDeleteConfirmation = nil },
                confirm: {
                    listDeleteConfirmation = nil
                    remoteSessionsViewModel.requestListDeletion(of: session.sessionId, entry: navigation.destination == .history ? "history" : "drawer")
                })
                .accessibilityAddTraits(.isModal)
                .accessibilityAction(.escape) { listDeleteConfirmation = nil }
        } else if let request = sessionListMenu, case .cloud(let id, let version, _) = request.target {
            let reason = cloud.listDeletionReason(id: id, version: version)
            RemoteSessionListMenuOverlay(request: request, canDelete: reason == nil, unavailableMessage: reason,
                cancel: { sessionListMenu = nil }, delete: {
                    guard cloud.listDeletionReason(id: id, version: version) == nil else { return }
                    sessionListMenu = nil
                    listDeleteConfirmation = request.target
                })
        } else if let request = sessionListMenu, case .computer(let source) = request.target {
            let session = remoteSessionsViewModel.currentListSession(source.sessionId)
            let prompt = remoteSessionsViewModel.deletionPrompt(for: source.sessionId)
            let review = remoteSessionsViewModel.reviewableDeletion(for: source.sessionId)
            let access = session.map { remoteSessionsViewModel.deletionAccess(for: $0) }
            RemoteSessionListMenuOverlay(request: request,
                canDelete: (review != nil || (access == .available && prompt == nil)) && !remoteSessionsViewModel.isDeletingSession,
                unavailableMessage: review == nil ? (prompt?.message ?? access?.unavailableMessage) : nil,
                cancel: { sessionListMenu = nil },
                delete: {
                    if let review {
                        sessionListMenu = nil
                        remoteSessionsViewModel.reviewDeletion(review)
                        return
                    }
                    guard let session, remoteSessionsViewModel.canDelete(session), prompt == nil else { return }
                    sessionListMenu = nil
                    listDeleteConfirmation = .computer(session)
                })
        }
    }

    private func closePurchase() {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) {
            isShowingPurchase = false
        }
    }

    private var showsTrialPage: Bool {
        guard let trialProductID else { return false }
        return !purchases.isCurrentPlan(trialProductID)
    }

    private var purchaseNavigation: some View {
        VStack(spacing: 0) {
            ZStack {
                Text(L10n.text(showsTrialPage ? "trial.page.title" : "purchase.title"))
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                HStack {
                    LobsterNavigationBackButton(action: closePurchase)
                    Spacer()
                }
            }
            .frame(height: 56)
            .padding(.horizontal, 8)
        }
    }

    private var purchasePage: some View {
        VStack(spacing: 0) {
            PurchaseView(model: purchases, trialProductID: trialProductID, previewOnly: trialProductID != nil && previewingTrial) {
                profileViewModel.refreshAfterEntitlementChange()
                closePurchase()
            }
        }
        .lobsterTopBar { purchaseNavigation }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            if showsTrialPage {
                TrialCampaignBackground().ignoresSafeArea()
            } else {
                LobsterTheme.Colors.purchaseCanvas.ignoresSafeArea()
            }
        }
        .lobsterDuoPageInset()
        .lobsterEdgeSwipeBack(action: closePurchase)
        .onReceive(AppleIAPCoordinator.shared.$accountRefreshRevision.dropFirst()) { _ in
            profileViewModel.refreshAfterEntitlementChange()
        }
    }

    private var rootContentStack: some View {
        ZStack {
            if loginClient.requiresMandatoryLogin && !(isShowingProfile && loginClient.isLoggingOut) {
                MandatoryLoginRootHostView(loginClient: loginClient)
                    .id(languageStore.locale.identifier)
            } else {
                AppDrawerShell(isPresented: $isDrawerPresented,
                               allowsOpening: !isShowingProfile && navigation.allowsDrawerOpening && !conversationBlocksDrawerOpening,
                               isActive: !isPresentingOverlay && !showsAppUpdate &&
                                   !hasSessionListAction && !isSessionDeletionLoading && protocolBlockAlert == nil && !isShowingManualDisconnectAlert,
                               resetToken: navigationGeneration,
                               onSettled: drawerSettled) {
                    businessPages
                } drawer: {
                AppDrawer(
                    content: homeViewModel.content,
                    openSchedules: showsScheduleEntry ? { openSchedules() } : nil,
                    device: drawerAgentDevice,
                    openDevices: { openDevices() },
                    currentUser: loginClient.currentUser,
                    isLoginInProgress: loginClient.isLoginInProgress,
                    loginErrorMessage: loginClient.errorMessage,
                    remoteSessions: drawerTimelineSessions,
                    completedUnreadSessionIDs: remoteSessionsViewModel.completedUnreadSessionIDs,
                    failedUnreadSessionIDs: remoteSessionsViewModel.failedUnreadSessionIDs,
                    taskActivity: remoteSessionsViewModel.drawerTaskActivity,
                    hasMoreRemoteSessions: remoteSessionsViewModel.hasMoreRecentSessions,
                    isLoadingRemoteSessions: remoteSessionsViewModel.isLoadingRecentSessions,
                    remoteSessionsError: remoteSessionsViewModel.recentSessionsError,
                    selectedMenuID: navigation.selectedMenuID,
                    selectedSessionID: navigation.showsConversation && !cloud.showsTaskDetail ? remoteSessionsViewModel.navigationSessionId : nil,
                    selection: selectMenuItem,
                    loadMoreRemoteSessions: remoteSessionsViewModel.loadMoreRecentSessions,
                    openRemoteSession: openRemoteSession,
                    accountAction: handleAccountAction,
                    hasLoadedRemoteSessions: remoteSessionsViewModel.hasLoadedRecentSessions,
                    isAwaitingInitialRemoteSessions: remoteSessionsViewModel.isInitialRecentSessionsLoading,
                    agentGroups: drawerAgentGroups,
                    createAgentTask: startAgentTask,
                    loadMoreAgentTasks: loadMoreDrawerAgentTasks,
                    isActive: drawerContentActive && !isPresentingOverlay,
                    onCheckInLogin: { loginForDailyCheckIn() },
                    onCheckInBalanceChanged: {
                        if let user = loginClient.currentUser { profileViewModel.refresh(for: user) }
                    },
                    dailyCheckInStore: dailyCheckInStore,
                    profileDisplayName: profileViewModel.content.identity.displayName,
                    profileAvatarURL: profileViewModel.content.identity.avatarURL,
                    profileTeam: profileViewModel.content.team?.identity,
                    openCredits: { openCreditsDetail() },
                    pinnedAgentIDs: currentPinnedAgentIDs,
                    selectedAgentSpaceID: resolvedDrawerTaskFilter.scopedAgent?.agentId,
                    openAgentSpace: openAgentSpace,
                    togglePinAgent: togglePinAgent,
                    remoteSessionsViewModel: remoteSessionsViewModel,
                    sessionAgentMeta: drawerSessionAgentMeta,
                    retryRecentSessions: remoteSessionsViewModel.retryRecentSessions,
                    selectDrawerAgentScope: selectDrawerAgentScope,
                    clearDrawerAgentScope: clearDrawerAgentScope,
                    openAllAgentHome: openAllAgentHome,
                    devices: remoteSessionsViewModel.devices,
                    hasCloud: hasDrawerCloudSource,
                    filter: resolvedDrawerTaskFilter,
                    funnelSourceFilter: resolvedFunnelSourceFilter,
                    onSelectFilter: selectDrawerTaskFilter,
                    cloudTasks: cloud.tasks,
                    selectedCloudTaskID: navigation.showsConversation && cloud.showsTaskDetail ? cloud.openedTask?.id : nil,
                    hasMoreCloudTasks: cloud.listCursor != nil,
                    isLoadingCloudTasks: cloud.listLoading,
                    isLoadingMoreCloudTasks: cloud.isLoadingMoreTasks,
                    hasLoadedCloudTasks: cloud.hasLoadedTasks,
                    cloudTasksError: cloud.listError,
                    openCloudTask: { task in
                        guard !hasSessionListAction else { return }
                        openCloudTask(task, origin: .drawer)
                        closeDrawer()
                    },
                    loadMoreCloudTasks: {
                        AppAnalytics.record(.history, [.operation: "load_more", .page: "cloud_drawer"])
                        cloud.loadTasks(more: true)
                    },
                    retryCloudTasks: {
                        AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_drawer"])
                        cloud.retryTaskList()
                    }
                )
            }
            .environment(\.presentSessionListMenu, { request in
                guard !isPresentingOverlay, !isSessionDeletionLoading, !hasSessionListAction else { return }
                if case .computer(let session) = request.target { remoteSessionsViewModel.recordDeletionAccess(for: session) }
                AppAnalytics.record(.history, [.operation: "open_menu", .entry: navigation.destination == .history ? "history" : "drawer"])
                sessionListMenu = request
            })
            .environment(\.sessionListMenuSelection, sessionListMenu?.target.selectionID)
            .environment(\.dismissSessionListMenu, { id in
                if sessionListMenu?.target.selectionID == id { sessionListMenu = nil }
                if listDeleteConfirmation?.selectionID == id { listDeleteConfirmation = nil }
            })
            .disabled(blocksBusinessPages || isSessionDeletionLoading || hasSessionListAction)
            .allowsHitTesting(!blocksBusinessPages && !isSessionDeletionLoading && !hasSessionListAction)
            .accessibilityHidden(blocksBusinessPages || isSessionDeletionLoading || hasSessionListAction)
            .onPreferenceChange(AppDrawerOpeningDisabledKey.self) { conversationBlocksDrawerOpening = $0 }

                if loginClient.isLoggedIn && isShowingPurchase {
                    purchasePage
                        .transition(reduceMotion ? .opacity : .lobsterPage)
                        .zIndex(2.5)
                }
            }

            if let ad = visiblePromotion {
                MobilePromotionSheet(ad: ad, mark: { promotions.mark(ad) }) { target in
                    promotions.dismiss(ad)
                    if let target, !target.isEmpty { openMobilePromotion(target) }
                }
                .id(ad.key)
                .transition(reduceMotion ? .opacity : .move(edge: .bottom))
                .zIndex(2.8)
            }

            if let ad = launchAdCoordinator.activeAd {
                ColdLaunchAdSlotView(
                    ad: ad,
                    remainingSeconds: launchAdCoordinator.remainingSeconds,
                    image: ColdLaunchAdImageCache.shared.image(for: ad),
                    onAppear: {
                        os_log("Cold launch ad presented; id=%{public}@", log: AppLog.renderer, type: .info, ad.id)
                        launchAdCoordinator.markPresentedIfNeeded()
                    },
                    onTap: {
                        let destinationURL = withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                            launchAdCoordinator.handleTap()
                        }
                        if let destinationURL {
                            UIApplication.shared.open(destinationURL, options: [:], completionHandler: nil)
                        }
                    },
                    onSkip: {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                            launchAdCoordinator.skip()
                        }
                    },
                    onRenderFailed: {
                        os_log("Cold launch ad creative unreadable; dismissing", log: AppLog.renderer, type: .info)
                        launchAdCoordinator.dismiss(reason: .renderFailed)
                    },
                    onDisappear: {
                        ColdLaunchAdImageCache.shared.clear()
                    }
                )
                .transition(.opacity)
                .zIndex(3)
            }

            Color.clear.frame(width: 0, height: 0)
                .lobsterAlert(isPresented: Binding(get: { loginClient.isSessionExpired }, set: { if !$0 { loginClient.dismissSessionExpired() } })) {
                    LobsterAlert(title: Text(L10n.text("login.session.expired")), dismissButton: .default(Text(L10n.text("common.done"))))
                }
            CloudSharingPresenter(cloud: cloud, entryVisible: cloudEntryVisible)
            protocolBlockAlertPresenter
            manualDisconnectAlertPresenter
            sessionListActionLayer.zIndex(9)
            if isSessionDeletionLoading {
                LobsterLoadingOverlay(message: L10n.source("任务正在删除"))
                    .accessibilityIdentifier("session-deletion-loading")
                    .zIndex(10)
            }
        }
    }

    private var presentedContent: some View {
        rootContentStack
            .modifier(AppUpdatePresenter(state: $appUpdate, isPresented: showsAppUpdate))
            .task(id: canPresentAppUpdate) {
                // A sheet can finish dismissing one render before the composer takes focus.
                // Wait for an uninterrupted idle interval without delaying input or navigation.
                appUpdate.readyToPresent = false
                guard canPresentAppUpdate else { return }
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard !Task.isCancelled else { return }
                appUpdate.readyToPresent = true
            }
            .drawerDailyCheckInFeedback(ownerID: dailyCheckInOwner)
        .environment(\.agentSettingsOwner, navigationOwner ?? "local")
        .sheet(isPresented: $isDeviceSwitcherPresented, onDismiss: {
            if navigation.destination != .devices { remoteDevicesViewModel.pause() }
        }) {
            deviceSwitcherSheet
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            sessionListMenu = nil
            listDeleteConfirmation = nil
        }
        .onChange(of: listActionIsCurrent) { current in
            if !current { sessionListMenu = nil; listDeleteConfirmation = nil }
        }
        .onChange(of: loginClient.isAccountClosurePresented) { presented in
            if !presented && !loginClient.isLoggedIn && isShowingProfile {
                isShowingProfile = false
            }
        }
        .onChange(of: isPresentingOverlay) { presented in
            if presented { sessionListMenu = nil; listDeleteConfirmation = nil }
        }
        .onChange(of: cloud.writeError) { message in
            if isDrawerPresented && !cloud.showsTaskDetail, let message {
                Toast(text: message, duration: 2).show()
            }
        }
        .onReceive(remoteSessionsViewModel.deletionFeedback.receive(on: RunLoop.main)) { message in
            Toast(text: message, duration: 2).show()
            UIAccessibility.post(notification: .announcement, argument: message)
        }
        .environment(\.openTurnUsage, {
            openCreditsDetail(entry: "turn_usage", focusRecords: true)
        })
        .environment(\.openPurchasePage, openPurchasePageFromOffer)
        .environment(\.mobilePromotion, MobilePromotionContext(canPreviewTrial: canPreviewTrial,
                                                               open: openMobilePromotion,
                                                               close: promotions.dismiss))
        .task(id: promotionIdentity) {
            await promotions.monitor(user: loginClient.currentUser, active: appIsActive,
                                     trialEligible: campaignProductID != nil)
        }
        .task(id: recoveryIdentity) {
            guard let identity = recoveryIdentity else { return }
            var delay: UInt64 = 2
            while !Task.isCancelled {
                do { try await Task.sleep(nanoseconds: delay * 1_000_000_000) } catch { return }
                guard recoveryIdentity == identity, UIApplication.shared.applicationState == .active else { return }
                cloud.recoverPendingOperation()
                delay = min(60, delay * 2)
            }
        }
        .onChange(of: cloud.showsTaskDetail) { visible in
            // A successful first turn can enter its detail directly from Home.
            if visible && !navigation.showsConversation && cloud.openedTask != nil {
                navigation.select(.conversation(.drawer))
            } else if !visible && cloud.openedTask == nil {
                navigation.cloudDetailClosed(hasDesktopSession: routedSession != nil)
            }
        }
        .onChange(of: cloud.openedTask?.id) { id in
            if id == nil && cloud.showsTaskDetail {
                cloud.showsTaskDetail = false
                navigation.conversationClosed()
            }
        }
        .environmentObject(cloud)
        .environment(\.modelPricingUser, loginClient.currentUser)
        .environment(\.locale, languageStore.locale)
        .environment(\.appSystemSizeCategory, systemSize)
        .environment(\.sizeCategory, appearance.contentSize(system: systemSize))
    }

    private var accountScopedContent: some View {
        presentedContent
        .onAppear {
            appIsActive = UIApplication.shared.applicationState == .active
            AppAnalytics.start(user: loginClient.currentUser)
            AppDiagnostics.recordLaunch()
            os_log("SwiftUI home root appeared", log: AppLog.renderer, type: .info)
            loginClient.refreshLoginState()
            if let user = loginClient.currentUser {
                remoteCoordinator.synchronize(for: user)
                remoteSessionsViewModel.configure(for: user)
                profileViewModel.loadIfNeeded(for: user)
            }
            DiagnosticLog.record("app_active")
            languageStore.refreshSystemLanguageIfNeeded()
            if !launchAdCoordinator.isPresenting {
                launchAdCoordinator.prefetchNextIfNeeded()
            }
        }
        // Navigation checks republish the current user. Only an account change
        // should tear down realtime; otherwise every entry briefly closes its slot.
        .onReceive(loginClient.$currentUser.removeDuplicates { previous, next in
            previous.map { RemoteAuthService.ownerKey(for: $0) }
                == next.map { RemoteAuthService.ownerKey(for: $0) }
        }) { user in
            schedules.reset(deleted: loginClient.isClosingAccount)
            scheduleEntry = nil
            scheduleAgent = nil
            cloud.configure(user)
            let owner = user.map { RemoteAuthService.ownerKey(for: $0) }
            if dailyCheckInOwner != owner {
                dailyCheckInStore?.invalidate()
                dailyCheckInStore = DailyCheckInStore.makeIfEligible(for: user)
                dailyCheckInOwner = owner
            }
            resetBusinessNavigation(preservingLoginRequest: navigationOwner == nil && owner != nil)
            navigationOwner = owner
            AppleIAPCoordinator.shared.configure(user: user)
            DiagnosticLog.record("account_state logged_in=\(user != nil)")
            os_log("Renderer observed login state; logged_in=%{public}@", log: AppLog.renderer, type: .info, user == nil ? "false" : "true")
            if let user = user {
                remoteRealtime.stop()
                os_log("Remote bootstrap requested after login state update", log: AppLog.renderer, type: .info)
                remoteCoordinator.synchronize(for: user)
                remoteSessionsViewModel.configure(for: user)
                profileViewModel.loadIfNeeded(for: user)
                activateRealtimeIfReady(for: user)
            } else {
                remoteRealtime.stop()
                remoteCoordinator.stopAndClearAuthentication()
                isShowingPurchase = false
                drawerTaskFilter = .all
                drawerSourceBeforeAgent = .all
                drawerPreferredAgentDeviceID = nil
                profileViewModel.reset()
                isDeviceSwitcherPresented = false
                remoteDevicesViewModel.reset()
                remoteSessionsViewModel.reset()
                if isShowingProfile && !loginClient.isAccountClosurePresented && !loginClient.isLoggingOut {
                    os_log("Profile dismissed after login state cleared", log: AppLog.renderer, type: .info)
                    isShowingProfile = false
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in
            schedules.reset()
            scheduleEntry = nil
            scheduleAgent = nil
            cloud.configure(nil)
            remoteRealtime.stop()
            remoteCoordinator.stopAndClearAuthentication()
            isDeviceSwitcherPresented = false
            remoteDevicesViewModel.reset()
            remoteSessionsViewModel.reset()
            profileViewModel.reset()
            AppleIAPCoordinator.shared.configure(user: nil)
            protocolBlockAlert = nil
            isRetryingProtocolBlock = false
            isShowingManualDisconnectAlert = false
            drawerTaskFilter = .all
            drawerSourceBeforeAgent = .all
            drawerPreferredAgentDeviceID = nil
            resetBusinessNavigation()
            isShowingPurchase = false
        }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in
            cloud.configure(loginClient.currentUser)
            guard let user = loginClient.currentUser else { return }
            remoteCoordinator.synchronize(for: user)
            remoteSessionsViewModel.configure(for: user)
            profileViewModel.loadIfNeeded(for: user)
            AppleIAPCoordinator.shared.configure(user: user)
        }
    }

    private var remoteContent: some View {
        accountScopedContent
        .onReceive(remoteCoordinator.$state) { state in
            guard let user = loginClient.currentUser else { return }
            if case .ready(let capabilities, let localDevice) = state {
                guard remoteSessionsViewModel.allowsRealtimeActivation else { return }
                if isRetryingProtocolBlock {
                    isRetryingProtocolBlock = false
                    remoteRealtime.retryAfterCapabilitiesRefresh(
                        for: user,
                        capabilities: capabilities,
                        localDevice: localDevice
                    )
                } else {
                    remoteRealtime.activate(for: user, capabilities: capabilities, localDevice: localDevice)
                }
            } else if case .failed = state {
                if remoteCoordinator.requiresRegistration(for: user) { remoteRealtime.stop() }
                isRetryingProtocolBlock = false
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteProtocolBlocked)) { notification in
            guard let reason = notification.object as? RemoteProtocolBlockReason else { return }
            remoteCoordinator.markProtocolBlocked(reason)
            isRetryingProtocolBlock = false
            protocolBlockAlert = reason
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteProtocolRetryRequested)) { _ in
            retryProtocolBlock()
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteSyncTargetChanged)) { _ in
            guard let user = loginClient.currentUser else { return }
            remoteRealtime.stop()
            remoteDevicesViewModel.suspendForSyncTargetRefresh()
            remoteSessionsViewModel.suspendForSyncTargetRefresh()
            remoteCoordinator.synchronize(for: user, force: true)
            os_log("Remote bootstrap restarted after synchronization target change",
                   log: AppLog.renderer, type: .info)
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteMobileConnectionSlotReleased)) { _ in
            os_log("Remote realtime slot release retry forwarded", log: AppLog.renderer, type: .info)
            remoteRealtime.retryAfterMobileConnectionRelease()
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteMobileConnectionLimitReached)) { _ in
            os_log("Remote mobile connection capacity reached; opening management", log: AppLog.renderer, type: .info)
            openDevices()
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteMobileConnectionDisconnected)) { _ in
            isShowingManualDisconnectAlert = true
            os_log("Remote mobile connection manual disconnect presented", log: AppLog.renderer, type: .info)
        }
    }

    private var sessionContent: some View {
        remoteContent
        .onChange(of: remoteSessionsViewModel.navigationSessionId) { sessionID in
            let retained = AppConversationAttachmentScope.retainingCurrent(conversationAttachments, sessionID: sessionID)
            if retained.count != conversationAttachments.count {
                DiagnosticLog.record("renderer attachment_scope_released count=\(conversationAttachments.count - retained.count)")
            }
            conversationAttachments = retained
            if !cloud.showsTaskDetail && !(cloud.isCloud && navigation.destination == .home) {
                navigation.sessionRouteChanged(hasSession: sessionID != nil)
            }
        }
        .task(id: monitorsCloudList) {
            guard monitorsCloudList else { cloud.stopActivityStream(); return }
            cloud.loadTasks()
            while !Task.isCancelled {
                cloud.maintainActivityStream()
                do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
            }
        }
        .onDisappear { cloud.stopActivityStream() }
        .onChange(of: navigation.destination) { destination in
            sessionListMenu = nil
            listDeleteConfirmation = nil
            if !navigation.showsSchedules { scheduleEntry = nil }
            cloud.browsingTaskHistory = navigation.showsHistory && historyUsesCloud
            remoteSessionsViewModel.setHistoryCatalogVisible(destination == .history && !historyUsesCloud)
            if !navigation.showsAgentSpace && resolvedDrawerTaskFilter.scopedAgent == nil {
                remoteSessionsViewModel.clearActiveAgentSpace()
            }
            if !navigation.showsConversation {
                cloud.showsTaskDetail = false
                cloud.openedTask = nil
            }
            let route = navigation.diagnosticDestination
            DiagnosticLog.record("renderer navigation_changed route=\(route)")
            os_log("Business navigation changed; route=%{public}@", log: AppLog.renderer, type: .info, route)
        }
        .onChange(of: cloud.capabilities?.features.scheduledTasks) { enabled in
            if enabled != true {
                scheduleEntry = nil
                navigation.pendingScheduleDetail = nil
                schedules.suspend(privacy: true)
            }
        }
        .onChange(of: cloud.identityGeneration) { identity in
            if scheduleEntry?.identity != identity { scheduleEntry = nil }
            if scheduleAgent?.identity != identity { scheduleAgent = nil }
            if navigation.pendingScheduleDetail?.identity != identity { navigation.pendingScheduleDetail = nil }
        }
    }

    var body: some View {
        sessionContent
        .onChange(of: cloud.capabilities?.environmentId) { environmentId in
            if environmentId != nil && loginClient.isLoggedIn && !cloud.hasLoadedTasks {
                cloud.loadTasks()
            }
        }
        .onChange(of: cloud.isCloud) { isCloud in
            if isCloud {
                if navigation.showsAgentSpace {
                    navigation.select(.home)
                }
            } else if let device = remoteSessionsViewModel.selectedCreateDevice {
                remoteSessionsViewModel.ensureCreateMetadataLoaded(on: device)
            }
            if isCloud && loginClient.isLoggedIn && !cloud.hasLoadedTasks {
                cloud.loadTasks()
            }
        }
        .onChange(of: remoteSessionsViewModel.selectedCreateDevice?.deviceId) { _ in
            if navigation.showsAgentSpace {
                navigation.select(.home)
            }
        }
        .onChange(of: resolvedDrawerTaskFilter) { next in
            if drawerTaskFilter != next {
                drawerTaskFilter = next
            }
            if next.includesDesktop {
                remoteSessionsViewModel.setDrawerRecentDeviceId(drawerRecentQueryDeviceID(for: next))
            }
            if next.scopedAgent == nil && !navigation.showsAgentSpace {
                remoteSessionsViewModel.clearActiveAgentSpace()
            }
        }
        .onChange(of: drawerAgentDevice?.deviceId) { _ in
            if let device = drawerAgentDevice {
                remoteSessionsViewModel.refreshAgents(on: device)
            }
        }
        .modifier(DrawerPresentationObserver(isPresented: $isDrawerPresented, coveredByOverlay: overlaysCoverReadContent,
                                             setReadCovered: remoteSessionsViewModel.setReadCovered,
                                             onChange: drawerPresentationChanged))
        .onChange(of: remoteDevicesViewModel.selectedDeviceId) { deviceId in
            guard remoteDevicesViewModel.acceptsSelectionUpdates, let deviceId,
                  remoteSessionsViewModel.selectedCreateDevice?.deviceId != deviceId,
                  let device = remoteSessionsViewModel.devices.first(where: {
                      $0.deviceId == deviceId && $0.hasReadAccess
                  }) else { return }
            remoteSessionsViewModel.selectCreateDevice(device)
            followExplicitComputerSelection(device)
        }
        .onReceive(languageStore.$resolvedLanguage.dropFirst()) { _ in
            homeViewModel.load()
            profileViewModel.setActionError(nil)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            appIsActive = true
            languageStore.refreshSystemLanguageIfNeeded()
            AppleIAPCoordinator.shared.setActive(true)
            guard let user = loginClient.currentUser else { return }
            if case .protocolBlocked = remoteCoordinator.state { return }
            os_log("Remote bootstrap requested after app became active", log: AppLog.renderer, type: .debug)
            remoteCoordinator.synchronize(for: user, force: true)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            DiagnosticLog.record("app_background")
            // The schedule page may be off screen while its foreground snapshot is retained.
            schedules.suspend(privacy: true)
            AppleIAPCoordinator.shared.setActive(false)
        }
        .onReceive(AppleIAPCoordinator.shared.$entitlementRevision.dropFirst()) { _ in
            if let user = loginClient.currentUser {
                profileViewModel.loadIfNeeded(for: user)
                if !profileViewModel.isLoading { profileViewModel.load() }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            appIsActive = false
            DiagnosticLog.record("app_resign_active")
            // The session model owns the bounded background lease. Transient
            // interruptions (including badge permission) must not close the socket.
        }
    }

    private var showsAppUpdate: Bool { canPresentAppUpdate && appUpdate.readyToPresent }

    private var canPresentAppUpdate: Bool {
        appUpdate.version != nil && !appUpdate.dismissed && appIsActive &&
            navigation.destination == .home && !overlaysCoverReadContent &&
            !homeInteractionActive && !isDrawerPresented && !hasSessionListAction && !isSessionDeletionLoading &&
            !loginClient.requiresMandatoryLogin && !loginClient.isSessionExpired && !loginClient.isLoginInProgress &&
            !loginClient.isAccountClosurePresented && cloud.sharingRequest == nil
    }

    private var cloudEntryVisible: Bool {
        loginClient.isLoggedIn && appIsActive && !isPresentingOverlay && !isDrawerPresented &&
            ((cloud.isCloud && navigation.destination == .home) || (cloud.showsTaskDetail && navigation.showsConversation))
    }

    private var protocolBlockAlertPresenter: some View {
        // Keep the app-wide alert on its own view branch. Attaching it to the
        // root container suppresses alerts owned by child screens on iOS 13.
        Color.clear
            .frame(width: 0, height: 0)
            .lobsterAlert(item: $protocolBlockAlert) { _ in
                LobsterAlert(
                    title: Text(L10n.text("app.protocol_block.title")),
                    message: Text(RemoteProtocolEnvironment.message),
                    primaryButton: .default(Text(L10n.text("common.retry")), action: retryProtocolBlock),
                    secondaryButton: .cancel(Text(L10n.text("app.protocol_block.later")))
                )
            }
    }

    private var manualDisconnectAlertPresenter: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .lobsterAlert(isPresented: $isShowingManualDisconnectAlert) {
                LobsterAlert(
                    title: Text(L10n.source("连接已在其他设备上断开")),
                    message: Text(L10n.source("实时同步已暂停。仅在你确认后才会尝试重新连接。")),
                    primaryButton: .default(Text(L10n.source("重新连接"))) {
                        os_log("Remote manual reconnect confirmed", log: AppLog.renderer, type: .info)
                        remoteRealtime.resumeAfterManualDisconnect()
                    },
                    secondaryButton: .cancel(Text(L10n.source("稍后"))) {
                        os_log("Remote manual reconnect deferred", log: AppLog.renderer, type: .info)
                    }
                )
            }
    }

    private var overlaysCoverReadContent: Bool {
        isPresentingOverlay || protocolBlockAlert != nil || isShowingManualDisconnectAlert
    }

    private var isPresentingOverlay: Bool {
        isDeviceSwitcherPresented || (isShowingProfile && !navigation.showsHistory) || blocksBusinessPages
    }

    private var campaignProductID: String? {
        #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
        return purchases.trialOffer?.id ?? purchases.trialPreviewID(for: loginClient.currentUser)
        #else
        return purchases.trialOffer?.id
        #endif
    }

    private var canPreviewTrial: Bool {
        #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
        return purchases.trialOffer == nil && campaignProductID != nil &&
            promotions.hasTrialCampaign(for: loginClient.currentUser)
        #else
        return false
        #endif
    }

    private var promotionIdentity: String {
        [MobilePromotions.identity(loginClient.currentUser), AppConfiguration.requestRevision,
         String(appIsActive), campaignProductID ?? ""].joined(separator: "|")
    }

    private var visiblePromotion: MobileAd? {
        guard appIsActive, !isShowingProfile, !isShowingPurchase, !launchAdCoordinator.isPresenting,
              !isDeviceSwitcherPresented, !isDrawerPresented, !homeInteractionActive,
              !isSessionDeletionLoading, !hasSessionListAction, !loginClient.requiresMandatoryLogin,
              !loginClient.isSessionExpired, !loginClient.isLoginInProgress, !loginClient.isAccountClosurePresented,
              appUpdate.version == nil || appUpdate.dismissed, cloud.sharingRequest == nil,
              protocolBlockAlert == nil, !isShowingManualDisconnectAlert,
              navigation.destination == .home else { return nil }
        return promotions.sheet
    }

    private func openMobilePromotion(_ link: String) {
        switch link {
        case MobileAd.trial:
            guard !isShowingPurchase, let id = campaignProductID, purchases.trialOffer != nil || canPreviewTrial else { return }
            // Freeze the route at tap time. A later catalog refresh must not activate checkout.
            previewingTrial = canPreviewTrial
            trialProductID = id
            showPromotionCheckout()
        case MobileAd.purchase: openPurchasePageFromOffer()
        case MobileAd.settings: openProfile(entry: "mobile_ad")
        case MobileAd.usage: openCreditsDetail(entry: "mobile_ad")
        default:
            guard let url = MobileAd.webURL(link) else { return }
            openPromotionURL(url) { accepted in
                if !accepted { Toast(text: L10n.text("help.open_failed"), duration: 2).show() }
            }
        }
    }

    private var blocksBusinessPages: Bool {
        isShowingPurchase || launchAdCoordinator.isPresenting || visiblePromotion != nil
    }

    @ViewBuilder private var businessPages: some View {
        let showsProfile = isShowingProfile && (loginClient.isLoggedIn || loginClient.isAccountClosurePresented || loginClient.isLoggingOut)
        let profileCoversRoot = showsProfile && !navigation.showsHistory && !navigation.showsSearch
        GeometryReader { geometry in
            ZStack {
                HomeView(viewModel: homeViewModel, remoteSessionsViewModel: remoteSessionsViewModel,
                         newTaskGeneration: newTaskGeneration, openDrawer: openDrawer, openDevices: openDeviceSwitcher,
                         openConnectComputer: { openDevices(entry: "home_status_banner") },
                         isMascotActive: navigation.destination == .home && !drawerContentActive && !overlaysCoverReadContent,
                         dailyCheckInBanner: loginClient.currentUser?.supportsDailyCheckIn == false ? nil : HomeDailyCheckInBanner(
                            user: loginClient.currentUser,
                            sharedStore: dailyCheckInStore,
                            isActive: navigation.destination == .home && !drawerContentActive && !isPresentingOverlay && !isShowingProfile,
                            isLoginInProgress: loginClient.isLoginInProgress,
                            onLoginRequired: { loginForDailyCheckIn(entry: "home") },
                            onBalanceChanged: {
                                if let user = loginClient.currentUser { profileViewModel.refresh(for: user) }
                            }
                         ),
                         isLoggedIn: loginClient.isLoggedIn,
                         creditsBalance: profileViewModel.content.creditsBalance,
                         openCredits: openCreditsFromHome,
                         openLogin: { loginClient.login { _ in } },
                         drawerBadgeState: homeDrawerBadgeState, scheduleAgent: $scheduleAgent)
                    .environment(\.mobilePromotion.top, navigation.destination == .home ? promotions.top : nil)
                    .environment(\.scheduleCreation, { text in openSchedules(seed: text) })
                    .homeDailyCheckInFeedback(
                        isActive: navigation.destination == .home && !drawerContentActive && !isPresentingOverlay && !isShowingProfile,
                        ownerID: dailyCheckInOwner)
                    .opacity(navigation.destination == .home || navigation.isSearchBackdrop(.home) ? 1 : 0)
                    .disabled(profileCoversRoot || navigation.destination != .home)
                    .allowsHitTesting(!profileCoversRoot && navigation.destination == .home)
                    .accessibilityHidden(isShowingProfile || navigation.destination != .home)
                    .onPreferenceChange(HomeInteractionActiveKey.self) { homeInteractionActive = $0 }

                if loginClient.isLoggedIn && (navigation.showsSchedules || navigation.isSearchBackdrop(.schedules)) {
                    CloudScheduleView(store: schedules, cloud: cloud,
                                      active: navigation.destination == .schedules && appIsActive && !overlaysCoverReadContent && !isDrawerPresented,
                                      seed: scheduleSeed, drawer: openDrawer,
                                      home: { scheduleEntry = nil; navigation.select(.home) },
                                      open: openScheduledResult, composeSchedule: composeSchedule,
                                      requestedDetail: $navigation.pendingScheduleDetail)
                        .id(cloud.identityGeneration)
                        .disabled(profileCoversRoot || navigation.destination != .schedules)
                        .allowsHitTesting(!profileCoversRoot && navigation.destination == .schedules)
                        .accessibilityHidden(isShowingProfile || navigation.destination != .schedules)
                }

                if loginClient.isLoggedIn && !cloud.isCloud, let agentID = navigation.activeAgentSpaceID {
                    AgentSpaceView(
                        viewModel: remoteSessionsViewModel,
                        agentID: agentID,
                        isPinned: isAgentPinned(agentID),
                        showsPinToggle: drawerAgentGroups.count >= 2,
                        isActive: navigation.destination == .agentSpace(agentID) && !drawerContentActive && !overlaysCoverReadContent,
                        openDrawer: openDrawer,
                        openDevices: openDeviceSwitcher,
                        togglePin: { togglePinAgent(agentID) },
                        openSession: { session in openAgentSpaceSession(session, agentID: agentID) }
                    )
                    .id("\(remoteSessionsViewModel.selectedCreateDevice?.deviceId ?? "none")/\(agentID)")
                    .opacity(navigation.showsAgentSpace || navigation.isSearchBackdrop(.agentSpace(agentID)) ? 1 : 0)
                    .disabled(profileCoversRoot || navigation.destination != .agentSpace(agentID))
                    .allowsHitTesting(!profileCoversRoot && navigation.destination == .agentSpace(agentID))
                    .accessibilityHidden(isShowingProfile || navigation.destination != .agentSpace(agentID))
                    .zIndex(0.5)
                }

                if showsProfile {
                    ProfileView(
                        viewModel: profileViewModel,
                        loginClient: loginClient,
                        availableAppVersion: appUpdate.version,
                        close: { isShowingProfile = false },
                        openSessionHistory: openSessions,
                        entry: profileEntry
                    )
                        // The drawer owns entry and ProfileView completes its own dismissal.
                        .transition(.identity)
                        .zIndex(1)
                        .allowsHitTesting(!navigation.showsHistory && !isShowingPurchase)
                        .accessibilityHidden(navigation.showsHistory || isShowingPurchase)
                }

                if loginClient.isLoggedIn && navigation.hasVisitedHistory {
                    historyPage
                        .lobsterRetainedPush(isPresented: navigation.showsHistory || navigation.isSearchBackdrop(.history),
                                             isInteractive: navigation.destination == .history,
                                             width: geometry.size.width,
                                             back: closeSessionHistory)
                        .transition(.identity)
                        .zIndex(2)
                        .disabled(navigation.destination != .history)
                        .allowsHitTesting(navigation.destination == .history)
                        .accessibilityHidden(navigation.destination != .history)
                }

                if loginClient.isLoggedIn && navigation.hasVisitedSearch {
                    UnifiedTaskSearchView(
                        cloud: cloud,
                        hasCloud: hasDrawerCloudSource,
                        hasDesktop: !readableDesktopDevices.isEmpty || remoteSessionsViewModel.localSearchScope != nil,
                        localSearchScope: remoteSessionsViewModel.localSearchScope,
                        entryID: searchEntryID,
                        isActive: navigation.destination == .search,
                        back: closeTaskSearch,
                        openCloudTask: { task in
                            openCloudTask(task, origin: .search)
                        },
                        openDesktopSession: { session, scope in
                            guard navigation.destination == .search else { return }
                            cloud.showsTaskDetail = false
                            cloud.openedTask = nil
                            guard remoteSessionsViewModel.showLocalSearchResult(session, scope: scope) else { return }
                            navigationRequest = UUID()
                            AppAnalytics.record(.navigation, [.page: "conversation", .entry: "search"])
                            navigation.select(.conversation(.search))
                        }
                    )
                    .id(navigationGeneration)
                    .lobsterRetainedPush(isPresented: navigation.showsSearch,
                                         isInteractive: navigation.destination == .search,
                                         width: geometry.size.width,
                                         back: closeTaskSearch)
                    .zIndex(4)
                    .disabled(navigation.destination != .search)
                    .allowsHitTesting(navigation.destination == .search)
                    .accessibilityHidden(isShowingProfile || navigation.destination != .search)
                }

                // A single conversation host survives drawer destination changes.
                // Only changing/closing the session replaces it, never opening a menu.
                if loginClient.isLoggedIn, cloud.showsTaskDetail, let task = cloud.openedTask {
                    CloudTaskDetailView(cloud: cloud, isActive: navigation.showsConversation && !isPresentingOverlay, usesDrawer: navigation.conversationUsesDrawer,
                                     leadingAction: navigation.conversationUsesDrawer ? openDrawer : closeCloudDetail,
                                     scheduleTarget: navigation.scheduleReturn?.runID,
                                     scheduleVisible: appIsActive && !isDrawerPresented && !overlaysCoverReadContent &&
                                         cloud.capabilities?.features.scheduledTasks == true,
                                     showSchedule: { [identity = cloud.identityGeneration] id in
                                         showSchedule(id, taskID: task.id, identity: identity)
                                     })
                        .id(task.id)
                        .opacity(navigation.showsConversation || navigation.isSearchBackdrop(.conversation(.drawer)) ? 1 : 0)
                        .disabled(profileCoversRoot || !navigation.showsConversation)
                        .allowsHitTesting(!profileCoversRoot && navigation.showsConversation)
                        .accessibilityHidden(!navigation.showsConversation || isPresentingOverlay)
                        .zIndex(navigation.destination == .conversation(.search) ? 5 : (navigation.showsHistory ? 3 : 0))
                        .transition(navigation.conversationUsesDrawer ? .identity : (reduceMotion ? .opacity : .lobsterPage))
                } else if loginClient.isLoggedIn, let session = routedSession {
                    let isPushedFromList = navigation.showsHistory || navigation.showsAgentSpace
                    RemoteWorkspaceSessionView(
                        viewModel: remoteSessionsViewModel, session: session,
                        attachments: attachments(for: session.sessionId),
                        leadingAction: navigation.conversationUsesDrawer ? openDrawer : { backFromSessionDetail() },
                        swipeBackAction: { backFromSessionDetail(animated: false) },
                        showsDrawerButton: navigation.conversationUsesDrawer,
                        isActive: navigation.showsConversation && !isPresentingOverlay
                    )
                    .id(session.sessionId)
                    .opacity(navigation.showsConversation || searchShowsSourceConversation || (navigation.showsHistory && navigation.hasOpenedHistoryDetail) || (navigation.showsAgentSpace && navigation.hasOpenedAgentSpaceDetail) ? 1 : 0)
                    .animation(nil, value: navigation.showsConversation || searchShowsSourceConversation || (navigation.showsHistory && navigation.hasOpenedHistoryDetail) || (navigation.showsAgentSpace && navigation.hasOpenedAgentSpaceDetail))
                    .lobsterBackPage(translation: navigation.destination == .history || navigation.isOnAgentSpaceRoot ? geometry.size.width : 0)
                    .zIndex(navigation.destination == .conversation(.search) ? 5 : (isPushedFromList ? 3 : 0))
                    .disabled(profileCoversRoot || !navigation.showsConversation)
                    .allowsHitTesting(!profileCoversRoot && navigation.showsConversation)
                    .accessibilityHidden(!navigation.showsConversation || isPresentingOverlay)
                    .transition(isPushedFromList ? .move(edge: .trailing) : .identity)
                }

                if loginClient.isLoggedIn && navigation.hasVisitedDevices {
                    RemoteDevicesView(
                        viewModel: remoteDevicesViewModel,
                        openDrawer: openDrawer,
                        isActive: navigation.destination == .devices && !profileCoversRoot,
                        activeComputerDeviceID: cloud.isCloud ? nil : remoteSessionsViewModel.selectedCreateDevice?.deviceId,
                        isCloudMode: cloud.isCloud,
                        onUseDevice: useComputerFromDevices
                    )
                        .opacity(navigation.destination == .devices || navigation.isSearchBackdrop(.devices) ? 1 : 0)
                        .disabled(profileCoversRoot || navigation.destination != .devices)
                        .allowsHitTesting(!profileCoversRoot && navigation.destination == .devices)
                        .accessibilityHidden(isShowingProfile || navigation.destination != .devices)
                }
            }
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        }
    }

    private func attachments(for sessionID: String) -> Binding<[HomeAttachment]> {
        let generation = navigationGeneration
        return Binding(
            get: {
                navigationGeneration == generation && remoteSessionsViewModel.navigationSessionId == sessionID
                    ? conversationAttachments[sessionID] ?? [] : []
            },
            set: {
                guard navigationGeneration == generation,
                      remoteSessionsViewModel.navigationSessionId == sessionID else { return }
                if $0.isEmpty { conversationAttachments.removeValue(forKey: sessionID) }
                else { conversationAttachments[sessionID] = $0 }
            }
        )
    }

    private var searchShowsSourceConversation: Bool {
        guard navigation.showsSearch, case .conversation = navigation.searchReturnDestination else { return false }
        return routedSession?.sessionId == searchReturnSession?.sessionId && searchReturnSession != nil
    }

    private var routedSession: RemoteSessionSummary? {
        guard let id = remoteSessionsViewModel.navigationSessionId else { return nil }
        if let session = remoteSessionsViewModel.detail?.session, session.sessionId == id { return session }
        return remoteSessionsViewModel.routedSession.flatMap { $0.sessionId == id ? $0 : nil }
            ?? remoteSessionsViewModel.sessions.first { $0.sessionId == id }
    }

    private func resetBusinessNavigation(preservingLoginRequest: Bool = false) {
        sessionListMenu = nil
        listDeleteConfirmation = nil
        if !preservingLoginRequest {
            navigationRequest = UUID()
            newTaskGeneration += 1
        }
        isDrawerPresented = false
        drawerContentActive = false
        isDeviceSwitcherPresented = false
        navigationGeneration = UUID()
        navigation = AppNavigationState()
        searchReturnSession = nil
        searchReturnCloudTask = nil
        visitedComputerHistory = false
        visitedCloudHistory = false
        historyUsesCloud = false
        cloud.browsingTaskHistory = false
        conversationAttachments = [:]
        conversationBlocksDrawerOpening = false
        remoteSessionsViewModel.setHistoryCatalogVisible(false)
    }

    private func openDrawer() {
        guard !isPresentingOverlay else { return }
        if !isDrawerPresented { LobsterHaptics.play(.drawerSettled) }
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        isDrawerPresented = true
    }

    private func closeDrawer() {
        isDrawerPresented = false
    }

    private func drawerPresentationChanged(_ presented: Bool) {
        sessionListMenu = nil
        listDeleteConfirmation = nil
        DiagnosticLog.record("renderer drawer_changed open=\(presented) route=\(navigation.diagnosticDestination)")
    }

    private var readableDesktopDevices: [RemoteDesktopDevice] {
        RemoteDeviceSelection.sortedForSwitcher(remoteSessionsViewModel.devices.filter(\.hasReadAccess))
    }

    private var hasDrawerCloudSource: Bool {
        cloud.capabilities != nil || !cloud.tasks.isEmpty
    }

    private var resolvedDrawerTaskFilter: DrawerTaskFilter {
        DrawerTaskFilterPolicy.resolved(
            drawerTaskFilter,
            hasCloud: hasDrawerCloudSource,
            readableDevices: readableDesktopDevices
        )
    }

    private var resolvedFunnelSourceFilter: DrawerTaskFilter {
        funnelSourceFilter(for: resolvedDrawerTaskFilter)
    }

    private func funnelSourceFilter(for filter: DrawerTaskFilter) -> DrawerTaskFilter {
        if filter.scopedAgent != nil {
            return DrawerTaskFilterPolicy.resolved(
                drawerSourceBeforeAgent,
                hasCloud: hasDrawerCloudSource,
                readableDevices: readableDesktopDevices
            )
        }
        return filter
    }

    private func drawerRecentQueryDeviceID(for filter: DrawerTaskFilter) -> String? {
        DrawerTaskFilterPolicy.recentQueryDeviceId(
            for: funnelSourceFilter(for: filter),
            readableDevices: readableDesktopDevices
        )
    }

    private var drawerAgentDevice: RemoteDesktopDevice? {
        DrawerTaskFilterPolicy.agentDevice(
            for: resolvedDrawerTaskFilter,
            preferredDeviceId: drawerPreferredAgentDeviceID ?? remoteSessionsViewModel.selectedCreateDevice?.deviceId,
            readableDevices: readableDesktopDevices
        )
    }

    private func selectDrawerTaskFilter(_ next: DrawerTaskFilter) {
        let resolved = DrawerTaskFilterPolicy.resolved(
            next,
            hasCloud: hasDrawerCloudSource,
            readableDevices: readableDesktopDevices
        )
        drawerTaskFilter = resolved
        if resolved.scopedAgent == nil {
            drawerSourceBeforeAgent = resolved
        }
        if let explicitDeviceId = resolved.desktopDeviceID {
            drawerPreferredAgentDeviceID = explicitDeviceId
        }
        if resolved.includesDesktop {
            remoteSessionsViewModel.setDrawerRecentDeviceId(drawerRecentQueryDeviceID(for: resolved))
        }
        if resolved.scopedAgent == nil {
            remoteSessionsViewModel.clearActiveAgentSpace()
        }
        if resolved.includesCloud && cloud.capabilities != nil && !cloud.hasLoadedTasks {
            cloud.loadTasks()
        }
        if resolved.includesDesktop, let agentDevice = DrawerTaskFilterPolicy.agentDevice(
            for: resolved,
            preferredDeviceId: drawerPreferredAgentDeviceID ?? remoteSessionsViewModel.selectedCreateDevice?.deviceId,
            readableDevices: readableDesktopDevices
        ) {
            remoteSessionsViewModel.refreshAgents(on: agentDevice)
        }
    }

    private func drawerSettled(_ presented: Bool) {
        guard presented == isDrawerPresented, presented != drawerContentActive else { return }
        drawerContentActive = presented
        guard presented else { return }
        let activeFilter = resolvedDrawerTaskFilter
        if activeFilter.includesCloud && cloud.capabilities != nil {
            cloud.loadTasks()
        }
        if activeFilter.includesDesktop {
            remoteSessionsViewModel.setDrawerRecentDeviceId(drawerRecentQueryDeviceID(for: activeFilter))
            remoteSessionsViewModel.refreshDrawerAgents(on: drawerAgentDevice)
            if let scoped = activeFilter.scopedAgent,
               let device = drawerAgentDevice,
               device.deviceId == scoped.deviceId {
                remoteSessionsViewModel.openAgentSpaceSessions(scoped.agentId, on: device)
            }
        }
        if let user = loginClient.currentUser { profileViewModel.loadIfNeeded(for: user) }
    }

    private var currentPinOwnerKey: String {
        navigationOwner ?? loginClient.currentUser.map { RemoteAuthService.ownerKey(for: $0) } ?? ""
    }

    private var currentPinnedAgentIDs: [String] {
        _ = agentPinStore.revision
        guard let deviceId = drawerAgentDevice?.deviceId else { return [] }
        return agentPinStore.pinnedIDs(ownerKey: currentPinOwnerKey, deviceId: deviceId)
    }

    private func isAgentPinned(_ agentId: String) -> Bool {
        currentPinnedAgentIDs.contains(agentId)
    }

    private func togglePinAgent(_ agentId: String) {
        guard let deviceId = drawerAgentDevice?.deviceId else { return }
        let pinned = agentPinStore.togglePin(agentId, ownerKey: currentPinOwnerKey, deviceId: deviceId)
        AppAnalytics.record(.drawer, [.operation: pinned ? "pin_agent" : "unpin_agent"])
    }

    /// Unified drawer badge aggregated across Cloud and all readable Desktop computers.
    private var homeDrawerBadgeState: HomeDrawerBadgeState {
        guard loginClient.isLoggedIn else { return .none }
        var hasFailedUnread = false
        var hasNeedsAttention = false
        var hasRunning = false
        var hasCompletedUnread = false

        if hasDrawerCloudSource {
            for task in cloud.tasks {
                guard let status = task.run?.status.lowercased(), !status.isEmpty else { continue }
                if ["waiting_user", "waiting_approval", "waiting_local", "waiting_input"].contains(status) {
                    hasNeedsAttention = true
                } else if !["succeeded", "failed", "cancelled"].contains(status) {
                    hasRunning = true
                }
            }
        }

        let readableDeviceIDs = Set(readableDesktopDevices.map(\.deviceId))
        if !readableDeviceIDs.isEmpty {
            let allKnown = remoteSessionsViewModel.recentSessions
                + remoteSessionsViewModel.sessions
                + remoteSessionsViewModel.drawerAgentSessions.values.flatMap { $0 }
            var seen = Set<String>()
            let now = Date()
            for session in allKnown {
                guard readableDeviceIDs.contains(session.deviceId) else { continue }
                guard seen.insert(session.sessionId).inserted else { continue }
                let activity = remoteSessionsViewModel.drawerTaskActivity(session)
                if let run = activity.session.run, !run.runId.isEmpty,
                   RemoteDecimalString.normalized(run.statusVersion) != nil,
                   ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status) {
                    hasNeedsAttention = true
                    continue
                }
                let updatedAt = activity.lastProgressAt ?? RemoteCommandDate.date(activity.session.updatedAt)
                let isPending = activity.isPendingExecution && RemoteSessionLoadingPolicy.isLoading(
                    status: "starting", finishedAt: nil, updatedAt: updatedAt, now: now
                )
                let isLoading = isPending || (activity.session.run.map { run in
                    !run.runId.isEmpty
                        && RemoteDecimalString.normalized(run.statusVersion) != nil
                        && RemoteSessionLoadingPolicy.isLoading(status: run.status, finishedAt: run.finishedAt, updatedAt: updatedAt, now: now)
                } ?? false)
                if isLoading {
                    hasRunning = true
                } else if remoteSessionsViewModel.failedUnreadSessionIDs.contains(session.sessionId) {
                    hasFailedUnread = true
                } else if remoteSessionsViewModel.completedUnreadSessionIDs.contains(session.sessionId) {
                    hasCompletedUnread = true
                }
            }
        }

        if hasFailedUnread { return .failedUnread }
        if hasNeedsAttention { return .needsAttention }
        if hasCompletedUnread { return .completedUnread }
        if hasRunning { return .running }
        return .none
    }

    private func openCreditsFromHome() {
        trialProductID = nil
        guard let user = loginClient.currentUser, !isShowingPurchase else { return }
        if user.enterpriseID != nil { openProfile(); return }
        AppAnalytics.record(.navigation, [.page: "purchase", .entry: "home_credits"])
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                        to: nil, from: nil, for: nil)
        closeDrawer()
        profileViewModel.loadIfNeeded(for: user)
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) {
            isShowingPurchase = true
        }
    }

    private var drawerTimelineSessions: [RemoteSessionSummary] {
        remoteSessionsViewModel.drawerTimelineSessions(deviceId: resolvedFunnelSourceFilter.desktopDeviceID)
    }

    private func drawerSessionAgentMeta(_ session: RemoteSessionSummary) -> (id: String, name: String, icon: String?)? {
        guard let device = drawerAgentDevice, session.deviceId == device.deviceId else {
            return session.agent.map { ($0.agentId, $0.displayName, $0.icon) }
        }
        let catalog = remoteSessionsViewModel.agentCatalogs[device.deviceId]
        let supportsMultiAgent = catalog != nil || remoteSessionsViewModel.supportsAgentSelection(on: device)
        let defaultID = catalog?.defaultAgentId ?? "main"
        guard let agentID = session.agent?.agentId ?? (supportsMultiAgent ? nil : defaultID) else {
            return nil
        }
        let item = catalog?.items.first { $0.agentId == agentID }
        let kind = item?.kind ?? session.agent?.kind
        let name = RemoteAgentPresentation.displayName(
            agentId: agentID,
            name: item?.name ?? session.agent?.name,
            kind: kind
        )
        let summaries = [session.agent].compactMap { $0 }
        let icon = RemoteAgentSummary.displayIcon(agentId: agentID, catalog: item, summaries: summaries)
        return (agentID, name, icon)
    }

    private var drawerAgentGroups: [DrawerAgentGroup] {
        guard let device = drawerAgentDevice else { return [] }
        let catalog = remoteSessionsViewModel.agentCatalogs[device.deviceId]
        let supportsMultiAgent = catalog != nil || remoteSessionsViewModel.supportsAgentSelection(on: device)
        let defaultID = catalog?.defaultAgentId ?? "main"
        let allKnown = remoteSessionsViewModel.drawerTimelineSessions(on: device)
            + remoteSessionsViewModel.sessions.filter { $0.deviceId == device.deviceId }
            + remoteSessionsViewModel.drawerAgentSessions.values.flatMap { $0 }
        var seenSessions = Set<String>()
        let uniqueDeviceSessions = allKnown.filter {
            $0.deviceId == device.deviceId && seenSessions.insert($0.sessionId).inserted
        }
        let summaries = uniqueDeviceSessions.compactMap(\.agent)
        let currentDevice = remoteSessionsViewModel.drawerAgentDeviceID == device.deviceId
        let now = Date()
        let isSessionNeedsAttention: (RemoteSessionSummary) -> Bool = { session in
            let activity = remoteSessionsViewModel.drawerTaskActivity(session)
            guard let run = activity.session.run, !run.runId.isEmpty,
                  RemoteDecimalString.normalized(run.statusVersion) != nil else { return false }
            return ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status)
        }
        let isSessionInFlight: (RemoteSessionSummary) -> Bool = { session in
            let activity = remoteSessionsViewModel.drawerTaskActivity(session)
            let updatedAt = activity.lastProgressAt ?? RemoteCommandDate.date(activity.session.updatedAt)
            if activity.isPendingExecution && RemoteSessionLoadingPolicy.isLoading(
                status: "starting", finishedAt: nil, updatedAt: updatedAt, now: now
            ) { return true }
            if let run = activity.session.run, !run.runId.isEmpty,
               RemoteDecimalString.normalized(run.statusVersion) != nil {
                if ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status) { return false }
                return RemoteSessionLoadingPolicy.isLoading(
                    status: run.status, finishedAt: run.finishedAt, updatedAt: updatedAt, now: now
                )
            }
            return false
        }
        return remoteSessionsViewModel.drawerAgents(on: device).map { agent in
            let item = catalog?.items.first { $0.agentId == agent.id }
            let icon = RemoteAgentSummary.displayIcon(agentId: agent.id, catalog: item, summaries: summaries)
            let serverSessionIDs = Set(
                (currentDevice ? remoteSessionsViewModel.drawerAgentSessions[agent.id] : nil)?.map(\.sessionId) ?? []
            )
            let agentSessions = uniqueDeviceSessions.filter { session in
                serverSessionIDs.contains(session.sessionId)
                    || RemoteDrawerAgentAttribution.belongs(
                        session,
                        to: agent.id,
                        defaultAgentId: defaultID,
                        supportsMultiAgent: supportsMultiAgent
                    )
            }
            let hasNeedsAttention = agentSessions.contains { isSessionNeedsAttention($0) }
            let hasActiveRun = agentSessions.contains { isSessionInFlight($0) }
            let hasFailed = agentSessions.contains { session in
                remoteSessionsViewModel.failedUnreadSessionIDs.contains(session.sessionId)
                    && !isSessionNeedsAttention(session)
                    && !isSessionInFlight(session)
            }
            let hasUnread = agentSessions.contains { session in
                remoteSessionsViewModel.completedUnreadSessionIDs.contains(session.sessionId)
                    && !isSessionNeedsAttention(session)
                    && !isSessionInFlight(session)
            }
            let latestActivityDate = agentSessions.compactMap { session -> Date? in
                remoteSessionsViewModel.drawerTaskActivity(session).displayUpdatedAt
            }.max()
            let modelLabel: String? = {
                if let input = item?.defaultInput, let ref = input.modelRef, let version = input.modelVersion,
                   let model = remoteSessionsViewModel.availableModels(on: device).first(where: { $0.modelRef == ref && $0.version == version }) {
                    return model.displayName
                }
                let trimmed = item?.defaultModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                return trimmed.isEmpty ? nil : trimmed
            }()
            let displayName = RemoteAgentPresentation.displayName(
                agentId: agent.id,
                name: item?.name ?? agent.name,
                kind: item?.kind
            )
            let isDefault = agent.id == defaultID || RemoteAgentPresentation.isMainAgent(agentId: agent.id, kind: item?.kind)
            let availability = RemoteAgentCreateAvailability.resolve(
                catalog: catalog,
                agentId: agent.id,
                summaries: summaries
            )
            return DrawerAgentGroup(
                id: agent.id, name: displayName, icon: icon,
                canCreate: catalog?.syncStatus == "ready" && item?.canCreate == true
                    && remoteSessionsViewModel.supportsAgentSelection(on: device),
                sessions: remoteSessionsViewModel.drawerVisibleSessions(for: agent.id, on: device),
                hasMore: currentDevice && remoteSessionsViewModel.drawerAgentCursors[agent.id] != nil,
                isLoading: currentDevice && remoteSessionsViewModel.loadingDrawerAgentIDs.contains(agent.id),
                error: currentDevice ? remoteSessionsViewModel.drawerAgentErrors[agent.id] : nil,
                hasLoaded: currentDevice && remoteSessionsViewModel.drawerAgentSessions[agent.id] != nil,
                isDefault: isDefault,
                hasFailed: hasFailed,
                hasNeedsAttention: hasNeedsAttention,
                hasActiveRun: hasActiveRun,
                hasUnread: hasUnread,
                latestActivityDate: latestActivityDate,
                modelLabel: modelLabel,
                isHistoryOnly: availability.isHistoryOnly,
                unavailableStatusText: availability.shortStatusLabel
            )
        }
    }

    /// 1st tap on an Agent card in the drawer: pure sidebar filtering, never mutates Home's execution target.
    private func selectDrawerAgentScope(_ agentId: String) {
        guard let device = drawerAgentDevice else { return }
        if resolvedDrawerTaskFilter.scopedAgent == nil {
            drawerSourceBeforeAgent = resolvedDrawerTaskFilter
        }
        drawerPreferredAgentDeviceID = device.deviceId
        drawerTaskFilter = .agent(deviceId: device.deviceId, agentId: agentId)
        remoteSessionsViewModel.openAgentSpaceSessions(agentId, on: device)
    }

    private func clearDrawerAgentScope() {
        let restored = DrawerTaskFilterPolicy.resolved(
            drawerSourceBeforeAgent,
            hasCloud: hasDrawerCloudSource,
            readableDevices: readableDesktopDevices
        )
        drawerTaskFilter = restored
        remoteSessionsViewModel.clearActiveAgentSpace()
        if restored.includesDesktop {
            remoteSessionsViewModel.setDrawerRecentDeviceId(drawerRecentQueryDeviceID(for: restored))
        }
    }

    private func openAllAgentHome() {
        AppAnalytics.record(.navigation, [.page: "new_task", .entry: "drawer_all_home"])
        clearDrawerAgentScope()
        if !cloud.isCloud, let device = remoteSessionsViewModel.selectedCreateDevice {
            let defaultID = remoteSessionsViewModel.agentCatalogs[device.deviceId]?.defaultAgentId ?? "main"
            remoteSessionsViewModel.selectAgent(defaultID, on: device, entry: "drawer_all_home")
        }
        closeDrawer()
        if navigation.destination != .home || isShowingProfile {
            navigationRequest = UUID()
            isShowingProfile = false
            cloud.showsTaskDetail = false
            cloud.openedTask = nil
            remoteSessionsViewModel.closeDetail()
            navigation.select(.home)
        }
    }

    private func loadMoreDrawerAgentTasks(_ agentId: String) {
        guard let device = drawerAgentDevice else { return }
        remoteSessionsViewModel.loadMoreAgentSpaceSessions(agentId, on: device)
    }

    /// Explicit intent to compose with this Agent (2nd tap or context menu): updates Home's target and closes drawer.
    private func openAgentSpace(_ agentId: String) {
        guard let device = drawerAgentDevice else { openDevices(entry: "agent_space"); return }
        AppAnalytics.record(.navigation, [.page: "new_task", .entry: "drawer_agent_home"])
        navigationRequest = UUID()
        if remoteSessionsViewModel.selectedCreateDevice?.deviceId != device.deviceId {
            remoteSessionsViewModel.selectCreateDevice(device)
        }
        cloud.selectCloud(false)
        remoteSessionsViewModel.selectAgent(agentId, on: device, entry: "drawer_agent_home")
        let wasOnHome = navigation.destination == .home && !isShowingProfile
        closeDrawer()
        isShowingProfile = false
        if !wasOnHome {
            cloud.showsTaskDetail = false
            cloud.openedTask = nil
            remoteSessionsViewModel.closeDetail()
            navigation.select(.home)
        }
    }

    private func openPurchasePageFromOffer() {
        trialProductID = nil
        showPromotionCheckout()
    }

    private func showPromotionCheckout() {
        guard let user = loginClient.currentUser, !isShowingPurchase else { return }
        if user.enterpriseID != nil { openProfile(); return }
        AppAnalytics.record(.navigation, [.page: "purchase", .entry: "account_offer"])
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder),
                                        to: nil, from: nil, for: nil)
        closeDrawer()
        profileViewModel.loadIfNeeded(for: user)
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) {
            isShowingPurchase = true
        }
    }

    private func openAgentSpaceSession(_ session: RemoteSessionSummary, agentID: String) {
        guard !hasSessionListAction else { return }
        guard navigation.destination == .agentSpace(agentID) else { return }
        showSession(session, origin: .agentSpace(agentID))
    }

    private func startAgentTask(_ agentId: String) {
        guard let device = drawerAgentDevice else { openDevices(entry: "new_task"); return }
        if remoteSessionsViewModel.selectedCreateDevice?.deviceId != device.deviceId {
            remoteSessionsViewModel.selectCreateDevice(device)
        }
        cloud.selectCloud(false)
        remoteSessionsViewModel.selectAgent(agentId, on: device, entry: "drawer_agent")
        startNewTask(entry: "drawer_agent")
    }

    private func startNewTask(entry: String = "drawer") {
        AppAnalytics.record(.navigation, [.page: "new_task", .entry: entry])
        LobsterHaptics.play(.primaryAction)
        navigationRequest = UUID()
        closeDrawer()
        // “New task” is an explicit action: retain its existing draft-reset
        // semantics and clear any active conversation regardless of Home's current target.
        cloud.showsTaskDetail = false
        cloud.openedTask = nil
        remoteSessionsViewModel.closeDetail()
        navigation.select(.home)
        newTaskGeneration += 1
    }

    private func selectMenuItem(_ item: HomeMenuItem) {
        switch item.id {
        case "new-task":
            startNewTask()
        case "search-task": openTaskSearch()
        case "devices": openDevices()
        default: closeDrawer()
        }
    }

    private func loginForDailyCheckIn(entry: String = "drawer") {
        AppAnalytics.record(.checkIn, [.operation: "login", .entry: entry])
        closeDrawer()
        let request = UUID()
        navigationRequest = request
        let revision = AppConfiguration.requestRevision
        loginClient.login { result in
            guard navigationRequest == request, revision == AppConfiguration.requestRevision,
                  case .success = result else { return }
            if entry == "drawer" {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { isDrawerPresented = true }
            }
        }
    }

    private func handleAccountAction() {
        if loginClient.isLoggedIn {
            openProfile()
        } else {
            closeDrawer()
            loginClient.login { _ in }
        }
    }

    private func openProfile(entry: String = "drawer") {
        navigationRequest = UUID()
        closeDrawer()
        AppAnalytics.record(.navigation, [.page: "profile", .entry: entry])
        profileEntry = .settings
        isShowingProfile = true
    }

    /// Drawer account row: jump straight to Credits & Usage. Back returns to the page the
    /// user came from; Settings stays reachable through the footer gear.
    private func openCreditsDetail(entry: String = "drawer_account", focusRecords: Bool = false) {
        guard let user = loginClient.currentUser else {
            handleAccountAction()
            return
        }
        navigationRequest = UUID()
        closeDrawer()
        AppAnalytics.record(.navigation, [.page: "usage", .entry: entry])
        profileViewModel.loadIfNeeded(for: user)
        profileEntry = user.enterpriseID == nil ? (focusRecords ? .usageRecords : .credits) : .settings
        isShowingProfile = true
    }

    private func closeSessionHistory() {
        guard navigation.destination == .history else { return }
        navigationRequest = UUID()
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25)) {
            navigation.closeHistory()
        }
    }

    // Only explicit execution-target changes reset the independent browsing filters.
    private func followExplicitComputerSelection(_ device: RemoteDesktopDevice) {
        selectDrawerTaskFilter(.desktop(device.deviceId))
        remoteSessionsViewModel.followHistoryDevice(device)
        visitedComputerHistory = true
        if navigation.showsHistory { selectHistorySource(cloud: false) }
    }

    @ViewBuilder private var deviceSwitcherSheet: some View {
        let selected = remoteSessionsViewModel.selectedCreateDevice
        let picker = RemoteDeviceSwitcher(viewModel: remoteDevicesViewModel,
                                         selectedDeviceID: cloud.isCloud ? nil : selected?.deviceId,
                                         cloudSubtitle: cloud.locationSubtitle, cloudSelected: cloud.isCloud,
                                         cloudSelectable: cloud.capabilities != nil && cloud.canSwitchLocation,
                                         cloudRefreshing: cloud.discovery == .loading,
                                         refreshCloud: cloud.refresh, selectCloud: {
            guard cloud.canSwitchLocation, cloud.capabilities != nil else { return }
            cloud.selectCloud(true)
            selectDrawerTaskFilter(.cloud)
            if navigation.showsHistory { selectHistorySource(cloud: true) }
        },
                                         openConnectComputer: {
            isDeviceSwitcherPresented = false
            openDevices(entry: "device_switcher")
        },
                                         select: { device in
            guard isDeviceSwitcherPresented, cloud.canSwitchLocation, loginClient.currentUser != nil,
                  remoteDevicesViewModel.devices.contains(where: { $0.id == device.id && $0.hasReadAccess }),
                  remoteSessionsViewModel.selectCreateDeviceFromSwitcher(device) else { return false }
            cloud.selectCloud(false)
            followExplicitComputerSelection(device)
            remoteDevicesViewModel.select(device, entry: "device_switcher")
            return true
        })
        if #available(iOS 16.0, *) {
            picker.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        } else {
            picker
        }
    }

    private func useComputerFromDevices(_ device: RemoteDesktopDevice) {
        guard cloud.canSwitchLocation, loginClient.currentUser != nil,
              remoteDevicesViewModel.devices.contains(where: { $0.id == device.id && $0.hasReadAccess }),
              remoteSessionsViewModel.selectCreateDeviceFromSwitcher(device) else { return }
        cloud.selectCloud(false)
        followExplicitComputerSelection(device)
        remoteDevicesViewModel.select(device, entry: "devices")
        remoteSessionsViewModel.closeDetail()
        isShowingProfile = false
        navigation.select(.home)
        if !device.isAvailableForHomeTask {
            let request = navigationRequest
            DispatchQueue.main.async {
                guard navigationRequest == request, navigation.destination == .home else { return }
                openDrawer()
            }
        }
    }

    private func openDeviceSwitcher() {
        let request = UUID()
        navigationRequest = request
        loginClient.checkAndLogin { result in
            guard navigationRequest == request, case .success = result,
                  let user = loginClient.currentUser else { return }
            let cachedDevices = remoteSessionsViewModel.isAwaitingInitialDeviceList ? [] : remoteSessionsViewModel.devices
            remoteDevicesViewModel.configure(for: user, cachedDevices: cachedDevices)
            AppAnalytics.record(.navigation, [.page: "device_switcher", .entry: "home"])
            isDeviceSwitcherPresented = true
        }
    }

    private func openDevices(entry: String = "drawer") {
        closeDrawer()
        let request = UUID()
        navigationRequest = request
        loginClient.checkAndLogin { result in
            guard self.navigationRequest == request,
                  case .success = result, let user = self.loginClient.currentUser else { return }
            guard self.navigation.destination != .devices else { return }
            self.remoteDevicesViewModel.configure(for: user)
            AppAnalytics.record(.navigation, [.page: "devices", .entry: entry])
            self.isShowingProfile = false
            self.navigation.select(.devices)
        }
    }

    private var showsScheduleEntry: Bool {
        if let features = cloud.capabilities?.features { return features.scheduledTasks == true }
        return cloud.discovery != .unsupported
    }

    private func composeSchedule(_ text: String) {
        guard navigation.destination == .schedules, appIsActive, !overlaysCoverReadContent,
              !isDrawerPresented, loginClient.isLoggedIn, cloud.capabilities?.supportsScheduleAgent == true else { return }
        guard cloud.canSwitchLocation, !cloud.sending, !cloud.hasPendingTurn, cloud.pendingControl == nil else {
            schedules.notice = L10n.text("cloud.schedule.agentTag.busy")
            return
        }
        if !cloud.isCloud { cloud.selectCloud(true) }
        cloud.selectCreationMode("standard")
        guard cloud.isCloud, cloud.creationMode == "standard" else {
            schedules.notice = L10n.text("cloud.schedule.unavailable")
            return
        }
        navigationRequest = UUID()
        homeViewModel.voiceInput.cancel()
        scheduleAgent = ScheduleAgentDraft(identity: cloud.identityGeneration, text: text)
        navigation.select(.home)
    }

    private func showSchedule(_ id: String, taskID: String, identity: UUID) {
        guard navigation.showsConversation, appIsActive, !overlaysCoverReadContent, !isDrawerPresented,
              cloud.showsTaskDetail, cloud.openedTask?.id == taskID, cloud.identityGeneration == identity,
              loginClient.isLoggedIn, cloud.capabilities?.features.scheduledTasks == true,
              CloudWorkspace.validID(id) else { return }
        navigationRequest = UUID()
        scheduleEntry = nil
        schedules.filter = nil
        schedules.results = false
        if schedules.detailID != nil { schedules.closeDetail() }
        navigation.showScheduleDetail(id, identity: identity)
    }

    private func openSchedules(seed: String? = nil) {
        closeDrawer()
        let request = UUID()
        navigationRequest = request
        let revision = AppConfiguration.requestRevision
        let identity = cloud.identityGeneration
        loginClient.checkAndLogin { result in
            guard navigationRequest == request, revision == AppConfiguration.requestRevision,
                  seed == nil || identity == cloud.identityGeneration,
                  case .success = result, loginClient.isLoggedIn, showsScheduleEntry else { return }
            if navigation.destination != .schedules {
                schedules.filter = nil
                schedules.results = false
                if schedules.detailID != nil { schedules.closeDetail() }
            }
            scheduleEntry = seed.map { (identity, $0) }
            navigation.select(.schedules)
        }
    }

    private func openScheduledResult(_ item: ScheduleOccurrence) {
        guard item.canOpen, let id = item.taskId, let run = item.runId else { return }
        let request = UUID()
        let identity = cloud.identityGeneration
        let revision = AppConfiguration.requestRevision
        let origin = AppNavigationState.ScheduleReturn(occurrenceID: item.id, runID: run,
                                                       detailID: schedules.detailID, results: schedules.results)
        navigationRequest = request
        func receive(_ result: Result<CloudTaskSummary, RemoteAPIError>) {
            guard navigationRequest == request, navigation.destination == .schedules, !isDrawerPresented,
                  cloud.identityGeneration == identity, revision == AppConfiguration.requestRevision,
                  schedules.detailID == origin.detailID, schedules.results == origin.results else { return }
            guard case .success(let task) = result, task.id == id else {
                schedules.notice = L10n.text("cloud.schedule.unavailable")
                schedules.refresh(force: true)
                return
            }
            openCloudTask(task, origin: .schedule(origin))
        }
        if let summary = item.task { receive(.success(summary)) }
        else { cloud.read("tasks/" + id, completion: receive) }
    }

    private func openCloudTask(_ task: CloudTaskSummary, origin: AppNavigationState.ConversationOrigin) {
        guard CloudWorkspace.validID(task.id) else { return }
        if navigation.destination != .conversation(origin) || cloud.openedTask?.id != task.id {
            let entry: String
            switch origin {
            case .drawer: entry = "drawer"
            case .history: entry = "history"
            case .search: entry = "search"
            case .agentSpace: entry = "agent_space"
            case .schedule: entry = "schedules"
            }
            AppAnalytics.record(.navigation, [.page: "cloud_conversation", .entry: entry])
        }
        navigationRequest = UUID()
        if origin != .search {
            remoteSessionsViewModel.closeDetail()
        }
        if case .schedule = origin {
            navigation.select(.conversation(origin))
            cloud.open(task, requireFreshSnapshot: true)
        } else { cloud.open(task) }
        withAnimation(reduceMotion || origin == .drawer ? nil : .easeInOut(duration: 0.25)) {
            navigation.select(.conversation(origin))
            cloud.showsTaskDetail = true
        }
    }

    private func closeCloudDetail() {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25)) {
            navigation.conversationClosed()
        }
        cloud.showsTaskDetail = false
        cloud.openedTask = nil
    }

    private func openTaskSearch() {
        closeDrawer()
        let request = UUID()
        navigationRequest = request
        loginClient.checkAndLogin { result in
            guard navigationRequest == request, case .success = result,
                  let user = loginClient.currentUser else { return }
            searchReturnCloudTask = (navigation.showsConversation && cloud.showsTaskDetail) ? cloud.openedTask : nil
            searchReturnSession = (navigation.showsConversation && !cloud.showsTaskDetail) ? routedSession : nil
            if cloud.capabilities != nil { cloud.loadTasks() }
            remoteSessionsViewModel.configure(for: user)
            searchEntryID = UUID()
            AppAnalytics.record(.navigation, [.page: "search", .entry: "drawer"])
            navigation.select(.search)
        }
    }

    private func closeTaskSearch() {
        let destination = navigation.searchReturnDestination
        guard case .conversation = destination else {
            navigation.select(destination)
            return
        }
        if let task = searchReturnCloudTask {
            cloud.open(task)
            cloud.showsTaskDetail = true
            navigation.select(destination)
            return
        }
        guard let session = searchReturnSession, let scope = remoteSessionsViewModel.localSearchScope else {
            navigation.select(.home)
            return
        }
        cloud.showsTaskDetail = false
        cloud.openedTask = nil
        if routedSession?.sessionId == session.sessionId {
            navigation.select(destination)
            return
        }
        let request = UUID()
        navigationRequest = request
        RemoteStore.shared.loadSessionCache(sessionId: session.sessionId, scope: scope) { result in
            guard navigationRequest == request, navigation.destination == .search,
                  remoteSessionsViewModel.localSearchScope == scope else { return }
            if case .success(let cache) = result, let cache = cache,
               remoteSessionsViewModel.showLocalSearchResult(cache.session, scope: scope) {
                navigation.select(destination)
            } else {
                navigation.select(.home)
            }
        }
    }

    private func selectHistorySource(cloud useCloud: Bool, refresh: Bool = false) {
        historyUsesCloud = useCloud
        cloud.browsingTaskHistory = useCloud
        remoteSessionsViewModel.setHistoryCatalogVisible(!useCloud)
        if useCloud {
            visitedCloudHistory = true
            if refresh || !cloud.hasLoadedTasks { cloud.loadTasks() }
        } else if let user = loginClient.currentUser {
            remoteSessionsViewModel.configure(for: user)
            if !visitedComputerHistory {
                remoteSessionsViewModel.beginHistoryBrowsing(preservingDetail: true)
                visitedComputerHistory = true
            }
        }
    }

    private var historyPage: some View {
        // Keep each list's scroll position while moving its native rows outside the hit-test area.
        GeometryReader { geometry in
            ZStack {
                if visitedComputerHistory {
                    RemoteSessionsView(viewModel: remoteSessionsViewModel, back: closeSessionHistory,
                                       openSession: openHistorySession,
                                       isActive: navigation.destination == .history && !historyUsesCloud,
                                       showsHeader: false)
                        .offset(x: historyUsesCloud ? geometry.size.width : 0)
                        .disabled(historyUsesCloud)
                        .allowsHitTesting(!historyUsesCloud)
                        .accessibilityHidden(historyUsesCloud)
                }
                if visitedCloudHistory {
                    CloudHistoryList(cloud: cloud, isActive: navigation.destination == .history && historyUsesCloud) {
                        openCloudTask($0, origin: .history)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(LobsterTheme.Colors.surface)
                    .offset(x: historyUsesCloud ? 0 : geometry.size.width)
                    .disabled(!historyUsesCloud)
                    .allowsHitTesting(historyUsesCloud)
                    .accessibilityHidden(!historyUsesCloud)
                }
            }
            .clipped()
        }
        .lobsterTopBar {
            ZStack {
                Text(L10n.source("会话历史")).lobsterFont(.navigationTitle)
                    .lineLimit(1).minimumScaleFactor(0.75)
                    .padding(.horizontal, 52).accessibilityAddTraits(.isHeader)
                HStack {
                    LobsterNavigationBackButton(action: closeSessionHistory)
                    Spacer()
                    if cloud.capabilities != nil || historyUsesCloud {
                        historySourceButton
                    }
                }
            }
            .frame(minHeight: 56)
            .padding(.horizontal, LobsterTheme.Spacing.small)

        }
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
    }

    private var historySourceButton: some View {
        Button {
            LobsterHaptics.play(.primaryAction)
            selectHistorySource(cloud: !historyUsesCloud)
        } label: {
            ExecutionLocationIcon(isCloud: historyUsesCloud, size: 20)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .frame(width: 36, height: 36)
                .background(Circle().fill(LobsterTheme.Colors.navigationControlSurface))
                .overlay(Circle().strokeBorder(LobsterTheme.Colors.navigationControlBorder, lineWidth: 0.5))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .accessibilityLabel(L10n.text("history.source.switch"))
        .accessibilityValue(historyUsesCloud ? L10n.text("history.source.cloud") : L10n.source("电脑"))
        .accessibilityIdentifier("history.source.switch")
    }

    private func openSessions() {
        let entry = isShowingProfile ? "profile" : "drawer"
        closeDrawer()
        let request = UUID()
        navigationRequest = request
        loginClient.checkAndLogin { result in
            guard self.navigationRequest == request,
                  case .success = result, self.loginClient.currentUser != nil else { return }
            guard self.navigation.destination != .history else { return }
            self.selectHistorySource(cloud: self.cloud.isCloud, refresh: true)
            AppAnalytics.record(.navigation, [.page: "history", .entry: entry])
            // Keep My mounted beneath history; popping reveals the same page.
            self.isShowingProfile = true
            withAnimation(self.reduceMotion ? nil : .easeInOut(duration: 0.25)) {
                self.navigation.select(.history)
            }
        }
    }

    private func openRemoteSession(_ session: RemoteSessionSummary) {
        guard !hasSessionListAction else { return }
        // Install the destination behind the open drawer before revealing it.
        showSession(session, origin: .drawer)
        closeDrawer()
    }

    private func openHistorySession(_ session: RemoteSessionSummary) {
        guard !hasSessionListAction else { return }
        guard navigation.destination == .history else { return }
        showSession(session, origin: .history)
    }

    private func showSession(_ session: RemoteSessionSummary, origin: AppNavigationState.ConversationOrigin) {
        guard let user = loginClient.currentUser else { return }
        navigationRequest = UUID()
        cloud.showsTaskDetail = false
        cloud.openedTask = nil
        remoteSessionsViewModel.configure(for: user)
        let previousSessionID = routedSession?.sessionId
        remoteSessionsViewModel.show(session)
        guard remoteSessionsViewModel.navigationSessionId == session.sessionId else { return }
        // Start loading cache/snapshot immediately so data work overlaps with drawer close
        // and stale detail from a previous session is cleared before mounting the new view.
        if remoteSessionsViewModel.detail?.session.sessionId != session.sessionId {
            remoteSessionsViewModel.open(session)
        }
        if navigation.destination != .conversation(origin) || previousSessionID != session.sessionId {
            let entry: String = {
                switch origin {
                case .schedule: return "schedules"
                case .drawer: return "drawer"
                case .agentSpace: return "agent_space"
                case .search: return "search"
                case .history: return "history"
                }
            }()
            AppAnalytics.record(.navigation, [.page: "conversation", .entry: entry])
        }
        withAnimation(reduceMotion || origin == .drawer ? nil : .easeInOut(duration: 0.25)) {
            navigation.select(.conversation(origin))
        }
    }

    private func backFromSessionDetail(animated: Bool = true) {
        guard navigation.showsConversation, !navigation.conversationUsesDrawer else { return }
        if navigation.destination == .conversation(.search),
           let source = searchReturnSession,
           source.sessionId != routedSession?.sessionId,
           let scope = remoteSessionsViewModel.localSearchScope {
            let request = UUID()
            navigationRequest = request
            RemoteStore.shared.loadSessionCache(sessionId: source.sessionId, scope: scope) { result in
                guard navigationRequest == request, navigation.destination == .conversation(.search),
                      remoteSessionsViewModel.localSearchScope == scope else { return }
                if case .success(let cache) = result, let cache = cache,
                   remoteSessionsViewModel.showLocalSearchResult(cache.session, scope: scope) {
                    navigation.select(.search)
                } else {
                    // An unavailable source must not leave an empty return layer.
                    searchReturnSession = nil
                    navigation.searchSourceUnavailable()
                    navigation.select(.search)
                }
            }
            return
        }
        // Keep the session/draft mounted behind the catalog; returning to the same
        // conversation restores its reading position without another subscription.
        // A completed swipe has already revealed the catalog. Only the button
        // needs a pop animation after the interactive gesture has finished.
        let backTarget: AppNavigationState.Destination = {
            switch navigation.destination {
            case .conversation(.search): return .search
            case .conversation(.agentSpace(let agentID)): return .agentSpace(agentID)
            default: return .history
            }
        }()
        withAnimation(reduceMotion || !animated ? nil : .easeInOut(duration: 0.25)) {
            navigation.select(backTarget)
        }
    }

    private func activateRealtimeIfReady(for user: LoginUser) {
        guard remoteSessionsViewModel.allowsRealtimeActivation else { return }
        if case .ready(let capabilities, let localDevice) = remoteCoordinator.state {
            remoteRealtime.activate(for: user, capabilities: capabilities, localDevice: localDevice)
        }
    }

    private func retryProtocolBlock() {
        guard let user = loginClient.currentUser else { return }
        isRetryingProtocolBlock = true
        remoteCoordinator.synchronize(for: user, force: true)
    }

}

/// Observe the logical drawer state here so read tracking and menu cleanup run
/// immediately without rebuilding the root's home and history content.
private struct DrawerPresentationObserver: ViewModifier {
    @Binding var isPresented: Bool
    let coveredByOverlay: Bool
    let setReadCovered: (Bool) -> Void
    let onChange: (Bool) -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: isPresented || coveredByOverlay, perform: setReadCovered)
            .onChange(of: isPresented, perform: onChange)
    }
}

/// Decodes and retains at most one active cold-launch creative image until the ad closes.
private final class ColdLaunchAdImageCache {
    static let shared = ColdLaunchAdImageCache()

    private let lock = NSLock()
    private var cached: (id: String, image: UIImage)?

    func validateAndCache(_ ad: ColdLaunchAd) -> Bool {
        guard let image = Self.decode(ad.creative) else { return false }
        lock.lock()
        cached = (ad.id, image)
        lock.unlock()
        return true
    }

    func image(for ad: ColdLaunchAd) -> UIImage? {
        lock.lock()
        if let cached, cached.id == ad.id {
            let image = cached.image
            lock.unlock()
            return image
        }
        lock.unlock()
        return Self.decode(ad.creative)
    }

    func clear() {
        lock.lock()
        cached = nil
        lock.unlock()
    }

    private static func decode(_ creative: ColdLaunchAd.Creative) -> UIImage? {
        switch creative {
        case .localImageFile(let url):
            return UIImage(contentsOfFile: url.path)
        case .imageData(let data):
            return UIImage(data: data)
        }
    }
}

private struct ColdLaunchAdSlotView: View {
    let ad: ColdLaunchAd
    let remainingSeconds: Int
    let image: UIImage?
    let onAppear: () -> Void
    let onTap: () -> Void
    let onSkip: () -> Void
    let onRenderFailed: () -> Void
    let onDisappear: () -> Void

    var body: some View {
        ZStack {
            Color("LaunchBackground")
                .ignoresSafeArea()

            if let image {
                GeometryReader { geometry in
                    creativeView(image: image, size: geometry.size)
                }
                .ignoresSafeArea()
            }

            VStack(spacing: 0) {
                HStack {
                    Spacer(minLength: 0)
                    topTrailingControl
                }
                Spacer(minLength: 0)
                HStack {
                    Spacer(minLength: 0)
                    Text(L10n.text("app.launch_ad.badge"))
                        .lobsterFont(.badge)
                        .foregroundColor(Color.white.opacity(0.9))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(Color.black.opacity(0.44))
                                .overlay(Capsule().stroke(Color.white.opacity(0.16), lineWidth: 0.5))
                        )
                        .accessibilityIdentifier("launch.ad.badge")
                }
            }
            .padding(.top, 8)
            .padding(.bottom, 12)
            .padding(.horizontal, 16)
        }
        .onAppear {
            if image == nil {
                onRenderFailed()
            } else {
                onAppear()
            }
        }
        .onDisappear {
            onDisappear()
        }
        .allowsHitTesting(true)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) {
            if ad.allowsSkip { onSkip() }
        }
    }

    @ViewBuilder
    private func creativeView(image: UIImage, size: CGSize) -> some View {
        let content = Image(uiImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: size.width, height: size.height)
            .clipped()
            .accessibilityLabel(ad.accessibilityLabel ?? L10n.text("app.launch_ad.accessibility_label"))
            .accessibilityIdentifier("launch.ad.creative")

        if ad.tapAction != nil {
            content
                .contentShape(Rectangle())
                .onTapGesture(perform: onTap)
                .accessibilityAddTraits(.isButton)
        } else {
            content
        }
    }

    @ViewBuilder
    private var topTrailingControl: some View {
        if ad.allowsSkip {
            Button(action: onSkip) {
                countdownPillLabel(
                    remainingSeconds > 0
                        ? L10n.text("app.launch_ad.skip_countdown", remainingSeconds)
                        : L10n.text("app.launch_ad.skip")
                )
            }
            .buttonStyle(.plain)
            .padding(.vertical, 6)
            .padding(.leading, 8)
            .contentShape(Rectangle())
            .accessibilityIdentifier("launch.ad.skip")
        } else if remainingSeconds > 0 {
            countdownPillLabel(L10n.text("app.launch_ad.countdown", remainingSeconds))
                .accessibilityIdentifier("launch.ad.countdown")
        }
    }

    private func countdownPillLabel(_ title: String) -> some View {
        Text(title)
            .lobsterFont(.caption)
            .monospacedDigit()
            .foregroundColor(.white)
            .lineLimit(1)
            .padding(.horizontal, 14)
            .frame(minHeight: 32)
            .background(
                Capsule()
                    .fill(Color.black.opacity(0.48))
                    .overlay(Capsule().stroke(Color.white.opacity(0.2), lineWidth: 0.5))
            )
    }
}


struct CloudSharingPresenter: View {
    @ObservedObject var cloud: CloudWorkspace
    let entryVisible: Bool

    var body: some View {
        VStack {
            if entryVisible && !cloud.permitsAISharing && (cloud.hasPendingTurn || cloud.pendingControl?.kind == .answer) {
                Button(L10n.text("cloud.sharing.resume")) {
                    cloud.authorizeSharing { cloud.recoverPendingOperation() }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .task(id: entryVisible ? cloud.preferenceKey : nil) {
            if entryVisible { cloud.offerSharingOnEntry() }
        }
        .lobsterAlert(item: Binding(get: { cloud.sharingRequest }, set: { _ in }), abovePresentedSheet: true) { request in
            var alert = LobsterAlert(title: Text(L10n.text("cloud.sharing.title")),
                message: Text(L10n.text("cloud.sharing.message", CloudWorkspace.sharingProviders.map { L10n.text($0) }.joined(separator: L10n.text("cloud.sharing.separator")))),
                primaryButton: .default(Text(request.onAllow == nil ? L10n.text("cloud.sharing.allow") : L10n.text("cloud.sharing.send"))) {
                    cloud.resolveSharing(request, allow: true)
                },
                secondaryButton: .cancel(Text(L10n.text("cloud.sharing.decline"))) {
                    cloud.resolveSharing(request, allow: false)
                })
            alert.usesLeadingTextAlignment = true
            return alert
        }
    }
}

private struct AppUpdateState {
    let revision = AppConfiguration.requestRevision
    var checked = false
    var version: String?
    #if DEBUG
    // Keep the Settings update entry without blocking the home screen or campaigns.
    var dismissed = true
    #else
    var dismissed = false
    #endif
    var readyToPresent = false
}

private struct AppUpdatePresenter: ViewModifier {
    @Environment(\.openURL) private var openURL
    @Binding var state: AppUpdateState
    let isPresented: Bool

    func body(content: Content) -> some View {
        content
            .allowsHitTesting(!isPresented)
            .accessibilityHidden(isPresented)
            .overlay {
                if isPresented, let version = state.version {
                    updateAlert(version).inlineView(headerImage: Image("LaunchLogo")) { state.dismissed = true }
                }
            }
            .task(id: state.revision) {
                guard !state.checked else { return }
                let revision = state.revision
                let available = await AppUpdateChecker.availableVersion()
                guard !Task.isCancelled, revision == state.revision else { return }
                state.checked = true
                state.version = available
            }
            .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in
                state = AppUpdateState()
            }
    }

    private func updateAlert(_ version: String) -> LobsterAlert {
        LobsterAlert(
            title: Text(L10n.text("app.update.title")),
            message: Text(L10n.text("app.update.message", version)),
            primaryButton: .default(Text(L10n.text("app.update.now"))) {
                openURL(AppConfiguration.appStoreURL) { accepted in
                    if !accepted { Toast(text: L10n.text("help.open_failed"), duration: 2).show() }
                }
            },
            secondaryButton: .cancel(Text(L10n.text("app.update.later")))
        )
    }
}

// UserDefaults is scoped to this installation, unlike credentials stored in Keychain.
enum InstallationConsent {
    static let key = "installation.privacyConsent.accepted"
}

struct InstallationConsentRootView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @ObservedObject var languageStore: AppLanguageStore
    @AppStorage(InstallationConsent.key) private var accepted = false
    @State private var launchedWithConsent = UserDefaults.standard.bool(forKey: InstallationConsent.key)
    @State private var linkFailed = false
    @State private var consentContentHeight: CGFloat = 0
    @State private var consentActionsHeight: CGFloat = 56
    @ScaledMetric(relativeTo: .body) private var agreementEmphasisSize = LobsterTypography.cardTitle.pointSize
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if accepted {
                AppRootView(
                    languageStore: languageStore,
                    isColdLaunchAdEligible: launchedWithConsent
                )
            } else {
                consentScreen
            }
        }
        .environment(\.locale, languageStore.locale)
        .onChange(of: scenePhase) { phase in
            if phase == .active { languageStore.refreshSystemLanguageIfNeeded() }
        }
    }

    private var consentScreen: some View {
        GeometryReader { geometry in
            let region = LobsterDuoLayout.focusedRegion(in: geometry, enabled: duo)
            ZStack {
                LobsterTheme.Colors.homeAuxiliarySurface.ignoresSafeArea()
                VStack {
                    Text("LobsterAI")
                        .lobsterFont(.displayTitle)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                    Spacer()
                }
                .padding(.top, 64)
                .accessibilityHidden(true)
                LobsterTheme.Colors.overlay.ignoresSafeArea()

                VStack(spacing: 24) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) {
                            Text(L10n.text("consent.welcome"))
                                .lobsterFont(.sectionTitle)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .frame(maxWidth: .infinity)
                                .multilineTextAlignment(.center)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.bottom, 8)
                            Text(L10n.text("consent.introduction"))
                            Text(agreementText)
                                .tint(LobsterTheme.Colors.titleText)
                            Text(L10n.text("consent.details"))
                            Text(L10n.text("consent.authorization"))
                        }
                        .lobsterFont(.body)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineSpacing(7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(GeometryReader { content in
                            Color.clear
                                .onAppear { consentContentHeight = content.size.height }
                                .onChange(of: content.size.height) { consentContentHeight = $0 }
                        })
                    }
                    // Fit short copy; scroll only when the safe-area height is exhausted.
                    .frame(height: min(
                        consentContentHeight > 0 ? consentContentHeight : 680,
                        max(0, min(680, region.height - 32) - consentActionsHeight - 72)
                    ))
                    HStack(spacing: 12) {
                        Button {
                            // No acceptance is persisted. A subsequent launch shows the gate again.
                            exit(0)
                        } label: {
                            Text(L10n.text("consent.decline"))
                                .lineLimit(1)
                                .minimumScaleFactor(0.5)
                                .frame(maxWidth: .infinity, minHeight: 48)
                                .padding(.vertical, 4)
                                .background(LobsterTheme.Colors.homeAuxiliarySurface)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .cornerRadius(14)
                        }
                        .accessibilityIdentifier("consent.decline")
                        Button {
                            accepted = true
                            #if !REMOTE_UNIT_TESTS
                            // Existing installs already past consent must not become new installs on upgrade.
                            UserDefaults.standard.set(Int64(Date().timeIntervalSince1970 * 1000),
                                                      forKey: AppleAdsAttribution.firstOpenKey)
                            #endif
                            (UIApplication.shared.delegate as? AppDelegate)?.startConsentedServices()
                        } label: {
                            Text(L10n.text("consent.accept"))
                                .lobsterFont(.buttonLabel)
                                .lineLimit(1)
                                .minimumScaleFactor(0.5)
                                .frame(maxWidth: .infinity, minHeight: 48)
                                .padding(.vertical, 4)
                                .background(LobsterTheme.Colors.titleText)
                                .foregroundColor(LobsterTheme.Colors.surface)
                                .cornerRadius(14)
                        }
                        .accessibilityIdentifier("consent.accept")
                    }
                    .lobsterFont(.buttonLabel)
                    .buttonStyle(ConsentButtonStyle())
                    .fixedSize(horizontal: false, vertical: true)
                    .background(GeometryReader { actions in
                        Color.clear
                            .onAppear { consentActionsHeight = actions.size.height }
                            .onChange(of: actions.size.height) { consentActionsHeight = $0 }
                    })
                }
                .padding(24)
                .frame(width: max(0, min(480, region.width - 32)))
                .lobsterModalSurface(cornerRadius: 28)
                .position(x: region.midX, y: region.midY)
                .accessibilityAddTraits(.isModal)
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            UIApplication.shared.open(url, options: [:]) { success in
                if !success { linkFailed = true }
            }
            return .handled
        })
        .lobsterAlert(isPresented: $linkFailed) {
            LobsterAlert(title: Text(L10n.text("consent.link_error")),
                         dismissButton: .cancel(Text(L10n.text("common.done"))))
        }
    }

    private var agreementText: AttributedString {
        var text = AttributedString(L10n.text("consent.read"))
        for (title, key) in [("consent.agreement", "ProfileUserAgreementURL"),
                             ("consent.privacy", "ProfilePrivacyPolicyURL")] {
            var link = AttributedString(L10n.text(title))
            link.font = LobsterTypography.cardTitle.font(at: agreementEmphasisSize)
            link.underlineStyle = .single
            if let value = Bundle.main.object(forInfoDictionaryKey: key) as? String,
               let url = URL(string: value) {
                link.link = url
            }
            text += link
            if key == "ProfileUserAgreementURL" {
                text += AttributedString(L10n.text("consent.and"))
            }
        }
        text += AttributedString(L10n.text("consent.period"))
        return text
    }
}


private struct MandatoryLoginRootHostView: View {
    @ObservedObject var loginClient: LoginClient

    var body: some View {
        Group {
            if let stage = loginClient.teamStage {
                TeamLoginOverlay(stage: stage, choose: loginClient.selectTeam,
                                 retry: loginClient.retryTeamLogin, signOut: loginClient.leaveFailedTeamLogin)
            } else {
                MandatoryLoginControllerContainer(loginClient: loginClient)
                    .ignoresSafeArea()
            }
        }
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .accessibilityIdentifier("app.mandatoryLoginRoot")
    }
}

private struct MandatoryLoginControllerContainer: UIViewControllerRepresentable {
    let loginClient: LoginClient

    func makeUIViewController(context: Context) -> UIViewController {
        if let controller = loginClient.makeMandatoryLoginViewController() {
            return controller
        }
        return UIHostingController(rootView: MandatoryLoginFallbackView(loginClient: loginClient))
    }

    func updateUIViewController(_ uiViewController: UIViewController, context: Context) {}
}

private struct MandatoryLoginFallbackView: View {
    @ObservedObject var loginClient: LoginClient

    var body: some View {
        VStack(spacing: 24) {
            Spacer()
            Image("LaunchLogo")
                .resizable()
                .scaledToFit()
                .frame(width: 72, height: 72)
                .accessibilityHidden(true)
            VStack(spacing: 8) {
                Text("LobsterAI")
                    .lobsterFont(.displayTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                Text(L10n.text("drawer.logged_out.subtitle"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 32)
            Button(action: { loginClient.login { _ in } }) {
                Text(loginClient.isLoginInProgress ? L10n.source("登录中...") : L10n.text("drawer.logged_out.action"))
                    .lobsterFont(.buttonLabel)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .frame(maxWidth: 280, minHeight: 48)
                    .background(LobsterTheme.Colors.primaryActionSurface, in: Capsule())
            }
            .buttonStyle(ConsentButtonStyle())
            .disabled(loginClient.isLoginInProgress)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
    }
}

private struct ConsentButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}
