import SwiftUI

// Only branding/localization dependencies are substituted. The indicator and
// its status presentation are copied unmodified from production by run.py.
enum LobsterTypography {
    case secondaryBody
}
enum LobsterTheme {
    enum Colors {
        static let accent = Color.blue
        static let activityIndicatorDot = Color.blue
        static let secondaryText = Color.secondary
        static let tertiaryText = Color.secondary
    }
}
enum L10n {
    static func source(_ key: String, _ args: CVarArg...) -> String { String(format: key, arguments: args) }
    static func text(_ key: String) -> String { key }
}
enum RemoteActivityPresentation {
    static func resolvedIndicatorLabel(
        statusOverride: String? = nil,
        liveStatusLabel: String? = nil,
        hasContent: Bool = false,
        awaitingRunStart: Bool = false,
        awaitingRunStartLabel: String = "",
        elapsedSinceStart: TimeInterval = 0,
        silenceDuration: TimeInterval = 0,
        phaseElapsed: TimeInterval = 0,
        enablesLongWaitHint: Bool = true,
        allowsPhaseRotation: Bool = true
    ) -> String {
        statusOverride ?? liveStatusLabel ?? L10n.source("正在处理")
    }
}
struct LobsterActivityDot: View {
    var color: Color = LobsterTheme.Colors.activityIndicatorDot
    var size: CGFloat = 8
    var isActive = true
    var body: some View { Circle().fill(color).frame(width: size, height: size).accessibilityHidden(true) }
}
struct LobsterShimmerText: View {
    let text: String
    var font: LobsterTypography = .secondaryBody
    var isActive = true
    var body: some View { Text(verbatim: text).font(.subheadline).foregroundColor(LobsterTheme.Colors.secondaryText) }
}
extension View {
    func lobsterFont(_ style: LobsterTypography) -> some View { font(.subheadline) }
    func lobsterFont(size: CGFloat, design: Font.Design = .default) -> some View {
        font(.system(size: size, design: design))
    }
}

final class MessageTraffic: ObservableObject {
    @Published var revision = 0
    private var timer: Timer?
    func start() {
        guard timer == nil else { return }
        let timer = Timer(timeInterval: 0.04, repeats: true) { [weak self] _ in self?.revision += 1 }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }
    deinit { timer?.invalidate() }
}

struct TimingHarness: View {
    @StateObject private var traffic = MessageTraffic()
    @State private var finished = false
    @State private var row = 0
    var body: some View {
        VStack(spacing: 20) {
            Text("Message revision \(traffic.revision)").accessibilityIdentifier("revision")
            if !finished {
                RemoteActiveProcessIndicator().id(row)
            } else {
                Text("Completed").accessibilityIdentifier("completed")
            }
            Button("Stream") { traffic.start() }
            Button("Reconnect") { row += 1 }
            Button("Complete") { finished = true }
            Button("New run") { row += 1; finished = false }
        }.padding()
    }
}

@main struct TimingReviewApp: App {
    var body: some Scene { WindowGroup { TimingHarness() } }
}
