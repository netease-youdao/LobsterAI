import AVFoundation
import Photos
import SwiftUI
import Toaster
import UIKit
import os.log

/// Which page the profile overlay opens on. `.credits` makes the Credits & Usage page the
/// overlay root, so Back returns straight to where the user came from instead of Settings.
enum ProfileEntry: Equatable {
    case settings
    case credits
    case usageRecords

    fileprivate var rootPage: ProfilePage {
        switch self {
        case .settings: return .mine
        case .credits, .usageRecords: return .usage
        }
    }
}

struct ProfileView: View {
    @Environment(\.mobilePromotion) private var promotion
    @Environment(\.openURL) private var openURL
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @EnvironmentObject private var languageStore: AppLanguageStore
    @ObservedObject private var appearance = AppAppearanceStore.shared
    @ObservedObject var viewModel: ProfileViewModel
    @ObservedObject var loginClient: LoginClient
    let availableAppVersion: String?
    @ObservedObject private var subscription = AppleIAPCoordinator.shared
    let close: () -> Void
    let openSessionHistory: () -> Void
    let entry: ProfileEntry

    @AppStorage(RLogPreferences.usageEnabledKey) private var usageAnalyticsEnabled = true

    @State private var navigationPath: [ProfilePage]
    @State private var navigationUnlockedAt = Date.distantPast
    @State private var returningPage: ProfilePage?
    @State private var feedbackBackGuard = LobsterBackGuard()
    @State private var feedbackBackRequest = 0
    @State private var activeAlert: ProfileAlert?
    @State private var showLogoutConfirmation = false
    // The session is detached immediately. Keep only the displayed account details until dismissal.
    private struct LogoutPresentation {
        let owner: String
        let user: LoginUser
        let content: ProfileContent
        let isFree: Bool
        let planName: String
    }
    @State private var pendingLogout: LogoutPresentation?
    @State private var showClearCacheConfirmation = false
    @State private var isThemeMenuPresented = false
    @State private var themeRowFrame: CGRect = .zero
    @State private var cacheBreakdown: ProfileCacheBreakdown?
    @State private var cacheScanID: UUID?
    @State private var isClearingCache = false
    @State private var testModeUnlocked = false
    @State private var testModeEnabled = AppConfiguration.environment == .test

    private let pageBackground = LobsterTheme.Colors.groupedCanvas
    private let horizontalInset: CGFloat = 16

    private var rootPage: ProfilePage { entry.rootPage }
    private var page: ProfilePage { navigationPath.last ?? rootPage }
    private var cacheBytes: Int64? { cacheBreakdown?.total }
    private var isModalPresented: Bool { showLogoutConfirmation || pendingLogout != nil || showClearCacheConfirmation }

    init(viewModel: ProfileViewModel,
         loginClient: LoginClient,
         availableAppVersion: String?,
         close: @escaping () -> Void,
         openSessionHistory: @escaping () -> Void,
         entry: ProfileEntry = .settings) {
        _viewModel = ObservedObject(wrappedValue: viewModel)
        _loginClient = ObservedObject(wrappedValue: loginClient)
        self.availableAppVersion = availableAppVersion
        self.close = close
        self.openSessionHistory = openSessionHistory
        self.entry = entry
        _navigationPath = State(initialValue: [entry.rootPage])
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                pageContainer(for: rootPage)
                    .allowsHitTesting(page == rootPage && returningPage == nil)
                    .accessibilityHidden(page != rootPage)
                    .animation(nil, value: navigationPath)

                ForEach(Array(navigationPath.dropFirst().enumerated()), id: \.element) { entry in
                    let destination = entry.element
                    pageContainer(for: destination)
                        .lobsterPageGeometry()
                        .lobsterRetainedPush(
                            isPresented: returningPage != destination,
                            isInteractive: destination == page && !loginClient.isClosingAccount
                                && (destination != .feedback || feedbackBackGuard.isEnabled),
                            width: geometry.size.width,
                            insertedWithTransition: true,
                            requiresBackConfirmation: destination == .feedback && feedbackBackGuard.requiresConfirmation,
                            back: {
                                if destination == .feedback { feedbackBackRequest += 1 }
                                else { goBack() }
                            },
                            onDismiss: { finishBack(from: destination) })
                        .allowsHitTesting(destination == page && returningPage == nil)
                        .accessibilityHidden(destination != page || returningPage != nil)
                        .zIndex(Double(entry.offset + 1))
                        .animation(nil, value: navigationPath)
                        .transition(.asymmetric(insertion: .move(edge: .trailing), removal: .identity))
                }
            }
            .lobsterDuoPageInset()
            .background(duo ? pageBackground : Color.clear)
            // Keep the entire settings surface mounted until it clears the underlying page.
            .lobsterRetainedPush(isPresented: returningPage != rootPage,
                                 isInteractive: page == rootPage && !loginClient.isClosingAccount,
                                 width: geometry.size.width, insertedWithTransition: true,
                                 dismissal: .overlay, back: goBack, onDismiss: close)
        }
        .allowsHitTesting(!isModalPresented)
        .accessibilityHidden(isModalPresented)
        .overlay(
            Group {
                if let owner = pendingLogout?.owner {
                    LobsterLoadingOverlay(message: L10n.text("profile.logout.progress"), style: .compact)
                        .accessibilityIdentifier("profile.logout.progress")
                        .onAppear {
                            // Let SwiftUI commit the progress screen before detaching account observers.
                            DispatchQueue.main.async {
                                guard !loginClient.isLoggingOut, pendingLogout?.owner == owner else { return }
                                guard loginClient.activeOwner == owner else {
                                    pendingLogout = nil
                                    return
                                }
                                logout()
                            }
                        }
                } else if showLogoutConfirmation {
                    logoutConfirmation
                } else if showClearCacheConfirmation {
                    clearCacheConfirmation
                }
            }
        )
        .onAppear {
            os_log("Profile screen appeared", log: AppLog.renderer, type: .info)
            viewModel.setActionError(nil)
            if let user = loginClient.currentUser {
                viewModel.refresh(for: user)
                if user.enterpriseID == nil, subscription.entitlements == nil { subscription.refresh() }
            }
            refreshCacheSummary()
        }
        .onChange(of: page) { _ in
            testModeUnlocked = false
            isThemeMenuPresented = false
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            if page == rootPage, let user = loginClient.currentUser { viewModel.refresh(for: user) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            testModeUnlocked = false
        }
        .onChange(of: subscription.accountRefreshRevision) { _ in viewModel.refreshAfterEntitlementChange() }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in
            testModeEnabled = AppConfiguration.environment == .test
            testModeUnlocked = false
        }
        // Keep document alerts on a sibling branch so they cannot shadow checkout alerts.
        .overlay {
            Color.clear.frame(width: 0, height: 0)
                .lobsterAlert(item: $activeAlert) { alert in
                    switch alert {
                    case .document(let title):
                        return LobsterAlert(
                            title: Text(title),
                            message: Text(L10n.text("profile.document.unconfigured")),
                            dismissButton: .default(Text(L10n.text("common.confirm")))
                        )
                    }
                }
        }
    }

    private func pageContainer(for destination: ProfilePage) -> some View {
        let content = LobsterPageBody(immediate: destination == rootPage || destination == .feedback) {
            pageContent(for: destination)
        }
        return Group {
            if destination == .feedback {
                content
                    .onPreferenceChange(LobsterBackGuardKey.self) { feedbackBackGuard = $0 ?? LobsterBackGuard() }
            } else if destination == .modelPricing {
                // Pin the category header to the scroll viewport directly below the title.
                VStack(spacing: 0) {
                    navigationBar(for: destination)
                    content.clipped()
                }
            } else {
                content.lobsterTopBar {
                    navigationBar(for: destination)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background((destination == .purchase ? LobsterTheme.Colors.purchaseCanvas : pageBackground).edgesIgnoringSafeArea(.all))
    }

    @ViewBuilder private func pageContent(for destination: ProfilePage) -> some View {
        switch destination {
        case .mine: mineContent
        case .accountClosure: AccountClosureView(client: loginClient, close: close, back: goBack)
        case .privacy: privacyContent
        case .help: HelpFeedbackView(openFeedback: { navigate(to: .feedback) })
        case .feedback: FeedbackView(loginClient: loginClient, backRequest: feedbackBackRequest, close: goBack)
        case .language: languageContent
        case .fontSize: ProfileFontSizeView(close: goBack)
        case .purchase: PurchaseView(model: subscription) {
            viewModel.load()
            if page == .purchase { goBack() }
        }
        case .billing, .usage, .usageActivity:
            if let user = loginClient.currentUser {
                if destination == .billing {
                    BillingView(service: BillingService(user: user, client: loginClient), purchases: subscription) {
                        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                            loginClient.login { continuation.resume(with: $0) }
                        }
                    }.id(RemoteAuthService.ownerKey(for: user) + AppConfiguration.requestRevision)
                } else if destination == .usageActivity {
                    UsageActivityView(user: user, loginClient: loginClient)
                        .id(RemoteAuthService.ownerKey(for: user))
                } else {
                    UsageView(
                        user: user,
                        loginClient: loginClient,
                        initialBalanceText: viewModel.content.creditsBalance,
                        focusRecords: entry == .usageRecords,
                        isFreeUser: isFreeUser,
                        showsTrial: showsTrial,
                        onUpgrade: { navigate(to: .purchase) }
                    ) { balance in
                        viewModel.updateCreditsBalance(balance, for: user)
                    }.id(RemoteAuthService.ownerKey(for: user))
                }
            } else {
                VStack(spacing: 16) {
                    Text(loginClient.errorMessage ?? L10n.text("login.session.expired"))
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                    Button(L10n.text("usage.login")) { loginClient.login { _ in } }
                        .frame(minHeight: 44).disabled(loginClient.isLoginInProgress)
                    if loginClient.isLoginInProgress { LobsterActivityIndicator() }
                }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        case .modelPricing: ModelPricingView()
        case .about: aboutContent
        }
    }

    private func navigationBar(for destination: ProfilePage) -> some View {
        ZStack {
            Text(destination.title)
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)

            HStack {
                LobsterNavigationBackButton(action: goBack).disabled(loginClient.isClosingAccount)
                Spacer()
                if destination == .usage && loginClient.currentUser != nil {
                    Button {
                        LobsterHaptics.play(.primaryAction)
                        navigate(to: .usageActivity)
                    } label: {
                        Image(systemName: "chart.bar.xaxis")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .frame(width: 40, height: 40)
                            .lobsterGlassControl(in: Circle())
                            .frame(
                                width: LobsterTheme.Metrics.iconButton,
                                height: LobsterTheme.Metrics.iconButton
                            )
                            .contentShape(Circle())
                    }
                    .buttonStyle(LobsterScalePressStyle())
                    .accessibilityLabel(Text(L10n.text("usage.activity")))
                }
            }
        }
        .frame(height: 56)
        .padding(.horizontal, 14)
        .contentShape(Rectangle())
    }

    private var displayedUser: LoginUser? { pendingLogout?.user ?? loginClient.currentUser }
    private var displayedContent: ProfileContent { pendingLogout?.content ?? viewModel.content }

    private var mineContent: some View {
        GeometryReader { viewport in
            let split = LobsterDuoLayout.usesColumns(
                enabled: duo, width: viewport.size.width,
                largeText: sizeCategory.isAccessibilityCategory)
            ZStack(alignment: .topLeading) {
                ScrollView(showsIndicators: false) {
                    LobsterAdaptiveColumns(split: split, spacing: split ? 20 : 0) {
                        VStack(spacing: 16) {
                            if let id = displayedUser?.enterpriseID {
                                if let team = displayedContent.team, team.identity.id == id {
                                    teamAccountCard(team)
                                } else if viewModel.isLoading {
                                    ProgressView().padding()
                                }
                            } else {
                                accountPlanCard
                            }

                            if let errorMessage = viewModel.errorMessage ?? (displayedUser?.enterpriseID == nil ? subscription.entitlementError : nil) {
                                ProfileErrorView(message: errorMessage, retry: reloadAccountContent)
                            }
                        }
                        .frame(maxWidth: split ? 360 : .infinity)

                        VStack(spacing: 16) {
                            profileCard {
                                languageRow
                                profileDivider()
                                themeRow
                                profileDivider()
                                fontSizeRow
                                profileDivider()
                                clearCacheRow
                            }

                            profileCard {
                                if displayedUser?.enterpriseID == nil {
                                    menuRow(title: L10n.text("billing.title"), symbol: "doc.text", action: { navigate(to: .billing) })
                                    profileDivider()
                                }
                                menuRow(title: L10n.text("profile.privacy.title"), symbol: "lock", action: { navigate(to: .privacy) })
                                profileDivider()
                                menuRow(title: L10n.text("help.title"), symbol: "questionmark.circle", action: { navigate(to: .help) })
                            }

                            profileCard {
                                menuRow(
                                    title: L10n.text("profile.about.title"),
                                    symbol: "info.circle",
                                    action: { navigate(to: .about) }
                                )
                                profileDivider()
                                menuRow(
                                    title: L10n.text("profile.current_version", appVersionLabel),
                                    symbol: "arrow.up.circle",
                                    showsDot: availableAppVersion != nil,
                                    action: { openURL(AppConfiguration.appStoreURL) }
                                )
                                .accessibilityValue(Text(availableAppVersion.map { L10n.text("app.update.message", $0) } ?? ""))
                                .accessibilityIdentifier("profile.currentVersion")
                            }

                            logoutButton

                            Button {
                                navigate(to: .accountClosure)
                            } label: {
                                Text(L10n.text("closure.entry"))
                                    .lobsterFont(.caption)
                                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                    .padding(.horizontal, 16)
                                    .frame(minHeight: 36)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(PlainButtonStyle())
                        }
                        .padding(.top, split ? 0 : 16)
                        .frame(maxWidth: .infinity)
                    }
                    .padding(.top, 12)
                    .padding(.horizontal, horizontalInset)
                    .padding(.bottom, 28)
                    .frame(maxWidth: LobsterDuoLayout.formContentWidth(enabled: duo, split: split))
                    .frame(maxWidth: .infinity)
                }

                if isThemeMenuPresented {
                    Color.black.opacity(0.001)
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture { dismissThemeMenu() }
                        .simultaneousGesture(
                            DragGesture(minimumDistance: 6).onChanged { _ in dismissThemeMenu() }
                        )
                        .accessibilityHidden(true)
                        .zIndex(9)

                    themeDropdownMenu(in: viewport.size)
                        .zIndex(10)
                }
            }
            .coordinateSpace(name: "profile.mine.canvas")
            .onPreferenceChange(ProfileThemeRowFrameKey.self) { frame in
                if frame != .zero { themeRowFrame = frame }
            }
        }
    }

    private var appVersionLabel: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
    }

    private var formattedCacheSize: String? {
        if isClearingCache { return L10n.text("storage.working") }
        guard let cacheBytes else { return nil }
        return Self.formatBytes(cacheBytes)
    }

    private static func formatBytes(_ bytes: Int64) -> String {
        bytes == 0 ? "0 B" : ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }

    private func refreshCacheSummary() {
        guard cacheScanID == nil, !isClearingCache else { return }
        let scanID = UUID()
        cacheScanID = scanID
        DispatchQueue.global(qos: .utility).async {
            let files = StorageMaintenance.shared.perform(.files, remove: false)
            let temporary = StorageMaintenance.shared.perform(.temporary, remove: false)
            let fileBytes: Int64 = files.failures == 0 ? files.bytes : 0
            let temporaryBytes: Int64 = temporary.failures == 0 ? temporary.bytes : 0
            DispatchQueue.main.async {
                guard self.cacheScanID == scanID else { return }
                RemoteStore.shared.maintainConversationCache(remove: false) { cacheResult in
                    guard self.cacheScanID == scanID else { return }
                    self.cacheScanID = nil
                    let conversationBytes = (try? cacheResult.get())?.bytes ?? 0
                    self.cacheBreakdown = ProfileCacheBreakdown(
                        conversations: conversationBytes,
                        files: fileBytes,
                        temporary: temporaryBytes
                    )
                }
            }
        }
    }

    private func clearAllCaches() {
        guard !isClearingCache else { return }
        let analytics = AppAnalytics.beginUserAction(.storage, [.operation: "clear", .category: "caches"])
        isClearingCache = true
        cacheScanID = nil
        RemoteStore.shared.maintainConversationCache(remove: true) { result in
            switch result {
            case .success(let report):
                DispatchQueue.global(qos: .utility).async {
                    let fileReport = StorageMaintenance.shared.perform(.caches, remove: true)
                    let totalFreed = report.bytes + fileReport.bytes
                    DispatchQueue.main.async {
                        self.isClearingCache = false
                        let partial = fileReport.failures > 0 || !report.compacted
                        analytics.finish(outcome: partial ? "partial" : "success")
                        LobsterHaptics.play(.success)
                        var toastMessage = L10n.text("storage.clear_dialog.done_detail", Self.formatBytes(totalFreed))
                        if fileReport.failures > 0 {
                            toastMessage += "\n" + L10n.text("storage.clear.partial")
                        } else if !report.compacted {
                            toastMessage += "\n" + L10n.text("storage.conversations.compaction")
                        }
                        Toast(text: toastMessage, duration: 2.2).show()
                        self.refreshCacheSummary()
                    }
                }
            case .failure:
                self.isClearingCache = false
                analytics.finish(outcome: "failed")
                Toast(text: L10n.text("storage.conversations.failed"), duration: 2).show()
                self.refreshCacheSummary()
            }
        }
    }

    private var isFreeUser: Bool {
        pendingLogout?.isFree ?? (subscription.entitlements?.membership.active != true)
    }

    private var profileAccountName: some View {
        let user = displayedUser
        let name = user?.maskedDisplayName ?? displayedContent.identity.displayName
        let phone = user?.phone?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let displayName = user?.enterpriseID != nil && !phone.isEmpty
            ? LoginUser.maskPhoneNumber(in: phone, knownPhone: phone) : name
        return Text(displayName)
            .lobsterFont(.navigationTitle)
            .foregroundColor(LobsterTheme.Colors.titleText)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    @ViewBuilder private func teamAccountCard(_ team: TeamContext) -> some View {
        let quota = team.memberQuota
        let remaining = APIProfileContentProvider.formattedCredits(quota.remaining)
        let limit = APIProfileContentProvider.formattedCredits(quota.limit)
        profileCard {
            VStack(alignment: .leading, spacing: 12) {
                profileAccountName
                HStack {
                    Text(L10n.text("team.name"))
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                    Text(team.identity.name)
                    Text(team.identity.roleTitle)
                        .lobsterFont(size: 12, weight: .medium)
                        .foregroundColor(.blue)
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .background(Color.blue.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
                }
                .lobsterFont(size: 15, weight: .regular)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            profileDivider(inset: 18)
            VStack(spacing: 12) {
                HStack {
                    Text(L10n.text("team.quota"))
                    Spacer()
                    Text(L10n.text("team.credits", remaining, limit)).monospacedDigit()
                }
                .lobsterFont(size: 15, weight: .medium)
                ProgressView(value: quota.limit > 0 ? min(1, max(0, NSDecimalNumber(decimal: quota.remaining / quota.limit).doubleValue)) : 0)
                    .tint(.blue)
                    .accessibilityHidden(true)
            }
            .padding(18)
        }
        profileCard {
            if let url = team.portalURL(.console) {
                menuRow(title: L10n.text("team.console"), symbol: "building.2") { openURL(url) }
                profileDivider()
            }
            if let url = team.portalURL(.usage) {
                menuRow(title: L10n.text("team.usage"), symbol: "chart.bar") { openURL(url) }
            }
        }
    }

    private var showsTrial: Bool {
        guard let user = loginClient.currentUser, user.enterpriseID == nil else { return false }
        return subscription.trialOffer != nil || promotion.canPreviewTrial
    }

    private var planActionTitle: String {
        if subscription.offers.contains(where: { $0.employeeRegularProduct != nil }) {
            return L10n.text("iap.employee.label")
        }
        if let plan = subscription.offers.first(where: {
            subscription.canApplyEmployeeRenewal($0.id) && !subscription.isDowngradeAwaitingSchedule($0.id)
        }) {
            if subscription.employeePriceEnding(plan.id) { return L10n.text("iap.employee.extend") }
            if subscription.employeeTrialPending(plan.id) { return L10n.text("iap.employee.apply") }
            return L10n.text("iap.employee.label")
        }
        return isFreeUser ? L10n.source("升级") : L10n.text("purchase.entry.title")
    }

    /// Unified, understated account + membership + credits card (no prominent placeholder avatar).
    private var accountPlanCard: some View {
        profileCard {
            if showsTrial {
                TrialEntryButton(placement: .settings)
            }
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        profileAccountName
                        Text(profilePlanName)
                            .lobsterFont(size: 11.5, weight: .medium)
                            .foregroundColor(isFreeUser ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.accent)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2.5)
                            .background(
                                Capsule().fill(
                                    isFreeUser
                                        ? LobsterTheme.Colors.secondarySurface
                                        : LobsterTheme.Colors.accent.opacity(0.14)
                                )
                            )
                            .lineLimit(1)
                    }
                    if isFreeUser && !showsTrial {
                        Text(L10n.source("升级解锁更多积分与权益"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 8)

                Button {
                    LobsterHaptics.play(.primaryAction)
                    os_log("Profile purchase screen opened; source=plan_row", log: AppLog.renderer, type: .info)
                    navigate(to: .purchase)
                } label: {
                    Text(planActionTitle)
                        .lobsterFont(size: 14, weight: .semibold)
                        .foregroundColor(
                            isFreeUser
                                ? LobsterTheme.Colors.primaryActionText
                                : LobsterTheme.Colors.primaryText
                        )
                        .lineLimit(1)
                        .padding(.horizontal, isFreeUser ? 16 : 12)
                        .frame(minHeight: 34)
                        .background(
                            Capsule().fill(
                                isFreeUser
                                    ? LobsterTheme.Colors.primaryActionSurface
                                    : LobsterTheme.Colors.secondarySurface
                            )
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(
                                    isFreeUser ? Color.clear : LobsterTheme.Colors.subtleBorder,
                                    lineWidth: 0.75
                                )
                        )
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(LobsterScalePressStyle())
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)

            profileDivider(inset: 18)

            Button {
                navigate(to: .usage)
            } label: {
                HStack(spacing: 14) {
                    monochromeSymbolIcon("sparkles")
                    Text(L10n.text("purchase.balance.title"))
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                    Spacer(minLength: 8)
                    Text(displayedContent.creditsBalance ?? "—")
                        .lobsterFont(size: 14.5, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .monospacedDigit()
                        .lineLimit(1)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 18)
                .frame(minHeight: 54)
                .contentShape(Rectangle())
            }
            .buttonStyle(HomeRecentTaskButtonStyle())
        }
    }

    private func profileCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 0, content: content)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
    }

    private func profileDivider(inset: CGFloat = 52) -> some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.leading, inset)
            .padding(.trailing, 18)
    }

    private var profilePlanName: String {
        if let pendingLogout { return pendingLogout.planName }
        guard let membership = subscription.entitlements?.membership else { return "—" }
        guard membership.active else { return L10n.text("iap.membership.free") }
        return membership.localizedPlanName ?? "—"
    }

    private func reloadAccountContent() {
        viewModel.load()
        if loginClient.currentUser?.enterpriseID == nil { subscription.refresh() }
    }

    private func monochromeSymbolIcon(_ systemName: String) -> some View {
        Image(systemName: systemName)
            .font(.system(size: 17, weight: .regular))
            .foregroundColor(LobsterTheme.Colors.primaryText.opacity(0.86))
            .frame(width: 20, height: 20)
            .accessibilityHidden(true)
    }

    private func menuRow(title: String, symbol: String, detail: String? = nil,
                         showsDot: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                monochromeSymbolIcon(symbol)
                Text(title)
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                Spacer(minLength: 8)
                if let detail {
                    Text(detail)
                        .lobsterFont(size: 14.5, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                }
                if showsDot {
                    Circle()
                        .fill(LobsterTheme.Colors.lobsterWarm)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 18)
            .frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    private var themeRow: some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            withAnimation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.9)) {
                isThemeMenuPresented.toggle()
            }
        } label: {
            HStack(spacing: 14) {
                monochromeSymbolIcon("moon")
                Text(L10n.text("profile.theme.title"))
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                Spacer(minLength: 8)
                HStack(spacing: 5) {
                    Text(appearance.theme.title)
                        .lobsterFont(size: 14.5, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                }
            }
            .padding(.horizontal, 18)
            .frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .background(
            GeometryReader { proxy in
                Color.clear.preference(
                    key: ProfileThemeRowFrameKey.self,
                    value: proxy.frame(in: .named("profile.mine.canvas"))
                )
            }
        )
        .accessibilityLabel(Text(L10n.text("profile.theme.title")))
        .accessibilityValue(Text(appearance.theme.title))
    }

    private func themeMenuSymbol(_ theme: AppAppearanceStore.Theme) -> String {
        switch theme {
        case .system: return "circle.lefthalf.filled"
        case .light: return "sun.max"
        case .dark: return "moon"
        }
    }

    private func themeDropdownMenu(in viewportSize: CGSize) -> some View {
        let menuWidth: CGFloat = 216
        let rowHeight: CGFloat = 46
        let estimatedHeight: CGFloat = CGFloat(AppAppearanceStore.Theme.allCases.count) * rowHeight + 20
        let rightEdge = themeRowFrame != .zero ? themeRowFrame.maxX - 4 : viewportSize.width - horizontalInset
        let leadingX = max(horizontalInset, min(viewportSize.width - horizontalInset - menuWidth, rightEdge - menuWidth))
        let opensBelow = themeRowFrame.maxY + 8 + estimatedHeight <= viewportSize.height - 16
        let topY: CGFloat = {
            guard themeRowFrame != .zero else { return 160 }
            return opensBelow
                ? themeRowFrame.maxY + 8
                : max(12, themeRowFrame.minY - estimatedHeight - 8)
        }()

        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)

        return VStack(spacing: 2) {
            ForEach(AppAppearanceStore.Theme.allCases) { theme in
                let selected = appearance.theme == theme
                Button {
                    if appearance.theme != theme { LobsterHaptics.play(.selectionChanged) }
                    dismissThemeMenu()
                    appearance.selectTheme(theme)
                } label: {
                    HStack(spacing: 0) {
                        Group {
                            if selected {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                            } else {
                                Color.clear
                            }
                        }
                        .frame(width: 20, height: 20)
                        .accessibilityHidden(true)

                        Image(systemName: themeMenuSymbol(theme))
                            .font(.system(size: theme == .light ? 18 : 17, weight: .regular))
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .frame(width: 24, height: 24)
                            .padding(.leading, 8)
                            .accessibilityHidden(true)

                        Text(theme.title)
                            .lobsterFont(size: 16, weight: .regular)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .lineLimit(1)
                            .padding(.leading, 12)

                        Spacer(minLength: 4)
                    }
                    .padding(.horizontal, 12)
                    .frame(height: rowHeight)
                    .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 6)
        .frame(width: menuWidth)
        .modifier(ThemePopoverGlassSurface(shape: shape))
        .offset(x: leadingX, y: topY)
        .transition(
            reduceMotion
                ? .opacity
                : .asymmetric(
                    insertion: .opacity.combined(with: .scale(scale: 0.92, anchor: opensBelow ? .topTrailing : .bottomTrailing)),
                    removal: .opacity.combined(with: .scale(scale: 0.95, anchor: opensBelow ? .topTrailing : .bottomTrailing))
                )
        )
    }

    private func dismissThemeMenu() {
        guard isThemeMenuPresented else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
            isThemeMenuPresented = false
        }
    }

    private var clearCacheRow: some View {
        Button {
            guard !isClearingCache else { return }
            LobsterHaptics.play(.selectionChanged)
            refreshCacheSummary()
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                showClearCacheConfirmation = true
            }
        } label: {
            HStack(spacing: 14) {
                monochromeSymbolIcon("trash")
                Text(L10n.text("storage.cache.clear"))
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                Spacer(minLength: 8)
                if let formattedCacheSize {
                    Text(formattedCacheSize)
                        .lobsterFont(size: 14.5, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .monospacedDigit()
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 18)
            .frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .accessibilityElement(children: .combine)
    }

    private var fontSizeDetailLabel: String {
        if appearance.followsSystemFont {
            return L10n.text("appearance.theme.system")
        }
        return appearance.fontStep == 1 ? L10n.text("appearance.font.standard") : "\(appearance.fontStep + 1) / 5"
    }

    private var fontSizeRow: some View {
        menuRow(
            title: L10n.text("profile.font_size.title"),
            symbol: "textformat.size",
            detail: fontSizeDetailLabel,
            action: { navigate(to: .fontSize) }
        )
    }

    private var languageRow: some View {
        menuRow(
            title: L10n.text("profile.language.title"),
            symbol: "globe",
            detail: languageStore.preference.title,
            action: { navigate(to: .language) }
        )
    }

    private var logoutButton: some View {
        VStack(spacing: 8) {
            Button(action: { showLogoutConfirmation = true }) {
                HStack(spacing: 14) {
                    monochromeSymbolIcon("rectangle.portrait.and.arrow.right")
                    Text(L10n.text("profile.logout.action"))
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                    Spacer(minLength: 8)
                }
                .padding(.horizontal, 18)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 54)
                .background(LobsterTheme.Colors.elevatedSurface)
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                        .allowsHitTesting(false)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(HomeRecentTaskButtonStyle())

            if let errorMessage = viewModel.actionErrorMessage {
                Text(errorMessage)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.notification)
                    .multilineTextAlignment(.center)
            }
        }
    }

    private var logoutConfirmation: some View {
        ZStack {
            LobsterTheme.Colors.overlay
                .edgesIgnoringSafeArea(.all)
                .onTapGesture { showLogoutConfirmation = false }
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 0) {
                Text(L10n.text("profile.logout.action"))
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .accessibility(addTraits: .isHeader)
                Text(L10n.text("profile.logout.message"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 8)

                HStack(spacing: 10) {
                    logoutDialogButton(L10n.text("common.cancel"), color: LobsterTheme.Colors.primaryText) {
                        showLogoutConfirmation = false
                    }
                    logoutDialogButton(L10n.text("profile.logout.action"), color: LobsterTheme.Colors.notification) {
                        guard let owner = loginClient.activeOwner, let user = loginClient.currentUser else { return }
                        pendingLogout = LogoutPresentation(owner: owner, user: user, content: viewModel.content,
                                                           isFree: isFreeUser, planName: profilePlanName)
                        showLogoutConfirmation = false
                    }
                }
                .padding(.top, 20)
            }
            .padding(22)
            .frame(maxWidth: 316)
            .lobsterModalSurface(cornerRadius: 26)
            .padding(.horizontal, 24)
            .accessibility(addTraits: .isModal)
        }
    }

    private func logoutDialogButton(_ title: String, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .lobsterFont(.buttonLabel)
                .foregroundColor(color)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 46)
                .background(LobsterTheme.Colors.modalButtonSurface)
                .clipShape(Capsule())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    private var clearCacheConfirmation: some View {
        ProfileClearCacheDialog(
            breakdown: cacheBreakdown,
            formatBytes: Self.formatBytes,
            onCancel: {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                    showClearCacheConfirmation = false
                }
            },
            onConfirm: {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                    showClearCacheConfirmation = false
                }
                clearAllCaches()
            }
        )
    }

    private var privacyContent: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 8) {
                    privacySectionHeader(L10n.text("profile.permission.section_title"))

                    PermissionStatusReader { permissions in
                        profileCard {
                            permissionRow(
                                title: L10n.text("profile.permission.photos"),
                                hint: L10n.text("profile.permission.photos.hint"),
                                symbol: "photo",
                                status: photoPermissionStatus(permissions?.photos)
                            )
                            profileDivider()
                            permissionRow(
                                title: L10n.text("profile.permission.camera"),
                                hint: L10n.text("profile.permission.camera.hint"),
                                symbol: "camera",
                                status: mediaPermissionStatus(permissions?.camera)
                            )
                            profileDivider()
                            permissionRow(
                                title: L10n.text("profile.permission.microphone"),
                                hint: L10n.text("profile.permission.microphone.hint"),
                                symbol: "mic",
                                status: mediaPermissionStatus(permissions?.microphone)
                            )
                        }
                    }

                    Text(L10n.text("profile.permission.section_footer"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 6)
                        .padding(.top, 2)
                }

                if loginClient.currentUser != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        privacySectionHeader(L10n.text("iap.refund.section"))
                        profileCard { refundConsentRow }
                    }
                }

                VStack(alignment: .leading, spacing: 8) {
                    privacySectionHeader(L10n.text("profile.privacy.analytics_section_title"))

                    profileCard {
                        usageAnalyticsRow
                    }
                }
            }
            .padding(.horizontal, horizontalInset)
            .padding(.top, 12)
            .padding(.bottom, 28)
            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
            .frame(maxWidth: .infinity)
        }
    }

    private struct PermissionStatusReader<Rows: View>: View {
        @ViewBuilder var rows: (PermissionSnapshot?) -> Rows
        @State private var snapshot: PermissionSnapshot?
        @State private var refreshID = 0

        var body: some View {
            rows(snapshot)
                .task(id: refreshID) {
                    let current = await Task.detached(priority: .userInitiated) { PermissionSnapshot() }.value
                    guard !Task.isCancelled, current != snapshot else { return }
                    snapshot = current
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                    refreshID += 1
                }
        }
    }

    private struct PermissionSnapshot: Equatable {
        let photos = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        let camera = AVCaptureDevice.authorizationStatus(for: .video)
        let microphone = AVCaptureDevice.authorizationStatus(for: .audio)
    }

    private func privacySectionHeader(_ title: String) -> some View {
        Text(title)
            .lobsterFont(size: 13, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 6)
    }

    private func photoPermissionStatus(_ status: PHAuthorizationStatus?) -> String {
        guard let status else { return "—" }
        switch status {
        case .authorized:
            return L10n.text("profile.permission.status.allowed")
        case .limited:
            return L10n.text("profile.permission.status.limited")
        case .denied, .restricted:
            return L10n.text("profile.permission.status.denied")
        case .notDetermined:
            return L10n.text("profile.permission.settings")
        @unknown default:
            return L10n.text("profile.permission.settings")
        }
    }

    private func mediaPermissionStatus(_ status: AVAuthorizationStatus?) -> String {
        guard let status else { return "—" }
        switch status {
        case .authorized:
            return L10n.text("profile.permission.status.allowed")
        case .denied, .restricted:
            return L10n.text("profile.permission.status.denied")
        case .notDetermined:
            return L10n.text("profile.permission.settings")
        @unknown default:
            return L10n.text("profile.permission.settings")
        }
    }

    private var refundConsentRow: some View {
        let session = subscription.refundSession
        return VStack(alignment: .leading, spacing: 8) {
            if let review = subscription.refundReview {
                // Allow opting out before the first purchase as well as withdrawing later.
                Toggle(isOn: Binding(get: { review.checkoutConsentSelected }, set: { allowed in
                    guard allowed != review.checkoutConsentSelected else { return }
                    let change = IAPRefundChange.consent(allowed: allowed, revision: review.consentRevision, entryPoint: .settings)
                    Task { await subscription.updateRefund(change, session: session) }
                })) {
                    Text(L10n.text("iap.refund.settings_title"))
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .lobsterSwitch()
                .frame(minHeight: 44)
                .disabled(subscription.updatingRefund || subscription.purchaseInProgress)
                .accessibilityIdentifier("profile.refund.consent")
            } else if let error = subscription.refundError {
                HStack {
                    Text(error).lobsterFont(.caption)
                    Spacer()
                    Button(L10n.text("common.retry")) { Task { await subscription.updateRefund(session: session) } }
                        .lobsterFont(.secondaryBody).frame(minHeight: 44)
                }
            } else {
                LobsterActivityIndicator().frame(maxWidth: .infinity, minHeight: 44)
            }
            Text(L10n.text("iap.refund.privacy"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
        .task(id: session) { await subscription.updateRefund(session: session) }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { await subscription.updateRefund(session: session) }
        }
    }

    private var usageAnalyticsRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Toggle(isOn: Binding(get: { usageAnalyticsEnabled }, set: { enabled in
                AppAnalytics.setUsageAnalyticsEnabled(enabled, user: loginClient.currentUser)
                usageAnalyticsEnabled = enabled
            })) {
                Text(L10n.text("profile.privacy.usage_analytics.title"))
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .lobsterSwitch()
            .frame(minHeight: 44)
            .accessibilityHint(Text(L10n.text("profile.privacy.usage_analytics.description")))
            .accessibilityIdentifier("profile.privacy.usage_analytics")

            Text(L10n.text("profile.privacy.usage_analytics.description"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    private func permissionRow(title: String, hint: String, symbol: String, status: String) -> some View {
        Button(action: openSystemSettings) {
            HStack(spacing: 14) {
                monochromeSymbolIcon(symbol)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                    Text(hint)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                Text(status)
                    .lobsterFont(size: 13.5, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(minHeight: 60)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .accessibilityElement(children: .combine)
    }

    private var languageContent: some View {
        ScrollView(showsIndicators: false) {
            profileCard {
                ForEach(Array(AppLanguagePreference.allCases.enumerated()), id: \.element.id) { index, preference in
                    Button(action: {
                        if languageStore.preference != preference { LobsterHaptics.play(.selectionChanged) }
                        languageStore.select(preference)
                    }) {
                        HStack {
                            Text(preference.title)
                                .lobsterFont(size: 15, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                            Spacer()
                            if languageStore.preference == preference {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                                    .accessibility(hidden: true)
                            }
                        }
                        .padding(.horizontal, 18)
                        .frame(minHeight: 54)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(HomeRecentTaskButtonStyle())
                    .accessibility(label: Text(preference.title))
                    .accessibility(value: Text(
                        languageStore.preference == preference
                            ? L10n.text("language.selection.selected")
                            : ""
                    ))

                    if index < AppLanguagePreference.allCases.count - 1 {
                        profileDivider(inset: 18)
                    }
                }
            }
            .padding(.horizontal, horizontalInset)
            .padding(.top, 12)
            .padding(.bottom, 28)
            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
            .frame(maxWidth: .infinity)
        }
    }

    private var aboutContent: some View {
        VStack(spacing: 0) {
            ScrollView(showsIndicators: false) {
                VStack(spacing: 0) {
                    Image("LaunchLogo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 64, height: 64)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                .allowsHitTesting(false)
                        )
                        .accessibilityHidden(true)
                        .overlay(
                            TestModeLogoButton(isActive: page == .about) {
                                testModeUnlocked = true
                            }
                            .id(testModeEnabled)
                        )
                        .padding(.top, 16)

                    Text(L10n.text("profile.about.version_format", appVersionLabel))
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lobsterFont(.secondaryBody)
                        .padding(.top, 8)

                    profileCard {
                        if testModeUnlocked || testModeEnabled {
                            Toggle(isOn: Binding(get: { testModeEnabled }, set: { enabled in
                                testModeEnabled = enabled
                                testModeUnlocked = false
                                AppConfiguration.select(enabled ? .test : .production)
                            })) {
                                Text(L10n.text("profile.about.test_mode"))
                                    .lobsterFont(size: 15, weight: .regular)
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                            }
                            .lobsterSwitch()
                            .padding(.horizontal, 18)
                            .frame(minHeight: 54)
                            .accessibilityIdentifier("profile.about.test_mode")
                            profileDivider(inset: 18)
                        }
                        documentRow(.userAgreement)
                        profileDivider(inset: 18)
                        documentRow(.privacyPolicy)
                        profileDivider(inset: 18)
                        documentRow(.personalInformation)
                        profileDivider(inset: 18)
                        documentRow(.thirdPartySharing)
                        profileDivider(inset: 18)
                        Link(destination: AppConfiguration.repositoryURL) {
                            documentRowLabel(L10n.text("profile.about.source_code"),
                                             subtitle: AppConfiguration.repositoryURL.absoluteString)
                        }
                        .buttonStyle(HomeRecentTaskButtonStyle())
                        .accessibilityIdentifier("profile.about.source_code")
                        profileDivider(inset: 18)
                        Link(destination: AppConfiguration.licenseURL) {
                            documentRowLabel(L10n.text("profile.about.license"),
                                             detail: L10n.text("profile.about.license_mit"))
                        }
                        .buttonStyle(HomeRecentTaskButtonStyle())
                        .accessibilityIdentifier("profile.about.license")
                    }
                    .padding(.top, 16)

                    openSourceCard
                        .padding(.top, 16)
                }
                .padding(.horizontal, horizontalInset)
                .padding(.bottom, 24)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }

            Link(destination: URL(string: "https://beian.miit.gov.cn/")!) {
                HStack(spacing: 4) {
                    Text("浙ICP备2023037206号-67A")
                        .lobsterFont(.caption)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10.5, weight: .semibold))
                        .accessibilityHidden(true)
                }
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(PlainButtonStyle())
            .padding(.bottom, 20)
        }
        .onAppear { testModeUnlocked = false }
        .onDisappear { testModeUnlocked = false }
    }

    private func documentRow(_ document: ProfileDocument) -> some View {
        Button(action: {
            openDocument(document)
        }) {
            documentRowLabel(document.title)
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    private func documentRowLabel(_ title: String, detail: String? = nil, subtitle: String? = nil) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                if let subtitle {
                    Text(subtitle)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, subtitle == nil ? 0 : 12)
            if let detail {
                Text(detail)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.trailing)
            }
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 18)
        .frame(minHeight: 54)
        .contentShape(Rectangle())
    }

    private var openSourceCard: some View {
        profileCard {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top, spacing: 12) {
                    LobsterIcon(.githubMark, size: 24)
                    VStack(alignment: .leading, spacing: 6) {
                        Text(L10n.text("profile.about.open_source.title"))
                            .lobsterFont(.cardTitle)
                        Text(L10n.text("profile.about.open_source.prompt"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                if sizeCategory.isAccessibilityCategory {
                    VStack(spacing: 10) { openSourceLinks }
                } else {
                    HStack(spacing: 10) { openSourceLinks }
                }
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(.horizontal, 18)
            .padding(.vertical, 16)
        }
    }

    @ViewBuilder private var openSourceLinks: some View {
        openSourceLink(L10n.text("profile.about.open_source.star"), destination: AppConfiguration.repositoryURL) {
            Image(systemName: "star.fill")
                .foregroundColor(.yellow)
                .accessibilityHidden(true)
        }
        .accessibilityIdentifier("profile.about.open_source.star")
        openSourceLink(L10n.text("profile.about.open_source.fork"), destination: AppConfiguration.forkURL) {
            LobsterIcon(.repoForked, size: 16)
        }
        .accessibilityIdentifier("profile.about.open_source.fork")
    }

    private func openSourceLink<Icon: View>(_ title: String, destination: URL, @ViewBuilder icon: () -> Icon) -> some View {
        Link(destination: destination) {
            HStack(spacing: 6) {
                icon()
                Text(title)
            }
            .lobsterFont(.emphasis)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(
                colorScheme == .light ? LobsterTheme.Colors.switchOn.opacity(0.12) : LobsterTheme.Colors.secondarySurface,
                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
            )
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    private func openSystemSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        let analytics = AppAnalytics.beginUserAction(.help, [.operation: "open_system_settings", .page: "privacy"])
        UIApplication.shared.open(url, options: [:]) { accepted in
            analytics.finish(outcome: accepted ? "accepted" : "failed")
        }
    }

    private func openDocument(_ document: ProfileDocument) {
        guard let url = document.url else {
            activeAlert = .document(document.title)
            return
        }
        AppAnalytics.record(.help, [.operation: "open_document", .page: page == .privacy ? "privacy" : "about", .category: document.analyticsCategory])
        LobsterLegalDocumentPresenter.shared.present(url: url, title: document.title)
    }

    private func goBack() {
        guard !loginClient.isClosingAccount, returningPage == nil, Date() >= navigationUnlockedAt else { return }
        returningPage = page
    }

    private func finishBack(from destination: ProfilePage) {
        guard returningPage == destination, page == destination else { return }
        // The retained page has already finished sliding out. Remove it without
        // a second transition, keeping the previous page and its scroll state.
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            _ = navigationPath.removeLast()
            returningPage = nil
            navigationUnlockedAt = .distantPast
            if destination == .feedback { feedbackBackGuard = LobsterBackGuard() }
        }
        os_log("Profile navigation returned; depth=%{public}ld", log: AppLog.renderer,
               type: .info, navigationPath.count)
    }

    private func navigate(to destination: ProfilePage) {
        guard Date() >= navigationUnlockedAt, returningPage == nil,
              page != destination else { return }
        AppAnalytics.record(.navigation, [.page: String(describing: destination), .entry: page == .help ? "help" : "profile"])
        navigationUnlockedAt = reduceMotion ? .distantPast : Date().addingTimeInterval(LobsterPageMotion.entryDuration)
        withAnimation(reduceMotion ? nil : LobsterPageMotion.entry) {
            navigationPath.append(destination)
        }
        os_log("Profile navigation opened; depth=%{public}ld", log: AppLog.renderer,
               type: .info, navigationPath.count)
    }

    private func logout() {
        viewModel.setActionError(nil)
        loginClient.logout { result in
            pendingLogout = nil
            switch result {
            case .success:
                close()
            case .failure(let error):
                viewModel.setActionError(error.localizedDescription)
            }
        }
    }
}

private struct ThemePopoverGlassSurface<S: InsettableShape>: ViewModifier {
    let shape: S
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
                .glassEffect(.regular, in: shape)
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.36 : 0.10), radius: 22, x: 0, y: 10)
        } else {
            content
                .background(.ultraThinMaterial, in: shape)
                .background(shape.fill(LobsterTheme.Colors.modalSurface.opacity(colorScheme == .dark ? 0.72 : 0.80)))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5).allowsHitTesting(false))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.38 : 0.12), radius: 22, x: 0, y: 10)
        }
    }
}

private struct ProfileThemeRowFrameKey: PreferenceKey {
    static var defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero { value = next }
    }
}

private enum ProfilePage: Hashable {
    case mine
    case language
    case fontSize
    case purchase
    case usage
    case usageActivity
    case billing
    case modelPricing
    case privacy
    case help
    case feedback
    case about
    case accountClosure

    var title: String {
        switch self {
        case .accountClosure: return L10n.text("closure.entry")
        case .mine: return L10n.text("profile.title")
        case .language: return L10n.text("profile.language.title")
        case .fontSize: return L10n.text("profile.font_size.title")
        case .modelPricing: return L10n.text("pricing.title")
        case .billing: return L10n.text("billing.title")
        case .usage: return L10n.text("usage.title")
        case .usageActivity: return L10n.text("usage.activity")
        case .purchase: return L10n.text("purchase.title")
        case .privacy: return L10n.text("profile.privacy.title")
        case .help: return L10n.text("help.title")
        case .feedback: return L10n.text("feedback.title")
        case .about: return L10n.text("profile.about.title")
        }
    }
}

private struct ProfileCacheBreakdown: Equatable {
    let conversations: Int64
    let files: Int64
    let temporary: Int64

    var total: Int64 { conversations + files + temporary }
}

private struct ProfileClearCacheDialog: View {
    let breakdown: ProfileCacheBreakdown?
    let formatBytes: (Int64) -> String
    let onCancel: () -> Void
    let onConfirm: () -> Void

    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var contentHeight: CGFloat = 0

    private var canClear: Bool {
        (breakdown?.total ?? 0) > 0
    }

    private var summaryText: String {
        guard let breakdown else {
            return L10n.text("storage.clear_dialog.scanning_summary")
        }
        if breakdown.total > 0 {
            return L10n.text("storage.clear_dialog.summary", formatBytes(breakdown.total))
        }
        return L10n.text("storage.clear_dialog.empty_summary")
    }

    var body: some View {
        GeometryReader { geometry in
            let region = LobsterDuoLayout.focusedRegion(in: geometry, enabled: duo)
            let dialogWidth = max(0, min(352, region.width - 40))
            ZStack {
                LobsterTheme.Colors.overlay
                    .ignoresSafeArea()
                    .onTapGesture(perform: onCancel)
                    .accessibilityHidden(true)

                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(L10n.text("storage.cache.clear"))
                            .lobsterFont(.navigationTitle)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .accessibilityAddTraits(.isHeader)

                        Text(summaryText)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)

                        breakdownCard

                        Text(L10n.text("storage.clear_dialog.preserved_note"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .fixedSize(horizontal: false, vertical: true)

                        actionButtons(regionWidth: region.width)
                            .padding(.top, 4)
                    }
                    .padding(22)
                    .background(GeometryReader { proxy in
                        Color.clear
                            .onAppear { contentHeight = proxy.size.height }
                            .onChange(of: proxy.size.height) { contentHeight = $0 }
                    })
                }
                .frame(height: min(contentHeight > 0 ? contentHeight : region.height - 32,
                                   max(0, region.height - 32)))
                .frame(width: dialogWidth)
                .lobsterModalSurface(cornerRadius: 26)
                .position(x: region.midX, y: region.midY)
                .accessibilityAddTraits(.isModal)
                .accessibilityIdentifier("profile.clear_cache.dialog")
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
    }

    private var breakdownCard: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return VStack(spacing: 0) {
            breakdownRow(
                title: L10n.text("storage.conversations"),
                hint: L10n.text("storage.clear_dialog.conversations_hint"),
                bytes: breakdown?.conversations
            )
            breakdownDivider
            breakdownRow(
                title: L10n.text("storage.files"),
                hint: L10n.text("storage.clear_dialog.files_hint"),
                bytes: breakdown?.files
            )
            breakdownDivider
            breakdownRow(
                title: L10n.text("storage.temporary"),
                hint: L10n.text("storage.clear_dialog.temporary_hint"),
                bytes: breakdown?.temporary
            )
        }
        .background(LobsterTheme.Colors.secondarySurface)
        .clipShape(shape)
        .overlay(
            shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private var breakdownDivider: some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.horizontal, 14)
    }

    private func breakdownRow(title: String, hint: String, bytes: Int64?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .lobsterFont(size: 14, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                Spacer(minLength: 8)
                Text(verbatim: bytes.map(formatBytes) ?? "…")
                    .lobsterFont(size: 13.5, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .monospacedDigit()
            }
            Text(hint)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func actionButtons(regionWidth: CGFloat) -> some View {
        if canClear {
            let sideBySide = !sizeCategory.isAccessibilityCategory && regionWidth >= 340
            if sideBySide {
                HStack(spacing: 10) {
                    cancelButton
                    confirmButton
                }
            } else {
                VStack(spacing: 10) {
                    confirmButton
                    cancelButton
                }
            }
        } else if breakdown != nil {
            Button(action: onCancel) {
                Text(L10n.source("知道了"))
                    .lobsterFont(.buttonLabel)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 46)
                    .background(LobsterTheme.Colors.primaryActionSurface)
                    .clipShape(Capsule())
            }
            .buttonStyle(HomeRecentTaskButtonStyle())
        } else {
            cancelButton
        }
    }

    private var cancelButton: some View {
        Button(action: onCancel) {
            Text(L10n.text("common.cancel"))
                .lobsterFont(.buttonLabel)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 46)
                .background(LobsterTheme.Colors.modalButtonSurface)
                .clipShape(Capsule())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    private var confirmButton: some View {
        Button(action: onConfirm) {
            Text(L10n.text("storage.clear_dialog.confirm"))
                .lobsterFont(.buttonLabel)
                .foregroundColor(LobsterTheme.Colors.primaryActionText)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 46)
                .background(LobsterTheme.Colors.primaryActionSurface)
                .clipShape(Capsule())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }
}

private enum ProfileAlert: Identifiable {
    case document(String)

    var id: String {
        switch self {
        case .document(let title): return title
        }
    }
}

private struct ProfileErrorView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: LobsterTheme.Spacing.large) {
            LobsterIcon(.alertCircle, size: 28)
            Text(message)
                .lobsterFont(.secondaryBody)
                .multilineTextAlignment(.center)
            Button(L10n.text("common.reload"), action: retry)
                .lobsterFont(.buttonLabel)
        }
        .foregroundColor(LobsterTheme.Colors.secondaryText)
        .padding(LobsterTheme.Spacing.xLarge)
        .frame(maxWidth: .infinity)
        .background(LobsterTheme.Colors.elevatedSurface)
        .cornerRadius(12)
    }
}

/// A single UIKit touch path delivers every rapid tap without a second unlock gesture.
private struct TestModeLogoButton: UIViewRepresentable {
    let isActive: Bool
    let onUnlock: () -> Void

    func makeUIView(context: Context) -> TestModeLogoControl { TestModeLogoControl() }

    func updateUIView(_ view: TestModeLogoControl, context: Context) {
        view.onUnlock = onUnlock
        view.isEnabled = isActive
        if !isActive { view.resetSequence() }
    }

    static func dismantleUIView(_ view: TestModeLogoControl, coordinator: ()) {
        view.resetSequence()
        view.onUnlock = nil
    }
}

private final class TestModeLogoControl: UIButton {
    var onUnlock: (() -> Void)?
    private var sequence = TestModeUnlockGesture()
    private var timeout: DispatchWorkItem?
    private var inactiveObserver: NSObjectProtocol?

    init() {
        super.init(frame: .zero)
        clipsToBounds = true
        layer.cornerRadius = 18
        accessibilityLabel = "LobsterAI"
        accessibilityIdentifier = "profile.about.logo"
        addTarget(self, action: #selector(recordTap), for: .touchUpInside)
        inactiveObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.resetSequence() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isHighlighted: Bool {
        didSet { backgroundColor = isHighlighted ? UIColor.black.withAlphaComponent(0.08) : .clear }
    }

    @objc private func recordTap() {
        let now = ProcessInfo.processInfo.systemUptime
        if sequence.tap(at: now) {
            resetSequence()
            onUnlock?()
        } else if let deadline = sequence.deadline {
            timeout?.cancel()
            let work = DispatchWorkItem { [weak self] in self?.resetSequence() }
            timeout = work
            // Always schedule against the first tap, never three seconds from the latest tap.
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, deadline - now), execute: work)
        }
    }

    func resetSequence() {
        timeout?.cancel()
        timeout = nil
        sequence.reset()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { resetSequence() }
    }

    deinit {
        timeout?.cancel()
        if let inactiveObserver { NotificationCenter.default.removeObserver(inactiveObserver) }
    }
}


/// Desktop help content, laid out for native settings and scalable text.
private struct HelpFeedbackView: View {
    let openFeedback: () -> Void
    @Environment(\.openURL) private var openURL
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var copied = false
    @State private var copyRevision = 0
    @State private var showLinkError = false
    private let contactEmail = "lobsterai.project@rd.netease.com"

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 20) {
                section("help.resources") {
                    actionRow("help.manual", description: "help.manual.description", symbol: "book", external: true) {
                        open("https://lobsterai.youdao.com/#/docs/lobsterai_user_manual", operation: "open_manual")
                    }
                    divider
                    actionRow("help.community", description: "help.community.description", symbol: "person.2", external: true) {
                        open("https://lobsterai.youdao.com/#/about", operation: "open_community")
                    }
                }
                section("help.contact") {
                    actionRow(
                        "feedback.title",
                        description: "help.feedback.description",
                        symbol: "bubble.left.and.text.bubble.right",
                        action: openFeedback
                    )
                    divider
                    contactEmailRow
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 28)
            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
            .frame(maxWidth: .infinity)
        }
        .background(LobsterTheme.Colors.groupedCanvas)
        .lobsterAlert(isPresented: $showLinkError) {
            LobsterAlert(title: Text(L10n.text("help.title")),
                         message: Text(L10n.text("help.open_failed")),
                         dismissButton: .cancel(Text(L10n.text("common.confirm"))))
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return VStack(alignment: .leading, spacing: 8) {
            Text(L10n.text(title))
                .lobsterFont(size: 13, weight: .medium)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 6)
            VStack(spacing: 0, content: content)
                .background(LobsterTheme.Colors.elevatedSurface)
                .clipShape(shape)
                .overlay(
                    shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                        .allowsHitTesting(false)
                )
        }
    }

    private var divider: some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.leading, 52)
            .padding(.trailing, 18)
    }

    private func helpSymbolIcon(_ systemName: String) -> some View {
        Image(systemName: systemName)
            .font(.system(size: 17, weight: .regular))
            .foregroundColor(LobsterTheme.Colors.primaryText.opacity(0.86))
            .frame(width: 20, height: 20)
            .accessibilityHidden(true)
    }

    private func helpRowLabels(_ title: String, description: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(L10n.text(title))
                .lobsterFont(size: 15, weight: .regular)
                .foregroundColor(LobsterTheme.Colors.primaryText)
            Text(L10n.text(description))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func actionRow(_ title: String, description: String, symbol: String, external: Bool = false,
                           action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                helpSymbolIcon(symbol)
                helpRowLabels(title, description: description)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: external ? "arrow.up.right" : "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 13)
            .frame(minHeight: 62)
            .contentShape(Rectangle())
        }
        .buttonStyle(HelpRowButtonStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(external ? L10n.text("help.external_hint") : "")
    }

    private var contactEmailRow: some View {
        let emailBoxShape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 14) {
                helpSymbolIcon("envelope")
                    .padding(.top, 1)
                helpRowLabels("help.email", description: "help.email.description")
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Group {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 10) {
                        emailAddressText
                        copyEmailButton
                    }
                } else {
                    HStack(spacing: 10) {
                        emailAddressText
                        Spacer(minLength: 6)
                        copyEmailButton
                    }
                }
            }
            .padding(.leading, 12)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .background(LobsterTheme.Colors.secondarySurface)
            .clipShape(emailBoxShape)
            .overlay(
                emailBoxShape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .padding(.leading, sizeCategory.isAccessibilityCategory ? 0 : 34)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var emailAddressText: some View {
        Text(verbatim: contactEmail)
            .lobsterFont(size: 13.5, weight: .regular)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var copyEmailButton: some View {
        Button {
            UIPasteboard.general.string = contactEmail
            AppAnalytics.record(.help, [.operation: "copy_email", .page: "help"])
            LobsterHaptics.play(.copied)
            copied = true
            copyRevision += 1
            UIAccessibility.post(notification: .announcement, argument: L10n.text("help.copied"))
        } label: {
            HStack(spacing: 4) {
                if copied {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .semibold))
                        .accessibilityHidden(true)
                }
                Text(L10n.text(copied ? "help.copied" : "help.copy"))
                    .lobsterFont(size: 13, weight: .medium)
            }
            .foregroundColor(copied ? LobsterTheme.Colors.catalogSuccess : LobsterTheme.Colors.primaryText)
            .padding(.horizontal, 12)
            .frame(minWidth: 56, minHeight: 32)
            .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
            .overlay(
                Capsule()
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .frame(minHeight: 40)
            .contentShape(Capsule())
        }
        .buttonStyle(HelpRowButtonStyle())
        .accessibilityLabel(L10n.text(copied ? "help.copied" : "help.copy_email"))
        .task(id: copyRevision) {
            guard copied else { return }
            do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
            copied = false
        }
    }

    private func open(_ address: String, operation: String) {
        guard let url = URL(string: address) else { return }
        let analytics = AppAnalytics.beginUserAction(.help, [.operation: operation, .page: "help"])
        openURL(url) { accepted in
            showLinkError = !accepted
            analytics.finish(outcome: accepted ? "accepted" : "failed")
        }
    }
}

private struct HelpRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
    }
}
