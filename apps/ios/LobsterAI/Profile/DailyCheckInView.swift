import SwiftUI
import Combine

struct DailyCheckInSlot: Decodable {
    let slotState: String
    let activity: Descriptor?

    struct Descriptor: Decodable {
        let activityCode: String
        let configRevision: Int
        let activityType: String
        let templateKey: String

        var supported: Bool {
            activityType == "daily_check_in" && templateKey == "native_daily_check_in_v1"
                && configRevision > 0
                && activityCode.range(of: "^[a-z0-9][a-z0-9_-]{2,63}$", options: .regularExpression) != nil
        }
    }
}

struct DailyCheckInContext: Decodable {
    let activityCode: String
    let configRevision: Int
    let lifecycleState: String
    let serverTime: String
    let authenticated: Bool
    let state: State
    let actions: [String]

    struct State: Decodable {
        let claimedToday: Bool
        let completed: Bool
        let timezone: String
        let rewardCredits: Decimal
    }

    var serverDay: String? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = parser.date(from: serverTime) ?? ISO8601DateFormatter().date(from: serverTime),
              let zone = TimeZone(identifier: state.timezone) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = zone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }

    var visible: Bool { lifecycleState == "active" && !state.completed }
    var claimable: Bool { visible && authenticated && !state.claimedToday && actions.contains("check_in") }
}

struct DailyCheckInReward: Decodable {
    let context: DailyCheckInContext
    let result: Reward
    struct Reward: Decodable {
        let creditsGranted: Decimal
        let expiresAt: String
        let claimedAt: String

        var validityDays: Int? {
            let parser = ISO8601DateFormatter()
            parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            func date(_ value: String) -> Date? {
                parser.date(from: value) ?? ISO8601DateFormatter().date(from: value)
            }
            guard let start = date(claimedAt), let end = date(expiresAt), end > start else { return nil }
            return max(1, Int((end.timeIntervalSince(start) / 86_400).rounded()))
        }
    }
}

private struct DailyCheckInBody: Encodable {
    let configRevision: Int
    let idempotencyKey: String
    let payload: [String: String] = [:]
}

struct DailyCheckInFeedback: Equatable {
    let id = UUID()
    let title: String
    var credits: String? = nil
    var expiry: String? = nil
}

final class DailyCheckInStore: ObservableObject {
    static func makeIfEligible(for user: LoginUser?) -> DailyCheckInStore? {
        guard let user, user.supportsDailyCheckIn else { return nil }
        return DailyCheckInStore(user: user)
    }

    @Published private(set) var context: DailyCheckInContext?
    @Published private(set) var claiming = false
    @Published private(set) var loadError: String?
    @Published private(set) var feedback: DailyCheckInFeedback?
    @Published private(set) var needsLogin = false
    @Published private(set) var loginRequest = 0
    @Published private(set) var loading = false
    var showsHomeBanner: Bool {
        context?.state.claimedToday != true && (context?.visible == true || loadError != nil || needsLogin)
    }
    // Background eligibility refreshes must not replace an already loaded gift.
    var showsLoadingIndicator: Bool { claiming || (loading && context == nil) }
    private var generation = 0
    private var pendingKey: String?
    private var pendingContext: DailyCheckInContext?
    private let user: LoginUser
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating

    init(user: LoginUser, api: RemoteAPIClient = .shared, auth: RemoteAuthenticating = RemoteAuthService.shared) {
        self.user = user
        self.api = api
        self.auth = auth
    }

    func invalidate() {
        generation += 1
        context = nil
        loadError = nil
        loading = false
        claiming = false
        pendingKey = nil
        pendingContext = nil
        feedback = nil
        needsLogin = false
    }

    private func requiresLogin(_ error: Error) -> Bool {
        if let error = error as? RemoteAPIError {
            if error.requiresProfileAuthentication { return true }
            if case .server(_, 51102, _, _) = error { return true }
        }
        return (error as? AccountSessionRefreshError) == .expired
    }

    // Capture both account lifetime and environment before any authentication/network work.
    private func request<T: Decodable>(
        _ operation: @escaping (String, @escaping (Result<T, RemoteAPIError>) -> Void) -> Void,
        completion: @escaping (Result<T, Error>) -> Void
    ) {
        let current = generation
        let revision = AppConfiguration.requestRevision
        func valid() -> Bool { self.generation == current && AppConfiguration.requestRevision == revision }
        func execute(_ token: String, retry: Bool) {
            guard valid() else { return }
            operation(token) { result in
                guard valid() else { return }
                if case .failure(let error) = result, error.requiresProfileAuthentication, retry {
                    self.auth.refreshAccessToken(for: self.user) { refreshed in
                        guard valid() else { return }
                        switch refreshed {
                        case .success(let token): execute(token, retry: false)
                        case .failure(let error): completion(.failure(error))
                        }
                    }
                } else { completion(result.mapError { $0 as Error }) }
            }
        }
        auth.accessToken(for: user) { result in
            guard valid() else { return }
            switch result {
            case .success(let token): execute(token, retry: true)
            case .failure(let error): completion(.failure(error))
            }
        }
    }

    func reload() {
        guard user.supportsDailyCheckIn, !loading, !claiming else { return }
        loading = true
        // This native container implements the existing desktop activity contract.
        // These are campaign compatibility parameters, not the iOS app version.
        // Match LobsterAI desktop 2026.10.23; host/auth still use RemoteAPIClient.
        let version = "2026.10.23"
        request({ token, done in
            self.api.get(path: "/api/client-activities/slot", queryItems: [
                // Discover the same campaign as the macOS desktop client.
                URLQueryItem(name: "placement", value: "desktop_sidebar"),
                URLQueryItem(name: "clientVersion", value: version),
                URLQueryItem(name: "containerApiVersion", value: "2"),
                URLQueryItem(name: "platform", value: "darwin")
            ], accessToken: token, completion: done)
        }) { (result: Result<DailyCheckInSlot, Error>) in
            if case .failure(let error) = result {
                self.loading = false
                if self.context?.state.claimedToday != true { self.context = nil }
                self.loadError = ProfileLoadErrorPresentation.localizedMessage(for: error)
                self.needsLogin = self.requiresLogin(error)
                return
            }
            guard case .success(let slot) = result, slot.slotState == "available",
                  let descriptor = slot.activity, descriptor.supported else {
                self.loading = false
                self.loadError = nil
                self.context = nil
                self.needsLogin = false
                self.pendingKey = nil
                return
            }
            self.request({ token, done in
                self.api.get(path: "/api/client-activities/\(descriptor.activityCode)/context",
                             queryItems: [URLQueryItem(name: "configRevision", value: String(descriptor.configRevision))],
                             accessToken: token, completion: done)
            }) { (result: Result<DailyCheckInContext, Error>) in
                self.loading = false
                if case .failure(let error) = result {
                    if self.context?.state.claimedToday != true { self.context = nil }
                    self.loadError = ProfileLoadErrorPresentation.localizedMessage(for: error)
                    self.needsLogin = self.requiresLogin(error)
                    return
                }
                guard case .success(let context) = result,
                      context.activityCode == descriptor.activityCode,
                      context.configRevision == descriptor.configRevision else {
                    if self.context?.state.claimedToday != true { self.context = nil }
                    self.loadError = L10n.text("checkin.changed")
                    return
                }
                if self.pendingContext?.activityCode != context.activityCode || self.pendingContext?.configRevision != context.configRevision
                    || self.pendingContext?.serverDay != context.serverDay || context.serverDay == nil
                    || context.state.claimedToday { self.pendingKey = nil }
                self.needsLogin = !context.authenticated
                self.context = context
                self.loadError = nil
            }
        }
    }

    func claim(entry: String = "drawer", onFeedback: ((DailyCheckInFeedback) -> Void)? = nil, onBalanceChanged: @escaping () -> Void) {
        guard user.supportsDailyCheckIn, !claiming, !loading, let context, context.claimable else { return }
        let analytics = AppAnalytics.beginUserAction(.checkIn, [.operation: "claim", .entry: entry])
        claiming = true
        feedback = nil
        needsLogin = false
        let key = pendingKey ?? UUID().uuidString
        pendingContext = context
        pendingKey = key // Keep the key after transport failure: retries must not create a second reward.
        request({ token, done in
            self.api.post(path: "/api/client-activities/\(context.activityCode)/actions/check_in",
                          body: DailyCheckInBody(configRevision: context.configRevision, idempotencyKey: key),
                          accessToken: token, completion: done)
        }) { (result: Result<DailyCheckInReward, Error>) in
            self.claiming = false
            defer {
                if let feedback = self.feedback { onFeedback?(feedback) }
            }
            switch result {
            case .success(let reward):
                analytics.finish(outcome: "success")
                self.context = reward.context
                self.pendingKey = nil
                var feedback = DailyCheckInFeedback(
                    title: L10n.text("checkin.received"),
                    credits: L10n.text("checkin.reward", APIProfileContentProvider.formattedCredits(reward.result.creditsGranted)))
                if let days = reward.result.validityDays {
                    feedback.expiry = L10n.text("checkin.validity_days", String(days))
                }
                self.feedback = feedback
                onBalanceChanged()
            case .failure(let error):
                if self.requiresLogin(error) {
                    analytics.finish(outcome: "login_required")
                    self.needsLogin = true
                    self.pendingKey = nil
                    self.loginRequest += 1
                    return
                }
                if case let RemoteAPIError.server(_, code, _, _) = error {
                    switch code {
                    case 51104:
                        analytics.finish(outcome: "already_claimed")
                        self.feedback = DailyCheckInFeedback(title: L10n.text("checkin.received"),
                            credits: L10n.text("checkin.reward", APIProfileContentProvider.formattedCredits(context.state.rewardCredits)))
                        self.context = nil
                        self.pendingKey = nil
                        onBalanceChanged()
                    case 51100, 51101:
                        analytics.finish(outcome: "unavailable")
                        self.context = nil
                        self.pendingKey = nil
                        self.feedback = nil
                    case 51106:
                        self.context = nil
                        self.pendingKey = nil
                        self.feedback = DailyCheckInFeedback(title: L10n.text("checkin.failed"))
                    default: self.feedback = DailyCheckInFeedback(title: L10n.text("checkin.failed"))
                    }
                } else { self.feedback = DailyCheckInFeedback(title: L10n.text("checkin.failed")) }
                analytics.finish(outcome: "failed", reason: AppAnalytics.reason(error))
                self.reload()
            }
        }
    }
}

struct DailyCheckInView: View {
    @StateObject private var store: DailyCheckInStore
    let onBalanceChanged: () -> Void
    let onLoginRequired: () -> Void
    let isActive: Bool
    private let bannerOwner: String?
    private var usesBanner: Bool { bannerOwner != nil }
    let hidesWhenClaimed: Bool
    private let ownsStore: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.showHomeCheckInFeedback) private var showHomeCheckInFeedback
    @Environment(\.showDrawerCheckInFeedback) private var showDrawerCheckInFeedback
    @State private var feedback: DailyCheckInFeedback?
    @State private var lastDeliveredFeedbackID: UUID?
    private let timer = Timer.publish(every: 60, on: .main, in: .common).autoconnect()

    init(user: LoginUser, isActive: Bool, onLoginRequired: @escaping () -> Void,
         onBalanceChanged: @escaping () -> Void, usesBanner: Bool = false,
         sharedStore: DailyCheckInStore? = nil, hidesWhenClaimed: Bool = false) {
        _store = StateObject(wrappedValue: sharedStore ?? DailyCheckInStore(user: user))
        self.ownsStore = sharedStore == nil
        self.isActive = isActive
        self.bannerOwner = usesBanner ? RemoteAuthService.ownerKey(for: user) : nil
        self.hidesWhenClaimed = hidesWhenClaimed
        self.onLoginRequired = onLoginRequired
        self.onBalanceChanged = onBalanceChanged
    }

    private var claimed: Bool { store.context?.state.claimedToday == true }
    private var busy: Bool { store.loading || store.claiming }
    private var label: String {
        L10n.text(store.claiming ? "checkin.claiming" : claimed ? "checkin.claimed" : "checkin.title")
    }

    var body: some View {
        let showsEntry: Bool = {
            if usesBanner { return store.showsHomeBanner }
            if hidesWhenClaimed {
                // In compact drawer footer mode, surface the icon only while a reward can
                // be claimed (or during an active claim), avoiding load flicker and hiding once claimed.
                return !claimed && (store.claiming || store.context?.claimable == true || store.needsLogin)
            }
            return store.context?.visible == true || busy || store.loadError != nil || feedback != nil || store.needsLogin
        }()
        // Use a concrete ZStack + zero-size anchor rather than Group so lifecycle observers,
        // timers, and preference publishers remain attached even when `showsEntry` becomes false.
        ZStack {
            Color.clear
                .frame(width: 0, height: 0)
                .accessibilityHidden(true)
            if showsEntry {
                let entry = Button {
                    if store.needsLogin { onLoginRequired() }
                    else if claimed {
                        showFeedback(DailyCheckInFeedback(title: L10n.text("checkin.already_claimed")))
                    } else if store.context?.claimable == true {
                        LobsterHaptics.play(.primaryAction)
                        feedback = nil
                        store.claim(entry: usesBanner ? "home" : "drawer",
                                    onFeedback: { showFeedback($0) },
                                    onBalanceChanged: onBalanceChanged)
                    } else {
                        showFeedback(DailyCheckInFeedback(title: store.loadError ?? L10n.text("checkin.unavailable")))
                        store.reload()
                    }
                } label: {
                    if usesBanner {
                        DailyCheckInBannerLabel(claimed: claimed, loading: store.showsLoadingIndicator, claiming: store.claiming)
                    } else if hidesWhenClaimed {
                        DrawerDailyCheckInIcon(loading: store.showsLoadingIndicator)
                    } else {
                        DailyCheckInIcon(claimed: claimed, loading: store.showsLoadingIndicator)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                }
                .buttonStyle(DailyCheckInButtonStyle(scalesOnPress: hidesWhenClaimed))
                .disabled(store.claiming || (!claimed && (store.loading || (!store.needsLogin && store.context != nil && store.context?.claimable != true))))
                .accessibilityIdentifier(usesBanner ? "home.dailyCheckIn" : "drawer.dailyCheckIn")
                .accessibilityLabel(Text(usesBanner ? L10n.text("checkin.title") + ", " + L10n.text(store.claiming ? "checkin.claiming" : claimed ? "checkin.claimed" : "checkin.claim") : label))
                .accessibilityHint(Text(L10n.text(store.needsLogin ? "checkin.login" : "checkin.title")))

                Group {
                    if let bannerOwner {
                        entry.modifier(DailyCheckInBannerRow(owner: bannerOwner))
                    } else {
                        entry
                    }
                }
                .transition(usesBanner
                    ? (reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
                    : (hidesWhenClaimed
                        ? (reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.88, anchor: .center)))
                        : .identity))
            }
        }
        .animation((usesBanner || hidesWhenClaimed) ? .easeOut(duration: reduceMotion ? 0.12 : 0.22) : nil, value: showsEntry)
        .preference(key: DailyCheckInFeedbackPreferenceKey.self, value: feedback)
        .preference(key: DailyCheckInVisibilityPreferenceKey.self, value: showsEntry)
        .onAppear { if isActive { store.reload() } }
        .onDisappear {
            // Shared claims outlive either entry (for example, when the keyboard hides the banner).
            if ownsStore { store.invalidate() }
            feedback = nil
        }
        .onChange(of: isActive) { active in
            feedback = nil
            if active { store.reload() }
        }
        .onChange(of: store.feedback) { value in
            if !usesBanner, isActive, let value { showFeedback(value) }
        }
        .onChange(of: store.loginRequest) { _ in if isActive { onLoginRequired() } }
        .task(id: feedback?.id) {
            guard let activeFeedback = feedback else { return }
            // Keep reward celebrations and VoiceOver announcements comfortably readable.
            let seconds: Double = (UIAccessibility.isVoiceOverRunning || sizeCategory.isAccessibilityCategory)
                ? 4.0 : (activeFeedback.credits != nil ? 2.6 : 2.0)
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: reduceMotion ? 0.12 : 0.2)) { feedback = nil }
        }
        .onReceive(timer) { _ in if isActive { store.reload() } }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            if isActive { store.reload() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in
            store.invalidate()
            feedback = nil
            lastDeliveredFeedbackID = nil
        }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in
            if isActive { store.reload() }
        }
    }

    private func showFeedback(_ value: DailyCheckInFeedback) {
        guard lastDeliveredFeedbackID != value.id else { return }
        lastDeliveredFeedbackID = value.id
        LobsterHaptics.play(value.credits != nil ? .success : .warning)
        if usesBanner {
            // The page owns the presentation, independently of the banner's lifetime.
            showHomeCheckInFeedback(value)
        } else if let showDrawerCheckInFeedback {
            // AppRootView owns drawer celebrations so hiding the icon or closing the drawer
            // never cuts off the firework burst and "+credits" confirmation.
            showDrawerCheckInFeedback(value)
        } else {
            withAnimation(reduceMotion ? .easeOut(duration: 0.12) : .spring(response: 0.36, dampingFraction: 0.78)) {
                feedback = value
            }
            UIAccessibility.post(notification: .announcement,
                                 argument: [value.title, value.credits, value.expiry].compactMap { $0 }.joined(separator: ", "))
        }
    }
}

private struct HomeCheckInFeedbackKey: EnvironmentKey {
    static let defaultValue: (DailyCheckInFeedback) -> Void = { _ in }
}

private struct DrawerCheckInFeedbackKey: EnvironmentKey {
    static let defaultValue: ((DailyCheckInFeedback) -> Void)? = nil
}

extension EnvironmentValues {
    var showHomeCheckInFeedback: (DailyCheckInFeedback) -> Void {
        get { self[HomeCheckInFeedbackKey.self] }
        set { self[HomeCheckInFeedbackKey.self] = newValue }
    }

    var showDrawerCheckInFeedback: ((DailyCheckInFeedback) -> Void)? {
        get { self[DrawerCheckInFeedbackKey.self] }
        set { self[DrawerCheckInFeedbackKey.self] = newValue }
    }
}

/// Attached to the full home page so hiding the claim entry cannot remove its feedback.
private struct HomeCheckInFeedbackModifier: ViewModifier {
    let isActive: Bool
    let ownerID: String?
    @State private var active = false
    @State private var currentOwner: String?
    @State private var feedback: DailyCheckInFeedback?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var sizeCategory

    func body(content: Content) -> some View {
        content
            .environment(\.showHomeCheckInFeedback, { value in
                guard active, currentOwner == ownerID else { return }
                withAnimation(reduceMotion ? nil : .spring(response: 0.38, dampingFraction: 0.76)) {
                    feedback = value
                }
                UIAccessibility.post(notification: .announcement,
                                     argument: [value.title, value.credits, value.expiry].compactMap { $0 }.joined(separator: ", "))
            })
            .overlay(alignment: .center) {
                if isActive, let feedback {
                    DailyCheckInCelebrationOverlay(feedback: feedback)
                        .id(feedback.id)
                        .accessibilityIdentifier("home.dailyCheckIn.feedback")
                        .transition(reduceMotion
                            ? .opacity
                            : .asymmetric(
                                insertion: .opacity.combined(with: .scale(scale: 0.86)),
                                removal: .opacity.combined(with: .offset(y: -12))
                            ))
                        .allowsHitTesting(false)
                }
            }
            .task(id: feedback?.id) {
                guard let activeFeedback = feedback else { return }
                let seconds: Double = (UIAccessibility.isVoiceOverRunning || sizeCategory.isAccessibilityCategory)
                    ? 4.0 : (activeFeedback.credits != nil ? 2.6 : 2.0)
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.24)) { feedback = nil }
            }
            .onAppear { active = isActive; currentOwner = ownerID }
            .onChange(of: isActive) { value in
                active = value
                if !value { feedback = nil }
            }
            .onChange(of: ownerID) { value in
                currentOwner = value
                feedback = nil
            }
            .onDisappear { active = false; feedback = nil }
            .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in
                feedback = nil
            }
    }
}

/// Hosted at AppRootView above the drawer so drawer check-in fireworks are never clipped
/// by the 78% sidebar bounds or cut off when the check-in icon hides after claiming.
private struct DrawerCheckInFeedbackModifier: ViewModifier {
    let ownerID: String?
    @State private var feedback: DailyCheckInFeedback?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var sizeCategory

    func body(content: Content) -> some View {
        content
            .environment(\.showDrawerCheckInFeedback, { value in
                guard ownerID != nil else { return }
                withAnimation(reduceMotion ? nil : .spring(response: 0.38, dampingFraction: 0.76)) {
                    feedback = value
                }
                UIAccessibility.post(notification: .announcement,
                                     argument: [value.title, value.credits, value.expiry].compactMap { $0 }.joined(separator: ", "))
            })
            .overlay(alignment: .center) {
                if let feedback {
                    DailyCheckInCelebrationOverlay(feedback: feedback)
                        .id(feedback.id)
                        .accessibilityIdentifier("drawer.dailyCheckIn.feedback")
                        .transition(reduceMotion
                            ? .opacity
                            : .asymmetric(
                                insertion: .opacity.combined(with: .scale(scale: 0.86)),
                                removal: .opacity.combined(with: .offset(y: -12))
                            ))
                        .allowsHitTesting(false)
                        .zIndex(12)
                }
            }
            .task(id: feedback?.id) {
                guard let activeFeedback = feedback else { return }
                let seconds: Double = (UIAccessibility.isVoiceOverRunning || sizeCategory.isAccessibilityCategory)
                    ? 4.0 : (activeFeedback.credits != nil ? 2.6 : 2.0)
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.24)) { feedback = nil }
            }
            .onChange(of: ownerID) { _ in
                feedback = nil
            }
            .onDisappear { feedback = nil }
            .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in
                feedback = nil
            }
    }
}

extension View {
    func homeDailyCheckInFeedback(isActive: Bool = true, ownerID: String? = nil) -> some View {
        modifier(HomeCheckInFeedbackModifier(isActive: isActive, ownerID: ownerID))
    }

    func drawerDailyCheckInFeedback(ownerID: String? = nil) -> some View {
        modifier(DrawerCheckInFeedbackModifier(ownerID: ownerID))
    }
}

struct DailyCheckInFeedbackPreferenceKey: PreferenceKey {
    static var defaultValue: DailyCheckInFeedback? = nil
    static func reduce(value: inout DailyCheckInFeedback?, nextValue: () -> DailyCheckInFeedback?) {
        if let next = nextValue() { value = next }
    }
}

struct DailyCheckInVisibilityPreferenceKey: PreferenceKey {
    static var defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

/// Full reward celebration pairing a multi-layered firework particle burst with the
/// hero "+credits" card; non-reward status messages show a quiet pill without fireworks.
struct DailyCheckInCelebrationOverlay: View {
    let feedback: DailyCheckInFeedback

    var body: some View {
        ZStack {
            if feedback.credits != nil {
                DailyCheckInFireworkBurst(seed: feedback.id)
                    .frame(width: 320, height: 320)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            DailyCheckInFeedbackCard(feedback: feedback)
        }
    }
}

struct DailyCheckInFeedbackCard: View {
    let feedback: DailyCheckInFeedback
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .title2) private var heroCreditsSize: CGFloat = 25
    @State private var appeared = false

    private var isReward: Bool { feedback.credits != nil }

    private var rewardGradient: LinearGradient {
        LinearGradient(
            colors: colorScheme == .dark
                ? [Color(red: 1.0, green: 0.72, blue: 0.36), Color(red: 1.0, green: 0.47, blue: 0.35)]
                : [Color(red: 0.94, green: 0.35, blue: 0.23), Color(red: 0.85, green: 0.47, blue: 0.04)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var body: some View {
        Group {
            if let credits = feedback.credits {
                VStack(spacing: 10) {
                    if !sizeCategory.isAccessibilityCategory {
                        ZStack {
                            Circle()
                                .fill(LobsterTheme.Colors.dailyGiftSurface)
                                .frame(width: 52, height: 52)
                                .overlay(
                                    Circle()
                                        .strokeBorder(LobsterTheme.Colors.dailyGiftBorder, lineWidth: 0.75)
                                )
                            Image("daily-check-in-gift")
                                .resizable()
                                .scaledToFit()
                                .frame(width: 32, height: 32)
                            Image(systemName: "sparkle")
                                .font(.system(size: 11, weight: .bold))
                                .foregroundColor(LobsterTheme.Colors.creditGold)
                                .offset(x: 24, y: -19)
                                .scaleEffect(appeared ? 1 : 0.2)
                                .opacity(appeared ? 1 : 0)
                            Image(systemName: "sparkle")
                                .font(.system(size: 8.5, weight: .bold))
                                .foregroundColor(LobsterTheme.Colors.lobsterWarm)
                                .offset(x: -24, y: 15)
                                .scaleEffect(appeared ? 1 : 0.2)
                                .opacity(appeared ? 0.9 : 0)
                        }
                        .scaleEffect(appeared ? 1 : 0.52)
                        .accessibilityHidden(true)
                    }

                    Text(credits)
                        .font(.system(size: min(heroCreditsSize, 34), weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(rewardGradient)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .scaleEffect(appeared ? 1 : 0.82)
                        .offset(y: appeared ? 0 : 8)

                    VStack(spacing: 3) {
                        Text(feedback.title)
                            .lobsterFont(size: 14, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                        if let expiry = feedback.expiry {
                            Text(expiry)
                                .lobsterFont(.caption)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .opacity(appeared ? 1 : 0)
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 20)
                .frame(minWidth: 210, maxWidth: sizeCategory.isAccessibilityCategory ? 286 : 256)
                .background(
                    ZStack {
                        LobsterTheme.Colors.modalSurface
                        RadialGradient(
                            colors: [
                                LobsterTheme.Colors.dailyGiftAccent.opacity(colorScheme == .dark ? 0.16 : 0.09),
                                Color.clear
                            ],
                            center: .top,
                            startRadius: 4,
                            endRadius: 150
                        )
                    }
                )
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 24, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.dailyGiftBorder.opacity(colorScheme == .dark ? 0.85 : 0.9), lineWidth: 0.75)
                )
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.48 : 0.14), radius: 24, y: 10)
            } else {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle")
                        .font(.system(size: 15, weight: .medium))
                        .foregroundColor(LobsterTheme.Colors.supportingIcon)
                        .accessibilityHidden(true)
                    Text(feedback.title)
                        .lobsterFont(size: 14, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .frame(maxWidth: sizeCategory.isAccessibilityCategory ? 280 : 244)
                .background(LobsterTheme.Colors.modalSurface)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.75)
                )
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.42 : 0.12), radius: 16, y: 6)
            }
        }
        .accessibilityElement(children: .combine)
        .onAppear {
            if reduceMotion {
                appeared = true
            } else {
                withAnimation(.spring(response: 0.42, dampingFraction: 0.62)) {
                    appeared = true
                }
            }
        }
    }
}

/// Deterministic, 60/120fps Canvas firework particle burst that stops automatically after 1.5s.
private struct DailyCheckInFireworkBurst: View {
    private enum ShapeKind { case star, confetti, dot }

    private struct Particle {
        let angle: Double
        let speed: Double
        let delay: Double
        let life: Double
        let size: CGFloat
        let spin: Double
        let initialRotation: Double
        let shape: ShapeKind
        let colorIndex: Int
    }

    let seed: UUID
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @State private var startedAt = Date()
    @State private var finished = false

    private static let totalDuration: TimeInterval = 1.55

    private var palette: [Color] {
        if colorScheme == .dark {
            return [
                Color(red: 1.0, green: 0.47, blue: 0.35),  // coral
                Color(red: 0.99, green: 0.75, blue: 0.14), // gold
                Color(red: 0.51, green: 0.55, blue: 0.97), // indigo
                Color(red: 0.20, green: 0.83, blue: 0.60), // emerald
                Color(red: 0.22, green: 0.74, blue: 0.97), // sky
                Color(red: 0.99, green: 0.44, blue: 0.52)  // rose
            ]
        }
        return [
            Color(red: 0.94, green: 0.35, blue: 0.23), // coral
            Color(red: 0.96, green: 0.62, blue: 0.04), // amber gold
            Color(red: 0.31, green: 0.27, blue: 0.90), // indigo
            Color(red: 0.06, green: 0.73, blue: 0.51), // emerald
            Color(red: 0.05, green: 0.65, blue: 0.91), // sky
            Color(red: 0.96, green: 0.25, blue: 0.37)  // rose
        ]
    }

    private var particles: [Particle] {
        var state: UInt64 = 0x9E37_79B9_7F4A_7C15
        for byte in withUnsafeBytes(of: seed.uuid, Array.init) {
            state = (state ^ UInt64(byte)) &* 0x1000_0000_01B3
        }
        func nextUnit() -> Double {
            state ^= state >> 12
            state ^= state << 25
            state ^= state >> 27
            let value = state &* 0x2545_F491_4F6C_DD1D
            return Double(value >> 11) / Double(1 << 53)
        }

        var result: [Particle] = []
        result.reserveCapacity(44)
        // Primary explosive firework ring (26 evenly distributed sparks with organic jitter).
        let primaryCount = 26
        for i in 0..<primaryCount {
            let baseAngle = (Double(i) / Double(primaryCount)) * (.pi * 2)
            let angle = baseAngle + (nextUnit() - 0.5) * 0.24
            let speed = 135 + nextUnit() * 115
            let delay = nextUnit() * 0.05
            let life = 0.95 + nextUnit() * 0.42
            let roll = nextUnit()
            let shape: ShapeKind = roll < 0.32 ? .star : (roll < 0.68 ? .confetti : .dot)
            let size: CGFloat = shape == .star ? CGFloat(4.8 + nextUnit() * 2.4)
                : (shape == .confetti ? CGFloat(6.5 + nextUnit() * 2.5) : CGFloat(2.8 + nextUnit() * 2.0))
            let spin = (nextUnit() < 0.5 ? -1.0 : 1.0) * (4.0 + nextUnit() * 5.0)
            result.append(Particle(
                angle: angle, speed: speed, delay: delay, life: life, size: size,
                spin: spin, initialRotation: nextUnit() * .pi * 2, shape: shape,
                colorIndex: i % 6
            ))
        }
        // Secondary inner sparkle bloom (18 crisp embers firing slightly after the main pop).
        let secondaryCount = 18
        for i in 0..<secondaryCount {
            let baseAngle = (Double(i) / Double(secondaryCount)) * (.pi * 2) + 0.17
            let angle = baseAngle + (nextUnit() - 0.5) * 0.28
            let speed = 78 + nextUnit() * 72
            let delay = 0.11 + nextUnit() * 0.10
            let life = 0.72 + nextUnit() * 0.36
            let shape: ShapeKind = nextUnit() < 0.45 ? .star : .dot
            let size: CGFloat = shape == .star ? CGFloat(3.4 + nextUnit() * 1.6) : CGFloat(2.0 + nextUnit() * 1.6)
            result.append(Particle(
                angle: angle, speed: speed, delay: delay, life: life, size: size,
                spin: (nextUnit() - 0.5) * 6.0, initialRotation: nextUnit() * .pi,
                shape: shape, colorIndex: (i * 2) % 6
            ))
        }
        return result
    }

    var body: some View {
        Group {
            if reduceMotion {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                LobsterTheme.Colors.dailyGiftAccent.opacity(0.18),
                                Color.clear
                            ],
                            center: .center,
                            startRadius: 10,
                            endRadius: 120
                        )
                    )
            } else {
                let items = particles
                let colors = palette
                TimelineView(.animation(paused: finished)) { timeline in
                    let elapsed = max(0, timeline.date.timeIntervalSince(startedAt))
                    Canvas { context, size in
                        let center = CGPoint(x: size.width / 2, y: size.height / 2)

                        // Soft luminous shockwave ring on burst impact.
                        if elapsed < 0.55 {
                            let progress = elapsed / 0.55
                            let eased = 1 - pow(1 - progress, 3)
                            let radius = 20 + eased * 112
                            let alpha = (1 - progress) * 0.42
                            let ringRect = CGRect(
                                x: center.x - radius, y: center.y - radius,
                                width: radius * 2, height: radius * 2
                            )
                            context.stroke(
                                Path(ellipseIn: ringRect),
                                with: .color(LobsterTheme.Colors.dailyGiftAccent.opacity(alpha)),
                                lineWidth: max(0.6, 2.6 * (1 - progress))
                            )
                        }

                        // Particle sparks, stars, and tumbling confetti.
                        let drag = 2.35
                        let gravity = 150.0
                        for particle in items {
                            let age = elapsed - particle.delay
                            guard age > 0, age < particle.life else { continue }
                            let progress = age / particle.life
                            let travel = (1 - exp(-drag * age)) / drag
                            let x = center.x + cos(particle.angle) * particle.speed * travel
                            let y = center.y + sin(particle.angle) * particle.speed * travel + 0.5 * gravity * age * age

                            let fadeIn = min(1.0, age / 0.055)
                            let fadeOut = progress > 0.55 ? max(0.0, 1.0 - (progress - 0.55) / 0.45) : 1.0
                            let twinkle = particle.shape == .star ? (0.82 + 0.18 * sin(age * 22 + particle.initialRotation)) : 1.0
                            let opacity = fadeIn * fadeOut * twinkle
                            let scale = CGFloat(min(1.0, 0.35 + age / 0.07) * (1.0 - 0.35 * progress))
                            let color = colors[particle.colorIndex % colors.count].opacity(opacity)

                            context.drawLayer { layer in
                                layer.translateBy(x: x, y: y)
                                layer.rotate(by: .radians(particle.initialRotation + particle.spin * age))
                                layer.scaleBy(x: scale, y: scale)
                                switch particle.shape {
                                case .star:
                                    layer.fill(Self.fourPointStarPath(radius: particle.size), with: .color(color))
                                case .confetti:
                                    let rect = CGRect(x: -particle.size * 0.5, y: -particle.size * 0.22,
                                                      width: particle.size, height: particle.size * 0.44)
                                    layer.fill(Path(roundedRect: rect, cornerRadius: particle.size * 0.22), with: .color(color))
                                case .dot:
                                    let rect = CGRect(x: -particle.size * 0.5, y: -particle.size * 0.5,
                                                      width: particle.size, height: particle.size)
                                    layer.fill(Path(ellipseIn: rect), with: .color(color))
                                }
                            }
                        }
                    }
                }
                .onAppear { startedAt = Date(); finished = false }
                .task(id: seed) {
                    startedAt = Date()
                    finished = false
                    try? await Task.sleep(nanoseconds: UInt64(Self.totalDuration * 1_000_000_000))
                    guard !Task.isCancelled else { return }
                    finished = true
                }
            }
        }
    }

    private static func fourPointStarPath(radius: CGFloat) -> Path {
        let inner = radius * 0.34
        var path = Path()
        for i in 0..<8 {
            let angle = (Double(i) * .pi) / 4.0
            let r = i.isMultiple(of: 2) ? radius : inner
            let point = CGPoint(x: cos(angle) * r, y: sin(angle) * r)
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        return path
    }
}

/// The original desktop gift stays visible after claiming; only the badge changes.
struct DailyCheckInIcon: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var claimed = false
    var loading = false

    var body: some View {
        Image("daily-check-in-gift")
            .renderingMode(.original)
            .resizable()
            .scaledToFit()
            .frame(width: 24, height: 24)
            .frame(width: 32, height: 32)
            .background(LobsterTheme.Colors.dailyGiftSurface)
            .clipShape(Circle())
            .overlay(Circle().stroke(LobsterTheme.Colors.dailyGiftBorder, lineWidth: 0.5))
            .overlay {
                if loading {
                    LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.dailyGiftAccent))
                        .environment(\.sizeCategory, .large)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if claimed {
                    ZStack {
                        Circle().fill(LobsterTheme.Colors.dailyGiftSurface)
                        Circle().fill(LobsterTheme.Colors.dailyGiftAccent)
                            .frame(width: 13, height: 13)
                        LobsterIcon(.check, size: 10)
                            .foregroundColor(.white)
                    }
                        .frame(width: 16, height: 16)
                        .offset(x: 2, y: 2)
                        .transition(reduceMotion ? .opacity : .scale(scale: 0.6, anchor: .bottomTrailing).combined(with: .opacity))
                }
            }
            .animation(reduceMotion ? .easeOut(duration: 0.12) : .spring(response: 0.28, dampingFraction: 0.8), value: claimed)
            .animation(.easeOut(duration: 0.16), value: loading)
            .accessibilityHidden(true)
    }
}


/// A second entry point to the same campaign, authentication, and claim flow.
struct HomeDailyCheckInBanner: View {
    let user: LoginUser?
    var sharedStore: DailyCheckInStore? = nil
    let isActive: Bool
    let isLoginInProgress: Bool
    let onLoginRequired: () -> Void
    let onBalanceChanged: () -> Void
    var body: some View {
        VStack(spacing: 8) {
            if let user {
                DailyCheckInView(user: user, isActive: isActive,
                                 onLoginRequired: onLoginRequired,
                                 onBalanceChanged: onBalanceChanged, usesBanner: true, sharedStore: sharedStore)
                    .id(RemoteAuthService.ownerKey(for: user))
            } else {
                Button(action: onLoginRequired) {
                    DailyCheckInBannerLabel(loading: isLoginInProgress)
                }
                .buttonStyle(DailyCheckInButtonStyle())
                .disabled(isLoginInProgress)
                .accessibilityLabel(Text(L10n.text("checkin.title") + ", " + L10n.text("checkin.claim")))
                .accessibilityHint(Text(L10n.text("checkin.login")))
                .accessibilityIdentifier("home.dailyCheckIn")
                .modifier(DailyCheckInBannerRow(owner: "guest"))
            }
        }
    }
}

private struct DailyCheckInBannerRow: ViewModifier {
    @MainActor private final class Dismissals: ObservableObject {
        static let shared = Dismissals()
        @Published var owners: Set<String> = []
    }

    @ObservedObject private var dismissals = Dismissals.shared
    let owner: String

    func body(content: Content) -> some View {
        if !dismissals.owners.contains(owner) {
            HStack(spacing: 0) {
                content
                Button {
                    dismissals.owners.insert(owner)
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(LobsterTheme.Colors.dailyGiftSecondaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(L10n.text("common.close")))
                .accessibilityIdentifier("home.dailyCheckIn.close")
            }
            .background(LobsterTheme.Colors.dailyGiftSurface)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(LobsterTheme.Colors.dailyGiftBannerBorder, lineWidth: 0.5))
            .padding(.top, 12)
        }
    }
}

private struct DailyCheckInBannerLabel: View {
    @Environment(\.sizeCategory) private var sizeCategory
    var claimed = false
    var loading = false
    var claiming = false

    var body: some View {
        Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 12) {
                    title
                    actionLabel
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(spacing: 12) {
                    title
                    Spacer(minLength: 0)
                    actionLabel
                }
            }
        }
        .padding(.leading, 16)
        .padding(.vertical, 8)
        .frame(minHeight: 52)
        .contentShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
    }

    private var title: some View {
        HStack(spacing: 8) {
            ZStack {
                Image("daily-check-in-gift")
                    .renderingMode(.original)
                    .resizable()
                    .scaledToFit()
                    .opacity(loading ? 0 : 1)
                if loading {
                    LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.dailyGiftRewardText))
                        .environment(\.sizeCategory, .large)
                }
            }
            .frame(width: 24, height: 24)
            .accessibilityHidden(true)
            Text(L10n.text("checkin.title"))
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.dailyGiftText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var actionLabel: some View {
        Text(L10n.text(claiming ? "checkin.claiming" : claimed ? "checkin.claimed" : "checkin.claim"))
            .lobsterFont(.emphasis)
            .fixedSize(horizontal: false, vertical: true)
            .foregroundColor(claimed ? LobsterTheme.Colors.dailyGiftSecondaryText : LobsterTheme.Colors.dailyGiftRewardText)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(claimed ? Color.clear : LobsterTheme.Colors.dailyGiftBannerActionSurface)
            .clipShape(Capsule())
    }
}

/// Restrained monochrome gift glyph with a coral indicator dot for the sidebar footer.
private struct DrawerDailyCheckInIcon: View {
    var loading = false

    var body: some View {
        ZStack {
            if loading {
                LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.supportingIcon))
                    .scaleEffect(0.85)
                    .environment(\.sizeCategory, .large)
            } else {
                Image(systemName: "gift")
                    .font(.system(size: 18, weight: .regular))
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .overlay(alignment: .topTrailing) {
                        Circle()
                            .fill(LobsterTheme.Colors.lobsterWarm)
                            .frame(width: 6, height: 6)
                            .overlay(
                                Circle()
                                    .stroke(LobsterTheme.Colors.drawerCanvas, lineWidth: 1.5)
                            )
                            .offset(x: 2.5, y: -2)
                    }
            }
        }
        .frame(width: 38, height: 44)
        .padding(.trailing, 2)
        .contentShape(Rectangle())
        .accessibilityHidden(true)
    }
}

private struct DailyCheckInButtonStyle: ButtonStyle {
    var scalesOnPress = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(scalesOnPress && configuration.isPressed && !reduceMotion ? 0.92 : 1)
            .opacity(configuration.isPressed ? 0.72 : 1)
            .animation(scalesOnPress && !reduceMotion ? LobsterTheme.Motion.snappy : nil, value: configuration.isPressed)
    }
}
