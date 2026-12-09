import SwiftUI

enum L10n { static func source(_ text: String) -> String { text } }

// Match production's UIKit scene + UIHostingController lifecycle, not SwiftUI App.
@main final class ActivityReviewApp: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Review", sessionRole: session.role)
        configuration.delegateClass = ReviewSceneDelegate.self
        return configuration
    }
}
final class ReviewSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: Review())
        window.makeKeyAndVisible()
        self.window = window
    }
}

struct Review: View {
    @State private var phase: RemoteAgentActivityPhase = {
        let arguments = ProcessInfo.processInfo.arguments
        guard let index = arguments.firstIndex(of: "--phase"), arguments.indices.contains(index + 1)
        else { return .executing }
        return RemoteAgentActivityPhase(rawValue: arguments[index + 1]) ?? .executing
    }()
    @State private var revision = 0
    private let streamTimer = Timer.publish(every: 0.1, on: .main, in: .common).autoconnect()
    @State private var runID = "preview"
    @Environment(\.scenePhase) private var hostingPhase
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var dark = ProcessInfo.processInfo.arguments.contains("--dark")
    @State private var large = ProcessInfo.processInfo.arguments.contains("--large")
    var body: some View {
        VStack(spacing: 16) {
            HStack(alignment: .top) {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
                Spacer()
                VStack(spacing: -2) {
                    RemoteAgentActivityAvatar(icon: nil, isMainAgent: true,
                        snapshot: .init(runID: runID, phase: phase), isVisible: true)
                    Text("帮我整理本周项目进展")
                        .font(.caption).lineLimit(1)
                        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 4)
                        .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                }
                Spacer()
                Image(systemName: "ellipsis").frame(width: 44, height: 44)
            }
            Text(phase.label).accessibilityIdentifier("phase")
            Text("Hosting scene: \(String(describing: hostingPhase)); stream \(revision)").font(.caption)
            Text("任务过程预览").font(.title2.bold())
            Text("顶部头像保持静止；仅待确认、失败与刚完成显示轻量角标。")
                .foregroundColor(LobsterTheme.Colors.processText)
            HStack {
                ForEach([RemoteAgentActivityPhase.thinking, .executing, .waiting, .failed], id: \.self) { value in
                    VStack {
                        RemoteAgentActivityAvatar(icon: value == .thinking ? "agent-avatar-svg_brain" : (value == .executing ? "agent-avatar-svg_code" : "agent-avatar-svg_experiment"), isMainAgent: false,
                            snapshot: .init(runID: value.rawValue, phase: value), isVisible: true)
                        Text(value.label).font(.caption)
                    }.frame(maxWidth: .infinity)
                }
            }
            Toggle("深色", isOn: $dark)
            Text(reduced ? "减少动态效果：开启" : "减少动态效果：关闭")
            Toggle("最大辅助字号", isOn: $large)
            ScrollView {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())]) {
                    ForEach([RemoteAgentActivityPhase.idle, .queued, .thinking, .executing, .responding,
                             .waiting, .stopping, .succeeded, .failed, .cancelled], id: \.self) { value in
                        Button(value.label) { phase = value }
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(RoundedRectangle(cornerRadius: 10).fill(LobsterTheme.Colors.elevatedSurface))
                            .accessibilityIdentifier(value.rawValue)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .onReceive(streamTimer) { _ in
            if ProcessInfo.processInfo.arguments.contains("--streaming") { revision += 1 }
        }
        .preferredColorScheme(dark ? .dark : .light)
        .environment(\.sizeCategory, large ? .accessibilityExtraExtraExtraLarge : .large)
    }
}
