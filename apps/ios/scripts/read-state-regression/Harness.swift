import SwiftUI

// Use production drawer, history row and theme; replace only external data/services.
struct LoginUser { let maskedDisplayName = "测试用户" }
struct Membership { let active = false; let localizedPlanName: String? = nil }
struct Entitlements { let membership = Membership() }
final class AppleIAPCoordinator: ObservableObject {
    static let shared = AppleIAPCoordinator()
    @Published var entitlements: Entitlements? = nil
}
struct RemoteDesktopDevice { let displayName = "我的电脑"; let connectionStatus = "online" }
struct Run { let status = "succeeded" }
struct Agent { let name = "默认助手" }
struct RemoteSessionSummary: Identifiable {
    let sessionId: String
    let title: String
    let deviceId = "d1"
    let deviceName = "我的电脑"
    let deviceHostName: String? = nil
    let preview = "任务已完成，可以查看生成的结果。"
    let localStatus = "completed"
    let updatedAt = "2026-10-27T00:00:00Z"
    let run: Run? = Run()
    let agent: Agent? = Agent()
    var id: String { sessionId }
    var statusPresentation: RemoteSessionStatusPresentation? { run.map { .run($0.status) } }
}
enum RemoteSessionLabels {
    static func time(_ value: String) -> String { "5 分钟前" }
}
enum AppAnalytics {
    static func record(_ action: RLogAction, _ fields: [RLogField: String] = [:]) {}
}

@main struct ReadReviewApp: App {
    @State private var unread: Set<String> = ["1", "3"]
    private let args = ProcessInfo.processInfo.arguments
    private let sessions = (1...5).map { RemoteSessionSummary(sessionId: "\($0)", title: $0 == 1 ? "北京明日天气与出行建议" : "整理项目资料与任务总结 \($0)") }
    var body: some Scene {
        WindowGroup {
            Group {
                if args.contains("--drawer") {
                    AppDrawer(content: .empty, device: RemoteDesktopDevice(), openDevices: {}, currentUser: LoginUser(),
                              isLoginInProgress: false, loginErrorMessage: nil, remoteSessions: sessions,
                              completedUnreadSessionIDs: unread, hasMoreRemoteSessions: true,
                              isLoadingRemoteSessions: false, remoteSessionsError: nil,
                              selectedMenuID: nil, selectedSessionID: nil, selection: { _ in },
                              loadMoreRemoteSessions: {}, openRemoteSession: { unread.remove($0.sessionId) }, accountAction: {})
                } else {
                    ScrollView {
                        VStack {
                            Text("会话历史").font(.headline).padding()
                            ForEach(sessions) { session in
                                Button { unread.remove(session.sessionId) } label: {
                                    RemoteSessionRow(session: session, isCompletedUnread: unread.contains(session.sessionId), connectionStatus: "online")
                                }
                                .buttonStyle(.plain)
                                .background(LobsterTheme.Colors.elevatedSurface)
                                .cornerRadius(8)
                                .accessibilityIdentifier("history.\(session.sessionId)")
                            }
                        }.padding(16)
                    }
                }
            }
            .frame(width: args.contains("--compact") ? 375 : nil)
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
            .environment(\.sizeCategory, args.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
            .preferredColorScheme(args.contains("--dark") ? .dark : .light)
            .onAppear { L10n.configure(language: .simplifiedChinese) }
        }
    }
}
