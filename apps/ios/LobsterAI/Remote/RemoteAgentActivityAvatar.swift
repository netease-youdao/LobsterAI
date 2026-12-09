import SwiftUI

/// Presentation only: callers supply evidence from the current turn, never old tools.
enum RemoteAgentActivityPhase: String, Equatable {
    case idle, queued, thinking, executing, responding, waiting, stopping, succeeded, failed, interrupted, cancelled

    var isMoving: Bool { [.queued, .thinking, .executing, .responding].contains(self) }
    var isInFlight: Bool { isMoving || self == .waiting || self == .stopping }
    var label: String {
        switch self {
        case .idle: return L10n.source("就绪")
        case .queued: return L10n.source("等待执行")
        case .thinking: return L10n.source("思考中…")
        case .executing: return L10n.source("执行中…")
        case .responding: return L10n.source("正在回复")
        case .waiting: return L10n.source("等待同步或确认")
        case .stopping: return L10n.source("正在停止")
        case .succeeded: return L10n.source("已完成")
        case .failed: return L10n.source("执行失败")
        case .interrupted: return L10n.source("已中断")
        case .cancelled: return L10n.source("已停止")
        }
    }

    static func resolve(status: String?, pendingProjection: Bool, interrupted: Bool,
                        latestBlock: String?, toolStatuses: [String], streaming: Bool) -> Self {
        // A new submitted command can coexist with the previous run's terminal state.
        if pendingProjection { return interrupted ? .waiting : .queued }
        switch status {
        case "succeeded": return .succeeded
        case "failed", "timed_out": return .failed
        case "interrupted": return .interrupted
        case "cancelled": return .cancelled
        case "cancelling": return .stopping
        default: break
        }
        let active = ["starting", "queued", "running"].contains(status ?? "") || streaming
        if status == "reconciling" || (interrupted && active) { return .waiting }
        if ["waiting_user", "waiting_approval", "waiting_local"].contains(status ?? "") { return .waiting }
        guard active else { return .idle }
        if toolStatuses.contains(where: { ["waiting_user", "waiting_approval"].contains($0) }) { return .waiting }
        if ["starting", "queued"].contains(status ?? "") { return .queued }
        // Fresh streamed thought is stronger evidence than a lagging tool projection.
        if latestBlock == "thinking" && streaming { return .thinking }
        if toolStatuses.contains(where: { ["pending", "queued", "starting", "running"].contains($0) }) { return .executing }
        if latestBlock == "thinking" { return .thinking }
        if latestBlock == "text" && streaming { return .responding }
        return .executing
    }
}

struct RemoteAgentActivitySnapshot: Equatable {
    let runID: String?
    let phase: RemoteAgentActivityPhase
    var detailLabel: String? = nil

    func headerSubtitle(completedHighlight: Bool, idleFallback: String) -> String {
        let trimmedDetail = detailLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
        let semanticDetail = (trimmedDetail?.isEmpty == false) ? trimmedDetail : nil
        switch phase {
        case .idle, .cancelled:
            return idleFallback
        case .succeeded:
            return completedHighlight ? phase.label : idleFallback
        case .failed, .interrupted:
            return phase.label
        case .queued, .thinking, .executing, .responding, .waiting, .stopping:
            return semanticDetail ?? phase.label
        }
    }
}

/// Tracks an observed run so opening history or switching tasks cannot celebrate old work.
struct RemoteAgentActivityTransition {
    private(set) var previous: RemoteAgentActivitySnapshot?
    private var observedRunID: String?

    mutating func update(_ next: RemoteAgentActivitySnapshot) -> (start: Bool, complete: Bool) {
        let start = next.phase.isMoving && previous != nil
            && (previous?.phase.isInFlight != true
                || (previous?.runID != nil && next.runID != nil && previous?.runID != next.runID))
        let complete = next.phase == .succeeded && next.runID != nil
            && next.runID == observedRunID && previous?.phase != .succeeded
        if next.phase.isInFlight { observedRunID = next.runID }
        else if !next.phase.isInFlight { observedRunID = nil }
        previous = next
        return (start, complete)
    }
}

/// Calm header avatar for Desktop conversations: keeps the agent icon completely static
/// during active runs so it never competes with the reading stream, reserving compact
/// corner micro-badges for attention-needed, failure, and live-observed completion states.
struct RemoteAgentActivityAvatar: View {
    let icon: String?
    let isMainAgent: Bool
    let snapshot: RemoteAgentActivitySnapshot
    let isVisible: Bool
    var size: CGFloat = 28
    var onCompletionHighlightChange: ((Bool) -> Void)? = nil

    var body: some View {
        ConversationActivityAvatarBadge(
            snapshot: snapshot,
            isVisible: isVisible,
            size: size,
            onCompletionHighlightChange: onCompletionHighlightChange
        ) {
            AgentAvatarIcon(icon: icon, size: size, isMainAgent: isMainAgent)
        }
    }
}

enum ConversationHeaderBadgeStyle: Equatable {
    case attention
    case failed
    case completed

    var symbol: String {
        switch self {
        case .attention: return "pause.fill"
        case .failed: return "exclamationmark"
        case .completed: return "checkmark"
        }
    }

    var tint: Color {
        switch self {
        case .attention: return LobsterTheme.Colors.catalogWarning
        case .failed: return LobsterTheme.Colors.shareError
        case .completed: return LobsterTheme.Colors.statusOnline
        }
    }
}

/// Wraps a calm static header avatar (Desktop Agent or Cloud icon) and surfaces a small
/// corner micro-badge only when human attention, failure, or live completion occurs.
struct ConversationActivityAvatarBadge<Avatar: View>: View {
    let snapshot: RemoteAgentActivitySnapshot
    let isVisible: Bool
    var size: CGFloat = 28
    var onCompletionHighlightChange: ((Bool) -> Void)? = nil
    @ViewBuilder let avatar: () -> Avatar

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    // Production uses a UIKit SceneDelegate + UIHostingController. Its SwiftUI
    // scenePhase can remain .background even while this window is foreground.
    // Observe UIKit lifecycle directly (the app supports a single window scene).
    @State private var applicationActive = UIApplication.shared.applicationState == .active
    @State private var transition = RemoteAgentActivityTransition()
    @State private var showingCompleted = false

    private var phase: RemoteAgentActivityPhase { snapshot.phase }

    private var badgeStyle: ConversationHeaderBadgeStyle? {
        if showingCompleted && phase == .succeeded { return .completed }
        if phase == .failed { return .failed }
        if phase == .waiting { return .attention }
        return nil
    }

    var body: some View {
        avatar()
            .frame(width: size, height: size)
            .overlay(alignment: .bottomTrailing) {
                if let style = badgeStyle {
                    let badgeSize = max(12, round(size * 0.46))
                    Image(systemName: style.symbol)
                        .font(.system(size: max(6.5, badgeSize * 0.54), weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: badgeSize, height: badgeSize)
                        .background(Circle().fill(style.tint))
                        .overlay(Circle().stroke(LobsterTheme.Colors.elevatedSurface, lineWidth: 1.5))
                        .offset(x: 2, y: 2)
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: badgeStyle)
            .accessibilityHidden(true)
            .task(id: "\(snapshot.runID ?? "none"):\(phase.rawValue):\(isVisible):\(applicationActive)") {
                guard isVisible, applicationActive else { resetPresentation(); return }
                let event = transition.update(snapshot)
                let shouldCelebrate = event.complete && isVisible && applicationActive
                setCompletedHighlight(shouldCelebrate, animated: !reduceMotion)
                if shouldCelebrate {
                    do { try await Task.sleep(nanoseconds: 1_200_000_000) } catch { return }
                    guard !Task.isCancelled else { return }
                    setCompletedHighlight(false, animated: !reduceMotion)
                }
            }
            .onChange(of: isVisible) { visible in
                if !visible { resetPresentation() }
            }
            .onAppear {
                applicationActive = UIApplication.shared.applicationState == .active
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                applicationActive = true
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
                applicationActive = false
                resetPresentation()
            }
            .onDisappear { resetPresentation() }
    }

    private func setCompletedHighlight(_ active: Bool, animated: Bool) {
        guard showingCompleted != active else { return }
        if animated {
            withAnimation(.easeOut(duration: active ? 0.22 : 0.25)) {
                showingCompleted = active
            }
        } else {
            showingCompleted = active
        }
        onCompletionHighlightChange?(active)
    }

    private func resetPresentation() {
        if showingCompleted {
            showingCompleted = false
            onCompletionHighlightChange?(false)
        }
        transition = RemoteAgentActivityTransition()
    }
}
