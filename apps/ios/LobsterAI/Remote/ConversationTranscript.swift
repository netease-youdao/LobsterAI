import AVKit
import ImageIO
import Photos
import QuickLook
import SwiftUI
import Toaster
import UIKit
import WebKit

/// Coordinates initial bottom anchoring and visible Markdown WebView completion behind an
/// opaque loading curtain so entering a conversation never flashes raw Markdown or jumps.
final class ConversationTranscriptRevealCoordinator {
    let markdownTracker = ConversationMarkdownRenderTracker()
    private(set) var policy = ConversationTranscriptRevealPolicy()
    private var settleWorkItem: DispatchWorkItem?
    private var safetyWorkItem: DispatchWorkItem?
    private var onReveal: (() -> Void)?
    private var hasStarted = false
    let settleDelay: TimeInterval
    let safetyTimeout: TimeInterval

    init(settleDelay: TimeInterval = 0.07, safetyTimeout: TimeInterval = 0.9) {
        self.settleDelay = settleDelay
        self.safetyTimeout = safetyTimeout
    }

    func start(waitsForInitialReveal: Bool, onReveal: @escaping () -> Void) {
        guard !hasStarted else { return }
        hasStarted = true
        self.onReveal = onReveal
        if !waitsForInitialReveal {
            completeReveal()
            return
        }
        markdownTracker.onPendingChanged = { [weak self] count in
            self?.markdownPendingChanged(count)
        }
        policy.setPendingMarkdownCount(markdownTracker.pendingCount)
        let safety = DispatchWorkItem { [weak self] in
            self?.completeReveal()
        }
        safetyWorkItem = safety
        DispatchQueue.main.asyncAfter(deadline: .now() + safetyTimeout, execute: safety)
        evaluate()
    }

    func markPositionAnchored() {
        guard !policy.isRevealed else { return }
        policy.markPositionAnchored()
        if hasStarted { evaluate() }
    }

    func markLayoutMutated() {
        guard !policy.isRevealed else { return }
        settleWorkItem?.cancel()
        settleWorkItem = nil
        if hasStarted { evaluate() }
    }

    private func markdownPendingChanged(_ count: Int) {
        guard !policy.isRevealed else { return }
        policy.setPendingMarkdownCount(count)
        settleWorkItem?.cancel()
        settleWorkItem = nil
        if hasStarted { evaluate() }
    }

    private func evaluate() {
        guard !policy.isRevealed else { return }
        settleWorkItem?.cancel()
        settleWorkItem = nil
        guard policy.canScheduleReveal else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.policy.canScheduleReveal else { return }
            self.completeReveal()
        }
        settleWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + settleDelay, execute: work)
    }

    private func completeReveal() {
        guard !policy.isRevealed else { return }
        policy.markRevealed()
        settleWorkItem?.cancel()
        settleWorkItem = nil
        safetyWorkItem?.cancel()
        safetyWorkItem = nil
        markdownTracker.stopTracking()
        let callback = onReveal
        onReveal = nil
        callback?()
    }

    func cancel() {
        settleWorkItem?.cancel()
        settleWorkItem = nil
        safetyWorkItem?.cancel()
        safetyWorkItem = nil
        if !policy.isRevealed {
            hasStarted = false
        }
        markdownTracker.onPendingChanged = nil
        onReveal = nil
    }

    deinit { cancel() }
}

/// Calm, ChatGPT-style centered loading state covering the conversation canvas until
/// messages and initial layout have settled. Keeps an optional grace delay so fast cached
/// restores dissolve seamlessly without flashing a single-frame spinner.
struct ConversationLoadingCurtain: View {
    var message: String? = nil
    var spinnerGraceDelay: TimeInterval = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showsSpinner: Bool
    @State private var graceWorkItem: DispatchWorkItem?

    init(message: String? = nil, spinnerGraceDelay: TimeInterval = 0) {
        self.message = message
        self.spinnerGraceDelay = spinnerGraceDelay
        _showsSpinner = State(initialValue: spinnerGraceDelay <= 0 || message != nil)
    }

    var body: some View {
        ZStack {
            LobsterTheme.Colors.surface
            if showsSpinner {
                if let message, !message.isEmpty {
                    RemoteLoadingView(text: message)
                        .padding(.horizontal, 24)
                } else {
                    LobsterActivityIndicator(size: 26)
                        .accessibilityLabel(Text(L10n.source("正在加载对话…")))
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear {
            guard !showsSpinner, spinnerGraceDelay > 0 else { return }
            let work = DispatchWorkItem {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                    showsSpinner = true
                }
            }
            graceWorkItem = work
            DispatchQueue.main.asyncAfter(deadline: .now() + spinnerGraceDelay, execute: work)
        }
        .onDisappear {
            graceWorkItem?.cancel()
            graceWorkItem = nil
        }
    }
}

/// The data source supplies rows and pagination. The list owns the viewport,
/// including any pending anchor while earlier rows are being prepended.
struct ConversationTranscript<Rows: View>: View {
    let snapshotToken: String
    let messageCount: Int
    let entryCount: Int
    let firstEntryID: String?
    let firstAnchor: String?
    let rowForAnchor: (String) -> String?
    let canLoadHistory: Bool
    let isLoadingHistory: Bool
    let loadHistory: () -> Bool
    var layoutRevision = 0
    var showsBottomFade = true
    var waitsForInitialReveal = false
    var spinnerGraceDelay: TimeInterval = 0
    var loadingMessage: String? = nil
    var onInitialReveal: (() -> Void)? = nil
    var startsInHistory = false
    var initialEntryID: String?
    var onHistoryInteraction: (() -> Void)?
    var onReturnToLatest: (() -> Void)?
    @State private var resolvedEntry = false
    @ViewBuilder let rows: () -> Rows

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var historyAnchor: String?
    @State private var generation = 0
    @State private var isReadingHistory = false
    @State private var scrollToBottomRequest = 0
    @State private var bottomLayoutRequest = 0
    @State private var interaction = RemoteConversationScrollInteraction()
    @State private var revealCoordinator = ConversationTranscriptRevealCoordinator()
    @State private var isRevealed: Bool

    init(
        snapshotToken: String,
        messageCount: Int,
        entryCount: Int,
        firstEntryID: String?,
        firstAnchor: String?,
        rowForAnchor: @escaping (String) -> String?,
        canLoadHistory: Bool,
        isLoadingHistory: Bool,
        loadHistory: @escaping () -> Bool,
        layoutRevision: Int = 0,
        showsBottomFade: Bool = true,
        waitsForInitialReveal: Bool = false,
        spinnerGraceDelay: TimeInterval = 0,
        loadingMessage: String? = nil,
        onInitialReveal: (() -> Void)? = nil,
        startsInHistory: Bool = false,
        initialEntryID: String? = nil,
        onHistoryInteraction: (() -> Void)? = nil,
        onReturnToLatest: (() -> Void)? = nil,
        @ViewBuilder rows: @escaping () -> Rows
    ) {
        self.snapshotToken = snapshotToken
        self.messageCount = messageCount
        self.entryCount = entryCount
        self.firstEntryID = firstEntryID
        self.firstAnchor = firstAnchor
        self.rowForAnchor = rowForAnchor
        self.canLoadHistory = canLoadHistory
        self.isLoadingHistory = isLoadingHistory
        self.loadHistory = loadHistory
        self.layoutRevision = layoutRevision
        self.showsBottomFade = showsBottomFade
        self.waitsForInitialReveal = waitsForInitialReveal
        self.spinnerGraceDelay = spinnerGraceDelay
        self.loadingMessage = loadingMessage
        self.onInitialReveal = onInitialReveal
        self.startsInHistory = startsInHistory
        self.initialEntryID = initialEntryID
        self.onHistoryInteraction = onHistoryInteraction
        self.onReturnToLatest = onReturnToLatest
        self.rows = rows
        _isRevealed = State(initialValue: !waitsForInitialReveal)
    }

    var body: some View {
        ScrollViewReader { proxy in
            transcriptList
                .environment(\.conversationMarkdownRenderTracker, isRevealed ? nil : revealCoordinator.markdownTracker)
                .background(RemoteSeparatorlessListBackground())
                .background(RemoteConversationListBridge(
                    snapshotToken: snapshotToken, messageCount: messageCount,
                    entryCount: entryCount, firstEntryID: firstEntryID,
                    canLoadHistory: canLoadHistory, isLoadingHistory: isLoadingHistory,
                    scrollToBottomRequest: scrollToBottomRequest, bottomLayoutRequest: bottomLayoutRequest,
                    loadHistory: beginHistoryLoad, readingHistoryChanged: { reading in
                        isReadingHistory = reading
                        if reading { generation &+= 1 } else { releaseHistoryAnchor() }
                    }, scrollInteraction: interaction, verticalDragBegan: {
                        releaseHistoryAnchor()
                        if startsInHistory { resolvedEntry = true; onHistoryInteraction?() }
                        dismissConversationKeyboard()
                    },
                    startsInHistory: startsInHistory,
                    isRevealed: isRevealed,
                    onInitialPositionReady: { revealCoordinator.markPositionAnchored() },
                    onInitialLayoutMutated: { revealCoordinator.markLayoutMutated() }
                ))
                .environment(\.remoteProcessExpansionChanged, { expanded in
                    if expanded {
                        historyAnchor = nil
                        generation &+= 1
                    }
                    interaction.setProcessExpanded(expanded)
                })
                .simultaneousGesture(TapGesture().onEnded { dismissConversationKeyboard() })
                .allowsHitTesting(isRevealed)
                .accessibilityHidden(!isRevealed)
                .overlay(alignment: .bottom) {
                    if showsBottomFade && isRevealed {
                        ConversationComposerFade()
                    }
                }
                .overlay(alignment: .bottom) {
                    ZStack {
                        if isReadingHistory && isRevealed {
                            returnToBottomButton
                                .transition(returnToBottomTransition)
                        }
                    }
                    .allowsHitTesting(isReadingHistory && isRevealed)
                    .animation(reduceMotion ? nil : returnToBottomAnimation, value: isReadingHistory)
                }
                .overlay {
                    if !isRevealed {
                        ConversationLoadingCurtain(
                            message: loadingMessage,
                            spinnerGraceDelay: spinnerGraceDelay
                        )
                        .transition(.opacity)
                    }
                }
                .onAppear {
                    if startsInHistory { locateInitialEntry(proxy) }
                    else { scheduleBottomLayout() }
                    revealCoordinator.start(waitsForInitialReveal: waitsForInitialReveal) {
                        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) {
                            isRevealed = true
                        }
                        onInitialReveal?()
                    }
                }
                .onChange(of: initialEntryID) { _ in
                    releaseHistoryAnchor()
                    locateInitialEntry(proxy)
                }
                .onChange(of: startsInHistory) { searching in
                    if !searching { returnToLatest() }
                }
                .onChange(of: snapshotToken) { _ in scheduleBottomLayout() }
                .onChange(of: layoutRevision) { _ in scheduleBottomLayout() }
                .onChange(of: firstEntryID) { _ in restoreHistoryAnchor(proxy) }
                .onDisappear {
                    generation &+= 1
                    historyAnchor = nil
                    revealCoordinator.cancel()
                }
        }
    }

    @ViewBuilder
    private var transcriptList: some View {
        if #available(iOS 18.0, *) {
            List(content: rows)
                .listStyle(.plain)
                .defaultScrollAnchor(startsInHistory ? .top : .bottom, for: .initialOffset)
        } else {
            List(content: rows)
                .listStyle(.plain)
        }
    }

    private func beginHistoryLoad() -> Bool {
        guard loadHistory() else { return false }
        historyAnchor = firstAnchor
        isReadingHistory = true
        generation &+= 1
        return true
    }

    // Rechecks can prepend another page after the pull spinner stops. The
    // user's next navigation, not the end of a request, releases this anchor.
    private func releaseHistoryAnchor() {
        guard historyAnchor != nil else { return }
        generation &+= 1
        historyAnchor = nil
    }

    private func restoreHistoryAnchor(_ proxy: ScrollViewProxy) {
        guard isReadingHistory, let historyAnchor else { return }
        generation &+= 1
        guard let row = rowForAnchor(historyAnchor) else {
            self.historyAnchor = nil
            return
        }
        let stamp = generation
        // A grouped response can acquire a different row ID after prepending.
        DispatchQueue.main.async {
            guard generation == stamp, isReadingHistory, self.historyAnchor == historyAnchor else { return }
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { proxy.scrollTo(row, anchor: .top) }
        }
    }

    private func locateInitialEntry(_ proxy: ScrollViewProxy) {
        guard startsInHistory, !resolvedEntry, let id = initialEntryID else { return }
        let stamp = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
            guard generation == stamp, !resolvedEntry else { return }
            resolvedEntry = true
            isReadingHistory = true
            proxy.scrollTo(id, anchor: .top)
            revealCoordinator.markPositionAnchored()
        }
    }

    private func returnToLatest() {
        resolvedEntry = true
        generation &+= 1
        historyAnchor = nil
        isReadingHistory = false
        scrollToBottomRequest &+= 1
    }

    private func scheduleBottomLayout() {
        guard !startsInHistory, !isReadingHistory, !isLoadingHistory else { return }
        generation &+= 1
        let stamp = generation
        // Give List time to apply its diff before asking UIKit to clamp the offset.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            guard generation == stamp, !isReadingHistory else { return }
            bottomLayoutRequest &+= 1
        }
    }

    private var returnToBottomAnimation: Animation {
        .spring(response: 0.26, dampingFraction: 0.88)
    }

    private var returnToBottomTransition: AnyTransition {
        if reduceMotion { return .opacity }
        return .asymmetric(
            insertion: .opacity
                .combined(with: .scale(scale: 0.8, anchor: .center))
                .combined(with: .offset(y: 10)),
            removal: .opacity
                .combined(with: .scale(scale: 0.86, anchor: .center))
                .combined(with: .offset(y: 6))
        )
    }

    private var returnToBottomButton: some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            if startsInHistory, let onReturnToLatest { onReturnToLatest() }
            else { returnToLatest() }
        } label: {
            returnToBottomChrome {
                Image(systemName: "arrow.down")
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .frame(width: 36, height: 36)
            }
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(LobsterScalePressStyle(scale: 0.92))
        .accessibilityLabel(Text(L10n.text("conversation.scroll_to_bottom")))
        .accessibilityIdentifier("conversation.scrollToBottom")
        .padding(.bottom, showsBottomFade ? 4 : 16)
    }

    @ViewBuilder
    private func returnToBottomChrome<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        if #available(iOS 26, *) {
            content()
                .lobsterGlassControl(in: Circle())
        } else {
            content()
                .background(Circle().fill(LobsterTheme.Colors.scrollToBottomSurface))
                .overlay(Circle().stroke(LobsterTheme.Colors.navigationControlBorder, lineWidth: 0.75))
                .shadow(color: LobsterTheme.Colors.scrollToBottomShadow, radius: 10, y: 3)
        }
    }
}

struct ConversationComposerFade: View {
    var body: some View {
        LinearGradient(stops: [
            .init(color: LobsterTheme.Colors.surface.opacity(0), location: 0),
            .init(color: LobsterTheme.Colors.surface.opacity(0.75), location: 0.7),
            .init(color: LobsterTheme.Colors.surface, location: 1)
        ], startPoint: .top, endPoint: .bottom)
        .frame(height: 20)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

enum ConversationMessageSpacing {
    static func top(role: String?) -> CGFloat {
        guard let role else { return 10 }
        return role == "user" ? 18 : 10
    }

    static func bottom(role: String?) -> CGFloat {
        guard let role else { return 10 }
        return role == "assistant" ? 22 : 14
    }
}

func dismissConversationKeyboard() {
    DispatchQueue.main.async {
        guard let responder = UIResponder.lobsterCurrentFirstResponder(),
              ConversationKeyboardDismissPolicy.shouldDismiss(responder) else {
            return
        }
        responder.resignFirstResponder()
    }
}

/// Native SwiftUI text for user message bubbles so long-press gestures route cleanly
/// to the bubble's context menu without UIKit text selection swallowing them.
struct ConversationUserMessageText: View {
    let source: String

    var body: some View {
        Text(verbatim: source)
            .lobsterFont(.body)
            .foregroundColor(LobsterTheme.Colors.conversationText)
            .lineSpacing(5)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// The projection reserves quote_ block IDs for selected text. Ordinary messages stay verbatim.
struct ConversationDesktopQuote: View {
    let source: String

    var body: some View {
        Text(verbatim: source.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).last.map(String.init) ?? source)
            .lobsterFont(.secondaryBody)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 9)
            .overlay(alignment: .leading) {
                Capsule().fill(LobsterTheme.Colors.secondaryText.opacity(0.5)).frame(width: 2)
            }
            .accessibilityLabel(Text(verbatim: source))
    }
}

struct ConversationAttachmentRows<Item, Content: View>: View {
    let groups: [ArraySlice<Item>]
    @ViewBuilder let content: (Item) -> Content

    var body: some View {
        ForEach(groups, id: \.startIndex) { group in
            if group.count > 1 {
                let count = ConversationAttachmentLayout.columns(for: group.count)
                let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: count)
                LazyVGrid(columns: columns, spacing: 6) {
                    ForEach(group.indices, id: \.self) { index in
                        content(group[index])
                    }
                }
                .frame(maxWidth: 260)
            } else if let item = group.first {
                content(item)
            }
        }
    }
}

struct ConversationUserBubble<Content: View>: View {
    let onCopy: (() -> Void)?
    @ViewBuilder let content: () -> Content

    init(onCopy: (() -> Void)? = nil, @ViewBuilder content: @escaping () -> Content) {
        self.onCopy = onCopy
        self.content = content
    }

    var body: some View {
        HStack {
            Spacer(minLength: 44)
            let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
            let bubble = VStack(alignment: .leading, spacing: 6, content: content)
                .padding(.horizontal, 15)
                .padding(.vertical, 10)
                .background(shape.fill(LobsterTheme.Colors.userBubbleSurface))
            if let onCopy {
                bubble
                    .contentShape(.contextMenuPreview, shape)
                    .contextMenu {
                        Button {
                            onCopy()
                        } label: {
                            Label(L10n.text("conversation.action.copy"), image: LobsterIconName.copy.rawValue)
                        }
                    }
                    .accessibilityAction(named: Text(L10n.source("复制消息"))) {
                        onCopy()
                    }
            } else {
                bubble
            }
        }
    }
}

/// Unified 28x28 folded-sheet vector file icon matching desktop `src/renderer/components/icons/fileTypes/index.tsx`.
struct ArtifactFoldedSheetIcon: View {
    let style: ConversationArtifactIconStyle
    var size: CGFloat = 24

    private var sheetColor: Color {
        Color(dynamicLight: style.accentLightHex, dark: style.accentDarkHex)
    }

    private var markColor: Color {
        style.usesDarkGlyphMark ? Color(red: 0.122, green: 0.161, blue: 0.216) : .white
    }

    var body: some View {
        ZStack {
            Canvas { context, canvasSize in
                let scale = min(canvasSize.width, canvasSize.height) / 28.0
                context.scaleBy(x: scale, y: scale)

                // Rounded folded-sheet document body (4..24 x 2..26).
                var bodyPath = Path()
                bodyPath.move(to: CGPoint(x: 7.5, y: 2))
                bodyPath.addLine(to: CGPoint(x: 17.1, y: 2))
                bodyPath.addQuadCurve(to: CGPoint(x: 19.1, y: 2.83), control: CGPoint(x: 18.2, y: 2))
                bodyPath.addLine(to: CGPoint(x: 23.17, y: 6.9))
                bodyPath.addQuadCurve(to: CGPoint(x: 24, y: 8.9), control: CGPoint(x: 24, y: 7.8))
                bodyPath.addLine(to: CGPoint(x: 24, y: 22.5))
                bodyPath.addArc(center: CGPoint(x: 20.5, y: 22.5), radius: 3.5, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
                bodyPath.addLine(to: CGPoint(x: 7.5, y: 26))
                bodyPath.addArc(center: CGPoint(x: 7.5, y: 22.5), radius: 3.5, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
                bodyPath.addLine(to: CGPoint(x: 4, y: 5.5))
                bodyPath.addArc(center: CGPoint(x: 7.5, y: 5.5), radius: 3.5, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
                bodyPath.closeSubpath()
                context.fill(bodyPath, with: .color(sheetColor))

                // Translucent top-right folded corner.
                var foldPath = Path()
                foldPath.move(to: CGPoint(x: 23.8, y: 8.2))
                foldPath.addLine(to: CGPoint(x: 17.8, y: 2.2))
                foldPath.addLine(to: CGPoint(x: 17.8, y: 5.7))
                foldPath.addArc(center: CGPoint(x: 20.3, y: 5.7), radius: 2.5, startAngle: .degrees(180), endAngle: .degrees(90), clockwise: true)
                foldPath.addLine(to: CGPoint(x: 23.8, y: 8.2))
                foldPath.closeSubpath()
                context.fill(
                    foldPath,
                    with: .color(style.usesMutedFold ? Color.black.opacity(0.16) : Color.white.opacity(0.68))
                )

                let strokeStyle = StrokeStyle(lineWidth: 1.45, lineCap: .round, lineJoin: .round)
                switch style {
                case .excel:
                    let grid = Path(roundedRect: CGRect(x: 9.2, y: 12.2, width: 9.6, height: 7.6), cornerRadius: 1.2)
                    context.stroke(grid, with: .color(markColor), style: StrokeStyle(lineWidth: 1.35))
                    var lines = Path()
                    lines.move(to: CGPoint(x: 9.2, y: 15.1))
                    lines.addLine(to: CGPoint(x: 18.8, y: 15.1))
                    lines.move(to: CGPoint(x: 13.5, y: 12.2))
                    lines.addLine(to: CGPoint(x: 13.5, y: 19.8))
                    context.stroke(lines, with: .color(markColor), style: StrokeStyle(lineWidth: 1.3))
                case .html:
                    let circle = Path(ellipseIn: CGRect(x: 9.1, y: 11.3, width: 9.8, height: 9.8))
                    let meridian = Path(ellipseIn: CGRect(x: 11.85, y: 11.3, width: 4.3, height: 9.8))
                    var eq = Path()
                    eq.move(to: CGPoint(x: 9.3, y: 16.2))
                    eq.addLine(to: CGPoint(x: 18.7, y: 16.2))
                    context.stroke(circle, with: .color(markColor), style: strokeStyle)
                    context.stroke(meridian, with: .color(markColor), style: StrokeStyle(lineWidth: 1.3))
                    context.stroke(eq, with: .color(markColor), style: StrokeStyle(lineWidth: 1.3))
                case .code:
                    var brackets = Path()
                    brackets.move(to: CGPoint(x: 11.1, y: 13.8))
                    brackets.addLine(to: CGPoint(x: 8.6, y: 16.3))
                    brackets.addLine(to: CGPoint(x: 11.1, y: 18.8))
                    brackets.move(to: CGPoint(x: 16.9, y: 13.8))
                    brackets.addLine(to: CGPoint(x: 19.4, y: 16.3))
                    brackets.addLine(to: CGPoint(x: 16.9, y: 18.8))
                    brackets.move(to: CGPoint(x: 14.8, y: 13.2))
                    brackets.addLine(to: CGPoint(x: 13.2, y: 19.4))
                    context.stroke(brackets, with: .color(markColor), style: strokeStyle)
                case .archive:
                    var zip = Path()
                    zip.move(to: CGPoint(x: 14, y: 10.6))
                    zip.addLine(to: CGPoint(x: 14, y: 14.4))
                    zip.move(to: CGPoint(x: 12.3, y: 12.3))
                    zip.addLine(to: CGPoint(x: 14, y: 12.3))
                    zip.move(to: CGPoint(x: 14, y: 13.7))
                    zip.addLine(to: CGPoint(x: 15.7, y: 13.7))
                    context.stroke(zip, with: .color(markColor), style: strokeStyle)
                    let pull = Path(roundedRect: CGRect(x: 12.3, y: 15.2, width: 3.4, height: 4.5), cornerRadius: 1.4)
                    context.stroke(pull, with: .color(markColor), style: strokeStyle)
                case .audio:
                    var note = Path()
                    note.move(to: CGPoint(x: 12.2, y: 18.4))
                    note.addLine(to: CGPoint(x: 12.2, y: 13.4))
                    note.addLine(to: CGPoint(x: 17.4, y: 12.2))
                    note.addLine(to: CGPoint(x: 17.4, y: 17.2))
                    context.stroke(note, with: .color(markColor), style: strokeStyle)
                    context.fill(Path(ellipseIn: CGRect(x: 9.45, y: 16.95, width: 2.9, height: 2.9)), with: .color(markColor))
                    context.fill(Path(ellipseIn: CGRect(x: 14.65, y: 15.75, width: 2.9, height: 2.9)), with: .color(markColor))
                case .video:
                    var play = Path()
                    play.move(to: CGPoint(x: 11.6, y: 12.8))
                    play.addLine(to: CGPoint(x: 17.7, y: 16.0))
                    play.addLine(to: CGPoint(x: 11.6, y: 19.2))
                    play.closeSubpath()
                    context.fill(play, with: .color(markColor))
                case .image:
                    context.fill(Path(ellipseIn: CGRect(x: 9.75, y: 12.35, width: 2.5, height: 2.5)), with: .color(markColor))
                    var hills = Path()
                    hills.move(to: CGPoint(x: 8.7, y: 19.4))
                    hills.addLine(to: CGPoint(x: 11.4, y: 16.0))
                    hills.addLine(to: CGPoint(x: 13.25, y: 18.1))
                    hills.addLine(to: CGPoint(x: 15.45, y: 15.25))
                    hills.addLine(to: CGPoint(x: 19.1, y: 19.4))
                    hills.closeSubpath()
                    context.fill(hills, with: .color(markColor))
                case .text, .generic:
                    var lines = Path()
                    lines.move(to: CGPoint(x: 9.5, y: 14.4))
                    lines.addLine(to: CGPoint(x: 18.5, y: 14.4))
                    lines.move(to: CGPoint(x: 9.5, y: 17.6))
                    lines.addLine(to: CGPoint(x: 15.6, y: 17.6))
                    context.stroke(lines, with: .color(markColor), style: strokeStyle)
                default:
                    break
                }
            }

            if let badge = badgeText {
                Text(verbatim: badge.text)
                    .font(.system(size: size * badge.scale, weight: .heavy, design: .rounded))
                    .tracking(badge.tracking)
                    .foregroundColor(markColor)
                    .offset(y: size * 0.085)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var badgeText: (text: String, scale: CGFloat, tracking: CGFloat)? {
        switch style {
        case .word: return ("W", 0.34, 0)
        case .ppt: return ("P", 0.34, 0)
        case .pdf: return ("PDF", 0.215, -0.3)
        case .markdown: return ("MD", 0.255, -0.2)
        case .javascript: return ("JS", 0.285, -0.2)
        case .typescript: return ("TS", 0.285, -0.2)
        case .python: return ("PY", 0.275, -0.2)
        default: return nil
        }
    }
}

/// Shared tile container matching desktop `.artifact-preview-card-tile`.
struct ArtifactFileIconTile: View {
    let fileName: String
    var mimeType: String? = nil
    var compact = false

    private var descriptor: ConversationArtifactDescriptor {
        ConversationArtifactDescriptor.describe(fileName: fileName, mimeType: mimeType)
    }

    private var tileColor: Color {
        Color(dynamicLight: descriptor.iconStyle.accentLightHex, dark: descriptor.iconStyle.accentDarkHex)
    }

    var body: some View {
        let side: CGFloat = compact ? 32 : 42
        let radius: CGFloat = compact ? 9 : 12
        let iconSize: CGFloat = compact ? 20 : 25
        ZStack {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .fill(tileColor.opacity(0.10))
                .frame(width: side, height: side)
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .strokeBorder(tileColor.opacity(0.14), lineWidth: 0.5)
                .frame(width: side, height: side)
            ArtifactFoldedSheetIcon(style: descriptor.iconStyle, size: iconSize)
        }
        .accessibilityHidden(true)
    }
}

/// Unified deliverable model rendered identically across Desktop-Remote and Cloud turns.
struct ConversationDeliverableItem: Identifiable, Equatable {
    let id: String
    let fileName: String
    let mimeType: String?
    let sizeBytes: Int64?
    let availability: RemoteMarkdownArtifactLinkContext.Availability
    let statusText: String?
    let canOpen: Bool
    let transferState: RemoteArtifactTransferState?
    var isDownloadOnly = false
    var thumbnailKey: String?
    var imageUnavailable = false

    var imageKey: String { thumbnailKey ?? id }

    var descriptor: ConversationArtifactDescriptor {
        ConversationArtifactDescriptor.describe(fileName: fileName, mimeType: mimeType)
    }

    var isDownloading: Bool {
        if case .downloading = transferState { return true }
        return false
    }

    var downloadFraction: Double? {
        guard case .downloading(let received, let total) = transferState,
              total > 0, received > 0 else { return nil }
        return min(max(Double(received) / Double(total), 0.04), 1.0)
    }

    var displaySubtitle: String {
        if case .downloading(let received, let total) = transferState {
            if total > 0 && received > 0 {
                let pct = min(99, max(1, Int((Double(received) / Double(total)) * 100.0)))
                return L10n.text("artifact.status.downloadingProgress", pct)
            }
            return L10n.text("artifact.status.downloading")
        }
        if let statusText, !statusText.isEmpty {
            return descriptor.subtitle(sizeBytes: nil, statusText: statusText)
        }
        switch availability {
        case .ready:
            return descriptor.subtitle(sizeBytes: sizeBytes)
        case .deliveryLimit, .transferBusy, .syncUnavailable, .sourceChanged:
            return descriptor.subtitle(statusText: availability.linkFeedback)
        case .desktopOnly:
            return descriptor.subtitle(statusText: L10n.text("artifact.status.desktopOnly"))
        case .notSynced:
            return descriptor.subtitle(statusText: L10n.text("artifact.status.notSynced"))
        case .syncing:
            return descriptor.subtitle(statusText: L10n.text("artifact.status.syncing"))
        case .unavailable:
            return descriptor.subtitle(statusText: L10n.text("artifact.status.unavailable"))
        }
    }

    var unavailableFeedbackMessage: String {
        availability.linkFeedback
    }
}

/// Unified deliverable card combining Codex's calm mobile aesthetic with desktop LobsterAI's
/// file-type visual system, per-card transfer feedback, one-tap share, and long-press actions.
struct ConversationDeliverableCard: View {
    enum Variant {
        case primary
        case process
    }

    let item: ConversationDeliverableItem
    var variant: Variant = .primary
    var isExporting = false
    let onOpen: () -> Void
    var onExport: (() -> Void)? = nil

    private var isCompact: Bool { variant == .process }
    private var cornerRadius: CGFloat { isCompact ? 12 : 16 }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        HStack(spacing: isCompact ? 10 : 12) {
            Button {
                LobsterHaptics.play(item.canOpen ? .primaryAction : .selectionChanged)
                onOpen()
            } label: {
                HStack(spacing: isCompact ? 10 : 12) {
                    ArtifactFileIconTile(
                        fileName: item.fileName,
                        mimeType: item.mimeType,
                        compact: isCompact
                    )
                    .opacity(item.canOpen ? 1 : 0.72)

                    VStack(alignment: .leading, spacing: isCompact ? 2 : 3) {
                        Text(verbatim: item.fileName)
                            .lobsterFont(size: isCompact ? 13.5 : 15, weight: isCompact ? .medium : .semibold)
                            .foregroundColor(item.canOpen ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(verbatim: item.displaySubtitle)
                            .lobsterFont(size: isCompact ? 11.5 : 12.5, weight: .regular)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .monospacedDigit()
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PlainButtonStyle())
            .disabled(item.isDownloading)

            trailingAccessory
        }
        .padding(.leading, isCompact ? 10 : 12)
        .padding(.trailing, isCompact ? 8 : 10)
        .padding(.vertical, isCompact ? 8 : 11)
        .frame(minHeight: isCompact ? 48 : 64)
        .background(
            shape.fill(isCompact ? LobsterTheme.Colors.secondarySurface : LobsterTheme.Colors.elevatedSurface)
        )
        .overlay(
            shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: isCompact ? 0.5 : 0.75)
        )
        .shadow(
            color: isCompact ? .clear : LobsterTheme.Colors.surfaceShadow.opacity(0.42),
            radius: isCompact ? 0 : 4,
            y: isCompact ? 0 : 1.5
        )
        .contentShape(shape)
        .overlay(
            ConversationScopedContextMenuOverlay(
                actions: scopedMenuActions,
                cornerRadius: cornerRadius,
                passthroughTrailingWidth: showsTrailingShareButton ? (isCompact ? 44 : 46) : 0,
                isTapEnabled: !item.isDownloading,
                onTap: {
                    LobsterHaptics.play(item.canOpen ? .primaryAction : .selectionChanged)
                    onOpen()
                }
            )
        )
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text(L10n.text("artifact.action.copyFileName"))) {
            copyFileName()
        }
    }

    private var showsTrailingShareButton: Bool {
        !item.isDownloading && !isExporting && item.canOpen && onExport != nil
    }

    private var scopedMenuActions: [ConversationScopedContextMenuAction] {
        var actions: [ConversationScopedContextMenuAction] = []
        if item.canOpen {
            actions.append(.init(title: L10n.text("artifact.action.preview"), systemImage: "eye") {
                onOpen()
            })
            if let onExport {
                actions.append(.init(title: L10n.text("artifact.action.share"), systemImage: "square.and.arrow.up") {
                    onExport()
                })
            }
        }
        actions.append(.init(title: L10n.text("artifact.action.copyFileName"), systemImage: "doc.on.doc") {
            copyFileName()
        })
        return actions
    }

    private func copyFileName() {
        UIPasteboard.general.string = item.fileName
        LobsterHaptics.play(.copied)
        Toast(text: L10n.text("artifact.preview.copied"), duration: 1.5).show()
    }

    @ViewBuilder private var trailingAccessory: some View {
        if item.isDownloading || isExporting {
            if let fraction = item.downloadFraction {
                ZStack {
                    Circle()
                        .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: CGFloat(fraction))
                        .stroke(LobsterTheme.Colors.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 20, height: 20)
                .frame(width: 36, height: 36)
            } else {
                LobsterActivityIndicator(size: 16)
                    .frame(width: 36, height: 36)
            }
        } else if item.canOpen, let onExport {
            Button {
                LobsterHaptics.play(.selectionChanged)
                onExport()
            } label: {
                Image(systemName: "square.and.arrow.up")
                    .font(.system(size: isCompact ? 13.5 : 15, weight: .medium))
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .buttonStyle(LobsterScalePressStyle(scale: 0.90))
            .accessibilityLabel(Text(L10n.text("artifact.action.share")))
        } else if item.availability == .desktopOnly {
            LobsterIcon(.computer, size: 15)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .frame(width: 32, height: 32)
                .accessibilityHidden(true)
        } else if item.canOpen {
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
        }
    }
}

/// Backward-compatible standalone artifact card delegating to `ConversationDeliverableCard`.
struct ConversationArtifactCard: View {
    let fileName: String
    var sizeBytes: Int64? = nil
    var subtitle: String? = nil
    var disabled = false
    var isDownloading = false
    var onExport: (() -> Void)? = nil
    let action: () -> Void

    var body: some View {
        let item = ConversationDeliverableItem(
            id: fileName,
            fileName: fileName,
            mimeType: nil,
            sizeBytes: sizeBytes,
            availability: .ready,
            statusText: subtitle,
            canOpen: !disabled,
            transferState: isDownloading ? .downloading(receivedBytes: 0, totalBytes: 0) : nil
        )
        ConversationDeliverableCard(item: item, variant: .primary, onOpen: action, onExport: onExport)
            .opacity(disabled && !isDownloading ? 0.55 : 1)
    }
}

/// Bounded in-memory image cache for inline conversation image deliverables so List cell
/// recycling never flashes or re-decodes thumbnails.
final class ConversationInlineImageCache {
    static let shared = ConversationInlineImageCache()
    private let cache: NSCache<NSString, UIImage> = {
        let store = NSCache<NSString, UIImage>()
        store.countLimit = 48
        store.totalCostLimit = 36 * 1_024 * 1_024
        return store
    }()

    func image(forKey key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func store(_ image: UIImage, forKey key: String) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        cache.setObject(image, forKey: key as NSString, cost: max(cost, 1))
    }

    func reset() {
        cache.removeAllObjects()
    }
}

typealias ConversationThumbnailLoader = (ConversationDeliverableItem, @escaping (Result<UIImage, Error>) -> Void) -> Void

/// Inline rounded image gallery mirroring desktop `InlineImageGallery.tsx`:
/// lone images preserve aspect ratio up to 280pt; multiple images form a 2-column grid
/// capped at 4 tiles with a `+N` expansion tile.
struct ConversationInlineImageGallery: View {
    let items: [ConversationDeliverableItem]
    let loadThumbnail: ConversationThumbnailLoader
    let onOpen: (ConversationDeliverableItem) -> Void
    var onExport: ((ConversationDeliverableItem) -> Void)? = nil

    @State private var expanded = false

    var body: some View {
        let isSingle = items.count == 1
        let visible = expanded ? items : Array(items.prefix(ConversationArtifactPartitioner.collapsedInlineImageCount))
        let hiddenCount = max(0, items.count - visible.count)

        if isSingle, let first = visible.first {
            ConversationInlineImageTile(
                item: first,
                isSingle: true,
                hiddenOverlayCount: 0,
                loadThumbnail: loadThumbnail,
                onTap: { onOpen(first) },
                onExport: onExport.map { handler in { handler(first) } }
            )
        } else {
            let columns = [
                GridItem(.flexible(), spacing: 8),
                GridItem(.flexible(), spacing: 8)
            ]
            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(Array(visible.enumerated()), id: \.element.id) { index, item in
                    let overlayCount = (index == visible.count - 1) ? hiddenCount : 0
                    ConversationInlineImageTile(
                        item: item,
                        isSingle: false,
                        hiddenOverlayCount: overlayCount,
                        loadThumbnail: loadThumbnail,
                        onTap: {
                            if overlayCount > 0 {
                                withAnimation(.easeOut(duration: 0.2)) { expanded = true }
                            } else {
                                onOpen(item)
                            }
                        },
                        onExport: overlayCount == 0 ? onExport.map { handler in { handler(item) } } : nil
                    )
                }
            }
            .frame(maxWidth: 360, alignment: .leading)
        }
    }
}

struct ConversationGIFBadge: View {
    var body: some View {
        Text(verbatim: "GIF").font(.caption.bold()).foregroundColor(.white)
            .padding(4).background(Color.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 4)).padding(6)
    }
}

private struct ConversationInlineImageTile: View {
    let item: ConversationDeliverableItem
    let isSingle: Bool
    let hiddenOverlayCount: Int
    let loadThumbnail: ConversationThumbnailLoader
    let onTap: () -> Void
    let onExport: (() -> Void)?

    @State private var image: UIImage?
    private enum Phase { case loading, retry, unavailable }
    @State private var phase = Phase.loading
    @State private var requestedID: String?
    @State private var isPressed = false

    private var tileCornerRadius: CGFloat { isSingle ? 16 : 12 }

    private var scopedMenuActions: [ConversationScopedContextMenuAction] {
        guard hiddenOverlayCount == 0 else { return [] }
        var actions = [
            ConversationScopedContextMenuAction(title: L10n.text("artifact.action.preview"), systemImage: "eye") {
                onTap()
            }
        ]
        if let onExport {
            actions.append(.init(title: L10n.text("artifact.action.share"), systemImage: "square.and.arrow.up") {
                onExport()
            })
        }
        return actions
    }

    var body: some View {
        let cached = requestedID == item.imageKey ? image : ConversationInlineImageCache.shared.image(forKey: item.imageKey)
        let unavailable = item.imageUnavailable || phase == .unavailable
        let shape = RoundedRectangle(cornerRadius: tileCornerRadius, style: .continuous)

        Group {
            if !unavailable, let loaded = cached {
                let tileButton = Button {
                    LobsterHaptics.play(.primaryAction)
                    onTap()
                } label: {
                    ZStack {
                        if isSingle {
                            Image(uiImage: loaded)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(maxWidth: 280 * loaded.size.width / max(loaded.size.height, 1))
                        } else {
                            GeometryReader { proxy in
                                Image(uiImage: loaded)
                                    .resizable()
                                    .aspectRatio(contentMode: .fill)
                                    .frame(width: proxy.size.width, height: proxy.size.width)
                                    .clipped()
                            }
                            .aspectRatio(1, contentMode: .fit)
                        }
                        if item.mimeType?.lowercased() == "image/gif" || item.fileName.lowercased().hasSuffix(".gif") {
                            ConversationGIFBadge().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                        }
                        if hiddenOverlayCount > 0 {
                            Color.black.opacity(0.45)
                            Text(verbatim: "+\(hiddenOverlayCount)")
                                .lobsterFont(size: 20, weight: .semibold)
                                .foregroundColor(.white)
                        }
                    }
                    .clipShape(shape)
                    .overlay(shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                }

                if hiddenOverlayCount == 0 {
                    tileButton
                        .buttonStyle(PlainButtonStyle())
                        .overlay(
                            ConversationScopedContextMenuOverlay(
                                actions: scopedMenuActions,
                                cornerRadius: tileCornerRadius,
                                onTap: {
                                    LobsterHaptics.play(.primaryAction)
                                    onTap()
                                },
                                onPressChanged: { pressed in
                                    withAnimation(.easeOut(duration: 0.12)) {
                                        isPressed = pressed
                                    }
                                }
                            )
                        )
                        .scaleEffect(isPressed ? 0.98 : 1.0)
                        .accessibilityAction(named: Text(L10n.text("artifact.action.preview"))) {
                            onTap()
                        }
                        .accessibilityAction(named: Text(L10n.text("artifact.action.share"))) {
                            onExport?()
                        }
                } else {
                    tileButton
                        .buttonStyle(LobsterScalePressStyle(scale: 0.98))
                }
            } else {
                Button {
                    LobsterHaptics.play(.primaryAction)
                    if hiddenOverlayCount > 0 {
                        onTap()
                    } else if phase == .retry {
                        requestedID = nil
                        requestThumbnailIfNeeded()
                    }
                } label: {
                    shape.fill(LobsterTheme.Colors.secondarySurface)
                        .aspectRatio(isSingle ? 260.0 / 176.0 : 1, contentMode: .fit)
                        .frame(maxWidth: isSingle ? 260 : .infinity)
                        .overlay {
                            if hiddenOverlayCount > 0 {
                                Text(verbatim: "+\(hiddenOverlayCount)").lobsterFont(size: 20, weight: .semibold)
                            } else if unavailable || phase == .retry {
                                VStack(spacing: 8) {
                                    Image(systemName: unavailable ? "photo" : "arrow.clockwise")
                                        .font(.system(size: 22, weight: .medium))
                                    Text(unavailable ? L10n.text("artifact.status.missing") : L10n.source("加载失败，点击重试"))
                                        .lobsterFont(size: 13)
                                        .multilineTextAlignment(.center)
                                }
                                .foregroundColor(.secondary)
                                .padding(8)
                            } else {
                                LobsterActivityIndicator(size: 18)
                            }
                        }
                        .overlay(shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                }
                .buttonStyle(PlainButtonStyle())
                .disabled(hiddenOverlayCount == 0 && (unavailable || phase != .retry))
                .accessibilityIdentifier("artifact.thumbnail.\(unavailable ? "unavailable" : phase == .retry ? "retry" : "loading")")
            }
        }
        .onAppear { requestThumbnailIfNeeded() }
        .onChange(of: item.imageKey) { _ in resetThumbnail() }
        .onChange(of: item.imageUnavailable) { _ in resetThumbnail() }
        .onChange(of: item.transferState) { state in
            if case .ready = state, phase == .retry { resetThumbnail() }
        }
    }

    private func resetThumbnail() {
        requestedID = nil
        image = nil
        phase = .loading
        requestThumbnailIfNeeded()
    }

    private func requestThumbnailIfNeeded() {
        let key = item.imageKey
        guard !item.imageUnavailable, requestedID != key else { return }
        requestedID = key
        phase = .loading
        if let cached = ConversationInlineImageCache.shared.image(forKey: key) {
            image = cached
            return
        }
        loadThumbnail(item) { result in
            guard requestedID == key else { return }
            switch result {
            case .success(let loaded):
                ConversationInlineImageCache.shared.store(loaded, forKey: key)
                image = loaded
            case .failure(RemoteAPIError.server(let status, _, _, _)) where status == 404 || status == 410:
                phase = .unavailable
            case .failure:
                phase = .retry
            }
        }
    }
}

/// Complete turn deliverables block shared across Desktop-Remote and Cloud transcripts:
/// inline images + primary deliverable cards (max 3 collapsed) + collapsible process files.
struct ConversationDeliverablesSection: View {
    let items: [ConversationDeliverableItem]
    let trailingReplyTexts: [String]
    var exportingID: String? = nil
    let onOpen: (ConversationDeliverableItem) -> Void
    var onExport: ((ConversationDeliverableItem) -> Void)? = nil
    var loadImageThumbnail: ConversationThumbnailLoader? = nil

    @State private var primaryExpanded = false
    @State private var processExpanded = false

    private var partition: ConversationArtifactPartitioner.Partition<ConversationDeliverableItem> {
        ConversationArtifactPartitioner.partition(
            items,
            trailingReplyTexts: trailingReplyTexts,
            id: \.id,
            fileName: \.fileName,
            mimeType: \.mimeType,
            sizeBytes: \.sizeBytes,
            isReadyForInlineImage: { item in
                loadImageThumbnail != nil && !item.isDownloadOnly
                    && (item.imageUnavailable || (item.canOpen && item.availability == .ready))
            }
        )
    }

    var body: some View {
        let grouped = partition
        let visiblePrimary = primaryExpanded
            ? grouped.primaryFiles
            : Array(grouped.primaryFiles.prefix(ConversationArtifactPartitioner.collapsedPrimaryCardCount))
        let hiddenPrimaryCount = max(0, grouped.primaryFiles.count - visiblePrimary.count)

        if !grouped.inlineImages.isEmpty || !grouped.primaryFiles.isEmpty || !grouped.processFiles.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if !grouped.inlineImages.isEmpty, let loader = loadImageThumbnail {
                    ConversationInlineImageGallery(
                        items: grouped.inlineImages,
                        loadThumbnail: loader,
                        onOpen: onOpen,
                        onExport: onExport
                    )
                }

                if !visiblePrimary.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(visiblePrimary) { item in
                            ConversationDeliverableCard(
                                item: item,
                                variant: .primary,
                                isExporting: exportingID == item.id,
                                onOpen: { onOpen(item) },
                                onExport: onExport.map { handler in { handler(item) } }
                            )
                        }
                    }
                }

                if hiddenPrimaryCount > 0 || (primaryExpanded && grouped.primaryFiles.count > ConversationArtifactPartitioner.collapsedPrimaryCardCount) {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        withAnimation(.easeOut(duration: 0.2)) {
                            primaryExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(
                                hiddenPrimaryCount > 0
                                    ? L10n.text("artifact.action.showMore", hiddenPrimaryCount)
                                    : L10n.text("artifact.action.showLess")
                            )
                            .lobsterFont(size: 12.5, weight: .medium)
                            Image(systemName: hiddenPrimaryCount > 0 ? "chevron.down" : "chevron.up")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PlainButtonStyle())
                }

                if !grouped.processFiles.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            withAnimation(.easeOut(duration: 0.2)) {
                                processExpanded.toggle()
                            }
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .rotationEffect(.degrees(processExpanded ? 90 : 0))
                                Text(
                                    grouped.processFiles.count == 1
                                        ? L10n.text("artifact.processFiles.one")
                                        : L10n.text("artifact.processFiles.many", grouped.processFiles.count)
                                )
                                .lobsterFont(size: 12.5, weight: .medium)
                            }
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.vertical, 4)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PlainButtonStyle())

                        if processExpanded {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(grouped.processFiles) { item in
                                    ConversationDeliverableCard(
                                        item: item,
                                        variant: .process,
                                        isExporting: exportingID == item.id,
                                        onOpen: { onOpen(item) },
                                        onExport: onExport.map { handler in { handler(item) } }
                                    )
                                }
                            }
                        }
                    }
                    .padding(.top, 2)
                }
            }
            .padding(.top, 4)
        }
    }
}

// MARK: - Unified In-App Artifact Preview Router (Phase 2)

struct ConversationArtifactDocumentPicker: UIViewControllerRepresentable {
    let url: URL
    let onDone: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let onDone: (Bool) -> Void
        init(onDone: @escaping (Bool) -> Void) { self.onDone = onDone }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            onDone(true)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            onDone(false)
        }
    }
}

/// Keeps a pushed preview mounted until its interactive or button-driven return completes.
struct ConversationArtifactPreviewPush: View {
    let item: ConversationArtifactPreviewItem
    let isInteractive: Bool
    let onDismiss: () -> Void
    @State private var isPresented = true

    var body: some View {
        GeometryReader { geometry in
            ConversationArtifactPreviewPage(item: item) {
                isPresented = false
            }
            .lobsterPageGeometry()
            .lobsterRetainedPush(isPresented: isPresented, isInteractive: isInteractive,
                                 width: geometry.size.width, insertedWithTransition: true,
                                 back: onDismiss, onDismiss: onDismiss)
            .allowsHitTesting(isPresented)
            .accessibilityHidden(!isPresented)
        }
    }
}

/// Unified full-screen artifact preview page shared by Cloud and Desktop-Remote modes.
/// Routes Markdown, Code/Text, HTML, Images, Office/PDF, and unsupported
/// binary archives to the best mobile reader or direct export sheet.
struct ConversationArtifactPreviewPage: View {
    let item: ConversationArtifactPreviewItem
    let back: () -> Void

    @State private var checkedURL: URL?
    @State private var verified: WrappedVideoFile?

    private var needsVideoCheck: Bool {
        !item.isDownloadOnly && item.representationName == nil && WrappedVideoFile.candidate(item.name) != nil
    }

    var body: some View {
        Group {
            if !needsVideoCheck {
                ConversationArtifactReader(item: item, back: back).id(item.url)
            } else if checkedURL == item.url {
                ConversationArtifactReader(item: resolvedItem, back: back).id(item.url)
            } else {
                VStack { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
                    .lobsterTopBar { HStack { LobsterNavigationBackButton(action: back); Spacer() } }
            }
        }
        .task(id: item.url) {
            guard needsVideoCheck else { return }
            let file = await WrappedVideoFile.resolve(item.url, name: item.name)
            guard !Task.isCancelled else { return }
            verified = file
            if let key = item.videoHistoryKey { UserDefaults.standard.set(file != nil, forKey: key) }
            checkedURL = item.url
        }
    }

    private var resolvedItem: ConversationArtifactPreviewItem {
        guard let verified else { return item }
        var result = ConversationArtifactPreviewItem(url: verified.url, name: verified.url.lastPathComponent,
                                                    mimeType: verified.mimeType, sizeBytes: item.sizeBytes)
        result.previewKind = "video"
        result.loadOriginal = item.loadOriginal
        result.isPreviewOnly = item.isPreviewOnly
        return result
    }
}

private struct ConversationArtifactReader: View {
    let item: ConversationArtifactPreviewItem
    let back: () -> Void

    @State private var showsSource = false
    @State private var spreadsheetFailed = false
    @State private var officeFailed = false
    @State private var textPage: TextPreviewPage?
    @State private var pageIndex = 0
    @State private var textLoadFailed = false
    @State private var htmlDocumentTitle: String?
    @State private var htmlLoadFailed = false
    @State private var isPreparingExport = false
    @State private var shareExport: ConversationPreparedArtifactExport?
    @State private var shareExportDirectory: URL?
    @State private var filesExport: ConversationPreparedArtifactExport?
    @State private var filesExportDirectory: URL?
    @State private var savingPhoto = false

    private var descriptor: ConversationArtifactDescriptor { item.descriptor }

    private var spreadsheet: SpreadsheetPreview.Format? {
        guard case .quickLook = descriptor.previewMode else { return nil }
        return SpreadsheetPreview.Format(url: item.url, fileExtension: descriptor.fileExtension)
    }

    private var sourceButtonTitle: String? {
        if spreadsheet == .csv {
            return showsSource ? L10n.source("表格") : L10n.text("artifact.preview.rawText")
        }
        if case .markdown = descriptor.previewMode, textPage?.count == 1 {
            return L10n.text(showsSource ? "artifact.preview.rendered" : "artifact.preview.source")
        }
        return nil
    }

    private var requestedTextPage: Int? {
        switch descriptor.previewMode {
        case .markdown, .code: return pageIndex
        default: return spreadsheet == .csv && showsSource ? pageIndex : nil
        }
    }

    private var effectiveTitle: String {
        if case .html = descriptor.previewMode,
           let title = htmlDocumentTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
           !title.isEmpty {
            return title
        }
        return item.name
    }

    var body: some View {
        VStack(spacing: 0) {
            if item.isPreviewOnly {
                Label(L10n.text("artifact.preview.copyOnly"), systemImage: "doc.on.doc")
                    .font(.subheadline)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LobsterTheme.Colors.secondarySurface)
            }
            previewBody
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .lobsterTopBar { navigationBar }
        .sheet(item: $shareExport, onDismiss: {
            if let dir = shareExportDirectory {
                try? FileManager.default.removeItem(at: dir)
                shareExportDirectory = nil
            }
        }) { prepared in
            FileShareSheet(item: prepared.url) { shareExport = nil }
                .onAppear { AppAnalytics.record(.file, [.operation: "open_share_sheet", .resourceSource: "preview"]) }
        }
        .sheet(item: $filesExport, onDismiss: {
            if let dir = filesExportDirectory {
                try? FileManager.default.removeItem(at: dir)
                filesExportDirectory = nil
            }
        }) { prepared in
            ConversationArtifactDocumentPicker(url: prepared.url) { saved in
                AppAnalytics.record(.file, [.operation: "save_to_files", .resourceSource: "preview", .outcome: saved ? "saved" : "cancelled"])
                filesExport = nil
                if saved {
                    LobsterHaptics.play(.copied)
                    Toast(text: L10n.text("artifact.preview.savedToFiles"), duration: 1.8).show()
                }
            }
        }
        .task(id: requestedTextPage) { await loadTextIfNeeded() }
    }

    private var navigationBar: some View {
        ZStack {
            Text(verbatim: effectiveTitle)
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .truncationMode(.middle)
                .padding(.horizontal, showsSecondaryTopControl ? 96 : 64)

            HStack(spacing: 4) {
                LobsterNavigationBackButton(action: back)
                    .accessibilityIdentifier("artifactPreview.back")

                Spacer(minLength: 4)

                if let sourceButtonTitle {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        showsSource.toggle()
                    } label: {
                        Text(sourceButtonTitle)
                            .lobsterFont(size: 12.5, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                            .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                            .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("artifactPreview.toggleSource")
                    .buttonStyle(PlainButtonStyle())
                }

                if case .image = descriptor.previewMode {
                    Button(action: saveImageToPhotos) {
                        Group {
                            if savingPhoto {
                                LobsterActivityIndicator(size: 16)
                            } else {
                                Image(systemName: "arrow.down.to.line")
                                    .font(.system(size: 17, weight: .medium))
                            }
                        }
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .frame(width: 40, height: 44)
                        .contentShape(Rectangle())
                    }
                    .disabled(savingPhoto || (item.loadOriginal != nil && isPreparingExport))
                    .accessibilityLabel(Text(L10n.text("artifact.action.savePhoto")))
                }

                Button(action: { triggerExport(toFiles: false) }) {
                    Group {
                        if isPreparingExport {
                            LobsterActivityIndicator(size: 16)
                        } else {
                            Image(systemName: "square.and.arrow.up")
                                .font(.system(size: 18, weight: .medium))
                        }
                    }
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .disabled(isPreparingExport || (item.loadOriginal != nil && savingPhoto))
                .accessibilityLabel(Text(L10n.text("artifact.action.share")))
                .accessibilityIdentifier("artifactPreview.share")
            }
        }
        .buttonStyle(PlainButtonStyle())
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
    }

    private var showsSecondaryTopControl: Bool {
        if case .image = descriptor.previewMode { return true }
        return sourceButtonTitle != nil
    }

    @ViewBuilder private var previewBody: some View {
        switch descriptor.previewMode {
        case .markdown, .code:
            textPreview

        case .html:
            if htmlLoadFailed {
                Button(L10n.source("加载失败，点击重试")) { htmlLoadFailed = false }
                    .frame(minHeight: 44)
            } else {
                ArtifactSandboxedHTMLWebView(fileURL: item.url, onTitleResolved: { htmlDocumentTitle = $0 },
                                             onLoadFailure: { htmlLoadFailed = true })
            }

        case .image:
            ArtifactZoomableImageView(fileURL: item.url)

        case .quickLook:
            if item.previewKind == "video" || descriptor.iconStyle == .video {
                ArtifactVideoReader(url: item.url) { unsupportedExportView }
            } else if spreadsheet == .csv && showsSource {
                textPreview
            } else if !officeFailed, descriptor.iconStyle == .pdf, item.url.isFileURL {
                ArtifactPDFPreview(url: item.url) { officeFailed = true }
            } else if !officeFailed, let format = OfficePreview.Format(url: item.url, fileExtension: descriptor.fileExtension) {
                OfficePreview(url: item.url, format: format) { officeFailed = true }
            } else if let spreadsheet, !spreadsheetFailed {
                SpreadsheetPreview(url: item.url, format: spreadsheet) { spreadsheetFailed = true }
            } else if QLPreviewController.canPreview(item.url as NSURL) {
                RemoteQuickLookPreview(url: item.url, title: item.name)
            } else {
                unsupportedExportView
            }

        case .exportOnly:
            unsupportedExportView
        }
    }

    @ViewBuilder private var textPreview: some View {
        if textLoadFailed {
            unsupportedExportView
        } else if let page = textPage {
            if page.count > 1 {
                pagedText(page)
            } else if case .code(let language) = descriptor.previewMode {
                RemoteCodeReaderWebView(code: page.text, language: language, showsCloseButton: false)
            } else if spreadsheet == .csv {
                // The Markdown-backed code reader otherwise renders CRLF as two line breaks.
                RemoteCodeReaderWebView(code: page.text.replacingOccurrences(of: "\r\n", with: "\n"),
                                        language: "csv", showsCloseButton: false)
            } else if showsSource {
                RemoteCodeReaderWebView(code: page.text, language: "markdown", showsCloseButton: false)
            } else {
                ScrollView {
                    RemoteMarkdownView(source: page.text, tone: .primary)
                        .padding(.horizontal, 20)
                        .padding(.vertical, 16)
                }
            }
        } else {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var unsupportedExportView: some View {
        VStack(spacing: 18) {
            Spacer(minLength: 24)
            ZStack {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(Color(dynamicLight: descriptor.iconStyle.accentLightHex,
                                dark: descriptor.iconStyle.accentDarkHex).opacity(0.11))
                    .frame(width: 84, height: 84)
                ArtifactFoldedSheetIcon(style: descriptor.iconStyle, size: 48)
            }
            VStack(spacing: 6) {
                Text(verbatim: item.name)
                    .lobsterFont(.sectionTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
                Text(verbatim: descriptor.subtitle(sizeBytes: item.resolvedFileSize))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            .padding(.horizontal, 24)

            Text(L10n.text(item.previewKind == "video" ? "artifact.preview.unsupportedVideo" : "artifact.preview.unsupportedMessage"))
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)

            VStack(spacing: 10) {
                Button {
                    LobsterHaptics.play(.primaryAction)
                    triggerExport(toFiles: true)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "folder")
                            .font(.system(size: 15, weight: .semibold))
                        Text(L10n.text("artifact.action.saveToFiles"))
                            .lobsterFont(.buttonLabel)
                    }
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .frame(maxWidth: 260, minHeight: 46)
                    .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
                }
                .buttonStyle(LobsterScalePressStyle())
                .disabled(isPreparingExport)

                Button {
                    LobsterHaptics.play(.selectionChanged)
                    triggerExport(toFiles: false)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 15, weight: .medium))
                        Text(L10n.text("artifact.action.openOtherApp"))
                            .lobsterFont(.buttonLabel)
                    }
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .frame(maxWidth: 260, minHeight: 46)
                    .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                    .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75))
                }
                .buttonStyle(LobsterScalePressStyle())
                .disabled(isPreparingExport)
            }
            .padding(.top, 6)
            Spacer(minLength: 40)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func pagedText(_ page: TextPreviewPage) -> some View {
        VStack(spacing: 0) {
            ScrollView {
                Text(verbatim: page.text)
                    .font(.system(.footnote, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
            .id(page.index)
            Divider()
            HStack {
                Button { pageIndex = page.index - 1 } label: {
                    Image(systemName: "chevron.left").frame(width: 44, height: 44)
                }
                .disabled(page.index == 0)
                .accessibilityLabel(Text(L10n.text("artifact.preview.previousSection")))
                Spacer()
                Text(L10n.text("artifact.preview.section", page.index + 1, page.count))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Spacer()
                Button { pageIndex = page.index + 1 } label: {
                    Image(systemName: "chevron.right").frame(width: 44, height: 44)
                }
                .disabled(page.index + 1 == page.count)
                .accessibilityLabel(Text(L10n.text("artifact.preview.nextSection")))
            }
            .padding(.horizontal, 8)
        }
    }

    private func loadTextIfNeeded() async {
        guard let index = requestedTextPage, textPage?.index != index else { return }
        let url = item.url
        let result = await Task.detached(priority: .userInitiated) {
            try? TextPreviewPage.read(url, index: index)
        }.value
        guard !Task.isCancelled else { return }
        textPage = result
        textLoadFailed = result == nil
    }

    private func triggerExport(toFiles: Bool) {
        guard !isPreparingExport else { return }
        isPreparingExport = true
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: toFiles ? "prepare_save" : "prepare_share", .resourceSource: "preview"])
        item.prepareExport { result in
            isPreparingExport = false
            analytics.finish(result, success: "success")
            switch result {
            case .success(let prepared):
                if toFiles {
                    filesExportDirectory = prepared.directory
                    filesExport = prepared
                } else {
                    shareExportDirectory = prepared.directory
                    shareExport = prepared
                }
            case .failure(let error):
                Toast(text: error.localizedDescription, duration: 2.0).show()
            }
        }
    }

    private func saveImageToPhotos() {
        guard !savingPhoto else { return }
        savingPhoto = true
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "save_to_photos", .resourceSource: "preview"])
        if item.loadOriginal != nil || item.isPreviewOnly {
            item.prepareExport { result in
                switch result {
                case .success(let file):
                    savePhotoResource(analytics: analytics, cleanup: { try? FileManager.default.removeItem(at: file.directory) }) {
                        let options = PHAssetResourceCreationOptions()
                        options.originalFilename = file.url.lastPathComponent
                        PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file.url, options: options)
                    }
                case .failure(let error):
                    analytics.fail(error)
                    savingPhoto = false
                    Toast(text: error.localizedDescription, duration: 2).show()
                }
            }
            return
        }
        let url = item.url
        DispatchQueue.global(qos: .userInitiated).async {
            guard let image = UIImage(contentsOfFile: url.path) else {
                DispatchQueue.main.async {
                    analytics.finish(outcome: "failed", reason: "decode")
                    savingPhoto = false
                    Toast(text: L10n.text("artifact.preview.loadFailed"), duration: 2.0).show()
                }
                return
            }
            savePhotoResource(analytics: analytics) { PHAssetChangeRequest.creationRequestForAsset(from: image) }
        }
    }

    private func savePhotoResource(analytics: AnalyticsUserAction, cleanup: @escaping () -> Void = {}, changes: @escaping () -> Void) {
        func finish(_ success: Bool, reason: String? = nil) {
            analytics.finish(outcome: success ? "saved" : "failed", reason: reason)
            cleanup()
            DispatchQueue.main.async {
                savingPhoto = false
                if success {
                    LobsterHaptics.play(.copied)
                    Toast(text: L10n.source("已保存到相册"), duration: 1.8).show()
                } else {
                    Toast(text: L10n.source("保存图片失败，请检查相册权限"), duration: 2.0).show()
                }
            }
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else { finish(false, reason: "permission"); return }
            PHPhotoLibrary.shared().performChanges(changes) { success, _ in finish(success) }
        }
    }
}

private struct ArtifactVideoReader<Fallback: View>: View {
    @State private var player: AVPlayer
    @State private var playbackFailed = false
    private let fallback: Fallback

    init(url: URL, @ViewBuilder fallback: () -> Fallback) {
        _player = State(initialValue: AVPlayer(url: url))
        self.fallback = fallback()
    }

    var body: some View {
        Group {
            if let video = player.currentItem, !playbackFailed {
                VideoPlayer(player: player)
                    .onReceive(video.publisher(for: \.status)) { status in
                        if status == .failed { playbackFailed = true }
                    }
                    .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemFailedToPlayToEndTime, object: video)) { _ in
                        playbackFailed = true
                    }
            } else {
                fallback
            }
        }
        .onDisappear { player.pause() }
    }
}

/// Sandboxed HTML file previewer for single-page HTML deliverables.
private struct ArtifactSandboxedHTMLWebView: UIViewRepresentable {
    let fileURL: URL
    let onTitleResolved: (String?) -> Void

    let onLoadFailure: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onTitleResolved: onTitleResolved, onLoadFailure: onLoadFailure)
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let origin = RemoteHTMLPreview.isBundleEntry(fileURL) ? RemoteHTMLPreviewOrigin(entry: fileURL) : nil
        origin?.register(in: config)
        context.coordinator.origin = origin
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false
        if let origin {
            web.load(URLRequest(url: origin.entryURL))
        } else {
            web.loadFileURL(fileURL, allowingReadAccessTo: fileURL.deletingLastPathComponent())
        }
        return web
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        var origin: RemoteHTMLPreviewOrigin?
        let onTitleResolved: (String?) -> Void
        let onLoadFailure: () -> Void
        init(onTitleResolved: @escaping (String?) -> Void, onLoadFailure: @escaping () -> Void) {
            self.onTitleResolved = onTitleResolved
            self.onLoadFailure = onLoadFailure
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if origin != nil, (error as NSError).code != NSURLErrorCancelled { onLoadFailure() }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if origin != nil, (error as NSError).code != NSURLErrorCancelled { onLoadFailure() }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if origin != nil { onLoadFailure() }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.evaluateJavaScript("document.title") { [weak self] value, _ in
                let title = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                self?.onTitleResolved(title?.isEmpty == false ? title : nil)
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if let origin {
                let permitted = navigationAction.targetFrame?.isMainFrame == true &&
                    origin.permitsNavigation(to: navigationAction.request.url)
                decisionHandler(permitted ? .allow : .cancel)
                return
            }
            guard navigationAction.navigationType == .linkActivated,
                  let url = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "http" || scheme == "https" {
                decisionHandler(.cancel)
                if RemoteMarkdownLinkProcessor.isLocalServiceURL(url.absoluteString) {
                    UIPasteboard.general.string = url.absoluteString
                    Toast(text: L10n.text("artifact.link.localServiceCopied"), duration: 2.2).show()
                } else {
                    UIApplication.shared.open(url, options: [:], completionHandler: nil)
                }
                return
            }
            if scheme == "file" {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
        }
    }
}

/// Smooth pinch-to-zoom & double-tap image viewer for image artifacts.
private struct ConversationGalleryStepKey: EnvironmentKey {
    static let defaultValue: ((Int) -> Void)? = nil
}

extension EnvironmentValues {
    var conversationGalleryStep: ((Int) -> Void)? {
        get { self[ConversationGalleryStepKey.self] }
        set { self[ConversationGalleryStepKey.self] = newValue }
    }
}

private struct ArtifactZoomableImageView: UIViewRepresentable {
    let fileURL: URL
    @Environment(\.conversationGalleryStep) private var step

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIScrollView {
        let scroll = UIScrollView()
        scroll.minimumZoomScale = 1.0
        scroll.maximumZoomScale = 4.0
        scroll.showsHorizontalScrollIndicator = false
        scroll.showsVerticalScrollIndicator = false
        scroll.backgroundColor = .clear
        scroll.delegate = context.coordinator

        let imageView = UIImageView()
        imageView.contentMode = .scaleAspectFit
        imageView.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(imageView)
        NSLayoutConstraint.activate([
            imageView.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            imageView.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            imageView.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            imageView.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor)
        ])
        context.coordinator.imageView = imageView
        context.coordinator.scrollView = scroll
        context.coordinator.step = step
        if step != nil {
            for direction in [UISwipeGestureRecognizer.Direction.left, .right] {
                let swipe = UISwipeGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.swipe(_:)))
                swipe.direction = direction
                swipe.delegate = context.coordinator
                scroll.addGestureRecognizer(swipe)
            }
        }
        context.coordinator.show(fileURL)

        let doubleTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        scroll.addGestureRecognizer(doubleTap)
        return scroll
    }

    func updateUIView(_ scrollView: UIScrollView, context: Context) {
        context.coordinator.step = step
        context.coordinator.show(fileURL)
    }

    static func dismantleUIView(_ uiView: UIScrollView, coordinator: Coordinator) {
        coordinator.step = nil
        coordinator.clear()
    }

    final class Coordinator: NSObject, UIScrollViewDelegate, UIGestureRecognizerDelegate {
        var step: ((Int) -> Void)?

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let scrollView, scrollView.zoomScale <= scrollView.minimumZoomScale else { return false }
            // Preserve the navigation strip and leave magnified images to the scroll view.
            return touch.location(in: scrollView).x >= 28
        }

        @objc func swipe(_ gesture: UISwipeGestureRecognizer) {
            guard let scrollView, scrollView.zoomScale <= scrollView.minimumZoomScale else { return }
            step?(gesture.direction == .left ? 1 : -1)
        }

        private var animation: Task<Void, Never>?
        private var currentURL: URL?

        func clear() {
            animation?.cancel()
            animation = nil
            currentURL = nil
            imageView?.image = nil
        }

        // Downsample the initial frame too, without retaining a full-size image on the main thread.
        func show(_ url: URL) {
            guard url != currentURL else { return }
            clear()
            currentURL = url
            scrollView?.setZoomScale(1, animated: false)
            let reduceMotion = UIAccessibility.isReduceMotionEnabled
            animation = Task.detached(priority: .userInitiated) { [weak self] in
                guard url.isFileURL, let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return }
                let gifSource = CGImageSourceGetType(source) as String? == "com.compuserve.gif"
                let count = gifSource && !reduceMotion ? CGImageSourceGetCount(source) : 1
                guard count > 0 else { return }
                var index = 0
                while !Task.isCancelled {
                    let options: [CFString: Any] = [kCGImageSourceShouldCache: false,
                        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: gifSource ? 1536 : 3072]
                    guard let frame = CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary) else { return }
                    let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
                    let gif = props?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
                    let delay = (gif?[kCGImagePropertyGIFUnclampedDelayTime] ?? gif?[kCGImagePropertyGIFDelayTime]) as? Double ?? 0.1
                    await MainActor.run { [weak self] in
                        if !Task.isCancelled, self?.currentURL == url { self?.imageView?.image = UIImage(cgImage: frame) }
                    }
                    guard count > 1 else { return }
                    try? await Task.sleep(nanoseconds: UInt64(min(60, max(0.02, delay)) * 1_000_000_000))
                    index = (index + 1) % count
                }
            }
        }

        deinit { animation?.cancel() }

        weak var imageView: UIImageView?
        weak var scrollView: UIScrollView?

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        @objc func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
            guard let scrollView else { return }
            if scrollView.zoomScale > 1.05 {
                scrollView.setZoomScale(1.0, animated: true)
            } else {
                let point = gesture.location(in: imageView)
                let size = CGSize(width: scrollView.bounds.width / 2.2, height: scrollView.bounds.height / 2.2)
                let rect = CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height)
                scrollView.zoom(to: rect, animated: true)
            }
        }
    }
}

/// Semantic state for the unified conversation header pill.
/// Normal in-flight work stays calm (static avatar + slow opacity-only dot);
/// only states requiring human attention or signaling error/completion escalate visually.
enum ConversationHeaderStatus: Equatable {
    case idle
    case active
    case stopping
    case attention
    case failed
    case completed
}

extension RemoteAgentActivityPhase {
    func headerStatus(completedHighlight: Bool) -> ConversationHeaderStatus {
        if completedHighlight && self == .succeeded { return .completed }
        switch self {
        case .queued, .thinking, .executing, .responding: return .active
        case .waiting: return .attention
        case .stopping: return .stopping
        case .failed: return .failed
        case .idle, .succeeded, .interrupted, .cancelled: return .idle
        }
    }
}

/// Low-noise opacity-only breathing indicator for the conversation header subtitle.
/// Uses a slow Core Animation opacity fade with zero scale/ripple/rotation so it never
/// competes with the message reading stream.
private struct ConversationHeaderStatusDot: View {
    let color: Color
    let isBreathing: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dimmed = false

    private var shouldBreathe: Bool { isBreathing && !reduceMotion }

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 5, height: 5)
            .opacity(shouldBreathe && dimmed ? 0.42 : 1)
            .task(id: shouldBreathe) {
                if shouldBreathe {
                    withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) {
                        dimmed = true
                    }
                } else {
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) { dimmed = false }
                }
            }
            .onDisappear {
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { dimmed = false }
            }
            .accessibilityHidden(true)
    }
}

/// Unified floating header pill for Cloud and Desktop conversation screens.
struct ConversationHeaderPill<Leading: View>: View {
    let title: String
    var isForked = false
    var subtitle: String? = nil
    var status: ConversationHeaderStatus = .idle
    var isVisible = true
    @ViewBuilder let leading: () -> Leading

    @State private var applicationActive = UIApplication.shared.applicationState == .active

    private var subtitleColor: Color {
        switch status {
        case .idle, .stopping:
            return LobsterTheme.Colors.secondaryText
        case .active:
            return LobsterTheme.Colors.processText
        case .attention:
            return LobsterTheme.Colors.catalogWarning
        case .failed:
            return LobsterTheme.Colors.shareError
        case .completed:
            return LobsterTheme.Colors.statusOnline
        }
    }

    var body: some View {
        HStack(spacing: 9) {
            leading()
            VStack(alignment: .center, spacing: 1) {
                Text(title)
                    .lobsterFont(size: 15, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .multilineTextAlignment(.center)
                    .sessionForkIndicator(isForked)
                if let subtitle, !subtitle.isEmpty {
                    HStack(spacing: 5) {
                        if status == .active {
                            ConversationHeaderStatusDot(
                                color: LobsterTheme.Colors.activityIndicatorDot,
                                isBreathing: isVisible && applicationActive
                            )
                        }
                        Text(subtitle)
                            .lobsterFont(
                                size: 11.5,
                                weight: status == .attention || status == .failed ? .medium : .regular
                            )
                            .foregroundColor(subtitleColor)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .multilineTextAlignment(.center)
                    }
                }
            }
        }
        .padding(.leading, 7)
        .padding(.trailing, 14)
        .padding(.vertical, 3)
        .frame(minHeight: 40)
        .lobsterGlassControl(in: Capsule(), interactive: false)
        .frame(maxWidth: 248)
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
}

extension View {
    @ViewBuilder
    func remoteConversationRow(top: CGFloat = 10, bottom: CGFloat = 10) -> some View {
        if #available(iOS 15.0, *) {
            self.listRowInsets(EdgeInsets(top: top, leading: 20, bottom: bottom, trailing: 20))
                .listRowBackground(LobsterTheme.Colors.surface)
                .listRowSeparator(.hidden)
        } else {
            self.listRowInsets(EdgeInsets(top: top, leading: 20, bottom: bottom, trailing: 20))
                .listRowBackground(LobsterTheme.Colors.surface)
        }
    }
}

struct RemoteSeparatorlessListBackground: UIViewRepresentable {
    final class Coordinator {
        weak var tableView: UITableView?
        var originalStyle: UITableViewCell.SeparatorStyle?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        configure(view, coordinator: context.coordinator)
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        configure(uiView, coordinator: context.coordinator)
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        if let tableView = coordinator.tableView, let originalStyle = coordinator.originalStyle {
            tableView.separatorStyle = originalStyle
        }
    }

    private func configure(_ view: UIView, coordinator: Coordinator) {
        if #available(iOS 15.0, *) { return }
        DispatchQueue.main.async {
            var ancestor = view.superview
            while let current = ancestor, !(current is UITableView) { ancestor = current.superview }
            guard let tableView = ancestor as? UITableView else { return }
            if coordinator.tableView !== tableView {
                coordinator.tableView = tableView
                coordinator.originalStyle = tableView.separatorStyle
            }
            tableView.separatorStyle = .none
        }
    }
}
