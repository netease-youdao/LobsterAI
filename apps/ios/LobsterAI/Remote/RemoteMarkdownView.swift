import Down
import Photos
import SwiftUI
import Toaster
import WebKit
import os.log

/// Tracks in-flight initial Markdown WebView renders for a single transcript mount.
/// Intentionally non-ObservableObject so child UIViewRepresentable lifecycle hooks
/// never trigger SwiftUI state mutations during view updates.
final class ConversationMarkdownRenderTracker {
    private var pendingIDs = Set<UUID>()
    private var isTracking = true
    var onPendingChanged: ((Int) -> Void)?

    var pendingCount: Int { pendingIDs.count }

    func beginRender(_ id: UUID) {
        guard isTracking else { return }
        if pendingIDs.insert(id).inserted {
            onPendingChanged?(pendingIDs.count)
        }
    }

    func finishRender(_ id: UUID) {
        guard pendingIDs.remove(id) != nil else { return }
        onPendingChanged?(pendingIDs.count)
    }

    func stopTracking() {
        isTracking = false
        pendingIDs.removeAll()
        onPendingChanged = nil
    }
}

private struct ConversationMarkdownRenderTrackerKey: EnvironmentKey {
    static let defaultValue: ConversationMarkdownRenderTracker? = nil
}

extension EnvironmentValues {
    var conversationMarkdownRenderTracker: ConversationMarkdownRenderTracker? {
        get { self[ConversationMarkdownRenderTrackerKey.self] }
        set { self[ConversationMarkdownRenderTrackerKey.self] = newValue }
    }
}

enum RemoteMarkdownTone: String {
    case primary
    case process
    case share

    private var basePointSize: CGFloat {
        self == .process ? 14 : 16
    }

    var font: Font { .system(size: pointSize, weight: .regular) }

    var pointSize: CGFloat {
        UIFontMetrics(forTextStyle: .body).scaledValue(
            for: basePointSize,
            compatibleWith: UITraitCollection(preferredContentSizeCategory:
                AppAppearanceStore.shared.uiContentSizeCategory)
        )
    }

    var lineSpacing: CGFloat {
        self == .process ? 4 : 5.5
    }

    var textColor: Color {
        self == .process ? LobsterTheme.Colors.processText : LobsterTheme.Colors.conversationText
    }

    var lightCSS: String {
        String(format: "#%06X", UInt32(self == .process
            ? LobsterTheme.Colors.processTextLight : LobsterTheme.Colors.conversationTextLight))
    }

    var darkCSS: String {
        String(format: "#%06X", UInt32(self == .process
            ? LobsterTheme.Colors.processTextDark : LobsterTheme.Colors.conversationTextDark))
    }
}

/// Tracks in-memory completed entrance reveals for newly arrived live responses so
/// SwiftUI List cell recycling never replays a smooth reveal after it has settled.
enum RemoteMarkdownRevealTracker {
    private static var completed = Set<String>()
    private static var order: [String] = []
    private static let limit = 256

    static func hasCompleted(_ id: String?) -> Bool {
        guard let id, !id.isEmpty else { return false }
        return completed.contains(id)
    }

    static func markCompleted(_ id: String?) {
        guard let id, !id.isEmpty, completed.insert(id).inserted else { return }
        order.append(id)
        while order.count > limit {
            let evicted = order.removeFirst()
            completed.remove(evicted)
        }
    }

    static func reset() {
        completed.removeAll()
        order.removeAll()
    }

    /// Distinguish a live incremental continuation (including minor trailing whitespace
    /// or Markdown closing-token normalization) from an authoritative full replacement.
    static func isIncrementalContinuation(previous: String, next: String) -> Bool {
        if next.hasPrefix(previous) { return true }
        let minCount = min(previous.count, next.count)
        guard minCount > 0 else { return false }
        var common = 0
        var lhs = previous.startIndex
        var rhs = next.startIndex
        while lhs < previous.endIndex && rhs < next.endIndex && previous[lhs] == next[rhs] {
            common += 1
            lhs = previous.index(after: lhs)
            rhs = next.index(after: rhs)
        }
        return common * 2 >= minCount && next.count + 4 >= previous.count
    }
}

struct RemoteMarkdownView: View {
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @Environment(\.conversationMarkdownRenderTracker) private var renderTracker
    let source: String
    let tone: RemoteMarkdownTone
    let isStreaming: Bool
    let prefersSmoothReveal: Bool
    let showsInitialStreamingSnapshot: Bool
    let revealID: String?
    let artifactLinks: RemoteMarkdownArtifactLinkContext
    var onFirstLineCenter: ((CGFloat) -> Void)?
    var onOpenArtifactLink: ((String) -> Void)?

    @State private var renderedHeight: CGFloat
    @State private var isRendered = false
    @State private var renderFailed = false
    @State private var startsWithSnapshot: Bool
    @State private var didObserveStreaming: Bool
    @State private var renderTrackerID = UUID()

    init(source: String, tone: RemoteMarkdownTone = .primary, isStreaming: Bool = false,
         prefersSmoothReveal: Bool = false, showsInitialStreamingSnapshot: Bool = false, revealID: String? = nil,
         artifactLinks: RemoteMarkdownArtifactLinkContext = .empty,
         onFirstLineCenter: ((CGFloat) -> Void)? = nil,
         onOpenArtifactLink: ((String) -> Void)? = nil) {
        self.source = source
        self.tone = tone
        self.isStreaming = isStreaming
        self.showsInitialStreamingSnapshot = showsInitialStreamingSnapshot
        _startsWithSnapshot = State(initialValue: showsInitialStreamingSnapshot && isStreaming)
        self.prefersSmoothReveal = prefersSmoothReveal
        self.revealID = revealID
        self.artifactLinks = artifactLinks
        self.onFirstLineCenter = onFirstLineCenter
        self.onOpenArtifactLink = onOpenArtifactLink
        let liveReveal = isStreaming || (prefersSmoothReveal && !RemoteMarkdownRevealTracker.hasCompleted(revealID))
        _didObserveStreaming = State(initialValue: liveReveal)
        _renderedHeight = State(
            initialValue: liveReveal
                ? ceil(tone.pointSize * 1.62)
                : (RemoteMarkdownRenderer.cachedHeight(for: source, tone: tone, artifactLinks: artifactLinks) ?? 1)
        )
    }

    private var shouldAnimateEntrance: Bool {
        guard !startsWithSnapshot else { return false }
        return isStreaming || didObserveStreaming
            || (prefersSmoothReveal && !RemoteMarkdownRevealTracker.hasCompleted(revealID))
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            RemoteMarkdownWebView(
                source: source,
                tone: tone,
                isStreaming: isStreaming,
                prefersSmoothReveal: prefersSmoothReveal,
                showsInitialStreamingSnapshot: showsInitialStreamingSnapshot,
                revealID: revealID,
                artifactLinks: artifactLinks,
                reduceMotion: reduceMotion || voiceOverEnabled,
                renderedHeight: $renderedHeight,
                isRendered: $isRendered,
                renderFailed: $renderFailed,
                onFirstLineCenter: onFirstLineCenter,
                onOpenArtifactLink: onOpenArtifactLink,
                renderTracker: renderTracker,
                renderTrackerID: renderTrackerID
            )
            .frame(height: isRendered ? renderedHeight : placeholderHeight)
            .opacity(isRendered ? 1 : 0)

            if renderFailed {
                ConversationSelectableTextView(
                    text: source,
                    font: .systemFont(ofSize: tone.pointSize, weight: .regular),
                    textColor: UIColor(tone.textColor),
                    lineSpacing: tone.lineSpacing
                )
            } else if !isRendered {
                ZStack(alignment: .topLeading) {
                    // History keeps a readable placeholder when List recreates a row.
                    // Live output must not flash its entire raw source before the DOM
                    // reveal starts, including when completion arrives during loading.
                    Text(shouldAnimateEntrance ? "" : source)
                        .font(tone.font)
                        .lineSpacing(tone.lineSpacing)
                        .foregroundColor(tone.textColor.opacity(0.42))
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(height: placeholderHeight, alignment: .top)
                        .clipped()
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: isStreaming) { streaming in
            if streaming { didObserveStreaming = true }
        }
    }

    private var placeholderHeight: CGFloat {
        if shouldAnimateEntrance {
            // Reserve one compact line while the WebView boots so live output grows
            // smoothly downward instead of flashing a tall blank void and collapsing.
            return ceil(tone.pointSize * 1.62)
        }
        if let cached = RemoteMarkdownRenderer.cachedHeight(for: source, tone: tone, artifactLinks: artifactLinks) { return cached }
        // The first render has no measured height yet. Keep this estimate bounded so
        // Markdown syntax cannot make a List row hundreds of points taller than the
        // final HTML and leave a stale self-sizing gap behind.
        let estimatedLines = ceil(CGFloat(max(source.count, 1)) / 48)
        return min(max(estimatedLines * 24, 48), 240)
    }
}

private struct RemoteMarkdownWebView: UIViewRepresentable {
    @Environment(\.sizeCategory) private var sizeCategory
    let source: String
    let tone: RemoteMarkdownTone
    let isStreaming: Bool
    let prefersSmoothReveal: Bool
    let showsInitialStreamingSnapshot: Bool
    let revealID: String?
    let artifactLinks: RemoteMarkdownArtifactLinkContext
    let reduceMotion: Bool
    @Binding var renderedHeight: CGFloat
    @Binding var isRendered: Bool
    @Binding var renderFailed: Bool
    var onFirstLineCenter: ((CGFloat) -> Void)?
    var onOpenArtifactLink: ((String) -> Void)?
    let renderTracker: ConversationMarkdownRenderTracker?
    let renderTrackerID: UUID

    static func disableChildScrollBounce(in root: UIView) {
        for subview in root.subviews {
            if let scroll = subview as? UIScrollView {
                scroll.bounces = false
                scroll.alwaysBounceHorizontal = false
                scroll.alwaysBounceVertical = false
            }
            disableChildScrollBounce(in: subview)
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(
            startsWithSnapshot: showsInitialStreamingSnapshot && isStreaming,
            renderedHeight: $renderedHeight,
            isRendered: $isRendered,
            renderFailed: $renderFailed,
            onFirstLineCenter: onFirstLineCenter,
            onOpenArtifactLink: onOpenArtifactLink,
            renderTracker: renderTracker,
            renderTrackerID: renderTrackerID
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: Coordinator.heightMessageName)
        controller.add(context.coordinator, name: "remoteMarkdownCode")
        controller.add(context.coordinator, name: "remoteMarkdownTable")
        controller.add(context.coordinator, name: "remoteMarkdownLink")

        let configuration = WKWebViewConfiguration()
        configuration.processPool = RemoteMarkdownRenderer.processPool
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController = controller

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.backgroundColor = .clear
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.accessibilityLabel = L10n.source("Markdown 内容")
        context.coordinator.beginTrackingRender()
        context.coordinator.attach(webView)
        context.coordinator.render(
            source, tone: tone, isStreaming: isStreaming, reduceMotion: reduceMotion,
            prefersSmoothReveal: prefersSmoothReveal, revealID: revealID,
            artifactLinks: artifactLinks, in: webView
        )
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onFirstLineCenter = onFirstLineCenter
        context.coordinator.onOpenArtifactLink = onOpenArtifactLink
        context.coordinator.render(
            source, tone: tone, isStreaming: isStreaming, reduceMotion: reduceMotion,
            prefersSmoothReveal: prefersSmoothReveal, revealID: revealID,
            artifactLinks: artifactLinks, in: webView
        )
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownCode")
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownTable")
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownLink")
        coordinator.cancel()
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.configuration.userContentController.removeScriptMessageHandler(
            forName: Coordinator.heightMessageName
        )
    }

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        static let heightMessageName = "remoteMarkdownHeight"

        private let startsWithSnapshot: Bool
        private var renderedHeight: Binding<CGFloat>
        private var isRendered: Binding<Bool>
        private var renderFailed: Binding<Bool>
        var onFirstLineCenter: ((CGFloat) -> Void)?
        var onOpenArtifactLink: ((String) -> Void)?
        private weak var renderTracker: ConversationMarkdownRenderTracker?
        private let renderTrackerID: UUID
        private var hasCompletedInitialTrackedRender = false
        private var sourceKey: String?
        private var requestKey: String?
        private var pendingRender: (() -> Void)?
        private var renderTick: DispatchWorkItem?
        private var isPreparing = false
        private var activeNavigation: WKNavigation?
        private var readinessToken: UUID?
        private var documentLoaded = false
        private var documentLoading = false
        private var pendingDocument: (String, UUID, Bool)?
        private var lastSource: String?
        private var wasStreaming = false
        private var animate = false
        private var streaming = false
        private var motionDisabled = false
        private var revealSettled = true
        private var activeRevealID: String?
        private var currentTone: RemoteMarkdownTone = .primary
        private var generation = UUID()
        private var pendingWork: DispatchWorkItem?
        private var readinessTimeoutWork: DispatchWorkItem?
        private var loadStartedAt: TimeInterval = 0
        private let diagnosticTag = String(UUID().uuidString.prefix(8))
        private weak var webView: WKWebView?
        private var sourceCharacters = 0
        private var heightUpdateCount = 0

        init(
            startsWithSnapshot: Bool = false,
            renderedHeight: Binding<CGFloat>,
            isRendered: Binding<Bool>,
            renderFailed: Binding<Bool>,
            onFirstLineCenter: ((CGFloat) -> Void)? = nil,
            onOpenArtifactLink: ((String) -> Void)? = nil,
            renderTracker: ConversationMarkdownRenderTracker? = nil,
            renderTrackerID: UUID = UUID()
        ) {
            self.startsWithSnapshot = startsWithSnapshot
            self.renderedHeight = renderedHeight
            self.isRendered = isRendered
            self.renderFailed = renderFailed
            self.onFirstLineCenter = onFirstLineCenter
            self.onOpenArtifactLink = onOpenArtifactLink
            self.renderTracker = renderTracker
            self.renderTrackerID = renderTrackerID
        }

        func beginTrackingRender() {
            guard !hasCompletedInitialTrackedRender else { return }
            renderTracker?.beginRender(renderTrackerID)
        }

        func finishTrackingRender() {
            guard !hasCompletedInitialTrackedRender else { return }
            hasCompletedInitialTrackedRender = true
            renderTracker?.finishRender(renderTrackerID)
        }

        func attach(_ webView: WKWebView) {
            self.webView = webView
            os_log(
                "Remote Markdown view created; tag=%{public}@ bold_text=%{public}@",
                log: AppLog.renderer, type: .info, diagnosticTag,
                UIAccessibility.isBoldTextEnabled ? "true" : "false"
            )
        }

        func render(_ source: String, tone: RemoteMarkdownTone, isStreaming: Bool,
                    reduceMotion: Bool, prefersSmoothReveal: Bool = false,
                    revealID: String? = nil,
                    artifactLinks: RemoteMarkdownArtifactLinkContext = .empty,
                    in webView: WKWebView) {
            let key = RemoteMarkdownRenderer.cacheKey(for: source, tone: tone, artifactLinks: artifactLinks)
                + ":\(isStreaming):\(reduceMotion):\(prefersSmoothReveal):\(revealID ?? "")"
            guard requestKey != key else { return }
            requestKey = key
            // Keep live intent even when the final event arrives in the same throttle window.
            if isStreaming { wasStreaming = true }
            // Never stall the very first frame behind the streaming throttle window.
            let immediate = lastSource == nil && !documentLoaded
            pendingRender = { [weak self, weak webView] in
                guard let self, let webView else { return }
                self.renderNow(source, tone: tone, isStreaming: isStreaming,
                               reduceMotion: reduceMotion,
                               prefersSmoothReveal: prefersSmoothReveal,
                               revealID: revealID,
                               artifactLinks: artifactLinks, in: webView)
            }
            scheduleRenderTick(immediate: immediate)
        }

        private func scheduleRenderTick(immediate: Bool = false) {
            // Throttle, rather than debounce: a continuous stream must not postpone
            // rendering indefinitely. Only the newest snapshot in each interval is parsed.
            guard renderTick == nil, !isPreparing, pendingRender != nil else { return }
            let tick = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.renderTick = nil
                let render = self.pendingRender
                self.pendingRender = nil
                render?()
            }
            renderTick = tick
            if immediate {
                DispatchQueue.main.async(execute: tick)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08, execute: tick)
            }
        }

        private func renderNow(_ source: String, tone: RemoteMarkdownTone, isStreaming: Bool,
                               reduceMotion: Bool, prefersSmoothReveal: Bool = false,
                               revealID: String? = nil,
                               artifactLinks: RemoteMarkdownArtifactLinkContext = .empty,
                               in webView: WKWebView) {
            let key = RemoteMarkdownRenderer.cacheKey(for: source, tone: tone, artifactLinks: artifactLinks)
            currentTone = tone
            activeRevealID = revealID
            let wantsInitialReveal = prefersSmoothReveal && !RemoteMarkdownRevealTracker.hasCompleted(revealID)
            let isContinuation = lastSource.map {
                RemoteMarkdownRevealTracker.isIncrementalContinuation(previous: $0, next: source)
            } ?? true
            // Corrections/replacements are authoritative; never replay an old answer.
            animate = !reduceMotion
                && (!startsWithSnapshot || isStreaming)
                && (isStreaming || wasStreaming || wantsInitialReveal || !revealSettled)
                && isContinuation
            if animate {
                revealSettled = false
            } else if !isStreaming {
                revealSettled = true
                RemoteMarkdownRevealTracker.markCompleted(revealID)
            }
            streaming = isStreaming
            motionDisabled = reduceMotion
            wasStreaming = isStreaming
            lastSource = source
            sourceKey = key
            sourceCharacters = source.count
            heightUpdateCount = 0
            generation = UUID()
            let requestedGeneration = generation
            pendingWork?.cancel()

            os_log(
                "Remote Markdown render requested; tag=%{public}@ characters=%{public}d cached=%{public}@ previous_height=%{public}.1f viewport=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .info,
                diagnosticTag,
                sourceCharacters,
                RemoteMarkdownRenderer.cachedDocument(for: key) == nil ? "false" : "true",
                Double(renderedHeight.wrappedValue),
                Double(webView.bounds.width),
                Double(webView.bounds.height)
            )

            if !isStreaming, let cached = RemoteMarkdownRenderer.cachedDocument(for: key) {
                load(cached, in: webView, generation: requestedGeneration, cached: true)
                return
            }

            let bodyPointSize = tone.pointSize
            // Never start overlapping parses; a large answer must still make progress
            // while newer snapshots accumulate in pendingRender.
            isPreparing = true
            let work = DispatchWorkItem { [weak self, weak webView] in
                guard let self = self, let webView = webView else { return }
                do {
                    let document = try RemoteMarkdownRenderer.document(
                        for: source,
                        bodyPointSize: bodyPointSize,
                        tone: tone,
                        artifactLinks: artifactLinks
                    )
                    if !isStreaming {
                        RemoteMarkdownRenderer.cache(document, for: key, cost: document.utf8.count)
                    }
                    DispatchQueue.main.async {
                        self.isPreparing = false
                        self.load(document, in: webView, generation: requestedGeneration, cached: false)
                        self.scheduleRenderTick()
                    }
                } catch {
                    DispatchQueue.main.async {
                        self.isPreparing = false
                        self.scheduleRenderTick()
                        guard self.generation == requestedGeneration else { return }
                        os_log(
                            "Remote Markdown rendering failed; characters=%{public}d error=%{public}@",
                            log: AppLog.renderer,
                            type: .error,
                            source.count,
                            String(describing: error)
                        )
                        self.isRendered.wrappedValue = false
                        self.renderFailed.wrappedValue = true
                        self.finishTrackingRender()
                    }
                }
            }
            pendingWork = work
            DispatchQueue.global(qos: .userInitiated).async(execute: work)
        }

        func cancel() {
            if !streaming && !revealSettled {
                RemoteMarkdownRevealTracker.markCompleted(activeRevealID)
            }
            generation = UUID()
            renderTick?.cancel()
            renderTick = nil
            pendingRender = nil
            pendingDocument = nil
            pendingWork?.cancel()
            pendingWork = nil
            activeNavigation = nil
            cancelReadinessTimeout()
            finishTrackingRender()
        }

        func userContentController(
            _ userContentController: WKUserContentController,
            didReceive message: WKScriptMessage
        ) {
            if message.name == "remoteMarkdownLink",
               message.frameInfo.isMainFrame,
               let payload = message.body as? [String: String],
               let action = payload["action"] {
                if action == "artifact", let artifactId = payload["artifactId"], !artifactId.isEmpty {
                    LobsterHaptics.play(.primaryAction)
                    onOpenArtifactLink?(artifactId)
                } else if action == "localService" {
                    if let url = payload["url"], !url.isEmpty {
                        UIPasteboard.general.string = url
                    }
                    LobsterHaptics.play(.selectionChanged)
                    Toast(text: L10n.text("artifact.link.localServiceCopied"), duration: 2.2).show()
                } else if action == "localPath" {
                    LobsterHaptics.play(.selectionChanged)
                    let reason = payload["reason"] ?? ""
                    let feedback = (RemoteMarkdownArtifactLinkContext.Availability(rawValue: reason) ?? .unavailable).linkFeedback
                    Toast(text: feedback, duration: 2.0).show()
                }
                return
            }
            if message.name == "remoteMarkdownTable",
               message.frameInfo.isMainFrame,
               let payload = message.body as? [String: String],
               let action = payload["action"] {
                if action == "copy", let markdown = payload["markdown"] {
                    UIPasteboard.general.string = markdown
                    LobsterHaptics.play(.copied)
                } else if action == "download", let csv = payload["csv"], let webView {
                    let html = payload["html"] ?? ""
                    // Defer UIKit presentation out of the WebKit script-message callback.
                    DispatchQueue.main.async { [weak webView] in
                        guard let webView else { return }
                        RemoteTableExport.presentSheet(csv: csv, tableHTML: html, from: webView)
                    }
                } else if action == "expand", let html = payload["html"], let webView {
                    let markdown = payload["markdown"] ?? ""
                    let csv = payload["csv"] ?? ""
                    DispatchQueue.main.async { [weak webView] in
                        guard let webView,
                              let presenter = RemoteTableExport.topPresenter(from: webView),
                              presenter.presentedViewController == nil,
                              !presenter.isBeingPresented, !presenter.isBeingDismissed else { return }
                        let reader = RemoteTableReaderController(
                            tableHTML: html,
                            markdown: markdown,
                            csv: csv
                        )
                        reader.modalPresentationStyle = .overFullScreen
                        reader.modalTransitionStyle = .crossDissolve
                        presenter.present(reader, animated: !UIAccessibility.isReduceMotionEnabled)
                    }
                }
                return
            }
            if message.name == "remoteMarkdownCode",
               message.frameInfo.isMainFrame,
               let payload = message.body as? [String: String],
               let code = payload["code"] {
                if payload["action"] == "copy" {
                    UIPasteboard.general.string = code
                    LobsterHaptics.play(.copied)
                } else if payload["action"] == "expand", let webView {
                    var responder: UIResponder? = webView
                    while let current = responder {
                        if let presenter = current as? UIViewController {
                            let reader = RemoteCodeReaderController(code: code, language: payload["language"] ?? "")
                            let navigation = UINavigationController(rootViewController: reader)
                            // Keep the conversation mounted: .fullScreen sends onDisappear
                            // to its hosting view, which resets content presentation state.
                            navigation.modalPresentationStyle = .overFullScreen
                            presenter.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled)
                            break
                        }
                        responder = current.next
                    }
                }
                return
            }
            guard message.name == Self.heightMessageName,
                  let payload = message.body as? [String: Any],
                  let messageGeneration = payload["generation"] as? String,
                  messageGeneration == generation.uuidString,
                  let number = payload["height"] as? NSNumber else { return }
            cancelReadinessTimeout()
            let measuredHeight = min(max(CGFloat(truncating: number), 1), 50_000)
            let settled = (payload["settled"] as? Bool) == true
            if settled {
                revealSettled = true
                if !streaming {
                    RemoteMarkdownRevealTracker.markCompleted(activeRevealID)
                }
            }
            // Prevent a single-frame 1pt collapse between mount (visible == 0) and the
            // first animation frame when starting a live smooth reveal.
            let height = (animate && !settled && measuredHeight <= 2)
                ? max(measuredHeight, ceil(currentTone.pointSize * 1.62))
                : measuredHeight
            if let center = payload["firstLineCenter"] as? NSNumber {
                let value = CGFloat(truncating: center)
                if value.isFinite, value > 0, value <= height { onFirstLineCenter?(value) }
            }
            let previousHeight = renderedHeight.wrappedValue
            if abs(previousHeight - height) > 0.5 {
                renderedHeight.wrappedValue = height
            }
            if settled, let sourceKey = sourceKey {
                RemoteMarkdownRenderer.cacheHeight(height, for: sourceKey)
            }
            if let webView { RemoteMarkdownWebView.disableChildScrollBounce(in: webView) }
            renderFailed.wrappedValue = false
            isRendered.wrappedValue = true
            finishTrackingRender()
            heightUpdateCount += 1
            let viewportHeight = (payload["viewportHeight"] as? NSNumber).map(CGFloat.init(truncating:)) ?? -1
            let bodyHeight = (payload["bodyHeight"] as? NSNumber).map(CGFloat.init(truncating:)) ?? -1
            let documentHeight = (payload["documentHeight"] as? NSNumber).map(CGFloat.init(truncating:)) ?? -1
            let contentWidth = (payload["contentWidth"] as? NSNumber).map(CGFloat.init(truncating:)) ?? -1
            os_log(
                "Remote Markdown height received; tag=%{public}@ update=%{public}d characters=%{public}d duration_ms=%{public}ld measured=%{public}.1f previous=%{public}.1f viewport=%{public}.1f body_scroll=%{public}.1f document_scroll=%{public}.1f content_width=%{public}.1f native_bounds=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .info,
                diagnosticTag,
                heightUpdateCount,
                sourceCharacters,
                Int((Date.timeIntervalSinceReferenceDate - loadStartedAt) * 1_000),
                Double(height),
                Double(previousHeight),
                Double(viewportHeight),
                Double(bodyHeight),
                Double(documentHeight),
                Double(contentWidth),
                Double(webView?.bounds.width ?? -1),
                Double(webView?.bounds.height ?? -1)
            )
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard let navigation, navigation === activeNavigation else { return }
            documentLoading = false
            documentLoaded = true
            RemoteMarkdownWebView.disableChildScrollBounce(in: webView)
            if let pending = pendingDocument {
                pendingDocument = nil
                load(pending.0, in: webView, generation: pending.1, cached: pending.2)
            }
            os_log(
                "Remote Markdown navigation finished; tag=%{public}@ characters=%{public}d duration_ms=%{public}ld bounds=%{public}.1fx%{public}.1f scroll_content=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .info,
                diagnosticTag,
                sourceCharacters,
                Int((Date.timeIntervalSinceReferenceDate - loadStartedAt) * 1_000),
                Double(webView.bounds.width),
                Double(webView.bounds.height),
                Double(webView.scrollView.contentSize.width),
                Double(webView.scrollView.contentSize.height)
            )
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            activeNavigation = nil
            pendingDocument = nil
            cancelReadinessTimeout()
            documentLoaded = false
            documentLoading = false
            requestKey = nil
            os_log(
                "Remote Markdown web process terminated; tag=%{public}@ characters=%{public}d bounds=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .error,
                diagnosticTag,
                sourceCharacters,
                Double(webView.bounds.width),
                Double(webView.bounds.height)
            )
            isRendered.wrappedValue = false
            renderFailed.wrappedValue = true
            finishTrackingRender()
        }

        func webView(
            _ webView: WKWebView,
            didFail navigation: WKNavigation!,
            withError error: Error
        ) {
            guard let navigation, navigation === activeNavigation else { return }
            handleNavigationFailure(error, webView: webView, phase: "committed")
        }

        func webView(
            _ webView: WKWebView,
            didFailProvisionalNavigation navigation: WKNavigation!,
            withError error: Error
        ) {
            guard let navigation, navigation === activeNavigation else { return }
            handleNavigationFailure(error, webView: webView, phase: "provisional")
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            guard navigationAction.navigationType == .linkActivated,
                  let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            let scheme = url.scheme?.lowercased() ?? ""
            if (scheme == "http" || scheme == "https"), RemoteMarkdownLinkProcessor.isLocalServiceURL(url.absoluteString) {
                UIPasteboard.general.string = url.absoluteString
                LobsterHaptics.play(.selectionChanged)
                Toast(text: L10n.text("artifact.link.localServiceCopied"), duration: 2.2).show()
                return
            }
            guard ["http", "https", "mailto", "tel"].contains(scheme) else {
                os_log("Blocked unsupported Markdown link scheme", log: AppLog.renderer, type: .info)
                return
            }
            os_log("Remote Markdown link requested", log: AppLog.renderer, type: .info)
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }

        private func load(
            _ document: String,
            in webView: WKWebView,
            generation: UUID,
            cached: Bool
        ) {
            guard self.generation == generation else { return }
            if documentLoading {
                pendingDocument = (document, generation, cached)
                return
            }
            beginReadinessTimeout(in: webView)
            let options: [String: Any] = [
                "generation": generation.uuidString, "animate": animate && (documentLoaded || !startsWithSnapshot),
                "streaming": streaming, "reduceMotion": motionDisabled
            ]
            if documentLoaded {
                var payload = options
                payload["document"] = document
                guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.fragmentsAllowed]),
                      let json = String(data: data, encoding: .utf8) else { return }
                // JSON encoding keeps user content out of executable JavaScript syntax.
                webView.evaluateJavaScript("window.remoteMarkdown.update(\(json))") { [weak self] _, error in
                    guard let self, self.generation == generation else { return }
                    if error != nil {
                        self.documentLoaded = false
                        self.load(document, in: webView, generation: generation, cached: cached)
                    }
                }
                return
            }
            guard let assetURL = Bundle.main.url(
                forResource: "MarkdownAssets",
                withExtension: nil
            ) else {
                os_log("Remote Markdown assets are missing", log: AppLog.renderer, type: .error)
                isRendered.wrappedValue = false
                renderFailed.wrappedValue = true
                finishTrackingRender()
                return
            }
            os_log(
                "Remote Markdown document loading; tag=%{public}@ cached=%{public}@ characters=%{public}d bounds=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .info,
                diagnosticTag,
                cached ? "true" : "false",
                sourceCharacters,
                Double(webView.bounds.width),
                Double(webView.bounds.height)
            )
            // The marker is intentionally replaced from the end so identical user text in
            // the Markdown body cannot consume the renderer generation token.
            guard let generatedDocument = RemoteDocumentGenerationInjector.inject(
                generation: generation.uuidString,
                marker: RemoteMarkdownRenderer.generationPlaceholder,
                into: document
            ) else {
                os_log("Remote Markdown generation marker is missing", log: AppLog.renderer, type: .error)
                isRendered.wrappedValue = false
                renderFailed.wrappedValue = true
                finishTrackingRender()
                return
            }
            loadStartedAt = Date.timeIntervalSinceReferenceDate
            if let data = try? JSONSerialization.data(withJSONObject: options),
               let json = String(data: data, encoding: .utf8) {
                let controller = webView.configuration.userContentController
                controller.removeAllUserScripts()
                controller.addUserScript(RemoteCodeReaderController.labelsScript)
                controller.addUserScript(WKUserScript(
                    source: "window.remoteMarkdownOptions = \(json);",
                    injectionTime: .atDocumentStart, forMainFrameOnly: true))
            }
            documentLoading = true
            isRendered.wrappedValue = false
            activeNavigation = webView.loadHTMLString(generatedDocument, baseURL: assetURL)
        }

        private func cancelReadinessTimeout() {
            readinessToken = nil
            readinessTimeoutWork?.cancel()
            readinessTimeoutWork = nil
        }

        private func beginReadinessTimeout(in webView: WKWebView) {
            // Keep the deadline while updates queue behind an unfinished navigation.
            // A new source revision must not cancel or perpetually postpone fallback.
            guard readinessToken == nil else { return }
            let token = UUID()
            readinessToken = token
            let timeout = DispatchWorkItem { [weak self] in
                guard let self = self,
                      self.readinessToken == token else { return }
                os_log(
                    "Remote Markdown readiness timed out; tag=%{public}@ characters=%{public}d bounds=%{public}.1fx%{public}.1f",
                    log: AppLog.renderer,
                    type: .error,
                    self.diagnosticTag,
                    self.sourceCharacters,
                    Double(webView.bounds.width),
                    Double(webView.bounds.height)
                )
                self.cancelReadinessTimeout()
                self.activeNavigation = nil
                self.documentLoading = false
                self.documentLoaded = false
                self.pendingDocument = nil
                webView.stopLoading()
                self.isRendered.wrappedValue = false
                self.renderFailed.wrappedValue = true
                self.finishTrackingRender()
            }
            readinessTimeoutWork = timeout
            DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: timeout)
        }

        private func handleNavigationFailure(
            _ error: Error, webView: WKWebView, phase: String
        ) {
            activeNavigation = nil
            pendingDocument = nil
            cancelReadinessTimeout()
            documentLoaded = false
            documentLoading = false
            requestKey = nil
            os_log(
                "Remote Markdown navigation failed; tag=%{public}@ phase=%{public}@ characters=%{public}d error_type=%{public}@ bounds=%{public}.1fx%{public}.1f",
                log: AppLog.renderer,
                type: .error,
                diagnosticTag,
                phase,
                sourceCharacters,
                String(describing: type(of: error)),
                Double(webView.bounds.width),
                Double(webView.bounds.height)
            )
            isRendered.wrappedValue = false
            renderFailed.wrappedValue = true
            finishTrackingRender()
        }
    }
}

/// Embedded code viewer reusing the same syntax highlighter, line-number gutter,
/// and wrap/copy controls as fullscreen code blocks.
struct RemoteCodeReaderWebView: UIViewRepresentable {
    let code: String
    let language: String
    var showsCloseButton = false
    var onClose: (() -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(code: code, onClose: onClose)
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: "remoteMarkdownCode")
        configuration.userContentController.addUserScript(RemoteCodeReaderController.labelsScript)
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.remoteCodeReader = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        context.coordinator.load(code: code, language: language, showsCloseButton: showsCloseButton, in: web)
        return web
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.code = code
        context.coordinator.onClose = onClose
        context.coordinator.load(code: code, language: language, showsCloseButton: showsCloseButton, in: webView)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownCode")
        webView.stopLoading()
    }

    final class Coordinator: NSObject, WKScriptMessageHandler {
        var code: String
        var onClose: (() -> Void)?
        private var loadedKey: String?

        init(code: String, onClose: (() -> Void)?) {
            self.code = code
            self.onClose = onClose
        }

        func load(code: String, language: String, showsCloseButton: Bool, in webView: WKWebView) {
            let key = "\(language):\(showsCloseButton):\(code.count):\(code.hashValue)"
            guard loadedKey != key else { return }
            loadedKey = key
            let fence = String(repeating: "`", count: max(3, code.split(whereSeparator: { $0 != "`" }).map(\.count).max().map { $0 + 1 } ?? 3))
            let safeLanguage = language.filter { $0.isASCII && ($0.isLetter || $0.isNumber || "+#-".contains($0)) }
            let markdown = fence + safeLanguage + "\n" + code + (code.hasSuffix("\n") ? "" : "\n") + fence
            if var document = try? RemoteMarkdownRenderer.document(
                for: markdown,
                bodyPointSize: RemoteMarkdownTone.primary.pointSize,
                tone: .primary
            ) {
                if !showsCloseButton {
                    document = document.replacingOccurrences(
                        of: "</style>",
                        with: ".code-reader [data-action=\"close\"] { display: none; }\n</style>"
                    )
                }
                webView.loadHTMLString(document, baseURL: Bundle.main.url(forResource: "MarkdownAssets", withExtension: nil))
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame,
                  let payload = message.body as? [String: String] else { return }
            if payload["action"] == "close" { onClose?() }
            else if payload["action"] == "copy" {
                UIPasteboard.general.string = code
                LobsterHaptics.play(.copied)
                Toast(text: L10n.text("artifact.preview.copied"), duration: 1.5).show()
            }
        }
    }
}

private final class RemoteCodeReaderController: UIViewController, WKScriptMessageHandler {
    private let code: String
    private let language: String
    private var reader: WKWebView?

    static var labelsScript: WKUserScript {
        let labels = [
            "collapse": L10n.source("收起代码"), "unfold": L10n.source("展开代码"),
            "wrap": L10n.source("自动换行"), "expand": L10n.source("全屏阅读"),
            "copy": L10n.source("复制代码"), "copied": L10n.source("已复制"),
            "code": L10n.source("代码"), "close": L10n.source("关闭"),
            "table": L10n.source("表格"), "copyTable": L10n.source("复制表格"),
            "downloadTable": L10n.source("下载表格")
        ]
        let data = try! JSONSerialization.data(withJSONObject: labels)
        return WKUserScript(source: "window.remoteCodeLabels = " + String(decoding: data, as: UTF8.self),
                            injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    init(code: String, language: String) {
        self.code = code
        self.language = language
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationController?.setNavigationBarHidden(true, animated: false)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(self, name: "remoteMarkdownCode")
        configuration.userContentController.addUserScript(Self.labelsScript)
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.remoteCodeReader = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)
        ])
        reader = web
        // A fence longer than any source run prevents code from escaping its block.
        let fence = String(repeating: "`", count: max(3, code.split(whereSeparator: { $0 != "`" }).map(\.count).max().map { $0 + 1 } ?? 3))
        let safeLanguage = language.filter { $0.isASCII && ($0.isLetter || $0.isNumber || "+#-".contains($0)) }
        let markdown = fence + safeLanguage + "\n" + code + (code.hasSuffix("\n") ? "" : "\n") + fence
        if let document = try? RemoteMarkdownRenderer.document(for: markdown, bodyPointSize: RemoteMarkdownTone.primary.pointSize, tone: .primary) {
            web.loadHTMLString(document, baseURL: Bundle.main.url(forResource: "MarkdownAssets", withExtension: nil))
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let payload = message.body as? [String: String] else { return }
        if payload["action"] == "close" { close() }
        else if payload["action"] == "copy" {
            UIPasteboard.general.string = code
            LobsterHaptics.play(.copied)
        }
    }

    @objc private func close() {
        reader?.configuration.userContentController.removeScriptMessageHandler(forName: "remoteMarkdownCode")
        dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
    }
}

private enum RemoteTableExport {
    struct PreparedCSV {
        let fileURL: URL
        let fileName: String
        let byteCount: Int
    }

    private static var isPreparing = false
    private static var activeImageRenderer: RemoteTableImageRenderer?
    private static var activeDocumentDelegate: DocumentExportDelegate?

    private final class DocumentExportDelegate: NSObject, UIDocumentPickerDelegate {
        let prepared: PreparedCSV
        let onFinish: () -> Void

        init(prepared: PreparedCSV, onFinish: @escaping () -> Void) {
            self.prepared = prepared
            self.onFinish = onFinish
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            RemoteTableExport.cleanup(prepared)
            onFinish()
            if !urls.isEmpty {
                Toast(text: L10n.text("artifact.preview.savedToFiles"), duration: 1.8).show()
            }
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            RemoteTableExport.cleanup(prepared)
            onFinish()
        }
    }

    static func topPresenter(from view: UIView) -> UIViewController? {
        var root = view.window?.rootViewController
        if root == nil {
            var responder: UIResponder? = view
            while let current = responder {
                if let controller = current as? UIViewController {
                    root = controller
                    break
                }
                responder = current.next
            }
        }
        var top = root
        while let presented = top?.presentedViewController, !presented.isBeingDismissed {
            top = presented
        }
        return top
    }

    static func formattedByteSize(_ bytes: Int) -> String {
        if bytes < 1024 { return "\(bytes)B" }
        let kb = Double(bytes) / 1024.0
        if kb < 1024 { return String(format: "%.1fKB", kb) }
        return String(format: "%.1fMB", kb / 1024.0)
    }

    static func prepareCSV(_ csv: String, completion: @escaping (PreparedCSV?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyyMMdd"
            let fileName = "Sheet_\(formatter.string(from: Date())).csv"
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("table-export-\(UUID().uuidString)", isDirectory: true)
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let fileURL = directory.appendingPathComponent(fileName)
            // UTF-8 BOM ensures Excel and Numbers detect Chinese characters automatically.
            let payload = "\u{FEFF}" + csv
            guard let data = payload.data(using: .utf8),
                  (try? data.write(to: fileURL, options: .atomic)) != nil else {
                try? FileManager.default.removeItem(at: directory)
                DispatchQueue.main.async { completion(nil) }
                return
            }
            let result = PreparedCSV(fileURL: fileURL, fileName: fileName, byteCount: data.count)
            DispatchQueue.main.async { completion(result) }
        }
    }

    static func cleanup(_ prepared: PreparedCSV) {
        try? FileManager.default.removeItem(at: prepared.fileURL.deletingLastPathComponent())
    }

    static func presentSheet(csv: String, tableHTML: String, from sourceView: UIView) {
        guard !isPreparing else { return }
        isPreparing = true
        prepareCSV(csv) { [weak sourceView] prepared in
            isPreparing = false
            guard let prepared, let sourceView,
                  let host = topPresenter(from: sourceView),
                  host.presentedViewController == nil,
                  !host.isBeingPresented, !host.isBeingDismissed else {
                if let prepared { cleanup(prepared) }
                return
            }
            let controller = RemoteTableExportSheetController(
                prepared: prepared,
                onSaveLocal: { [weak host, weak sourceView] in
                    guard let host else { cleanup(prepared); return }
                    presentDocumentExporter(prepared, from: sourceView ?? host.view, in: host)
                },
                onSaveImage: {
                    cleanup(prepared)
                    saveTableAsImage(tableHTML: tableHTML)
                },
                onSystemShare: { [weak host, weak sourceView] in
                    guard let host else { cleanup(prepared); return }
                    presentSystemShare(prepared, from: sourceView ?? host.view, in: host)
                },
                onCancel: {
                    cleanup(prepared)
                }
            )
            controller.modalPresentationStyle = .overFullScreen
            controller.modalTransitionStyle = .crossDissolve
            host.present(controller, animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }

    static func presentDocumentExporter(_ prepared: PreparedCSV, from sourceView: UIView, in host: UIViewController) {
        guard host.presentedViewController == nil, !host.isBeingPresented, !host.isBeingDismissed else {
            cleanup(prepared)
            return
        }
        let picker = UIDocumentPickerViewController(forExporting: [prepared.fileURL], asCopy: true)
        let delegate = DocumentExportDelegate(prepared: prepared) {
            activeDocumentDelegate = nil
        }
        activeDocumentDelegate = delegate
        picker.delegate = delegate
        if let popover = picker.popoverPresentationController {
            popover.sourceView = sourceView
            popover.sourceRect = sourceView.bounds
        }
        host.present(picker, animated: true)
    }

    static func presentSystemShare(_ prepared: PreparedCSV, from sourceView: UIView, in host: UIViewController) {
        guard host.presentedViewController == nil, !host.isBeingPresented, !host.isBeingDismissed else {
            cleanup(prepared)
            return
        }
        let sheet = UIActivityViewController(activityItems: [prepared.fileURL], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, completed, _, error in
            cleanup(prepared)
            guard completed, error == nil else { return }
            DispatchQueue.main.async {
                Toast(text: L10n.text("share.operationSuccess"), duration: 1.8).show()
            }
        }
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = sourceView
            popover.sourceRect = sourceView.bounds
        }
        host.present(sheet, animated: true)
    }

    static func saveTableAsImage(tableHTML: String, onFeedback: ((String) -> Void)? = nil) {
        guard !tableHTML.isEmpty, activeImageRenderer == nil else { return }
        let report: (String) -> Void = { message in
            if let onFeedback {
                onFeedback(message)
            } else {
                Toast(text: message, duration: 2).show()
            }
        }
        let renderer = RemoteTableImageRenderer(tableHTML: tableHTML)
        activeImageRenderer = renderer
        renderer.render { image in
            activeImageRenderer = nil
            guard let image else {
                report(L10n.source("保存图片失败，请检查相册权限"))
                return
            }
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                guard status == .authorized || status == .limited else {
                    DispatchQueue.main.async {
                        report(L10n.source("保存图片失败，请检查相册权限"))
                    }
                    return
                }
                PHPhotoLibrary.shared().performChanges({
                    PHAssetChangeRequest.creationRequestForAsset(from: image)
                }) { success, _ in
                    DispatchQueue.main.async {
                        if success {
                            LobsterHaptics.play(.copied)
                            report(L10n.source("已保存到相册"))
                        } else {
                            report(L10n.source("保存图片失败，请检查相册权限"))
                        }
                    }
                }
            }
        }
    }
}

private final class RemoteTableImageRenderer: NSObject, WKNavigationDelegate {
    private let tableHTML: String
    private var webView: WKWebView?
    private var completion: ((UIImage?) -> Void)?
    private var timeoutWork: DispatchWorkItem?

    init(tableHTML: String) {
        self.tableHTML = tableHTML
        super.init()
    }

    func render(completion: @escaping (UIImage?) -> Void) {
        self.completion = completion
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(WKUserScript(
            source: "window.remoteTableReader = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: CGRect(x: -10_000, y: -10_000, width: 760, height: 400), configuration: config)
        web.navigationDelegate = self
        web.isOpaque = false
        web.alpha = 0.01
        web.isUserInteractionEnabled = false
        web.backgroundColor = UIColor(LobsterTheme.Colors.surface)
        if let window = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .flatMap(\.windows).first(where: \.isKeyWindow) {
            window.addSubview(web)
        }
        webView = web
        let timeout = DispatchWorkItem { [weak self] in self?.finish(nil) }
        timeoutWork = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: timeout)
        let html = RemoteMarkdownRenderer.tableImageDocument(
            tableHTML: tableHTML,
            bodyPointSize: RemoteMarkdownTone.primary.pointSize,
            tone: .primary
        )
        web.loadHTMLString(html, baseURL: Bundle.main.url(forResource: "MarkdownAssets", withExtension: nil))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let js = """
        (function() {
          var card = document.querySelector('.table-export-card');
          var table = document.querySelector('table');
          if (!card || !table) return { w: 760, h: 400 };
          var w = Math.min(Math.max(Math.ceil(table.scrollWidth) + 48, 360), 1600);
          card.style.width = w + 'px';
          var h = Math.min(Math.max(Math.ceil(card.getBoundingClientRect().height) + 48, 120), 4000);
          return { w: w, h: h };
        })();
        """
        webView.evaluateJavaScript(js) { [weak self, weak webView] result, _ in
            guard let self, let webView else { return }
            let dict = result as? [String: Any]
            let w = (dict?["w"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 760
            let h = (dict?["h"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 400
            webView.frame = CGRect(x: -10_000, y: -10_000, width: w, height: h)
            webView.layoutIfNeeded()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self, weak webView] in
                guard let self, let webView else { return }
                let snap = WKSnapshotConfiguration()
                snap.rect = CGRect(x: 0, y: 0, width: w, height: h)
                webView.takeSnapshot(with: snap) { [weak self] image, _ in
                    self?.finish(image)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish(nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finish(nil)
    }

    private func finish(_ image: UIImage?) {
        timeoutWork?.cancel()
        timeoutWork = nil
        let cb = completion
        completion = nil
        webView?.navigationDelegate = nil
        webView?.removeFromSuperview()
        webView = nil
        cb?(image)
    }
}

private final class RemoteTableExportSheetView: UIView {
    private let backdrop = UIView()
    private let sheet = UIView()
    private var sheetBottomConstraint: NSLayoutConstraint?
    private let onSaveLocal: () -> Void
    private let onSaveImage: () -> Void
    private let onSystemShare: () -> Void
    private let onDismiss: () -> Void

    init(
        fileName: String,
        byteCount: Int,
        isLandscape: Bool,
        bottomInset: CGFloat,
        onSaveLocal: @escaping () -> Void,
        onSaveImage: @escaping () -> Void,
        onSystemShare: @escaping () -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.onSaveLocal = onSaveLocal
        self.onSaveImage = onSaveImage
        self.onSystemShare = onSystemShare
        self.onDismiss = onDismiss
        super.init(frame: .zero)
        setupUI(fileName: fileName, byteCount: byteCount, isLandscape: isLandscape, bottomInset: bottomInset)
    }

    required init?(coder: NSCoder) { nil }

    private func setupUI(fileName: String, byteCount: Int, isLandscape: Bool, bottomInset: CGFloat) {
        backdrop.translatesAutoresizingMaskIntoConstraints = false
        backdrop.backgroundColor = UIColor(LobsterTheme.Colors.overlay)
        backdrop.alpha = 0
        addSubview(backdrop)
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleBackdropTap))
        backdrop.addGestureRecognizer(tap)

        sheet.translatesAutoresizingMaskIntoConstraints = false
        sheet.backgroundColor = UIColor(LobsterTheme.Colors.modalSurface)
        sheet.layer.cornerRadius = 24
        sheet.layer.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        sheet.layer.borderWidth = 0.5
        sheet.layer.borderColor = UIColor(LobsterTheme.Colors.subtleBorder).cgColor
        addSubview(sheet)

        let iconBg = UIView()
        iconBg.translatesAutoresizingMaskIntoConstraints = false
        iconBg.backgroundColor = UIColor(LobsterTheme.Colors.fileTable).withAlphaComponent(0.14)
        iconBg.layer.cornerRadius = 10

        let iconView = UIImageView(image: RemoteTableReaderController.tablerImage(named: LobsterIconName.table.rawValue, size: 22))
        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.tintColor = UIColor(LobsterTheme.Colors.fileTable)
        iconView.contentMode = .scaleAspectFit
        iconBg.addSubview(iconView)

        let nameLabel = UILabel()
        nameLabel.translatesAutoresizingMaskIntoConstraints = false
        nameLabel.text = fileName
        nameLabel.font = LobsterTypography.cardTitle.uiFont(at: LobsterTypography.cardTitle.pointSize)
        nameLabel.textColor = UIColor(LobsterTheme.Colors.titleText)
        nameLabel.lineBreakMode = .byTruncatingMiddle

        let metaLabel = UILabel()
        metaLabel.translatesAutoresizingMaskIntoConstraints = false
        metaLabel.text = "CSV  \(RemoteTableExport.formattedByteSize(byteCount))"
        metaLabel.font = LobsterTypography.caption.uiFont(at: LobsterTypography.caption.pointSize)
        metaLabel.textColor = UIColor(LobsterTheme.Colors.secondaryText)

        let textStack = UIStackView(arrangedSubviews: [nameLabel, metaLabel])
        textStack.axis = .vertical
        textStack.spacing = 2
        textStack.translatesAutoresizingMaskIntoConstraints = false

        let closeButton = UIButton(type: .system)
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        closeButton.setImage(RemoteTableReaderController.tablerImage(named: LobsterIconName.close.rawValue, size: 18), for: .normal)
        closeButton.tintColor = UIColor(LobsterTheme.Colors.secondaryText)
        closeButton.accessibilityLabel = L10n.source("关闭")
        closeButton.addTarget(self, action: #selector(handleBackdropTap), for: .touchUpInside)

        let headerRow = UIView()
        headerRow.translatesAutoresizingMaskIntoConstraints = false
        headerRow.addSubview(iconBg)
        headerRow.addSubview(textStack)
        headerRow.addSubview(closeButton)
        sheet.addSubview(headerRow)

        let divider = UIView()
        divider.translatesAutoresizingMaskIntoConstraints = false
        divider.backgroundColor = UIColor(LobsterTheme.Colors.subtleBorder)
        sheet.addSubview(divider)

        let localItem = makeActionItem(
            icon: RemoteTableReaderController.tablerDownloadImage(size: 22),
            title: L10n.source("本地保存"),
            action: #selector(handleSaveLocal)
        )
        let imageItem = makeActionItem(
            icon: RemoteTableReaderController.tablerImage(named: LobsterIconName.photo.rawValue, size: 22),
            title: L10n.source("转存图片"),
            action: #selector(handleSaveImage)
        )
        let moreItem = makeActionItem(
            icon: Self.ellipsisImage(size: 22),
            title: L10n.source("其他"),
            action: #selector(handleSystemShare)
        )

        let actionsStack = UIStackView(arrangedSubviews: [localItem, imageItem, moreItem])
        actionsStack.axis = .horizontal
        actionsStack.spacing = isLandscape ? 28 : 24
        actionsStack.alignment = .top
        actionsStack.translatesAutoresizingMaskIntoConstraints = false
        sheet.addSubview(actionsStack)

        let bottomConstraint = sheet.bottomAnchor.constraint(equalTo: bottomAnchor, constant: 240)
        sheetBottomConstraint = bottomConstraint

        var constraints: [NSLayoutConstraint] = [
            backdrop.topAnchor.constraint(equalTo: topAnchor),
            backdrop.leadingAnchor.constraint(equalTo: leadingAnchor),
            backdrop.trailingAnchor.constraint(equalTo: trailingAnchor),
            backdrop.bottomAnchor.constraint(equalTo: bottomAnchor),

            bottomConstraint,

            iconBg.leadingAnchor.constraint(equalTo: headerRow.leadingAnchor),
            iconBg.centerYAnchor.constraint(equalTo: headerRow.centerYAnchor),
            iconBg.widthAnchor.constraint(equalToConstant: 40),
            iconBg.heightAnchor.constraint(equalToConstant: 40),

            iconView.centerXAnchor.constraint(equalTo: iconBg.centerXAnchor),
            iconView.centerYAnchor.constraint(equalTo: iconBg.centerYAnchor),

            textStack.leadingAnchor.constraint(equalTo: iconBg.trailingAnchor, constant: 12),
            textStack.centerYAnchor.constraint(equalTo: headerRow.centerYAnchor),
            textStack.trailingAnchor.constraint(lessThanOrEqualTo: closeButton.leadingAnchor, constant: -8),

            closeButton.trailingAnchor.constraint(equalTo: headerRow.trailingAnchor, constant: 6),
            closeButton.centerYAnchor.constraint(equalTo: headerRow.centerYAnchor),
            closeButton.widthAnchor.constraint(equalToConstant: 40),
            closeButton.heightAnchor.constraint(equalToConstant: 40),

            headerRow.topAnchor.constraint(equalTo: sheet.topAnchor, constant: 18),
            headerRow.leadingAnchor.constraint(equalTo: sheet.leadingAnchor, constant: 20),
            headerRow.trailingAnchor.constraint(equalTo: sheet.trailingAnchor, constant: -20),
            headerRow.heightAnchor.constraint(equalToConstant: 44),

            divider.topAnchor.constraint(equalTo: headerRow.bottomAnchor, constant: 14),
            divider.leadingAnchor.constraint(equalTo: sheet.leadingAnchor, constant: 20),
            divider.trailingAnchor.constraint(equalTo: sheet.trailingAnchor, constant: -20),
            divider.heightAnchor.constraint(equalToConstant: 0.5),

            actionsStack.topAnchor.constraint(equalTo: divider.bottomAnchor, constant: 18),
            actionsStack.leadingAnchor.constraint(equalTo: sheet.leadingAnchor, constant: 24),
            actionsStack.trailingAnchor.constraint(lessThanOrEqualTo: sheet.trailingAnchor, constant: -24),
            actionsStack.bottomAnchor.constraint(equalTo: sheet.bottomAnchor, constant: -(max(bottomInset, 12) + 14))
        ]

        if isLandscape {
            constraints.append(contentsOf: [
                sheet.centerXAnchor.constraint(equalTo: centerXAnchor),
                sheet.widthAnchor.constraint(equalToConstant: 440),
                sheet.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -48)
            ])
        } else {
            constraints.append(contentsOf: [
                sheet.leadingAnchor.constraint(equalTo: leadingAnchor),
                sheet.trailingAnchor.constraint(equalTo: trailingAnchor)
            ])
        }
        NSLayoutConstraint.activate(constraints)
    }

    private func makeActionItem(icon: UIImage?, title: String, action: Selector) -> UIView {
        let container = UIView()
        container.translatesAutoresizingMaskIntoConstraints = false

        let circle = UIButton(type: .system)
        circle.translatesAutoresizingMaskIntoConstraints = false
        circle.setImage(icon, for: .normal)
        circle.tintColor = UIColor(LobsterTheme.Colors.primaryText)
        circle.backgroundColor = UIColor(LobsterTheme.Colors.surface)
        circle.layer.cornerRadius = 26
        circle.accessibilityLabel = title
        circle.addTarget(self, action: action, for: .touchUpInside)
        container.addSubview(circle)

        let label = UILabel()
        label.translatesAutoresizingMaskIntoConstraints = false
        label.text = title
        label.font = LobsterTypography.caption.uiFont(at: LobsterTypography.caption.pointSize)
        label.textColor = UIColor(LobsterTheme.Colors.primaryText)
        label.textAlignment = .center
        container.addSubview(label)

        NSLayoutConstraint.activate([
            circle.topAnchor.constraint(equalTo: container.topAnchor),
            circle.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            circle.widthAnchor.constraint(equalToConstant: 52),
            circle.heightAnchor.constraint(equalToConstant: 52),

            label.topAnchor.constraint(equalTo: circle.bottomAnchor, constant: 8),
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            container.widthAnchor.constraint(greaterThanOrEqualToConstant: 56)
        ])
        return container
    }

    private static func ellipsisImage(size: CGFloat) -> UIImage {
        let target = CGSize(width: size, height: size)
        let renderer = UIGraphicsImageRenderer(size: target)
        let image = renderer.image { ctx in
            let cg = ctx.cgContext
            let scale = size / 24.0
            cg.scaleBy(x: scale, y: scale)
            cg.setFillColor(UIColor.black.cgColor)
            for cx in [5.5, 12.0, 18.5] {
                cg.fillEllipse(in: CGRect(x: cx - 1.5, y: 10.5, width: 3, height: 3))
            }
        }
        return image.withRenderingMode(.alwaysTemplate)
    }

    func animateIn() {
        layoutIfNeeded()
        sheetBottomConstraint?.constant = 0
        let duration: TimeInterval = UIAccessibility.isReduceMotionEnabled ? 0 : 0.24
        UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseOut]) {
            self.backdrop.alpha = 1
            self.layoutIfNeeded()
        }
    }

    func animateOut(completion: @escaping () -> Void) {
        sheetBottomConstraint?.constant = 260
        let duration: TimeInterval = UIAccessibility.isReduceMotionEnabled ? 0 : 0.18
        UIView.animate(withDuration: duration, delay: 0, options: [.curveEaseIn], animations: {
            self.backdrop.alpha = 0
            self.layoutIfNeeded()
        }) { _ in
            completion()
        }
    }

    @objc private func handleBackdropTap() { onDismiss() }
    @objc private func handleSaveLocal() { onSaveLocal() }
    @objc private func handleSaveImage() { onSaveImage() }
    @objc private func handleSystemShare() { onSystemShare() }
}

private final class RemoteTableExportSheetController: UIViewController {
    private let prepared: RemoteTableExport.PreparedCSV
    private let onSaveLocal: () -> Void
    private let onSaveImage: () -> Void
    private let onSystemShare: () -> Void
    private let onCancel: () -> Void
    private var sheetView: RemoteTableExportSheetView?

    init(
        prepared: RemoteTableExport.PreparedCSV,
        onSaveLocal: @escaping () -> Void,
        onSaveImage: @escaping () -> Void,
        onSystemShare: @escaping () -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.prepared = prepared
        self.onSaveLocal = onSaveLocal
        self.onSaveImage = onSaveImage
        self.onSystemShare = onSystemShare
        self.onCancel = onCancel
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        let bottomInset = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).first(where: \.isKeyWindow)?.safeAreaInsets.bottom ?? 0
        let sheet = RemoteTableExportSheetView(
            fileName: prepared.fileName,
            byteCount: prepared.byteCount,
            isLandscape: false,
            bottomInset: bottomInset,
            onSaveLocal: { [weak self] in self?.finish(action: self?.onSaveLocal) },
            onSaveImage: { [weak self] in self?.finish(action: self?.onSaveImage) },
            onSystemShare: { [weak self] in self?.finish(action: self?.onSystemShare) },
            onDismiss: { [weak self] in self?.finish(action: self?.onCancel) }
        )
        sheet.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(sheet)
        NSLayoutConstraint.activate([
            sheet.topAnchor.constraint(equalTo: view.topAnchor),
            sheet.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            sheet.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            sheet.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        sheetView = sheet
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        sheetView?.animateIn()
    }

    private func finish(action: (() -> Void)?) {
        guard let sheetView else {
            dismiss(animated: false) { action?() }
            return
        }
        sheetView.animateOut { [weak self] in
            self?.dismiss(animated: false) { action?() }
        }
    }
}

/// Full-screen landscape table reader rendered inside a rotated container so the
/// underlying SwiftUI conversation and its WKWebViews never undergo a scene-wide
/// orientation relayout storm.
private final class RemoteTableReaderController: UIViewController, WKNavigationDelegate {
    private let tableHTML: String
    private let markdown: String
    private let csv: String
    private let stageView = UIView()
    private var stageWidthConstraint: NSLayoutConstraint?
    private var stageHeightConstraint: NSLayoutConstraint?
    private var stageTopConstraint: NSLayoutConstraint?
    private var stageLeadingConstraint: NSLayoutConstraint?
    private var stageTrailingConstraint: NSLayoutConstraint?
    private var stageBottomConstraint: NSLayoutConstraint?
    private var webView: WKWebView?
    private var copyButton: UIButton?
    private var copyResetWork: DispatchWorkItem?
    private var exportSheetOverlay: RemoteTableExportSheetView?
    private var stageToastLabel: UILabel?
    private var stageToastWork: DispatchWorkItem?

    init(tableHTML: String, markdown: String, csv: String) {
        self.tableHTML = tableHTML
        self.markdown = markdown
        self.csv = csv
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override var prefersStatusBarHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(LobsterTheme.Colors.surface)

        stageView.translatesAutoresizingMaskIntoConstraints = false
        stageView.backgroundColor = .clear
        view.addSubview(stageView)

        let widthConstraint = stageView.widthAnchor.constraint(equalToConstant: 1)
        let heightConstraint = stageView.heightAnchor.constraint(equalToConstant: 1)
        stageWidthConstraint = widthConstraint
        stageHeightConstraint = heightConstraint
        NSLayoutConstraint.activate([
            stageView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stageView.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            widthConstraint,
            heightConstraint
        ])

        let contentContainer = UIView()
        contentContainer.translatesAutoresizingMaskIntoConstraints = false
        stageView.addSubview(contentContainer)

        let topC = contentContainer.topAnchor.constraint(equalTo: stageView.topAnchor, constant: 12)
        let leadingC = contentContainer.leadingAnchor.constraint(equalTo: stageView.leadingAnchor, constant: 16)
        let trailingC = contentContainer.trailingAnchor.constraint(equalTo: stageView.trailingAnchor, constant: -16)
        let bottomC = contentContainer.bottomAnchor.constraint(equalTo: stageView.bottomAnchor, constant: -12)
        stageTopConstraint = topC
        stageLeadingConstraint = leadingC
        stageTrailingConstraint = trailingC
        stageBottomConstraint = bottomC
        NSLayoutConstraint.activate([topC, leadingC, trailingC, bottomC])

        let topBar = UIView()
        topBar.translatesAutoresizingMaskIntoConstraints = false
        contentContainer.addSubview(topBar)

        let backButton = makeNavIconButton(
            image: Self.tablerImage(named: LobsterIconName.chevronLeft.rawValue, size: 32),
            accessibilityLabel: L10n.text("common.back"),
            action: #selector(close),
            hitSize: 44
        )
        topBar.addSubview(backButton)

        let titleLabel = UILabel()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.text = L10n.source("表格")
        titleLabel.font = LobsterTypography.navigationTitle.uiFont(at: LobsterTypography.navigationTitle.pointSize)
        titleLabel.textColor = UIColor(LobsterTheme.Colors.titleText)
        titleLabel.textAlignment = .center
        titleLabel.accessibilityTraits.insert(.header)
        topBar.addSubview(titleLabel)

        let copy = makeNavIconButton(
            image: Self.tablerImage(named: LobsterIconName.copy.rawValue, size: 20),
            accessibilityLabel: L10n.source("复制表格"),
            action: #selector(copyTable),
            hitSize: 38
        )
        let download = makeNavIconButton(
            image: Self.tablerDownloadImage(size: 20),
            accessibilityLabel: L10n.source("下载表格"),
            action: #selector(downloadTable),
            hitSize: 38
        )
        copyButton = copy
        let actionStack = UIStackView(arrangedSubviews: [copy, download])
        actionStack.axis = .horizontal
        actionStack.spacing = 4
        actionStack.translatesAutoresizingMaskIntoConstraints = false
        topBar.addSubview(actionStack)

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.addUserScript(RemoteCodeReaderController.labelsScript)
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.remoteTableReader = true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))

        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.bounces = false
        web.scrollView.alwaysBounceHorizontal = false
        web.scrollView.alwaysBounceVertical = false
        web.translatesAutoresizingMaskIntoConstraints = false
        contentContainer.addSubview(web)
        webView = web

        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: contentContainer.topAnchor),
            topBar.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
            topBar.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
            topBar.heightAnchor.constraint(equalToConstant: 44),

            backButton.leadingAnchor.constraint(equalTo: topBar.leadingAnchor, constant: -6),
            backButton.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            titleLabel.centerXAnchor.constraint(equalTo: topBar.centerXAnchor),
            titleLabel.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            actionStack.trailingAnchor.constraint(equalTo: topBar.trailingAnchor),
            actionStack.centerYAnchor.constraint(equalTo: topBar.centerYAnchor),

            web.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 10),
            web.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: contentContainer.bottomAnchor)
        ])

        let document = RemoteMarkdownRenderer.tableReaderDocument(
            tableHTML: tableHTML,
            bodyPointSize: RemoteMarkdownTone.primary.pointSize,
            tone: .primary
        )
        web.loadHTMLString(document, baseURL: Bundle.main.url(forResource: "MarkdownAssets", withExtension: nil))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        let safe = view.safeAreaInsets
        let isPortrait = bounds.height > bounds.width
        if isPortrait {
            stageView.transform = CGAffineTransform(rotationAngle: .pi / 2)
            stageWidthConstraint?.constant = bounds.height
            stageHeightConstraint?.constant = bounds.width
            // After rotating 90° clockwise, portrait top safe area sits on the left
            // and portrait bottom safe area sits on the right.
            stageLeadingConstraint?.constant = max(16, safe.top + 8)
            stageTrailingConstraint?.constant = -max(16, safe.bottom + 8)
            stageTopConstraint?.constant = max(12, safe.right + 8)
            stageBottomConstraint?.constant = -max(12, safe.left + 8)
        } else {
            stageView.transform = .identity
            stageWidthConstraint?.constant = bounds.width
            stageHeightConstraint?.constant = bounds.height
            stageLeadingConstraint?.constant = max(16, safe.left + 8)
            stageTrailingConstraint?.constant = -max(16, safe.right + 8)
            stageTopConstraint?.constant = max(12, safe.top + 8)
            stageBottomConstraint?.constant = -max(12, safe.bottom + 8)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        RemoteMarkdownWebView.disableChildScrollBounce(in: webView)
    }

    private func makeNavIconButton(
        image: UIImage?,
        accessibilityLabel: String,
        action: Selector,
        hitSize: CGFloat
    ) -> UIButton {
        let button = UIButton(type: .system)
        button.translatesAutoresizingMaskIntoConstraints = false
        button.setImage(image, for: .normal)
        button.tintColor = UIColor(LobsterTheme.Colors.primaryText)
        button.accessibilityLabel = accessibilityLabel
        button.addTarget(self, action: action, for: .touchUpInside)
        NSLayoutConstraint.activate([
            button.widthAnchor.constraint(equalToConstant: hitSize),
            button.heightAnchor.constraint(equalToConstant: hitSize)
        ])
        return button
    }

    static func tablerImage(named assetName: String, size: CGFloat) -> UIImage? {
        guard let source = UIImage(named: assetName) else { return nil }
        let target = CGSize(width: size, height: size)
        let renderer = UIGraphicsImageRenderer(size: target)
        let scaled = renderer.image { _ in
            source.draw(in: CGRect(origin: .zero, size: target))
        }
        return scaled.withRenderingMode(.alwaysTemplate)
    }

    /// Matches the Tabler download SVG used in `remote-markdown.js`.
    static func tablerDownloadImage(size: CGFloat) -> UIImage {
        let target = CGSize(width: size, height: size)
        let renderer = UIGraphicsImageRenderer(size: target)
        let image = renderer.image { ctx in
            let cg = ctx.cgContext
            let scale = size / 24.0
            cg.scaleBy(x: scale, y: scale)
            cg.setStrokeColor(UIColor.black.cgColor)
            cg.setLineWidth(2.0)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)

            let tray = UIBezierPath()
            tray.move(to: CGPoint(x: 4, y: 17))
            tray.addLine(to: CGPoint(x: 4, y: 19))
            tray.addArc(withCenter: CGPoint(x: 6, y: 19), radius: 2, startAngle: .pi, endAngle: .pi / 2, clockwise: false)
            tray.addLine(to: CGPoint(x: 18, y: 21))
            tray.addArc(withCenter: CGPoint(x: 18, y: 19), radius: 2, startAngle: .pi / 2, endAngle: 0, clockwise: false)
            tray.addLine(to: CGPoint(x: 20, y: 17))
            cg.addPath(tray.cgPath)

            let arrow = UIBezierPath()
            arrow.move(to: CGPoint(x: 7, y: 11))
            arrow.addLine(to: CGPoint(x: 12, y: 16))
            arrow.addLine(to: CGPoint(x: 17, y: 11))
            arrow.move(to: CGPoint(x: 12, y: 4))
            arrow.addLine(to: CGPoint(x: 12, y: 16))
            cg.addPath(arrow.cgPath)

            cg.strokePath()
        }
        return image.withRenderingMode(.alwaysTemplate)
    }

    @objc private func copyTable() {
        UIPasteboard.general.string = markdown
        LobsterHaptics.play(.copied)
        copyButton?.setImage(Self.tablerImage(named: LobsterIconName.check.rawValue, size: 20), for: .normal)
        copyResetWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.copyButton?.setImage(Self.tablerImage(named: LobsterIconName.copy.rawValue, size: 20), for: .normal)
        }
        copyResetWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8, execute: work)
    }

    @objc private func downloadTable(_ sender: UIButton) {
        guard exportSheetOverlay == nil else { return }
        RemoteTableExport.prepareCSV(csv) { [weak self, weak sender] prepared in
            guard let self, let prepared, self.exportSheetOverlay == nil else {
                if let prepared { RemoteTableExport.cleanup(prepared) }
                return
            }
            let anchor = sender ?? self.view!
            let sheet = RemoteTableExportSheetView(
                fileName: prepared.fileName,
                byteCount: prepared.byteCount,
                isLandscape: true,
                bottomInset: 8,
                onSaveLocal: { [weak self, weak anchor] in
                    self?.dismissExportSheet {
                        guard let self else { RemoteTableExport.cleanup(prepared); return }
                        RemoteTableExport.presentDocumentExporter(prepared, from: anchor ?? self.view, in: self)
                    }
                },
                onSaveImage: { [weak self] in
                    self?.dismissExportSheet {
                        RemoteTableExport.cleanup(prepared)
                        guard let self else { return }
                        RemoteTableExport.saveTableAsImage(tableHTML: self.tableHTML) { [weak self] message in
                            self?.showStageToast(message)
                        }
                    }
                },
                onSystemShare: { [weak self, weak anchor] in
                    self?.dismissExportSheet {
                        guard let self else { RemoteTableExport.cleanup(prepared); return }
                        RemoteTableExport.presentSystemShare(prepared, from: anchor ?? self.view, in: self)
                    }
                },
                onDismiss: { [weak self] in
                    self?.dismissExportSheet {
                        RemoteTableExport.cleanup(prepared)
                    }
                }
            )
            sheet.translatesAutoresizingMaskIntoConstraints = false
            self.stageView.addSubview(sheet)
            NSLayoutConstraint.activate([
                sheet.topAnchor.constraint(equalTo: self.stageView.topAnchor),
                sheet.leadingAnchor.constraint(equalTo: self.stageView.leadingAnchor),
                sheet.trailingAnchor.constraint(equalTo: self.stageView.trailingAnchor),
                sheet.bottomAnchor.constraint(equalTo: self.stageView.bottomAnchor)
            ])
            self.exportSheetOverlay = sheet
            sheet.animateIn()
        }
    }

    private func showStageToast(_ message: String) {
        stageToastWork?.cancel()
        stageToastLabel?.removeFromSuperview()
        let pill = UILabel()
        pill.translatesAutoresizingMaskIntoConstraints = false
        pill.text = "  \(message)  "
        pill.font = LobsterTypography.secondaryBody.uiFont(at: LobsterTypography.secondaryBody.pointSize)
        pill.textColor = .white
        pill.backgroundColor = UIColor.black.withAlphaComponent(0.78)
        pill.textAlignment = .center
        pill.layer.cornerRadius = 18
        pill.layer.masksToBounds = true
        pill.alpha = 0
        stageView.addSubview(pill)
        NSLayoutConstraint.activate([
            pill.centerXAnchor.constraint(equalTo: stageView.centerXAnchor),
            pill.bottomAnchor.constraint(equalTo: stageView.bottomAnchor, constant: -28),
            pill.heightAnchor.constraint(equalToConstant: 36),
            pill.widthAnchor.constraint(lessThanOrEqualTo: stageView.widthAnchor, constant: -48)
        ])
        stageToastLabel = pill
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.18) {
            pill.alpha = 1
        }
        let work = DispatchWorkItem { [weak self, weak pill] in
            guard let pill else { return }
            UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2, animations: {
                pill.alpha = 0
            }) { _ in
                pill.removeFromSuperview()
                if self?.stageToastLabel === pill { self?.stageToastLabel = nil }
            }
        }
        stageToastWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: work)
    }

    private func dismissExportSheet(completion: @escaping () -> Void) {
        guard let sheet = exportSheetOverlay else { completion(); return }
        exportSheetOverlay = nil
        sheet.animateOut {
            sheet.removeFromSuperview()
            completion()
        }
    }

    @objc private func close() {
        dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
    }
}

enum RemoteMarkdownRenderer {
    // Down's default DownView template ships this resource. Our custom WKWebView
    // uses toHTML(), so it must explicitly load the same bundled highlighter.
    private static let codeHighlightScript: String = {
        let bundles = [Bundle.main, Bundle(for: DownView.self)]
        for bundle in bundles {
            if let resource = bundle.url(forResource: "DownView", withExtension: "bundle"),
               let script = try? String(contentsOf: resource.appendingPathComponent("js/highlight.min.js"),
                                        encoding: .utf8) {
                // The XML grammar contains a literal closing script tag. Escape
                // its slash so HTML cannot terminate our inline script early.
                return script.replacingOccurrences(of: "</script", with: "<\\/script",
                                                   options: .caseInsensitive)
            }
        }
        return "" // Code remains readable if the optional resource is unavailable.
    }()

    static let processPool = WKProcessPool()
    static let generationPlaceholder = "LOBSTERMARKDOWNGENERATION"

    private static let documentCache: NSCache<NSString, NSString> = {
        let cache = NSCache<NSString, NSString>()
        cache.countLimit = 80
        cache.totalCostLimit = 4 * 1_024 * 1_024
        return cache
    }()

    private static let heightCache: NSCache<NSString, NSNumber> = {
        let cache = NSCache<NSString, NSNumber>()
        cache.countLimit = 160
        return cache
    }()

    static func cacheKey(
        for source: String,
        tone: RemoteMarkdownTone,
        artifactLinks: RemoteMarkdownArtifactLinkContext = .empty
    ) -> String {
        "remote-markdown-v22:\(tone.rawValue):\(tone.pointSize):\(artifactLinks.cacheFingerprint):" + source
    }

    static func cachedDocument(for key: String) -> String? {
        documentCache.object(forKey: key as NSString) as String?
    }

    static func cachedHeight(
        for source: String,
        tone: RemoteMarkdownTone,
        artifactLinks: RemoteMarkdownArtifactLinkContext = .empty
    ) -> CGFloat? {
        cachedHeight(forKey: cacheKey(for: source, tone: tone, artifactLinks: artifactLinks))
    }

    private static func cachedHeight(forKey key: String) -> CGFloat? {
        heightCache.object(forKey: key as NSString).map(CGFloat.init(truncating:))
    }

    static func cacheHeight(_ height: CGFloat, for key: String) {
        guard height.isFinite, height >= 1 else { return }
        heightCache.setObject(NSNumber(value: Double(height)), forKey: key as NSString)
    }

    static func cache(_ document: String, for key: String, cost: Int) {
        documentCache.setObject(document as NSString, forKey: key as NSString, cost: cost)
    }

    static func htmlBody(
        for source: String,
        artifactLinks: RemoteMarkdownArtifactLinkContext = .empty,
        suppressStandaloneMatchedLines: Bool = true
    ) throws -> String {
        let protected = RemoteMathPlaceholderProcessor.protect(source)
        let links = RemoteMarkdownLinkProcessor.protect(
            protected.markdown,
            context: artifactLinks,
            suppressStandaloneMatchedLines: suppressStandaloneMatchedLines
        )
        let disclosures = RemoteMarkdownDisclosureProcessor.protect(links.markdown)
        let extracted = RemoteMarkdownTableProcessor.extract(from: disclosures.markdown)
        var body = try markdownHTML(extracted.markdown)
        for (index, table) in extracted.tables.enumerated() {
            let token = RemoteMarkdownTableProcessor.token(index)
            let tableHTML = try html(for: table)
            body = body.replacingOccurrences(of: "<p>\(token)</p>\n", with: tableHTML + "\n")
            body = body.replacingOccurrences(of: "<p>\(token)</p>", with: tableHTML)
        }
        body = disclosures.restore(in: body)
        body = links.restore(in: body)
        protected.formulas.enumerated().forEach { index, formula in
            let token = RemoteMathPlaceholderProcessor.token(index)
            let cssClass = formula.isDisplay ? "math-source math-display" : "math-source math-inline"
            let element = "<span class=\"\(cssClass)\" data-display=\"\(formula.isDisplay ? "true" : "false")\">\(escapeHTML(formula.latex))</span>"
            body = body.replacingOccurrences(of: token, with: element)
        }

        return body
    }

    static func document(
        for source: String,
        bodyPointSize: CGFloat,
        tone: RemoteMarkdownTone,
        artifactLinks: RemoteMarkdownArtifactLinkContext = .empty
    ) throws -> String {
        let body = try htmlBody(
            for: source,
            artifactLinks: artifactLinks,
            suppressStandaloneMatchedLines: tone == .primary
        )
        return htmlDocument(body: body, bodyPointSize: bodyPointSize, tone: tone)
    }

    static func tableReaderDocument(tableHTML: String, bodyPointSize: CGFloat, tone: RemoteMarkdownTone) -> String {
        htmlDocument(body: tableHTML, bodyPointSize: bodyPointSize, tone: tone)
    }

    static func tableImageDocument(tableHTML: String, bodyPointSize: CGFloat, tone: RemoteMarkdownTone) -> String {
        let wrapped = "<div class=\"table-export-card\">\(tableHTML)</div>"
        return htmlDocument(body: wrapped, bodyPointSize: bodyPointSize, tone: tone)
    }

    private static func htmlDocument(body: String, bodyPointSize: CGFloat, tone: RemoteMarkdownTone) -> String {
        return """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
          <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; font-src 'self'; img-src data:">
          <link rel="stylesheet" href="katex.min.css">
          <style>
            :root { color-scheme: light dark; }
            * { box-sizing: border-box; }
            html { -webkit-text-size-adjust: 100%; }
            html, body { margin: 0; padding: 0; background: transparent; }
            #content { display: flow-root; }
            @keyframes lobster-reveal { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
            .stream-enter { animation: lobster-reveal 0.22s cubic-bezier(0.22, 1, 0.36, 1) both; }
            @media (prefers-reduced-motion: reduce) { .stream-enter { animation: none; } }
            body { color: \(tone.lightCSS); font: 400 \(bodyPointSize)px -apple-system, BlinkMacSystemFont, sans-serif; line-height: 1.62; letter-spacing: 0; overflow-wrap: anywhere; }
            strong, b { font-weight: 600; }
            p { margin: 0 0 0.85em; }
            p:last-child, ul:last-child, ol:last-child, blockquote:last-child, pre:last-child, .code-block:last-child, .table-container:last-child { margin-bottom: 0; }
            h1, h2, h3, h4, h5, h6 { line-height: 1.35; font-weight: 600; }
            :is(h1, h2, h3, h4, h5, h6, th, summary) :is(strong, b) { font-weight: inherit; }
            h1 { font-size: 1.25em; font-weight: 600; line-height: 1.32; margin: 1.35em 0 0.5em; letter-spacing: -0.01em; }
            h2 { font-size: 1.15em; font-weight: 600; line-height: 1.35; margin: 1.25em 0 0.45em; letter-spacing: -0.006em; }
            h3 { font-size: 1.06em; font-weight: 600; line-height: 1.4; margin: 1.1em 0 0.38em; }
            h4, h5, h6 { font-size: 1em; font-weight: 600; line-height: 1.45; margin: 0.95em 0 0.32em; }
            h1:first-child, h2:first-child, h3:first-child, h4:first-child, h5:first-child, h6:first-child { margin-top: 0; }
            ul, ol { margin: 0.35em 0 0.85em; }
            ul { padding-left: 1.35em; }
            ol { padding-left: 1.55em; }
            li { margin: 0.38em 0; padding-left: 0.14em; }
            li > p { margin: 0 0 0.4em; }
            li > p:last-child { margin-bottom: 0; }
            ul ul, ul ol, ol ul, ol ol { margin: 0.28em 0 0.35em; }
            ol > li::marker { font-variant-numeric: tabular-nums; }
            blockquote { margin: 0.8em 0; padding: 0.2em 0 0.2em 0.9em; border-left: 2.5px solid #d4d8e2; color: #5c6170; }
            code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.875em; background: #f2f4f8; border-radius: 5px; padding: 0.12em 0.36em; }
            pre { overflow-x: auto; margin: 0.85em 0; padding: 0.75em 14px; background: #f6f7fa; border-radius: 12px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.58; tab-size: 4; }
            pre code { display: block; font-size: 0.8125em; line-height: 1.58; background: transparent; padding: 0; color: #1e2330; }
            .code-block { --code-surface: #f7f8fb; --code-header: #f0f2f7; --code-ink: #626570; --code-border: rgba(15, 23, 42, 0.08); --code-divider: rgba(15, 23, 42, 0.06); --code-active: rgba(15, 23, 42, 0.06); --code-copied: #4f46e5; margin: 0.85em 0; background: var(--code-surface); border: 1px solid var(--code-border); border-radius: 12px; overflow: hidden; }
            .code-toolbar, .table-toolbar, .code-status { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
            .code-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 36px; padding: 2px 5px 2px 14px; background: var(--code-header); color: var(--code-ink); border-bottom: 1px solid var(--code-divider); }
            .code-language { font-size: 0.8125em; font-weight: 500; line-height: 1.2; overflow-wrap: anywhere; min-width: 0; padding: 4px 0; }
            .code-actions { display: flex; align-items: center; gap: 2px; margin-left: auto; flex-shrink: 0; }
            .code-actions button { display: flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: inherit; font-size: inherit; cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease, transform 0.12s ease; -webkit-tap-highlight-color: transparent; }
            .code-actions button svg { width: clamp(14px, 0.94em, 18px); height: clamp(14px, 0.94em, 18px); display: block; }
            .code-actions button[hidden], .code-block pre[hidden] { display: none; }
            .code-actions button:active, .code-actions button[aria-pressed="true"] { background: var(--code-active); }
            .code-actions button:active { transform: scale(0.94); }
            .code-actions button[data-copied="true"] { color: var(--code-copied); }
            .code-actions button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
            @media (prefers-reduced-motion: reduce) { .code-actions button { transition: none; } .code-actions button:active { transform: none; } }
            .code-block pre { margin: 0; padding: 0.75em 14px; border-radius: 0; background: transparent; white-space: pre-wrap; overflow-wrap: anywhere; }
            .code-block[data-wrap="false"] pre { white-space: pre; overflow-wrap: normal; }
            .code-block[data-collapsed="true"] .code-toolbar { border-bottom: 0; }
            body.share .code-actions { display: none; }
            .code-status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
            html.code-reader, .code-reader body, .code-reader #content { height: 100%; overflow: hidden; }
            .code-reader .code-block { height: 100%; margin: 0; border: 0; border-radius: 0; display: flex; flex-direction: column; background: #fff; }
            .code-reader .code-toolbar { flex: 0 0 auto; background: var(--code-header); padding: 4px 8px 4px 16px; }
            .code-reader .code-actions button { width: 44px; height: 44px; }
            .code-reader .code-actions button svg { width: 18px; height: 18px; }
            .code-reader .code-language { font-size: 0.875em; padding-left: 0; }
            .code-reader .reader-body { flex: 1 1 auto; min-height: 0; overflow: auto; }
            .code-reader pre { position: relative; min-width: 100%; width: max-content; overflow: visible; padding: 16px 16px 24px 4em; }
            .code-reader pre code { display: block; line-height: 1.65; }
            .code-reader .code-block[data-wrap="true"] pre { width: auto; }
            .reader-gutter { position: absolute; top: 0; left: 0; width: 3.3em; user-select: none; -webkit-user-select: none; pointer-events: none; color: #70727a; }
            .reader-gutter span { position: absolute; right: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
            .code-reader [data-action="close"] { border-left: 1px solid var(--code-border); border-radius: 0; margin-left: 4px; }
            /* Match desktop CodeBlock's One Light / One Dark syntax palette. */
            .hljs-keyword { color: #a626a4; }
            .hljs-variable, .hljs-attribute, .hljs-tag { color: #e45649; }
            .hljs-title { color: #4078f2; }
            .hljs-literal, .hljs-built_in { color: #986801; }
            .hljs-subst { color: #383a42; }
            .hljs-number, .hljs-type { color: #c18401; }
            .hljs-regexp, .hljs-link { color: #0184bc; }
            .hljs-comment, .hljs-meta { color: #a0a1a7; }
            .hljs-string, .hljs-symbol { color: #50a14f; }
            .hljs-deletion { color: #ca1243; }
            details { margin: 0.85em 0; border: 1px solid #dfe1e8; border-radius: 10px; padding: 0 0.75em; }
            summary { display: flex; align-items: center; gap: 0.5em; min-height: 44px; padding: 0.55em 0; cursor: pointer; font-weight: 500; list-style: none; }
            summary::-webkit-details-marker { display: none; }
            summary::before { content: ''; flex: 0 0 0.45em; width: 0.45em; height: 0.45em; margin: 0 0.2em 0 0.05em; border-top: 1.5px solid currentColor; border-right: 1.5px solid currentColor; transform: rotate(45deg); }
            details[open] > summary::before { transform: rotate(135deg); }
            summary > p { display: inline; margin: 0; }
            summary:active { opacity: 0.65; }
            summary:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
            details[open] { padding-bottom: 0.75em; }
            a { color: #4a4dee; text-decoration: none; }
            .md-artifact-chip, .md-local-path-chip, .md-local-service-chip {
              display: inline-flex; align-items: center; gap: 0.34em; max-width: 100%;
              vertical-align: -0.14em; margin: 0 0.08em; padding: 0.14em 0.52em 0.14em 0.42em;
              border-radius: 7px; border: 1px solid rgba(15, 23, 42, 0.10);
              background: #f4f5f9; color: #151821; font: inherit; font-size: 0.88em;
              font-weight: 500; line-height: 1.38; text-align: left; cursor: pointer;
              -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; transition: background-color 0.14s ease, transform 0.12s ease;
            }
            .md-artifact-chip { background: #f2f4fb; border-color: rgba(74, 77, 238, 0.18); color: #1e2235; }
            .md-artifact-chip .md-chip-icon { color: #4a4dee; }
            .md-artifact-chip:active, .md-local-path-chip:active, .md-local-service-chip:active {
              background: #e8ebf5; transform: scale(0.97);
            }
            .md-local-path-chip, .md-local-service-chip { color: #4b5060; background: #f3f4f8; border-color: rgba(15, 23, 42, 0.08); }
            .md-chip-icon { width: 0.96em; height: 0.96em; flex-shrink: 0; color: #646a7a; }
            .md-chip-label { min-width: 0; overflow-wrap: anywhere; }
            .md-internal-pill, .md-local-path-ref {
              display: inline; padding: 0.08em 0.36em; border-radius: 5px;
              background: #f2f4f8; color: inherit; font-size: 0.91em; font-weight: 500;
              overflow-wrap: anywhere;
            }
            body.share .md-artifact-chip, body.share .md-local-path-chip, body.share .md-local-service-chip {
              pointer-events: none;
            }
            .table-container { --table-surface: #ffffff; --table-header: #f5f6f9; --table-border: #e6e8ee; --table-row-border: #eceef3; --table-ink: #626570; --table-active: #e8eaf2; --table-fade: #ffffff; max-width: 100%; margin: 0.85em 0; border-radius: 12px; border: 1px solid var(--table-border); overflow: hidden; background: var(--table-surface); }
            .table-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 5px 2px 14px; background: var(--table-header); border-bottom: 1px solid var(--table-border); color: var(--table-ink); }
            .table-title { font-size: 0.8125em; font-weight: 500; line-height: 1.2; min-width: 0; }
            .table-actions { display: flex; align-items: center; gap: 2px; margin-left: auto; flex-shrink: 0; }
            .table-actions button { display: flex; align-items: center; justify-content: center; width: 34px; height: 34px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: inherit; font-size: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
            .table-actions button svg { width: clamp(14px, 1em, 19px); height: clamp(14px, 1em, 19px); display: block; }
            .table-actions button:active { background: var(--table-active); }
            .table-actions button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
            .table-scroll-wrap { position: relative; max-width: 100%; }
            .table-scroll-wrap::before, .table-scroll-wrap::after { content: ''; position: absolute; top: 0; bottom: 0; width: 22px; pointer-events: none; opacity: 0; transition: opacity 0.16s ease; z-index: 1; }
            .table-scroll-wrap::before { left: 0; background: linear-gradient(to right, var(--table-fade), transparent); }
            .table-scroll-wrap::after { right: 0; background: linear-gradient(to left, var(--table-fade), transparent); }
            .table-scroll-wrap[data-fade-left="true"]::before { opacity: 1; }
            .table-scroll-wrap[data-fade-right="true"]::after { opacity: 1; }
            body.share .table-toolbar, body.share .table-scroll-wrap::before, body.share .table-scroll-wrap::after { display: none; }
            .table-scroll { max-width: 100%; overflow-x: auto; overscroll-behavior-x: none; overscroll-behavior: none; -webkit-overflow-scrolling: touch; }
            /* Prose may break long tokens; tables keep numbers intact and scroll locally. */
            table { border-collapse: collapse; min-width: 100%; font-size: 0.875em; overflow-wrap: normal; word-break: normal; line-height: 1.48; background: var(--table-surface); }
            th, td { min-width: 5.5em; border: 1px solid var(--table-row-border); padding: 0.68em 0.88em; text-align: left; vertical-align: top; }
            th:first-child, td:first-child { min-width: 6.5em; }
            /* Keep ten full-width glyphs after cell padding and borders. */
            html:not(.table-reader) body:not(.share) th.prose-column { min-width: 12.25em; }
            table tr:first-child th, table tr:first-child td { border-top: 0; }
            table tbody tr:last-child td { border-bottom: 0; }
            table th:first-child, table td:first-child { border-left: 0; }
            table th:last-child, table td:last-child { border-right: 0; }
            td a, td code { overflow-wrap: anywhere; }
            th { background: transparent; font-weight: 600; border-bottom-color: var(--table-border); }
            html.table-reader, .table-reader body { background: transparent; }
            .table-reader .table-container { margin: 0; border-radius: 16px; }
            .table-reader table { font-size: 0.94em; }
            .table-reader th, .table-reader td { padding: 0.85em 1.15em; }
            .table-export-card { padding: 20px; background: #f7f7f8; }
            .table-export-card .table-container { margin: 0; border-radius: 14px; }
            .table-export-card .table-scroll { overflow: visible; }
            .table-export-card .table-scroll-wrap::before, .table-export-card .table-scroll-wrap::after { display: none; }
            @media (prefers-color-scheme: dark) { .table-export-card { background: #202126; } }
            hr { border: 0; border-top: 0.5px solid rgba(15, 23, 42, 0.09); margin: 1.1em 0; }
            .math-inline { display: inline; }
            .math-display { display: block; max-width: 100%; overflow-x: auto; overflow-y: hidden; margin: 0.7em 0; padding: 0.15em 0; }
            .katex-display { margin: 0; text-align: left; }
            body.share { line-height: 1.85; }
            body.share .math-display { background: #fff; padding: 18px 6px; border-radius: 12px; margin: 18px 0; }
            body.share .katex-display { text-align: center; }
            body.share .math-inline { display:inline-block; max-width:100%; }
            body.share .math-display { overflow:visible; }
            body.share .katex-display > .katex { display:inline-block; }
            body.share .math-wrap > .katex, body.share .math-wrap > .katex-display > .katex { display:inline-block; max-width:100%; }
            body.share .math-wrap > .katex > .katex-html, body.share .math-wrap > .katex-display > .katex > .katex-html {
              white-space:normal; overflow-wrap:normal; line-height:1.8;
            }
            body.process { line-height: 1.56; }
            body.process p { margin: 0 0 0.65em; }
            body.process p:last-child { margin-bottom: 0; }
            body.process strong, body.process b { font-weight: 500; }
            body.process h1, body.process h2, body.process h3,
            body.process h4, body.process h5, body.process h6 { font-weight: 600; }
            body.process h1 { font-size: 1.12em; margin: 0.95em 0 0.35em; }
            body.process h2 { font-size: 1.06em; margin: 0.85em 0 0.3em; }
            body.process h3, body.process h4, body.process h5, body.process h6 { font-size: 1em; margin: 0.75em 0 0.25em; }
            body.process blockquote { color: inherit; }
            body.process a { color: #4547d6; }
            @media (prefers-color-scheme: dark) {
              body { color: \(tone.darkCSS); }
              body.share .math-display { background: #191c24; }
              blockquote { color: #9ea4b8; border-left-color: #3a4054; }
              .code-reader .code-block { background: #13161e; }
              .reader-gutter { color: #7e869b; }
              .code-block { --code-surface: #151821; --code-header: #1a1e29; --code-ink: #9ea4b8; --code-border: rgba(255, 255, 255, 0.09); --code-divider: rgba(255, 255, 255, 0.07); --code-active: rgba(255, 255, 255, 0.09); --code-copied: #818cf8; }
              code, pre { background: #1a1e29; }
              pre code, .hljs-subst { color: #d8dce8; }
              a { color: #818cf8; }
              .md-artifact-chip, .md-local-path-chip, .md-local-service-chip {
                background: #1c2030; border-color: rgba(255, 255, 255, 0.11); color: #eef0f6;
              }
              .md-artifact-chip { background: #1e2236; border-color: rgba(129, 140, 248, 0.28); }
              .md-artifact-chip .md-chip-icon { color: #818cf8; }
              .md-artifact-chip:active, .md-local-path-chip:active, .md-local-service-chip:active {
                background: #272c42;
              }
              .md-local-path-chip, .md-local-service-chip { color: #a8afc2; background: #191d29; border-color: rgba(255, 255, 255, 0.09); }
              .md-chip-icon { color: #949bb0; }
              .md-internal-pill, .md-local-path-ref { background: #1b1f2b; color: #dce0ec; }
              .table-container { --table-surface: #13161e; --table-header: #1a1e29; --table-border: rgba(255,255,255,0.09); --table-row-border: rgba(255,255,255,0.06); --table-ink: #9ea4b8; --table-active: #272c3c; --table-fade: #13161e; }
              .hljs-keyword { color: #c678dd; }
              .hljs-variable, .hljs-attribute, .hljs-tag { color: #e06c75; }
              .hljs-title { color: #61afef; }
              .hljs-literal, .hljs-built_in { color: #d19a66; }
              .hljs-number, .hljs-type { color: #e5c07b; }
              .hljs-regexp, .hljs-link { color: #56b6c2; }
              .hljs-comment, .hljs-meta { color: #7d8799; }
              .hljs-string, .hljs-symbol { color: #98c379; }
              .hljs-deletion { color: #ffffff; }
              hr { border-top-color: rgba(255, 255, 255, 0.09); }
              details { border-color: rgba(255, 255, 255, 0.12); }
              body.process a { color: #a5b4fc; }
            }
          </style>
        </head>
        <body class="\(tone.rawValue)">
          <main id="content">\(body)</main>
          <script src="katex.min.js"></script>
          <script>\(codeHighlightScript)</script>
          <script src="math-layout.js"></script>
          <script src="remote-markdown.js"></script>
          <script>window.remoteMarkdown.mount('\(generationPlaceholder)');</script>
        </body>
        </html>
        """
    }

    private static func html(for table: RemoteMarkdownTableProcessor.Table) throws -> String {
        let header = try table.headers.enumerated().map { index, value in
            "<th style=\"text-align:\(cssAlignment(table.alignments[index]))\">\(try inlineHTML(value))</th>"
        }.joined()
        let rows = try table.rows.map { row in
            let cells = try row.enumerated().map { index, value in
                "<td style=\"text-align:\(cssAlignment(table.alignments[index]))\">\(try inlineHTML(value))</td>"
            }.joined()
            return "<tr>\(cells)</tr>"
        }.joined()
        return "<table><thead><tr>\(header)</tr></thead><tbody>\(rows)</tbody></table>"
    }

    private static func markdownHTML(_ markdown: String) throws -> String {
        try RemoteMarkdownQuotedStrong.render(markdown) { try Down(markdownString: $0).toHTML(.safe) }
    }

    private static func inlineHTML(_ markdown: String) throws -> String {
        let html = try markdownHTML(markdown).trimmingCharacters(in: .whitespacesAndNewlines)
        guard html.hasPrefix("<p>"), html.hasSuffix("</p>") else { return html }
        return String(html.dropFirst(3).dropLast(4))
    }

    private static func cssAlignment(_ alignment: RemoteMarkdownTableProcessor.Alignment) -> String {
        switch alignment {
        case .leading: return "left"
        case .center: return "center"
        case .trailing: return "right"
        }
    }

    private static func escapeHTML(_ value: String) -> String {
        value
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }
}
