import SwiftUI

// Resource-bundle lookup only; Markdown is not rendered in this fixture.
final class DownView: NSObject {}

struct Down {
    struct Options { static let safe = Options() }
    let markdownString: String
    func toHTML(_ options: Options) throws -> String {
        guard ProcessInfo.processInfo.arguments.contains("--drawer-markdown") else {
            throw NSError(domain: "unused-in-sync-review", code: 1)
        }
        return "<p>" + markdownString + "</p>"
    }
}
final class ToastView {
    static let appearance = { ToastView() }
    var backgroundColor: UIColor?
    var textColor: UIColor?
}
struct Toast { let text: String; let duration: Double; func show() {} }

struct SyncReviewRoot: View {
    @StateObject private var model: RemoteSessionsViewModel
    @StateObject private var homeModel = HomeViewModel(provider: MockHomeContentProvider())
    @StateObject private var cloud = CloudWorkspace()
    @State private var newTaskGeneration = 0
    @State private var drawerMotion = "pending"
    @State private var enteredConversation = false
    @State private var drawer = false
    @State private var drawerBlocked = false
    @State private var attachments: [HomeAttachment] = []
    @State private var listMenu: RemoteSessionListMenuRequest?
    @State private var openedListSession = ""
    private let args = ProcessInfo.processInfo.arguments
    init() {
        _enteredConversation = State(initialValue: !ProcessInfo.processInfo.arguments.contains("--drawer-route"))
        L10n.configure(language: .simplifiedChinese)
        let value = RemoteSessionsViewModel()
        if !ProcessInfo.processInfo.arguments.contains("--cloud-sharing") {
            value.seedSyncReview(failed: ProcessInfo.processInfo.arguments.contains("--failure"))
        }
        _model = StateObject(wrappedValue: value)
    }
    var body: some View {
        Group {
            if let flag = args.firstIndex(of: "--cloud-sharing"), args.indices.contains(flag + 1) {
                ZStack {
                    HomeView(viewModel: homeModel, remoteSessionsViewModel: model, newTaskGeneration: 0,
                        openDrawer: {}, openDevices: {}, isLoggedIn: true)
                    if cloud.hasPendingTurn { Text("已提交").accessibilityIdentifier("review.submitted") }
                    CloudSharingPresenter(cloud: cloud, entryVisible: cloud.isCloud)
                }
                .onAppear { cloud.seedCloudSharingReview(key: args[flag + 1]) }
            } else if args.contains("--home-banner") {
                HomeView(viewModel: homeModel, remoteSessionsViewModel: model,
                         newTaskGeneration: newTaskGeneration, openDrawer: {}, openDevices: {},
                         dailyCheckInBanner: HomeDailyCheckInBanner(
                            user: nil, isActive: true, isLoginInProgress: false,
                            onLoginRequired: {}, onBalanceChanged: {}))
                .overlay(alignment: .topTrailing) {
                    if args.contains("--permission-delayed") {
                        Button("Sync") { model.seedSyncReview(failed: false, defaultArrived: true) }
                            .accessibilityIdentifier("review.syncPermission")
                    } else if args.contains("--permission-reset") {
                        Button("New") { newTaskGeneration += 1 }.accessibilityIdentifier("review.newTask")
                    }
                }
            } else if args.contains("--agent-management") {
                agentManagementFixture
            } else if args.contains("--drawer") {
                AppDrawerShell(isPresented: $drawer, allowsOpening: !drawerBlocked) {
                    GeometryReader { geometry in
                        ZStack {
                            HomeView(viewModel: homeModel, remoteSessionsViewModel: model,
                                     newTaskGeneration: 0, openDrawer: { drawer = true }, openDevices: {})
                                .opacity(enteredConversation ? 0 : 1)
                                .disabled(enteredConversation)
                                .allowsHitTesting(!enteredConversation)
                                .accessibilityHidden(enteredConversation)
                            if enteredConversation || !args.contains("--drawer-route") {
                                RemoteWorkspaceSessionView(viewModel: model, session: model.sessions[0], attachments: $attachments,
                                    leadingAction: { drawer = true }, swipeBackAction: {}, showsDrawerButton: true, isActive: true)
                                    .id(model.sessions[0].sessionId)
                                    .animation(nil, value: enteredConversation)
                                    .transition(.opacity)
                            }
                        }.background(LobsterTheme.Colors.surface.ignoresSafeArea())
                    }
                    .overlay(alignment: .leading) {
                        if args.contains("--drawer-chrome-probe") {
                            Color.red.frame(width: 3).allowsHitTesting(false)
                        }
                    }
                    .background(DrawerReturnMotionProbe(open: drawer) { drawerMotion = $0 })
                } drawer: {
                    VStack {
                        Text("会话侧栏").accessibilityIdentifier("review.drawer")
                        Button("打开会话") {
                            withAnimation(nil) {
                                if args.contains("--drawer-switch") { model.switchDrawerReviewSession() }
                                enteredConversation = true
                            }
                            withAnimation(.easeOut(duration: 0.18)) { drawer = false }
                        }.accessibilityIdentifier("review.openSession")
                        if args.contains("--drawer-switch") {
                            Button("当前会话") { drawer = false }
                                .accessibilityIdentifier("review.currentSession")
                        }
                        Spacer()
                    }.frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background((args.contains("--drawer-chrome-probe") ? Color.cyan : LobsterTheme.Colors.canvas).ignoresSafeArea())
                }
                .onPreferenceChange(AppDrawerOpeningDisabledKey.self) { drawerBlocked = $0 }
            } else if args.contains("--catalog-menu") {
                ZStack {
                    RemoteSessionsView(viewModel: model, back: {}, openSession: { session in
                        guard listMenu == nil else { return }
                        openedListSession = session.sessionId
                    }, isActive: true)
                    .environment(\.presentSessionListMenu, { listMenu = $0 })
                    .environment(\.sessionListMenuSelection, listMenu?.target.selectionID)
                    .disabled(listMenu != nil).allowsHitTesting(listMenu == nil)
                    .accessibilityHidden(listMenu != nil)
                    if let request = listMenu {
                        RemoteSessionListMenuOverlay(request: request, canDelete: true, unavailableMessage: nil,
                            cancel: { listMenu = nil }, delete: { listMenu = nil })
                    }
                }
                .overlay(alignment: .bottom) {
                    Text(openedListSession).accessibilityIdentifier("review.openedListSession")
                }
            } else if args.contains("--catalog") {
                ScrollView {
                    VStack(spacing: 12) {
                        ForEach(model.sessions) { session in
                            RemoteSessionRow(session: session, connectionStatus: "online")
                                .background(LobsterTheme.Colors.elevatedSurface)
                                .overlay(RoundedRectangle(cornerRadius: 16)
                                    .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75))
                                .clipShape(RoundedRectangle(cornerRadius: 16))
                                .shadow(color: Color.black.opacity(0.025), radius: 5, x: 0, y: 2)
                        }
                    }.padding(16)
                }
            } else {
                VStack(spacing: 0) {
                    if args.contains("--reply-footer") {
                        Button("完成测试任务") { model.setReplyFooterReview(completed: true) }
                    }
                    if args.contains("--permission-lag") {
                        HStack {
                            Button("回执") { model.applyPermissionReceiptForReview() }.accessibilityIdentifier("review.receipt")
                            Button("新快照") { model.applyNewPermissionSnapshotForReview() }.accessibilityIdentifier("review.snapshot")
                        }
                    }
                    if args.contains("--status-transition") {
                        HStack {
                            Button("接收确认详情") { model.setBodyStatusReview("waiting_approval", withApproval: true) }
                            Button("任务结束") { model.setBodyStatusReview("succeeded") }
                        }
                    }
                    RemoteWorkspaceSessionView(viewModel: model, session: model.sessions[0], attachments: $attachments,
                        leadingAction: {}, swipeBackAction: {}, showsDrawerButton: false, isActive: true)
                }
            }
        }
            .overlay(alignment: .bottomTrailing) {
                if args.contains("--drawer-route") {
                    Text(drawerMotion).accessibilityIdentifier("review.drawerMotion")
                }
            }
            .frame(width: args.contains("--compact") ? 375 : nil)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
            .environmentObject(cloud)
            .environment(\.sizeCategory, args.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
            .preferredColorScheme(args.contains("--dark") ? .dark : .light)
            .onAppear {
                // Request scene geometry as well as the simulated device rotation;
                // some simulator runtimes do not deliver sensor rotation to scenes.
                if args.contains("--landscape"), #available(iOS 16.0, *) {
                    DispatchQueue.main.async {
                        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene else { return }
                        scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft))
                    }
                }
            }
    }

    private var agentManagementFixture: some View {
        let device = model.selectedCreateDevice
        let catalog = device.flatMap { model.agentCatalogs[$0.deviceId] }
        let groups = (catalog?.items ?? []).map { agent in
            DrawerAgentGroup(id: agent.agentId, name: agent.displayName, icon: agent.icon, canCreate: agent.canCreate,
                sessions: [], hasMore: false, isLoading: false, error: nil, isDefault: agent.agentId == catalog?.defaultAgentId)
        }
        return AppDrawerShell(isPresented: $drawer, allowsOpening: true) {
            HomeView(viewModel: homeModel, remoteSessionsViewModel: model, newTaskGeneration: 0,
                openDrawer: { drawer = true }, openDevices: {}, isLoggedIn: true)
        } drawer: {
            AppDrawer(content: .empty, device: device, openDevices: {},
                currentUser: LoginUser(userID: "review-user", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil),
                isLoginInProgress: false, loginErrorMessage: nil, remoteSessions: [], hasMoreRemoteSessions: false,
                isLoadingRemoteSessions: false, remoteSessionsError: nil, selectedMenuID: nil, selectedSessionID: nil,
                selection: { _ in }, loadMoreRemoteSessions: {}, openRemoteSession: { _ in }, accountAction: {},
                agentGroups: groups, remoteSessionsViewModel: model)
        }
    }
}

private struct DrawerReturnMotionProbe: UIViewRepresentable {
    let open: Bool
    let report: (String) -> Void
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ view: Probe, context: Context) { view.open = open; view.report = report }
    static func dismantleUIView(_ view: Probe, coordinator: ()) { view.link?.invalidate() }
    final class Probe: UIView {
        var open = false
        var ready = false
        var finished = false
        var openedX: CGFloat = 0
        var report: ((String) -> Void)?
        var link: CADisplayLink?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            link?.invalidate()
            guard window != nil else { return }
            link = CADisplayLink(target: self, selector: #selector(sample))
            link?.add(to: .main, forMode: .common)
        }
        @objc func sample() {
            guard let window, !finished else { return }
            let x = (layer.presentation() ?? layer).convert(.zero, to: window.layer.presentation() ?? window.layer).x
            if open && x > 100 { ready = true; openedX = x }
            if !open && ready && x > 5 && x < openedX - 5 {
                finished = true
                report?("animated")
            }
        }
    }
}
