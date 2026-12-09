import SwiftUI

// Only external data/services are replaced. Drawer layout, gestures, buttons,
// selected state and navigation rules are the production implementations.
struct LoginUser { let maskedDisplayName = "测试用户" }
struct Membership { let active = false; let localizedPlanName: String? = nil }
struct Entitlements { let membership = Membership() }
final class AppleIAPCoordinator: ObservableObject {
    static let shared = AppleIAPCoordinator()
    @Published var entitlements: Entitlements? = nil
}
struct RemoteDesktopDevice: Identifiable {
    var deviceId = "d1"
    var displayName = "我的电脑"
    var connectionStatus = "online"
    var hasReadAccess = true
    var id: String { deviceId }
}
struct RemoteSessionSummary: Identifiable {
    let sessionId: String
    let title: String
    let deviceId = "d1"
    var run: RemoteSessionRun? = nil
    var updatedAt = "2026-11-05T00:00:00Z"
    var statusPresentation: RemoteSessionStatusPresentation? { .historical("completed") }
    var id: String { sessionId }
}

final class NavigationHarnessDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        ProcessInfo.processInfo.arguments.contains("--landscape") ? .landscapeLeft : .portrait
    }
}
struct ReduceMotionProbe: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View { Text(reduceMotion ? "motion:on" : "motion:off").accessibilityIdentifier("motion.state") }
}
@main struct NavigationHarness: App {
    @UIApplicationDelegateAdaptor(NavigationHarnessDelegate.self) private var appDelegate
    @State private var navigation = AppNavigationState()
    @State private var listMenu: RemoteSessionListMenuRequest?
    @State private var listConfirm = false
    @State private var listDeleted = false
    @State private var drawer = false
    @State private var profile = false
    @State private var draft = ""
    @State private var session = "a"
    @State private var recentPage = 1
    @State private var loadedMoreAgentTasks = false
    private static let datedSessions: [RemoteSessionSummary] = {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let formatter = ISO8601DateFormatter()
        return (0..<57).map { daysAgo in
            let date = calendar.date(byAdding: .day, value: -daysAgo, to: today)!
            return RemoteSessionSummary(sessionId: "dated-\(daysAgo)", title: "历史任务 \(daysAgo)",
                                        updatedAt: formatter.string(from: date))
        }
    }()
    private var recent: [RemoteSessionSummary] {
        if ProcessInfo.processInfo.arguments.contains("--dated-drawer") {
            return Array(Self.datedSessions.prefix(recentPage * RemoteRecentSessionPolicy.drawerTimelineLimit))
        }
        let items = [RemoteSessionSummary(sessionId: "a", title: "北京明日天气"),
                     RemoteSessionSummary(sessionId: "b", title: "整理产品文档")]
        if ProcessInfo.processInfo.arguments.contains("--long-drawer") {
            return items + (3...24).map { RemoteSessionSummary(sessionId: "\($0)", title: "历史会话 \($0)") }
        }
        let first = ProcessInfo.processInfo.arguments.contains("--five-recents")
            ? items + (3...5).map { RemoteSessionSummary(sessionId: "\($0)", title: "历史会话 \($0)") } : items
        return recentPage == 1 ? first : first + [RemoteSessionSummary(sessionId: "more", title: "更多任务")]
    }
    private var agentGroups: [DrawerAgentGroup] {
        guard ProcessInfo.processInfo.arguments.contains("--agent-groups") else { return [] }
        return [
            DrawerAgentGroup(id: "main", name: "主 Agent", icon: nil, canCreate: true,
                             sessions: recent + (loadedMoreAgentTasks ? [RemoteSessionSummary(sessionId: "agent-more", title: "较早的 Agent 任务")] : []),
                             hasMore: !loadedMoreAgentTasks, isLoading: false, error: nil),
            DrawerAgentGroup(id: "data", name: "数据分析助手", icon: "agent-avatar-svg:data", canCreate: true,
                             sessions: [], hasMore: false,
                             isLoading: ProcessInfo.processInfo.arguments.contains("--agent-refreshing"), error: nil,
                             hasLoaded: ProcessInfo.processInfo.arguments.contains("--agent-refreshing"))
        ]
    }
    private var content: HomeContent {
        var result = HomeContent.empty
        if ProcessInfo.processInfo.arguments.contains("--current-menu") {
            result.menuItems = [HomeMenuItem(id: "new-task", title: L10n.text("home.menu.new_task"), icon: .newTask, showsNotification: false),
                                HomeMenuItem(id: "search-task", title: L10n.text("home.menu.search_task"), icon: .search, showsNotification: false),
                                HomeMenuItem(id: "devices", title: L10n.text("home.menu.devices"), icon: .devices, showsNotification: false)]
            return result
        }
        result.menuItems = [HomeMenuItem(id: "new-task", title: "新任务", icon: .newTask, showsNotification: false),
                            HomeMenuItem(id: "session-history", title: "会话历史", icon: .history, showsNotification: false),
                            HomeMenuItem(id: "devices", title: "我的电脑", icon: .devices, showsNotification: false)]
        return result
    }
    private var pageTitle: String {
        switch navigation.destination {
        case .home: return "首页"
        case .history: return "会话历史"
        case .search: return "搜索任务"
        case .agentSpace(let id): return id
        case .devices: return "我的电脑"
        case .conversation: return "北京明日天气"
        }
    }
    var body: some Scene {
        WindowGroup {
            if ProcessInfo.processInfo.arguments.contains("--profile-back") {
                ProfileBackHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--back-preview") {
                BackPagePreviewHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--credits") {
                CreditsHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--agent-settings-back") {
                AgentSettingsBackHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--model-picker") {
                ModelPickerHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--custom-model-badge") {
                CustomModelBadgeHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--model-icons") {
                ModelIconsHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--checkin-banner") {
                CheckInBannerHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--device-switcher") {
                DeviceSwitcherHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--drawer-child-animation") {
                DrawerChildAnimationHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--drawer-pixel-alignment") {
                DrawerPixelAlignmentHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--profile-history-stack") {
                ProfileHistoryStackHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--list-menu-bottom") {
                ListMenuEdgeHarness()
            } else if ProcessInfo.processInfo.arguments.contains("--retained-history-back") {
                RetainedHistoryBackHarness()
            } else {
            ZStack {
                AppDrawerShell(isPresented: $drawer, allowsOpening: navigation.allowsDrawerOpening, isActive: !profile && listMenu == nil && !listConfirm) {
                    ZStack {
                        // Mirror the production retained catalog layer using the
                        // same visibility policy; keep it inert beneath detail.
                        VStack(alignment: .leading, spacing: 24) {
                            Text("会话历史").font(.headline)
                            ForEach(0..<12) { index in
                                Text("历史会话 \(index + 1)").frame(maxWidth: .infinity, alignment: .leading)
                            }
                            Spacer()
                        }
                        .padding(24)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
                        .opacity(navigation.showsHistory ? 1 : 0)
                        .disabled(navigation.destination != .history)
                        .allowsHitTesting(navigation.destination == .history)
                        .accessibilityHidden(navigation.destination != .history)
                    VStack(spacing: 20) {
                        HStack {
                            if navigation.destination == .conversation(.history) {
                                LobsterNavigationBackButton { navigation.select(.history) }
                            } else { AppDrawerButton {
                                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                                withAnimation(.easeOut(duration: 0.22)) { drawer = true }
                            } }
                            Spacer()
                            Text(pageTitle).accessibilityIdentifier("page.title")
                            Spacer()
                        }.frame(height: 56).padding(.horizontal, 8)
                        TextField("草稿", text: $draft).accessibilityIdentifier("draft").padding()
                        if navigation.destination == .history {
                            Button("打开历史会话") { navigation.select(.conversation(.history)) }
                        }
                        if ProcessInfo.processInfo.arguments.contains("--gesture-fixture") {
                            ScrollView(.horizontal) {
                                HStack {
                                    ForEach(0..<12) { index in
                                        Text("Card \(index)").frame(width: 180, height: 70)
                                            .accessibilityIdentifier("horizontal.\(index)")
                                    }
                                }
                            }.accessibilityIdentifier("horizontal.scroll")
                            ScrollView {
                                VStack {
                                    ForEach(0..<40) { index in
                                        Text("Row \(index)").frame(maxWidth: .infinity).frame(height: 60)
                                            .accessibilityIdentifier("vertical.\(index)")
                                    }
                                }
                            }.accessibilityIdentifier("vertical.scroll")
                        }
                        if navigation.destination == .home {
                            Button("发送并进入会话") { navigation.sessionRouteChanged(hasSession: true) }
                                .accessibilityIdentifier("conversation.sendFixture")
                        }
                        if navigation.showsConversation {
                            DrawerReadOnlyMessageFixture()
                                .frame(height: 180)
                                .padding(.horizontal, 24)
                        }
                        Spacer()
                    }
                    .background(LobsterTheme.Colors.surface.ignoresSafeArea())
                    .lobsterEdgeSwipeBack(isEnabled: navigation.destination == .conversation(.history)) {
                        navigation.select(.history)
                    }
                    // Deterministic screenshot of an in-progress back gesture;
                    // the separate gesture test drives the real production drag.
                    .offset(x: ProcessInfo.processInfo.arguments.contains("--history-back-preview")
                            && navigation.destination == .conversation(.history) ? 210 : 0)
                    }
                } drawer: {
                    AppDrawer(content: content, device: RemoteDesktopDevice(),
                              openDevices: { select(.devices) },
                              currentUser: ProcessInfo.processInfo.arguments.contains("--guest") ? nil : LoginUser(),
                              isLoginInProgress: false, loginErrorMessage: nil,
                              remoteSessions: recent,
                              hasMoreRemoteSessions: ProcessInfo.processInfo.arguments.contains("--dated-drawer")
                                ? recent.count < Self.datedSessions.count
                                : recentPage == 1 && ProcessInfo.processInfo.arguments.contains("--more-recents"),
                              isLoadingRemoteSessions: false, remoteSessionsError: nil,
                              selectedMenuID: navigation.selectedMenuID,
                              selectedSessionID: navigation.showsConversation ? session : nil,
                              selection: { item in
                        switch item.id {
                        case "session-history": select(.history)
                        case "search-task": select(.search)
                        case "devices": select(.devices)
                        default: draft = ""; select(.home)
                        }
                    }, loadMoreRemoteSessions: { recentPage += 1 }, openRemoteSession: { value in
                        guard listMenu == nil && !listConfirm else { return }
                        session = value.sessionId; select(.conversation(.drawer))
                    }, accountAction: { drawer = false; profile = true },
                       agentGroups: agentGroups,
                       createAgentTask: { id in draft = id; select(.home) },
                       loadMoreAgentTasks: { _ in loadedMoreAgentTasks = true })
                }
                .environment(\.presentSessionListMenu, { listMenu = $0 })
                .environment(\.sessionListMenuSelection, listMenu?.target.selectionID)
                .disabled(profile || listMenu != nil || listConfirm)
                .allowsHitTesting(!profile && listMenu == nil && !listConfirm)
                .accessibilityHidden(profile || listMenu != nil || listConfirm)
                if let request = listMenu {
                    RemoteSessionListMenuOverlay(request: request,
                        canDelete: !ProcessInfo.processInfo.arguments.contains("--delete-unavailable"),
                        unavailableMessage: "网络不可用，联网后可删除。",
                        cancel: { listMenu = nil }, delete: { listMenu = nil; listConfirm = true })
                }
                if listConfirm {
                    RemoteDeleteSessionDialog(isRunning: false, isSubmitting: false,
                        cancel: { listConfirm = false }, confirm: { listConfirm = false; listDeleted = true })
                }
                if listDeleted { Text("删除已提交").accessibilityIdentifier("list.delete.submitted") }
                if profile {
                    VStack {
                        LobsterNavigationBackButton { profile = false }
                        Text("我的").accessibilityIdentifier("profile.title")
                        Spacer()
                    }.frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
                }
            }
            .frame(width: ProcessInfo.processInfo.arguments.contains("--compact") ? 375 : nil)
            .frame(height: ProcessInfo.processInfo.arguments.contains("--short-drawer") ? 560 : nil)
            .lobsterDuoLayoutScope()
            .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
            .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
            .overlay(alignment: .bottomTrailing) {
                if ProcessInfo.processInfo.arguments.contains("--motion-probe") { ReduceMotionProbe() }
            }
            .onAppear {
                L10n.configure(language: .simplifiedChinese)
                if ProcessInfo.processInfo.arguments.contains("--landscape") {
                    DispatchQueue.main.async {
                        if #available(iOS 16.0, *), let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                            scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft))
                        }
                    }
                }
            }
            }
        }
    }
    private func select(_ destination: AppNavigationState.Destination) {
        navigation.select(destination)
        withAnimation(.easeOut(duration: 0.18)) { drawer = false }
    }
}

// Uses the production edge gesture and route state with a retained tappable list.
// Row taps under a completed edge swipe must never push a detail after the pop.
private struct ProfileHistoryStackHarness: View {
    @State private var navigation = AppNavigationState()
    @State private var profile = false
    @State private var hasDetail = false
    @State private var historyMotion = "waiting"
    private let canvas = Color(red: 0.18, green: 0.42, blue: 0.64)

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                page("首页", id: "stack.home") {
                    Button("我的") { withAnimation { profile = true } }
                }
                .accessibilityHidden(profile)
                if profile {
                    page("我的", id: "stack.profile") {
                        Text(historyMotion).accessibilityIdentifier("history.motion.frames")
                        Button("会话历史") {
                            historyMotion = "waiting"
                            withAnimation(.easeInOut(duration: 0.25)) { navigation.select(.history) }
                        }
                    }
                    .lobsterEdgeSwipeBack(isEnabled: !navigation.showsHistory) { profile = false }
                    .allowsHitTesting(!navigation.showsHistory)
                    .accessibilityHidden(navigation.showsHistory)
                    .zIndex(1)
                }
                if navigation.hasVisitedHistory {
                    VStack(spacing: 0) {
                        Text("会话历史").accessibilityIdentifier("stack.history").frame(height: 56)
                        List(0..<30) { index in
                            Button("历史会话 \(index)") {
                                guard navigation.destination == .history else { return }
                                hasDetail = true
                                withAnimation(.easeInOut(duration: 0.25)) { navigation.select(.conversation(.history)) }
                            }
                        }
                    }
                    .background(canvas.ignoresSafeArea())
                    .overlay(alignment: .topLeading) {
                        HistoryMotionFrameProbe(isPresented: navigation.showsHistory) { historyMotion = $0 }
                            .frame(width: 2, height: 2).allowsHitTesting(false)
                    }
                    .lobsterRetainedPush(isPresented: navigation.showsHistory,
                                         isInteractive: navigation.destination == .history,
                                         width: geometry.size.width) {
                        navigation.closeHistory()
                    }
                    .transition(.identity)
                    .allowsHitTesting(navigation.destination == .history)
                    .accessibilityHidden(navigation.destination != .history)
                    .zIndex(2)
                }
                if hasDetail {
                    page("会话详情", id: "stack.detail") { EmptyView() }
                        .lobsterEdgeSwipeBack(isEnabled: navigation.destination == .conversation(.history)) {
                            guard navigation.destination == .conversation(.history) else { return }
                            navigation.select(.history)
                        }
                        .opacity(navigation.showsConversation || (navigation.showsHistory && navigation.hasOpenedHistoryDetail) ? 1 : 0)
                    .animation(nil, value: navigation.showsConversation || (navigation.showsHistory && navigation.hasOpenedHistoryDetail))
                        .offset(x: navigation.destination == .history ? geometry.size.width : 0)
                        .allowsHitTesting(navigation.showsConversation)
                        .accessibilityHidden(!navigation.showsConversation || !navigation.showsHistory)
                        .zIndex(navigation.showsHistory ? 3 : 0)
                }
            }
            .background(canvas.ignoresSafeArea())
        }
    }

    private func page<Content: View>(_ title: String, id: String, @ViewBuilder content: () -> Content) -> some View {
        VStack {
            Text(title).accessibilityIdentifier(id).frame(height: 56)
            content()
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(canvas.ignoresSafeArea())
    }
}

private struct HistoryMotionFrameProbe: UIViewRepresentable {
    let isPresented: Bool
    let report: (String) -> Void
    func makeUIView(context: Context) -> ProbeView { ProbeView() }
    func updateUIView(_ view: ProbeView, context: Context) {
        if !view.presented && isPresented { view.ready = false; view.dragging = false; view.finished = false; view.previousX = 0 }
        view.presented = isPresented
        view.report = report
    }
    static func dismantleUIView(_ view: ProbeView, coordinator: ()) { view.link?.invalidate() }
    final class ProbeView: UIView {
        var presented = false
        var ready = false
        var dragging = false
        var finished = false
        var previousX: CGFloat = 0
        var report: ((String) -> Void)?
        var link: CADisplayLink?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            link?.invalidate()
            guard window != nil else { return }
            link = CADisplayLink(target: self, selector: #selector(sample))
            link?.add(to: .main, forMode: .common)
        }
        @objc private func sample() {
            guard let window = window, !finished else { return }
            let x = (layer.presentation() ?? layer).convert(.zero, to: window.layer.presentation() ?? window.layer).x
            if x < 2 { ready = true }
            if ready && x > 90 { dragging = true }
            guard dragging else { return }
            if x < previousX - 25 {
                finished = true
                report?("flash")
            } else if x >= window.bounds.width - 2 {
                finished = true
                report?("clean")
            }
            previousX = x
        }
    }
}

// Match production: detail stays mounted, and its back action explicitly
// animates opacity. The regular harness replaces its foreground content and
// cannot expose a frame where the retained detail snaps back over the catalog.
private struct RetainedHistoryBackHarness: View {
    @State private var showsDetail = false
    @State private var probeResult = "waiting"

    var body: some View {
        ZStack {
            VStack {
                Text("会话历史")
                Button("打开历史会话") { probeResult = "waiting"; showsDetail = true }
                Text(probeResult).accessibilityIdentifier("swipe.frames")
                Spacer()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.green.ignoresSafeArea())

            VStack {
                LobsterNavigationBackButton { back() }
                Text("任务详情")
                Spacer()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.red.ignoresSafeArea())
            .overlay(alignment: .topLeading) {
                SwipeFrameProbe(isReturning: !showsDetail) { probeResult = $0 }
                    .frame(width: 2, height: 2)
                    .allowsHitTesting(false)
            }
            .lobsterEdgeSwipeBack(isEnabled: showsDetail) { back(animated: false) }
            .opacity(showsDetail ? 1 : 0)
            .allowsHitTesting(showsDetail)
            .accessibilityHidden(!showsDetail)
        }
        .onAppear { L10n.configure(language: .simplifiedChinese) }
    }

    private func back(animated: Bool = true) {
        withAnimation(animated ? .easeOut(duration: 0.18) : nil) { showsDetail = false }
    }
}

private struct SwipeFrameProbe: UIViewRepresentable {
    let isReturning: Bool
    let report: (String) -> Void

    func makeUIView(context: Context) -> ProbeView { ProbeView() }
    func updateUIView(_ view: ProbeView, context: Context) {
        if view.isReturning && !isReturning { view.sawDrag = false; view.failed = false }
        view.isReturning = isReturning
        view.report = report
    }
    static func dismantleUIView(_ view: ProbeView, coordinator: ()) { view.displayLink?.invalidate() }

    final class ProbeView: UIView {
        var isReturning = true
        var sawDrag = false
        var failed = false
        var report: ((String) -> Void)?
        var displayLink: CADisplayLink?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            displayLink?.invalidate()
            guard window != nil else { return }
            let link = CADisplayLink(target: self, selector: #selector(sample))
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
        @objc private func sample() {
            guard let window = window else { return }
            let presented = layer.presentation() ?? layer
            let x = presented.convert(.zero, to: window.layer.presentation() ?? window.layer).x
            if !isReturning && x > 90 { sawDrag = true }
            guard isReturning, sawDrag, !failed else { return }
            var opacity: Float = 1
            var ancestor: CALayer? = presented
            while let current = ancestor {
                opacity *= current.opacity
                if current.isHidden { opacity = 0 }
                ancestor = current.superlayer
            }
            if x < 28 && opacity > 0.01 {
                failed = true
                report?("flash")
            } else if opacity <= 0.01 {
                report?("clean")
            }
        }
    }
}



struct CheckInBannerHarness: View {
    @StateObject private var store = DailyCheckInStore(user: LoginUser())
    @State private var showsBanner = true
    @State private var balanceRefreshes = 0
    @State private var loginRequests = 0
    private var guest: Bool { ProcessInfo.processInfo.arguments.contains("--guest") }
    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                if showsBanner {
                    HomeDailyCheckInBanner(user: guest ? nil : LoginUser(), sharedStore: store,
                        isActive: true, isLoginInProgress: false,
                        onLoginRequired: { loginRequests += 1 },
                        onBalanceChanged: { balanceRefreshes += 1 })
                }
                DailyCheckInView(user: LoginUser(), isActive: true,
                    onLoginRequired: { loginRequests += 1 },
                    onBalanceChanged: { balanceRefreshes += 1 }, sharedStore: store)
                Button("Toggle banner") { showsBanner.toggle() }.accessibilityIdentifier("banner.toggle")
                Text("refreshes:\(balanceRefreshes)").accessibilityIdentifier("banner.refreshes")
                Text("logins:\(loginRequests)").accessibilityIdentifier("banner.logins")
            }
            .padding(16)
            .frame(width: 375)
        }
        .background(LobsterTheme.Colors.surface)
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
        .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large-font") ? .accessibilityExtraExtraExtraLarge : .large)
    }
}

// Mirror the production selectable message surface, including its native gestures.
private struct DrawerReadOnlyMessageFixture: UIViewRepresentable {
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.text = "Conversation message. Swipe this text to open the sidebar. Long press to select and copy."
        view.font = .systemFont(ofSize: 20)
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.accessibilityIdentifier = "conversation.message"
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {}
}

// Detect inherited animation loss even when the destination is still reachable.
private struct DrawerPixelAlignmentHarness: View {
    @Environment(\.displayScale) private var displayScale
    @State private var isOpen = false
    @State private var largestPixelError: CGFloat?
    @State private var drawerActive = false
    @State private var activations = 0

    var body: some View {
        AppDrawerShell(isPresented: $isOpen, allowsOpening: true, onSettled: { presented in
            if presented && !drawerActive { activations += 1 }
            drawerActive = presented
        }) {
            GeometryReader { page in
                VStack {
                    Button("Open drawer") { isOpen = true }
                        .accessibilityIdentifier("probe.open")
                        .accessibilityValue(Text(verbatim: activityStatus))
                    Button("Reverse opening") {
                        isOpen = true
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { isOpen = false }
                    }
                    .accessibilityIdentifier("probe.reverse")
                }
                .onChange(of: page.frame(in: .named("drawer")).minX) { offset in
                    guard offset > 0 else { return }
                    let pixels = offset * displayScale
                    largestPixelError = max(largestPixelError ?? 0, abs(pixels - pixels.rounded()))
                }
            }
        } drawer: {
            VStack {
                Text(largestPixelError.map { $0 < 0.001 ? "aligned" : "fractional" } ?? "waiting")
                    .accessibilityIdentifier("probe.pageAlignment")
                Button("Close drawer") { isOpen = false }
                    .accessibilityIdentifier("probe.close")
                    .accessibilityValue(Text(verbatim: activityStatus))
            }
        }
        // The open distance (78% of 320 points) is fractional on both 2x and 3x screens.
        .frame(width: 320)
        .coordinateSpace(name: "drawer")
    }

    private var activityStatus: String {
        "\(drawerActive ? "active" : "idle") \(activations)"
    }
}

private struct DrawerChildAnimationHarness: View {
    @State private var drawer = false
    @State private var moved = false
    @State private var sampled = false
    var body: some View {
        AppDrawerShell(isPresented: $drawer, allowsOpening: true) {
            VStack {
                Button("Animate child page") {
                    withAnimation(.linear(duration: 0.6)) { moved.toggle() }
                }.accessibilityIdentifier("child.animate")
                Text(sampled ? "animated" : "pending").accessibilityIdentifier("child.motion")
                ChildAnimationProbe(started: moved, report: { sampled = true })
                    .frame(width: 20, height: 20)
                    .offset(x: moved ? 200 : 0)
                Spacer()
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        } drawer: { Text("Drawer") }
    }
}
struct ChildAnimationProbe: UIViewRepresentable {
    let started: Bool
    var enteringPage = false
    let report: () -> Void
    func makeUIView(context: Context) -> Probe {
        let view = Probe()
        view.enteringPage = enteringPage
        return view
    }
    func updateUIView(_ view: Probe, context: Context) { view.started = started; view.report = report }
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.link?.invalidate() }
    final class Probe: UIView {
        var started = false
        var enteringPage = false
        var reported = false
        var baseline: CGFloat?
        var report: (() -> Void)?
        var link: CADisplayLink?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            link?.invalidate()
            guard window != nil else { return }
            link = CADisplayLink(target: self, selector: #selector(sample))
            link?.add(to: .main, forMode: .common)
        }
        @objc func sample() {
            guard let window, !reported else { return }
            let x = (layer.presentation() ?? layer).convert(.zero, to: window.layer.presentation() ?? window.layer).x
            if !started { baseline = x }
            let origin = enteringPage ? layer.convert(.zero, to: window.layer).x : baseline
            let distance = enteringPage ? window.bounds.width : 200
            if started, let origin, x > origin + 5, x < origin + distance - 5 {
                reported = true
                report?()
            }
        }
    }
}

private struct ListMenuEdgeHarness: View {
    @State private var menu: RemoteSessionListMenuRequest?
    private let session = RemoteSessionSummary(sessionId: "edge", title: "屏幕底部的任务")
    private var label: some View {
        Text(session.title).font(.body).foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(16).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
    }
    var body: some View {
        ZStack {
            VStack {
                Spacer()
                Button(action: {}) { label }
                    .buttonStyle(RemoteSessionListButtonStyle(target: .computer(session), preview: AnyView(label)))
                    .accessibilityIdentifier("edge.row")
            }.padding(16)
                .environment(\.presentSessionListMenu, { menu = $0 })
                .environment(\.sessionListMenuSelection, menu?.target.selectionID)
                .disabled(menu != nil).accessibilityHidden(menu != nil)
            if let request = menu {
                RemoteSessionListMenuOverlay(request: request, canDelete: true, unavailableMessage: nil,
                    cancel: { menu = nil }, delete: { menu = nil })
            }
        }
        .background(LobsterTheme.Colors.canvas.ignoresSafeArea())
        .preferredColorScheme(.dark)
    }
}
