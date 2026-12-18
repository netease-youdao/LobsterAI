import SwiftUI
import UIKit

/// Desktop's active-turn status line. The phase clock measures silence, while the
/// elapsed counter follows the turn timestamp across view remounts.
struct RemoteActiveProcessIndicator: View {
    var label: String?
    var statusOverride: String?
    var hasContent: Bool
    var animating: Bool
    var rotatesThinkingPhases: Bool
    var awaitingRunStart: Bool
    var awaitingRunStartLabel: String
    var enablesLongWaitHint: Bool
    var progressFingerprint: String

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var firstLineHeight: CGFloat = 20
    @State private var startAnchor = Date()
    @State private var phaseAnchor = Date()
    @State private var silenceAnchor = Date()
    @State private var applicationActive = UIApplication.shared.applicationState == .active

    init(
        label: String = L10n.source("正在处理"),
        animating: Bool = true
    ) {
        self.label = label
        self.statusOverride = nil
        self.hasContent = true
        self.animating = animating
        self.rotatesThinkingPhases = false
        self.awaitingRunStart = false
        self.awaitingRunStartLabel = L10n.text("remote.activity.waitEngineReady")
        self.enablesLongWaitHint = false
        self.progressFingerprint = ""
    }

    init(
        label: String = L10n.source("正在处理"),
        waitingForFirstOutput: Bool,
        startedAt: Date? = nil
    ) {
        self.label = waitingForFirstOutput ? nil : label
        self.statusOverride = nil
        self.hasContent = !waitingForFirstOutput
        self.animating = true
        self.rotatesThinkingPhases = waitingForFirstOutput
        self.awaitingRunStart = false
        self.awaitingRunStartLabel = L10n.text("remote.activity.waitEngineReady")
        self.enablesLongWaitHint = waitingForFirstOutput
        self.progressFingerprint = ""
        if let startedAt {
            _startAnchor = State(initialValue: startedAt)
            _phaseAnchor = State(initialValue: startedAt)
            _silenceAnchor = State(initialValue: startedAt)
        }
    }

    init(
        statusOverride: String? = nil,
        liveStatusLabel: String? = nil,
        hasContent: Bool = false,
        animating: Bool = true,
        rotatesThinkingPhases: Bool = true,
        awaitingRunStart: Bool = false,
        awaitingRunStartLabel: String = L10n.text("remote.activity.waitEngineReady"),
        enablesLongWaitHint: Bool = true,
        progressFingerprint: String
    ) {
        self.label = liveStatusLabel
        self.statusOverride = statusOverride
        self.hasContent = hasContent
        self.animating = animating
        self.rotatesThinkingPhases = rotatesThinkingPhases
        self.awaitingRunStart = awaitingRunStart
        self.awaitingRunStartLabel = awaitingRunStartLabel
        self.enablesLongWaitHint = enablesLongWaitHint
        self.progressFingerprint = progressFingerprint
    }

    private var hasExplicitOverride: Bool {
        statusOverride?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }

    private var hasLiveStepLabel: Bool {
        label?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }

    private var needsTimedState: Bool {
        guard animating, applicationActive, !hasExplicitOverride else { return false }
        if awaitingRunStart { return true }
        if !hasLiveStepLabel && ((rotatesThinkingPhases && !hasContent && !reduceMotion) || enablesLongWaitHint) {
            return true
        }
        return false
    }

    var body: some View {
        Group {
            if needsTimedState {
                TimelineView(.periodic(from: startAnchor, by: 0.2)) { context in
                    row(text: resolvedText(at: context.date))
                }
            } else {
                row(text: resolvedText(at: Date()))
            }
        }
        .onChange(of: progressFingerprint) { _ in
            silenceAnchor = Date()
        }
        .onChange(of: statusOverride) { next in
            if next?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false {
                phaseAnchor = Date()
            }
        }
        .onChange(of: awaitingRunStart) { waiting in
            if !waiting {
                phaseAnchor = Date()
            }
        }
        .onChange(of: rotatesThinkingPhases) { rotating in
            if rotating {
                phaseAnchor = Date()
            }
        }
        .onChange(of: animating) { active in
            if active {
                let now = Date()
                startAnchor = now
                phaseAnchor = now
                silenceAnchor = now
            }
        }
        .onAppear {
            applicationActive = UIApplication.shared.applicationState == .active
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            applicationActive = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            applicationActive = false
        }
    }

    private func resolvedText(at now: Date) -> String {
        let elapsedSinceStart = max(0, now.timeIntervalSince(startAnchor))
        let silenceDuration = max(0, now.timeIntervalSince(silenceAnchor))
        let phaseElapsed = max(0, now.timeIntervalSince(phaseAnchor))
        return RemoteActivityPresentation.resolvedIndicatorLabel(
            statusOverride: statusOverride,
            liveStatusLabel: label,
            hasContent: hasContent,
            awaitingRunStart: awaitingRunStart,
            awaitingRunStartLabel: awaitingRunStartLabel,
            elapsedSinceStart: elapsedSinceStart,
            silenceDuration: silenceDuration,
            phaseElapsed: phaseElapsed,
            enablesLongWaitHint: animating && enablesLongWaitHint,
            allowsPhaseRotation: animating && rotatesThinkingPhases && !reduceMotion
        )
    }

    private func row(text: String) -> some View {
        HStack(alignment: .center, spacing: 8) {
            if animating {
                LobsterActivityDot(
                    color: LobsterTheme.Colors.activityIndicatorDot,
                    size: 8,
                    isActive: applicationActive
                )
                .frame(height: firstLineHeight)
            }
            ZStack(alignment: .leading) {
                Text(verbatim: "Ag")
                    .lobsterFont(.secondaryBody)
                    .hidden()
                    .accessibilityHidden(true)
                LobsterShimmerText(
                    text: text,
                    font: .secondaryBody,
                    isActive: animating && applicationActive
                )
                .id(text)
                .transition(reduceMotion ? .identity : .opacity)
            }
            .fixedSize(horizontal: false, vertical: true)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.24), value: text)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
    }
}

/// Shared adaptive reveal pacing for native SwiftUI streaming surfaces (thinking
/// previews and plain-text replies), aligned with `remote-markdown.js`.
enum LobsterSmoothTextRevealMath {
    static func duration(forDelta delta: Int, isStreaming: Bool) -> TimeInterval {
        guard delta > 0 else { return 0 }
        let base: Double = isStreaming ? 78 : 96
        let proportional: Double = isStreaming ? 1.05 : 1.35
        let softCap: Double = isStreaming ? 240 : 280
        let raw = base + Double(delta) * proportional
        let rate = raw <= softCap ? raw : softCap + sqrt((raw - softCap) * 42)
        return max(0.08, Double(delta) / rate)
    }

    static func revealedCount(
        base: Int,
        target: Int,
        elapsed: TimeInterval,
        duration: TimeInterval
    ) -> Int {
        guard target > base else { return target }
        guard duration > 0 else { return target }
        let t = min(max(elapsed / duration, 0), 1)
        let eased = 1 - pow(1 - t, 1.3)
        return min(target, base + Int(round(Double(target - base) * eased)))
    }
}

/// Smoothly glides newly arrived live thinking text across a compact preview
/// slot (up to two lines) so bursts never snap abruptly while keeping empty
/// and single-line thinking states tight above the live status indicator.
struct SmoothLiveThinkingPreview: View {
    let cleanedText: String
    let foregroundColor: Color
    var maxChars: Int = 220
    var reservesTwoLines = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @State private var baseCount = 0
    @State private var targetCount = 0
    @State private var anchorDate = Date()
    @State private var revealDuration: TimeInterval = 0
    @State private var isAnimating = false
    @State private var settleWork: DispatchWorkItem?
    @State private var applicationActive = UIApplication.shared.applicationState == .active

    private var collapsed: String {
        cleanedText.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private var instantMode: Bool {
        reduceMotion || voiceOverEnabled || !applicationActive
    }

    private func tail(for prefixCount: Int, in full: String) -> String {
        guard !full.isEmpty else { return "" }
        let clamped = min(max(prefixCount, 0), full.count)
        let shown = clamped >= full.count ? full : String(full.prefix(clamped))
        return shown.count <= maxChars ? shown : "…" + String(shown.suffix(maxChars))
    }

    private func revealedCount(at now: Date, total: Int) -> Int {
        guard !instantMode, isAnimating, targetCount > baseCount else { return total }
        return min(total, LobsterSmoothTextRevealMath.revealedCount(
            base: baseCount,
            target: targetCount,
            elapsed: now.timeIntervalSince(anchorDate),
            duration: revealDuration
        ))
    }

    var body: some View {
        let full = collapsed
        let total = full.count
        let fullTail = tail(for: total, in: full)
        if reservesTwoLines || !full.isEmpty {
            // Size from the full target tail (capped at two lines) so 60fps reveal
            // stays steady mid-chunk while fitting 1-line vs 2-line text cleanly.
            Text(verbatim: reservesTwoLines ? "Ag\nAg" : fullTail)
                .italic()
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .lobsterFont(.secondaryBody)
                .lineSpacing(4)
                .hidden()
                .accessibilityHidden(true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .topLeading) {
                    TimelineView(.animation(minimumInterval: 1.0 / 60.0, paused: !isAnimating || instantMode)) { context in
                        let count = revealedCount(at: context.date, total: total)
                        Text(verbatim: tail(for: count, in: full))
                            .italic()
                            .lobsterFont(.secondaryBody)
                            .lineSpacing(4)
                            .foregroundColor(foregroundColor)
                            .lineLimit(2)
                            .accessibilityLabel(Text(verbatim: fullTail))
                            .accessibilityIdentifier("remote.activity.thinkingPreview")
                    }
                }
                .onAppear {
                    applicationActive = UIApplication.shared.applicationState == .active
                    syncTarget(total, initial: true)
                }
                .onChange(of: total) { next in
                    syncTarget(next, initial: false)
                }
                .onDisappear {
                    settleWork?.cancel()
                    settleWork = nil
                    isAnimating = false
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                    applicationActive = true
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
                    applicationActive = false
                    finishImmediately(total)
                }
        }
    }

    private func finishImmediately(_ total: Int) {
        settleWork?.cancel()
        settleWork = nil
        baseCount = total
        targetCount = total
        revealDuration = 0
        isAnimating = false
    }

    private func syncTarget(_ nextTotal: Int, initial: Bool) {
        settleWork?.cancel()
        settleWork = nil
        if instantMode || nextTotal <= 0 {
            finishImmediately(nextTotal)
            return
        }
        let now = Date()
        let currentVisible: Int
        if initial {
            // Show the first few characters immediately (zero TTFT stall) and glide the rest.
            currentVisible = min(nextTotal, 4)
        } else if nextTotal < baseCount {
            finishImmediately(nextTotal)
            return
        } else {
            currentVisible = min(nextTotal, revealedCount(at: now, total: targetCount))
        }
        guard nextTotal > currentVisible else {
            finishImmediately(nextTotal)
            return
        }
        let duration = LobsterSmoothTextRevealMath.duration(forDelta: nextTotal - currentVisible, isStreaming: true)
        baseCount = currentVisible
        targetCount = nextTotal
        anchorDate = now
        revealDuration = duration
        isAnimating = true
        let work = DispatchWorkItem { [nextTotal] in
            if targetCount == nextTotal {
                baseCount = nextTotal
                isAnimating = false
            }
        }
        settleWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + duration + 0.05, execute: work)
    }
}

/// Subtle opacity fade-in for newly appearing live rows so transitions from the
/// active process indicator to process steps or replies feel calm and continuous.
struct LobsterLiveRowEntrance: ViewModifier {
    let enabled: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared: Bool

    init(enabled: Bool) {
        self.enabled = enabled
        _appeared = State(initialValue: !enabled)
    }

    func body(content: Content) -> some View {
        content
            .opacity(!enabled || reduceMotion || appeared ? 1 : 0)
            .onAppear {
                guard enabled, !reduceMotion, !appeared else { return }
                withAnimation(.easeOut(duration: 0.2)) {
                    appeared = true
                }
            }
    }
}
