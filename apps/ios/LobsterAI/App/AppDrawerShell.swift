import SwiftUI
import UIKit

enum AppDrawerTransition {
    /// Critically damped spring matching ChatGPT iOS's smooth, non-bouncy sidebar reveal.
    static let spring: Animation = .spring(response: 0.34, dampingFraction: 1.0, blendDuration: 0)
}

/// A retained, full-width content page and a sidebar share one reveal distance.
/// Business navigation remains owned by AppRootView; this container owns presentation only.
struct AppDrawerShell<Content: View, Drawer: View>: View {
    @Binding var isPresented: Bool
    let allowsOpening: Bool
    let isActive: Bool
    let resetToken: UUID?
    let onSettled: ((Bool) -> Void)?
    let content: Content
    let drawer: Drawer
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var translation: CGFloat = 0
    @State private var isTracking = false

    init(isPresented: Binding<Bool>, allowsOpening: Bool, isActive: Bool = true, resetToken: UUID? = nil,
         onSettled: ((Bool) -> Void)? = nil,
         @ViewBuilder content: () -> Content, @ViewBuilder drawer: () -> Drawer) {
        _isPresented = isPresented
        self.allowsOpening = allowsOpening
        self.isActive = isActive
        self.resetToken = resetToken
        self.onSettled = onSettled
        self.content = content()
        self.drawer = drawer()
    }

    var body: some View {
        GeometryReader { geometry in
            let width = min(geometry.size.width * 0.78, 340)
            let reveal = AppDrawerGesturePolicy.reveal(width: width, isPresented: isPresented, translation: translation)
            let anim: Animation? = isTracking ? nil : presentationAnimation

            ZStack(alignment: .topLeading) {
                // Underneath: sidebar glides forward with subtle ChatGPT-style parallax.
                drawer
                    .frame(width: width, height: geometry.size.height)
                    .allowsHitTesting(isPresented && !isTracking)
                    .accessibilityElement(children: .contain)
                    .accessibilityHidden(!isActive || !isPresented)
                    .accessibilityAddTraits(isPresented && isActive ? .isModal : [])
                    .accessibilityAction(.escape) { settle(false) }
                    .animation(nil, value: reveal)
                    .modifier(DrawerPixelAlignedOffset(offset: (reveal - width) * 0.22, displayScale: displayScale))
                    .animation(anim, value: reveal)

                // On top: full-height main screen slides right as a ChatGPT-style continuous rounded card.
                content
                    .frame(width: geometry.size.width, height: geometry.size.height, alignment: .topLeading)
                    .disabled(isPresented || isTracking)
                    .allowsHitTesting(!isPresented && !isTracking)
                    .accessibilityElement(children: .contain)
                    .accessibilityHidden(!isActive || isPresented)
                    .animation(nil, value: reveal)
                    .modifier(DrawerForegroundPageModifier(
                        reveal: reveal,
                        width: width,
                        displayScale: displayScale,
                        viewportSize: geometry.size,
                        safeArea: geometry.safeAreaInsets,
                        colorScheme: colorScheme,
                        reduceTransparency: reduceTransparency
                    ))
                    .animation(anim, value: reveal)

                // Dedicated dismissal hit-target mounted ONLY while open so it can never intercept taps on Home.
                if isPresented && !isTracking {
                    Color.clear
                        .frame(width: geometry.size.width, height: geometry.size.height)
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture {
                            LobsterHaptics.play(.drawerSettled)
                            settle(false)
                        }
                        .offset(x: width)
                        .accessibilityHidden(true)
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height, alignment: .topLeading)
            .clipShape(DrawerViewportClip(top: geometry.safeAreaInsets.top, bottom: geometry.safeAreaInsets.bottom))
            .background(LobsterTheme.Colors.drawerCanvas.ignoresSafeArea())
            .background {
                if let onSettled {
                    DrawerRestingState(reveal: reveal, width: width, displayScale: displayScale,
                                       isPresented: isPresented, isTracking: isTracking, onSettled: onSettled)
                        .animation(anim, value: reveal)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .background {
                DrawerPanBridge(enabled: isActive && (allowsOpening || isPresented),
                                isPresented: isPresented, resetToken: resetToken) { phase, distance, velocity in
                    switch phase {
                    case .began:
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        isTracking = true
                        LobsterHaptics.prepare(.drawerSettled)
                        translation = distance
                    case .changed:
                        guard isTracking else { return }
                        translation = distance
                    case .ended:
                        guard isTracking else { return }
                        let target = AppDrawerGesturePolicy.targetIsPresented(width: width, isPresented: isPresented,
                                                                              translation: distance, velocity: velocity)
                        if target != isPresented { LobsterHaptics.play(.drawerSettled) }
                        settle(target)
                    case .cancelled:
                        settle(isPresented)
                    }
                }
            }
            // Keyboard dismissal changes height during an opening drag. Only a
            // width change invalidates its horizontal coordinate system.
            .onChange(of: geometry.size.width) { _ in resetDrag() }
        }
        .onChange(of: isPresented) { presented in
            if presented {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            }
            if isTracking || translation != 0 { resetDrag() }
        }
        .onChange(of: isActive) { active in if !active { resetDrag() } }
        .onChange(of: allowsOpening) { allowed in if !allowed && !isPresented { resetDrag() } }
        .onChange(of: resetToken) { _ in resetDrag() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            resetDrag()
        }
    }

    private func resetDrag() {
        translation = 0
        isTracking = false
    }

    private var presentationAnimation: Animation? {
        reduceMotion ? nil : AppDrawerTransition.spring
    }

    private func settle(_ presented: Bool) {
        isTracking = false
        isPresented = presented
        translation = 0
    }
}

/// Activate content when the spring reaches its final display pixel. Keeping this
/// check in a leaf lets the business views update once, including with Reduce Motion.
private struct DrawerRestingState: View, Animatable {
    var reveal: CGFloat
    let width: CGFloat
    let displayScale: CGFloat
    let isPresented: Bool
    let isTracking: Bool
    let onSettled: (Bool) -> Void

    var animatableData: CGFloat {
        get { reveal }
        set { reveal = newValue }
    }

    var body: some View {
        let target = isPresented ? width : 0
        let atTarget = (reveal * displayScale).rounded() == (target * displayScale).rounded()
        let resting: Bool? = width > 0 && !isTracking && atTarget ? isPresented : nil
        Color.clear
            .onAppear { if let resting { onSettled(resting) } }
            .onChange(of: resting) { if let resting = $0 { onSettled(resting) } }
    }
}

/// Keep text on whole display pixels during both the drag and the settling spring.
private struct DrawerPixelAlignedOffset: GeometryEffect {
    var offset: CGFloat
    let displayScale: CGFloat

    var animatableData: CGFloat {
        get { offset }
        set { offset = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        let x = (offset * displayScale).rounded() / displayScale
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}

private struct DrawerForegroundPageModifier: ViewModifier {
    let reveal: CGFloat
    let width: CGFloat
    let displayScale: CGFloat
    let viewportSize: CGSize
    let safeArea: EdgeInsets
    let colorScheme: ColorScheme
    let reduceTransparency: Bool

    func body(content: Content) -> some View {
        let progress = min(1, max(0, reveal / max(1, width)))
        let pageShape = DrawerScreenCardShape(
            viewportHeight: viewportSize.height,
            safeArea: safeArea,
            progress: progress
        )
        let shadowShape = DrawerScreenCardShape(viewportHeight: viewportSize.height, safeArea: safeArea, progress: 1)
        let scrimMaxOpacity: Double = colorScheme == .dark ? 0.44 : (reduceTransparency ? 0.26 : 0.18)
        let shadowMaxOpacity: Double = colorScheme == .dark ? 0.48 : 0.16
        let borderColor: Color = colorScheme == .dark
            ? Color.white.opacity(0.15)
            : Color.black.opacity(0.08)
        let borderWidth: CGFloat = colorScheme == .dark ? 0.8 : 0.6

        content
            .frame(width: viewportSize.width, height: viewportSize.height, alignment: .topLeading)
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
            .clipShape(pageShape)
            .overlay {
                if progress > 0 {
                    pageShape.fill(Color.black.opacity(scrimMaxOpacity))
                        .overlay(pageShape.stroke(borderColor, lineWidth: borderWidth))
                        .opacity(Double(progress))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .background {
                if progress > 0 {
                    // Fade a fixed silhouette so moving the page does not re-blur a screen-sized shadow.
                    shadowShape.fill(LobsterTheme.Colors.surface)
                        .shadow(color: Color.black.opacity(shadowMaxOpacity), radius: 22, x: -6, y: 0)
                        .opacity(Double(progress))
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .modifier(DrawerPixelAlignedOffset(offset: reveal, displayScale: displayScale))
    }
}

/// Full-height screen card shape extending cleanly through top and bottom safe areas,
/// with continuous superellipse corners matching the physical iPhone display bezel.
private struct DrawerScreenCardShape: Shape {
    let viewportHeight: CGFloat
    let safeArea: EdgeInsets
    var progress: CGFloat

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let bounds = CGRect(
            x: rect.minX,
            y: rect.minY - safeArea.top,
            width: rect.width,
            height: viewportHeight + safeArea.top + safeArea.bottom
        )
        guard progress > 0.001 else { return Path(bounds) }
        let radius = safeArea.bottom > 0 ? min(48, rect.width * 0.122) : 24 * min(1, progress * 4)
        return RoundedRectangle(cornerRadius: radius, style: .continuous).path(in: bounds)
    }
}

/// Clip horizontal overflow while preserving backgrounds in the system safe areas.
private struct DrawerViewportClip: Shape {
    let top: CGFloat
    let bottom: CGFloat
    func path(in rect: CGRect) -> Path {
        Path(CGRect(x: rect.minX, y: rect.minY - top, width: rect.width, height: rect.height + top + bottom))
    }
}

/// Observes touches without an invisible hit-testing surface over business content.
/// The recognizer is window-attached but accepts only touches inside this container,
/// and is removed when the anchor leaves its window. UIKit arbitrates scroll pans
/// before recognition, so a vertical scroll never becomes a drawer drag mid-stream.
private struct DrawerPanBridge: UIViewRepresentable {
    enum Phase { case began, changed, ended, cancelled }
    let enabled: Bool
    let isPresented: Bool
    let resetToken: UUID?
    let update: (Phase, CGFloat, CGFloat) -> Void

    func makeUIView(context: Context) -> Anchor { Anchor() }
    func updateUIView(_ view: Anchor, context: Context) {
        let invalidated = view.configuration.map {
            $0.resetToken != resetToken || $0.isPresented != isPresented || $0.enabled != enabled
        } ?? false
        view.configuration = self
        if invalidated {
            // SwiftUI owns this reset; do not publish state from updateUIView.
            view.suppressesCallbacks = true
            view.pan.isEnabled = false
            view.suppressesCallbacks = false
        }
        view.pan.isEnabled = enabled
    }
    static func dismantleUIView(_ view: Anchor, coordinator: ()) {
        view.configuration = nil
        view.pan.view?.removeGestureRecognizer(view.pan)
    }

    final class Anchor: UIView, UIGestureRecognizerDelegate {
        var configuration: DrawerPanBridge?
        var suppressesCallbacks = false
        lazy var pan: UIPanGestureRecognizer = {
            let recognizer = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            recognizer.delegate = self
            recognizer.maximumNumberOfTouches = 1
            return recognizer
        }()
        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            isAccessibilityElement = false
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func didMoveToWindow() {
            super.didMoveToWindow()
            pan.view?.removeGestureRecognizer(pan)
            window?.addGestureRecognizer(pan)
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard let configuration, configuration.enabled, window != nil,
                  bounds.contains(touch.location(in: self)) else { return false }
            // Sheets may share a window with the shell; never observe their touches.
            var responder: UIResponder? = self
            while let current = responder, !(current is UIViewController) { responder = current.next }
            guard let owner = responder as? UIViewController,
                  let touchedView = touch.view, touchedView.isDescendant(of: owner.view) else { return false }
            // Editors, sliders and horizontal scrollers retain their own gestures.
            var candidate = touch.view
            while let view = candidate {
                if view is UIControl { return false }
                // Conversation messages are non-editable UITextViews. They can
                // initiate navigation until native selection is active.
                if let text = view as? UITextView,
                   text.isEditable || text.isFirstResponder || text.selectedRange.length > 0 { return false }
                if let scroll = view as? UIScrollView, ownsHorizontalScrolling(scroll) { return false }
                candidate = view.superview
            }
            return true
        }
        private func ownsHorizontalScrolling(_ scroll: UIScrollView) -> Bool {
            guard scroll.isScrollEnabled else { return false }
            // SwiftUI List uses UITableView / UICollectionView depending on iOS.
            // Bounce flags and transient content width are not its navigation
            // axis; inset updates or oversized rows must not disable the drawer.
            if scroll is UITableView { return false }
            if let collection = scroll as? UICollectionView {
                if let flow = collection.collectionViewLayout as? UICollectionViewFlowLayout {
                    return flow.scrollDirection == .horizontal
                }
                if let compositional = collection.collectionViewLayout as? UICollectionViewCompositionalLayout {
                    return compositional.configuration.scrollDirection == .horizontal
                }
            }
            return scroll.alwaysBounceHorizontal ||
                scroll.contentSize.width + scroll.adjustedContentInset.left + scroll.adjustedContentInset.right > scroll.bounds.width + 1
        }

        override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let configuration, configuration.enabled else { return false }
            // Recognition follows accumulated movement, not an instantaneous
            // velocity sample (which can be zero for a slow or deferred touch).
            let movement = pan.translation(in: window)
            return AppDrawerGesturePolicy.isHorizontalDrag(x: movement.x, y: movement.y, opening: !configuration.isPresented)
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            // Vertical scroll views wait only for the initial direction decision.
            guard let scroll = otherGestureRecognizer.view as? UIScrollView else { return false }
            return otherGestureRecognizer === scroll.panGestureRecognizer
        }
        @objc private func handlePan(_ recognizer: UIPanGestureRecognizer) {
            let phase: Phase
            switch recognizer.state {
            case .began: phase = .began
            case .changed: phase = .changed
            case .ended: phase = .ended
            case .cancelled, .failed: phase = .cancelled
            default: return
            }
            guard !suppressesCallbacks else { return }
            configuration?.update(phase, recognizer.translation(in: window).x, recognizer.velocity(in: window).x)
        }
    }
}

struct AppDrawerButton: View {
    let action: () -> Void
    var badgeColor: Color? = nil

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 5.5) {
                Capsule().frame(width: 17, height: 2)
                Capsule().frame(width: 11, height: 2)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .frame(width: 40, height: 40)
            .lobsterGlassControl(in: Circle())
            .overlay(alignment: .topTrailing) {
                if let badgeColor {
                    Circle()
                        .fill(badgeColor)
                        .frame(width: 8, height: 8)
                        .overlay(Circle().stroke(LobsterTheme.Colors.surface, lineWidth: 1.5))
                        .offset(x: -1, y: 1)
                        .accessibilityHidden(true)
                }
            }
            .frame(width: LobsterTheme.Metrics.iconButton, height: LobsterTheme.Metrics.iconButton)
            .contentShape(Circle())
            .accessibilityHidden(true)
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(L10n.source("打开菜单")))
        .accessibilityIdentifier("navigation.openDrawer")
    }
}

/// Catalog order is preserved; each group owns its Agent metadata and on-demand pagination.
struct DrawerAgentGroup: Identifiable {
    let id: String
    let name: String
    let icon: String?
    let canCreate: Bool
    let sessions: [RemoteSessionSummary]
    let hasMore: Bool
    let isLoading: Bool
    let error: String?
    var hasLoaded = false
    var isDefault = false
    var hasFailed = false
    var hasNeedsAttention = false
    var hasActiveRun = false
    var hasUnread = false
    var latestActivityDate: Date? = nil
    var modelLabel: String? = nil
    var isHistoryOnly = false
    var unavailableStatusText: String? = nil
}

extension DrawerRelativeTimeToken {
    var localizedLabel: String {
        switch self {
        case .justNow: return L10n.text("drawer.time.justNow")
        case .minutes(let count): return L10n.text("drawer.time.minutes", count)
        case .hours(let count): return L10n.text("drawer.time.hours", count)
        case .yesterday: return L10n.text("drawer.time.yesterday")
        case .days(let count): return L10n.text("drawer.time.days", count)
        case .monthDay(let text), .yearMonthDay(let text): return text
        }
    }
}

struct AppDrawer: View {
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var profileAvatarSize: CGFloat = 28
    @ScaledMetric(relativeTo: .body) private var minimumAgentViewportHeight: CGFloat = 176
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var checkInFeedback: DailyCheckInFeedback?
    @State private var menuHeaderHeight: CGFloat = 0
    @State private var profileBarHeight: CGFloat = 0
    @State private var isShowingAllAgents = false
    @State private var isFilterMenuPresented = false
    @State private var filterButtonFrame: CGRect = .zero
    @Namespace private var agentDockSelectionNamespace
    @ObservedObject private var subscription = AppleIAPCoordinator.shared
    let content: HomeContent
    var openSchedules: (() -> Void)?
    let device: RemoteDesktopDevice?
    let openDevices: () -> Void
    let currentUser: LoginUser?
    let isLoginInProgress: Bool
    let loginErrorMessage: String?
    let remoteSessions: [RemoteSessionSummary]
    var completedUnreadSessionIDs: Set<String> = []
    var failedUnreadSessionIDs: Set<String> = []
    var taskActivity: (RemoteSessionSummary) -> DrawerTaskActivity = { DrawerTaskActivity.fallback($0) }
    let hasMoreRemoteSessions: Bool
    let isLoadingRemoteSessions: Bool
    let remoteSessionsError: String?
    let selectedMenuID: String?
    let selectedSessionID: String?
    let selection: (HomeMenuItem) -> Void
    let loadMoreRemoteSessions: () -> Void
    let openRemoteSession: (RemoteSessionSummary) -> Void
    let accountAction: () -> Void
    var hasLoadedRemoteSessions: Bool = false
    var isAwaitingInitialRemoteSessions: Bool = false
    var agentGroups: [DrawerAgentGroup] = []
    var createAgentTask: (String) -> Void = { _ in }
    var loadMoreAgentTasks: (String) -> Void = { _ in }
    var isActive = true
    var onCheckInLogin: () -> Void = {}
    var onCheckInBalanceChanged: () -> Void = {}
    var dailyCheckInStore: DailyCheckInStore? = nil
    var profileDisplayName: String? = nil
    var profileAvatarURL: URL? = nil
    /// Opens the Credits & Usage page. When nil, the account row falls back to `accountAction`.
    var openCredits: (() -> Void)? = nil
    var pinnedAgentIDs: [String] = []
    var selectedAgentSpaceID: String? = nil
    var openAgentSpace: ((String) -> Void)? = nil
    var togglePinAgent: ((String) -> Void)? = nil
    var remoteSessionsViewModel: RemoteSessionsViewModel? = nil
    var sessionAgentMeta: (RemoteSessionSummary) -> (id: String, name: String, icon: String?)? = { _ in nil }
    var retryRecentSessions: (() -> Void)? = nil
    var selectDrawerAgentScope: ((String) -> Void)? = nil
    var clearDrawerAgentScope: (() -> Void)? = nil
    var openAllAgentHome: (() -> Void)? = nil
    // Decoupled multi-source drawer state (independent from Home's execution target).
    var devices: [RemoteDesktopDevice] = []
    var hasCloud: Bool = false
    var filter: DrawerTaskFilter = .all
    var funnelSourceFilter: DrawerTaskFilter? = nil
    var onSelectFilter: (DrawerTaskFilter) -> Void = { _ in }
    var onSelectAgentDevice: ((String) -> Void)? = nil
    var cloudTasks: [CloudTaskSummary] = []
    var selectedCloudTaskID: String? = nil
    var hasMoreCloudTasks: Bool = false
    var isLoadingCloudTasks: Bool = false
    var isLoadingMoreCloudTasks: Bool = false
    var hasLoadedCloudTasks: Bool = false
    var cloudTasksError: String? = nil
    var openCloudTask: (CloudTaskSummary) -> Void = { _ in }
    var loadMoreCloudTasks: () -> Void = {}
    var retryCloudTasks: () -> Void = {}

    private var summaryDevices: [RemoteDesktopDevice] {
        if !devices.isEmpty { return devices }
        return device.map { [$0] } ?? []
    }

    private var readableDevices: [RemoteDesktopDevice] {
        RemoteDeviceSelection.sortedForSwitcher(summaryDevices.filter(\.hasReadAccess))
    }

    private var effectiveFilter: DrawerTaskFilter {
        DrawerTaskFilterPolicy.resolved(filter, hasCloud: hasCloud, readableDevices: readableDevices)
    }

    private var effectiveFunnelFilter: DrawerTaskFilter {
        if let funnelSourceFilter {
            return DrawerTaskFilterPolicy.resolved(funnelSourceFilter, hasCloud: hasCloud, readableDevices: readableDevices)
        }
        return effectiveFilter.scopedAgent != nil ? .all : effectiveFilter
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GeometryReader { geometry in
                // Reserve room for Agents and task rows. Measure the menu at its
                // actual font/width rather than assuming a device size.
                let pinsMenu = geometry.size.height - menuHeaderHeight >= minimumAgentViewportHeight
                VStack(alignment: .leading, spacing: 0) {
                    if pinsMenu { menuHeader }
                    // Keep this scroll view alive across drawer presentation and
                    // layout changes; never nest an independently scrolling section.
                    ScrollView(.vertical, showsIndicators: true) {
                        VStack(alignment: .leading, spacing: 0) {
                            if !pinsMenu { menuHeader }
                            if currentUser != nil {
                                let viewportMinHeight = pinsMenu
                                    ? max(0, geometry.size.height - menuHeaderHeight - LobsterTheme.Spacing.large)
                                    : 0
                                recentTasks(minHeight: viewportMinHeight)
                            } else {
                                loggedOutGuide
                                    .frame(minHeight: pinsMenu
                                        ? max(0, geometry.size.height - menuHeaderHeight - LobsterTheme.Spacing.large)
                                        : 0)
                            }
                        }
                        .padding(.bottom, 20)
                    }
                    .accessibilityIdentifier("drawer.scroll")
                    .frame(maxHeight: .infinity)
                }
                .frame(width: geometry.size.width, height: geometry.size.height, alignment: .topLeading)
            }
            profile.zIndex(1)
        }
        .onPreferenceChange(DrawerMenuHeaderHeightKey.self) { height in
            if height > 0, abs(menuHeaderHeight - height) > 0.5 { menuHeaderHeight = height }
        }
        .onPreferenceChange(DrawerFilterTriggerFrameKey.self) { frame in
            if frame != .zero { filterButtonFrame = frame }
        }
        .padding(.top, 5)
        .coordinateSpace(name: "drawer.canvas")
        .overlay {
            drawerFilterPopoverOverlay
        }
        .background(LobsterTheme.Colors.drawerCanvas.edgesIgnoringSafeArea(.all))
        .compositingGroup()
        .sheet(isPresented: $isShowingAllAgents) {
            allAgentsSheet
        }
        .onChange(of: isActive) { active in
            if !active && isFilterMenuPresented {
                isFilterMenuPresented = false
            }
        }
        .onChange(of: showsSourceFilter) { visible in
            if !visible && isFilterMenuPresented {
                isFilterMenuPresented = false
            }
        }
        .onChange(of: device?.deviceId) { _ in
            isShowingAllAgents = false
        }
        .onChange(of: agentsPresentationMode) { mode in
            if mode != .multiDock {
                isShowingAllAgents = false
            }
        }
        .onChange(of: effectiveFilter.showsAgentsSection) { shows in
            if !shows { isShowingAllAgents = false }
        }
    }

    @ViewBuilder private var allAgentsSheet: some View {
        DrawerAllAgentsSheet(
            agents: orderedAgentGroups,
            pinnedIDs: pinnedAgentIDs,
            selectedAgentSpaceID: effectiveFilter.scopedAgent?.agentId ?? selectedAgentSpaceID,
            deviceID: device?.deviceId ?? "local",
            remoteSessionsViewModel: remoteSessionsViewModel,
            selectAgent: { agentId in
                isShowingAllAgents = false
                if let group = agentGroups.first(where: { $0.id == agentId }), group.isHistoryOnly {
                    selectDrawerAgentScope?(agentId)
                } else if let openAgentSpace { openAgentSpace(agentId) }
                else { createAgentTask(agentId) }
            },
            togglePin: togglePinAgent,
            dismiss: { isShowingAllAgents = false }
        )
    }

    private var menuHeader: some View {
        VStack(alignment: .leading, spacing: 0) {
            drawerBrandBar
                .padding(.bottom, 6)
            drawerPrimaryNavigation
            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
                .padding(.horizontal, 10)
                .padding(.top, 10)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 10)
        .padding(.top, 2)
        .padding(.bottom, 10)
        .fixedSize(horizontal: false, vertical: true)
        .background {
            GeometryReader { geometry in
                Color.clear.preference(key: DrawerMenuHeaderHeightKey.self, value: geometry.size.height)
            }
        }
    }

    private var drawerBrandBar: some View {
        let searchItem = content.menuItems.first { $0.id == "search-task" }
        return HStack(alignment: .center, spacing: 8) {
            Text("LobsterAI")
                .tracking(-0.4)
                .lobsterFont(size: 21, weight: .bold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .padding(.leading, 10)
                .accessibilityAddTraits(.isHeader)

            Spacer(minLength: 4)

            if let searchItem {
                Button(action: {
                    if selectedMenuID != searchItem.id { LobsterHaptics.play(.primaryAction) }
                    self.selection(searchItem)
                }) {
                    LobsterIcon(.search, size: 17)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .frame(width: 36, height: 36)
                        .background(Circle().fill(LobsterTheme.Colors.elevatedSurface))
                        .overlay(
                            Circle()
                                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                .allowsHitTesting(false)
                        )
                        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.6), radius: 4, y: 1.5)
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityLabel(Text(searchItem.title))
                .accessibilityAddTraits(selectedMenuID == searchItem.id ? .isSelected : [])
                .accessibilityIdentifier("drawer.menu.\(searchItem.id)")
            }
        }
        .frame(minHeight: 44)
    }

    /// Scalable primary navigation zone (New Task, Connect Computer, and future
    /// modules such as Scheduled Tasks, Skills, and MCP connectors).
    private var drawerPrimaryNavigation: some View {
        let navItems = content.menuItems.filter { $0.id != "search-task" }
        return VStack(alignment: .leading, spacing: 2) {
            ForEach(navItems) { item in
                if item.id == "devices" {
                    if let openSchedules {
                        DrawerPrimaryNavRow(icon: .activitySchedule, title: L10n.text("cloud.schedule.title"),
                                            isSelected: selectedMenuID == "schedules", action: openSchedules)
                            .accessibilityIdentifier("drawer.menu.schedules")
                    }
                    connectComputerNavRow(item)
                } else {
                    // "New Task" is a quick action trigger rather than a persistent destination highlight,
                    // keeping focus uncluttered and avoiding dual selection with the active Agent tile.
                    let rowSelected = item.id != "new-task" && selectedMenuID == item.id
                    DrawerPrimaryNavRow(
                        icon: item.icon.iconName,
                        title: item.title,
                        isSelected: rowSelected,
                        action: {
                            if !rowSelected { LobsterHaptics.play(.primaryAction) }
                            self.selection(item)
                        }
                    )
                    .accessibilityIdentifier("drawer.menu.\(item.id)")
                }
            }
        }
    }

    private func connectComputerNavRow(_ item: HomeMenuItem) -> some View {
        let navStatus = DrawerComputerNavStatus.resolve(devices: summaryDevices)
        let dotColor: Color? = {
            switch navStatus {
            case .unconnected: return nil
            case .singleOnline, .multiOnline: return LobsterTheme.Colors.statusOnline
            case .singleSyncOnly: return LobsterTheme.Colors.catalogWarning
            case .singleDisabled, .singleOffline, .multiOffline: return LobsterTheme.Colors.tertiaryText
            }
        }()
        let statusText: String = {
            switch navStatus {
            case .unconnected: return L10n.text("drawer.workspace.unconnected")
            case .singleOnline: return L10n.source("在线")
            case .singleSyncOnly: return L10n.text("home.composer.status.syncOnly")
            case .singleDisabled: return L10n.source("远控已关闭")
            case .singleOffline: return L10n.source("离线")
            case .multiOnline(let onlineCount, _): return L10n.text("drawer.devices.onlineCount", onlineCount)
            case .multiOffline: return L10n.text("drawer.devices.allOffline")
            }
        }()
        let isEmphasized: Bool = {
            switch navStatus {
            case .singleOnline, .singleSyncOnly, .multiOnline: return true
            default: return false
            }
        }()
        return DrawerPrimaryNavRow(
            icon: .computer,
            title: L10n.text("home.quick_action.connect_computer"),
            isSelected: selectedMenuID == item.id,
            action: {
                LobsterHaptics.play(.primaryAction)
                self.selection(item)
            }
        ) {
            HStack(spacing: 5) {
                if let dotColor {
                    Circle()
                        .fill(dotColor)
                        .frame(width: 6, height: 6)
                        .accessibilityHidden(true)
                }
                Text(statusText)
                    .lobsterFont(size: 12.5, weight: .regular)
                    .foregroundColor(isEmphasized
                                     ? LobsterTheme.Colors.secondaryText
                                     : LobsterTheme.Colors.tertiaryText)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText.opacity(0.8))
                    .accessibilityHidden(true)
            }
        }
        .accessibilityIdentifier("drawer.menu.devices")
    }

    private var loggedOutGuide: some View {
        VStack(spacing: 0) {
            Spacer(minLength: LobsterTheme.Spacing.large)
            VStack(spacing: LobsterTheme.Spacing.medium) {
                LobsterIcon(.computer, size: 22)
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 44, height: 44)
                    .background(LobsterTheme.Colors.elevatedSurface)
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                    .accessibilityHidden(true)

                VStack(spacing: 6) {
                    Text(L10n.text("drawer.logged_out.title"))
                        .lobsterFont(.cardTitle)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(L10n.text("drawer.logged_out.subtitle"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .lineSpacing(3)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button(action: accountAction) {
                    HStack(spacing: LobsterTheme.Spacing.small) {
                        if isLoginInProgress {
                            LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.primaryActionText))
                        }
                        Text(isLoginInProgress ? L10n.source("登录中...") : L10n.text("drawer.logged_out.action"))
                            .lobsterFont(.emphasis)
                    }
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .padding(.horizontal, 20)
                    .frame(minHeight: 44)
                    .background(LobsterTheme.Colors.primaryActionSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
                .disabled(isLoginInProgress)
                .accessibilityIdentifier("drawer.loggedOut.login")
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 20)
            .frame(maxWidth: .infinity)
            .background(LobsterTheme.Colors.homeAuxiliarySurface)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .padding(.horizontal, LobsterTheme.Spacing.large)
            Spacer(minLength: LobsterTheme.Spacing.large)
        }
        .frame(maxWidth: .infinity)
    }

    private var agentsPresentationMode: DrawerAgentsPresentationMode {
        guard effectiveFilter.showsAgentsSection else { return .hidden }
        return DrawerAgentsPresentationMode.resolve(agentCount: agentGroups.count)
    }

    private var activeScopedAgentID: String? {
        effectiveFilter.scopedAgent?.agentId ?? (effectiveFilter.showsAgentsSection ? selectedAgentSpaceID : nil)
    }

    private var activeScopedGroup: DrawerAgentGroup? {
        guard hasMultipleAgents, let activeScopedAgentID else { return nil }
        return agentGroups.first { $0.id == activeScopedAgentID }
    }

    private var showsSourceFilter: Bool {
        DrawerTaskFilterPolicy.showsFilterBar(hasCloud: hasCloud, readableDeviceCount: readableDevices.count)
    }

    private var activeFilterDisplayName: String? {
        switch effectiveFunnelFilter {
        case .all:
            return nil
        case .cloud:
            return L10n.text("drawer.filter.cloud")
        case .allDesktops:
            return readableDevices.count == 1
                ? L10n.text("drawer.filter.desktop")
                : L10n.text("drawer.filter.allDesktops")
        case .desktop(let deviceId):
            if readableDevices.count == 1 {
                return L10n.text("drawer.filter.desktop")
            }
            if let match = readableDevices.first(where: { $0.deviceId == deviceId }) {
                return DrawerDeviceNameFormatter.compactDisplayName(match.displayName)
            }
            return L10n.text("drawer.filter.desktop")
        case .agent(_, _):
            return nil
        }
    }

    private func recentTasks(minHeight: CGFloat) -> some View {
        let showsAgents = agentsPresentationMode == .multiDock
        let showsStandaloneHeader = !showsAgents && (showsSourceFilter || activeFilterDisplayName != nil)
        return VStack(alignment: .leading, spacing: showsAgents ? 12 : 8) {
            if showsAgents {
                agentsSection
            } else if showsStandaloneHeader {
                standaloneFilterHeaderRow
            }
            timelineSection(
                minHeight: (!showsAgents && !showsStandaloneHeader) ? minHeight : 0,
                showsInlineFilterSummary: showsAgents && activeFilterDisplayName != nil
            )
            .padding(.horizontal, 10)
        }
    }

    /// Shown directly below the divider when "My Agents" is hidden (e.g. Cloud filter or single-agent computer),
    /// keeping the funnel filter button anchored at the exact same trailing spot as when "My Agents" is visible.
    private var standaloneFilterHeaderRow: some View {
        HStack(spacing: 6) {
            if let summary = activeFilterDisplayName {
                HStack(spacing: 0) {
                    Text(L10n.text("drawer.filter.activePrefix"))
                        .lobsterFont(size: 12.5, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                    Text(verbatim: summary)
                        .lobsterFont(size: 12.5, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .frame(minHeight: 28, alignment: .leading)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("drawer.filter.activeSummary")

                Spacer(minLength: 4)

                Button {
                    clearDrawerFilter()
                } label: {
                    Text(L10n.text("drawer.filter.clearShort"))
                        .lobsterFont(size: 12, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.horizontal, 6)
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
                .accessibilityIdentifier("drawer.filter.clear")
            } else {
                Text(L10n.text("drawer.tasks.sectionTitle"))
                    .lobsterFont(size: 13, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .frame(minHeight: 28, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)

                Spacer(minLength: 4)
            }

            if showsSourceFilter {
                drawerFilterMenuButton
            }
        }
        .padding(.horizontal, LobsterTheme.Spacing.large + 4)
    }

    /// Desktop-aligned funnel filter trigger button (`SidebarTaskFilterButton` / `SidebarFilterIcon`),
    /// presenting a compact Settings-style glass popover instead of the oversized iOS system Menu.
    private var drawerFilterMenuButton: some View {
        let isFiltered = effectiveFunnelFilter.isFiltered
        let isHighlighted = isFiltered || isFilterMenuPresented
        return Button {
            LobsterHaptics.play(.selectionChanged)
            withAnimation(reduceMotion ? nil : .spring(response: 0.24, dampingFraction: 0.88)) {
                isFilterMenuPresented.toggle()
            }
        } label: {
            DrawerFunnelIcon(isActive: isFiltered, size: 15.5)
                .foregroundColor(isFiltered
                                 ? LobsterTheme.Colors.sidebarStatusAccent
                                 : (isFilterMenuPresented ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText))
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(isFiltered
                              ? LobsterTheme.Colors.sidebarStatusAccentSurface
                              : (isFilterMenuPresented ? LobsterTheme.Colors.drawerSelectedSurface : Color.clear))
                )
                .frame(minWidth: 32, minHeight: 28, alignment: .trailing)
                .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle(scale: 0.94))
        .background {
            GeometryReader { proxy in
                Color.clear.preference(
                    key: DrawerFilterTriggerFrameKey.self,
                    value: proxy.frame(in: .named("drawer.canvas"))
                )
            }
        }
        .accessibilityLabel(Text(L10n.text("drawer.filter.accessibilityLabel")))
        .accessibilityValue(Text(activeFilterDisplayName ?? L10n.text("drawer.filter.all")))
        .accessibilityAddTraits(isHighlighted ? .isSelected : [])
        .accessibilityIdentifier("drawer.filter.button")
    }

    @ViewBuilder private var drawerFilterPopoverOverlay: some View {
        GeometryReader { geometry in
            ZStack(alignment: .topLeading) {
                if isFilterMenuPresented {
                    Color.black.opacity(0.001)
                        .ignoresSafeArea()
                        .contentShape(Rectangle())
                        .onTapGesture(perform: dismissFilterMenu)
                        .simultaneousGesture(
                            DragGesture(minimumDistance: 10).onChanged { _ in dismissFilterMenu() }
                        )
                        .accessibilityLabel(Text(L10n.source("关闭")))
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction { dismissFilterMenu() }
                        .accessibilityIdentifier("drawer.filter.backdrop")

                    drawerFilterDropdownCard(in: geometry.size)
                }
            }
            .frame(width: geometry.size.width, height: geometry.size.height, alignment: .topLeading)
        }
        .allowsHitTesting(isFilterMenuPresented)
    }

    private func drawerFilterDropdownCard(in viewportSize: CGSize) -> some View {
        let active = effectiveFunnelFilter
        let hasMultipleDesktops = readableDevices.count >= 2
        let horizontalMargin: CGFloat = 12
        let desiredWidth: CGFloat = hasMultipleDesktops ? 196 : 152
        let menuWidth = min(desiredWidth, max(136, viewportSize.width - horizontalMargin * 2))
        let rowHeight: CGFloat = sizeCategory.isAccessibilityCategory ? 44 : 38
        let primaryCount = hasCloud ? (hasMultipleDesktops ? 3 : 3) : 1
        let deviceRowCount = hasMultipleDesktops ? readableDevices.count : 0
        let dividerExtra: CGFloat = hasMultipleDesktops ? 9 : 0
        let estimatedHeight = CGFloat(primaryCount + deviceRowCount) * rowHeight + dividerExtra + 16
        let rightEdge = filterButtonFrame != .zero
            ? filterButtonFrame.maxX
            : viewportSize.width - (LobsterTheme.Spacing.large + 4)
        let leadingX = max(horizontalMargin, min(viewportSize.width - horizontalMargin - menuWidth, rightEdge - menuWidth))
        let opensBelow = filterButtonFrame.maxY + 6 + estimatedHeight <= viewportSize.height - 16
        let topY: CGFloat = {
            guard filterButtonFrame != .zero else { return 160 }
            return opensBelow
                ? filterButtonFrame.maxY + 6
                : max(12, filterButtonFrame.minY - estimatedHeight - 6)
        }()
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)

        return VStack(spacing: 2) {
            if hasCloud {
                drawerFilterPopoverRow(
                    title: L10n.text("drawer.filter.all"),
                    selected: active == .all,
                    rowHeight: rowHeight,
                    identifier: "drawer.filter.option.all",
                    icon: {
                        Image(systemName: "square.stack")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundColor(active == .all ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                    },
                    action: {
                        dismissFilterMenu()
                        selectDrawerFilter(.all)
                    }
                )

                drawerFilterPopoverRow(
                    title: L10n.text("drawer.filter.cloud"),
                    selected: active == .cloud,
                    rowHeight: rowHeight,
                    identifier: "drawer.filter.option.cloud",
                    icon: {
                        ExecutionLocationIcon(isCloud: true, size: 13.5)
                            .foregroundColor(active == .cloud ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                    },
                    action: {
                        dismissFilterMenu()
                        selectDrawerFilter(.cloud)
                    }
                )

                if readableDevices.count == 1, let onlyDevice = readableDevices.first {
                    let isDesktop = active == .desktop(onlyDevice.deviceId)
                    drawerFilterPopoverRow(
                        title: L10n.text("drawer.filter.desktop"),
                        selected: isDesktop,
                        rowHeight: rowHeight,
                        identifier: "drawer.filter.option.desktop",
                        icon: {
                            ExecutionLocationIcon(isCloud: false, size: 13.5)
                                .foregroundColor(isDesktop ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                        },
                        action: {
                            dismissFilterMenu()
                            selectDrawerFilter(.desktop(onlyDevice.deviceId))
                        }
                    )
                } else if hasMultipleDesktops {
                    let isAllDesktops = active == .allDesktops
                    drawerFilterPopoverRow(
                        title: L10n.text("drawer.filter.allDesktops"),
                        selected: isAllDesktops,
                        rowHeight: rowHeight,
                        identifier: "drawer.filter.option.allDesktops",
                        icon: {
                            ExecutionLocationIcon(isCloud: false, size: 13.5)
                                .foregroundColor(isAllDesktops ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                        },
                        action: {
                            dismissFilterMenu()
                            selectDrawerFilter(.allDesktops)
                        }
                    )
                }
            } else if hasMultipleDesktops {
                let isAllDesktops = active == .all || active == .allDesktops
                drawerFilterPopoverRow(
                    title: L10n.text("drawer.filter.allDesktops"),
                    selected: isAllDesktops,
                    rowHeight: rowHeight,
                    identifier: "drawer.filter.option.allDesktops",
                    icon: {
                        ExecutionLocationIcon(isCloud: false, size: 13.5)
                            .foregroundColor(isAllDesktops ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                    },
                    action: {
                        dismissFilterMenu()
                        selectDrawerFilter(.allDesktops)
                    }
                )
            }

            if hasMultipleDesktops {
                Rectangle()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(height: 0.5)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .accessibilityHidden(true)

                ForEach(readableDevices) { desktop in
                    let isDeviceSelected = active == .desktop(desktop.deviceId)
                    let compactName = DrawerDeviceNameFormatter.compactDisplayName(desktop.displayName)
                    drawerFilterPopoverRow(
                        title: compactName,
                        selected: isDeviceSelected,
                        rowHeight: rowHeight,
                        identifier: "drawer.filter.option.desktop.\(desktop.deviceId)",
                        icon: {
                            ExecutionLocationIndicator(
                                isCloud: false,
                                badge: ExecutionLocationIndicator.badge(isCloud: false, device: desktop),
                                size: 13.5,
                                iconColor: isDeviceSelected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon
                            )
                        },
                        action: {
                            dismissFilterMenu()
                            selectDrawerFilter(.desktop(desktop.deviceId))
                        }
                    )
                }
            }
        }
        .padding(6)
        .frame(width: menuWidth)
        .modifier(DrawerPopoverGlassSurface(shape: shape))
        .offset(x: leadingX, y: topY)
        .transition(
            reduceMotion
                ? .opacity
                : .asymmetric(
                    insertion: .opacity.combined(with: .scale(scale: 0.90, anchor: opensBelow ? .topTrailing : .bottomTrailing)),
                    removal: .opacity.combined(with: .scale(scale: 0.95, anchor: opensBelow ? .topTrailing : .bottomTrailing))
                )
        )
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { dismissFilterMenu() }
        .accessibilityIdentifier("drawer.filter.popover")
    }

    private func drawerFilterPopoverRow<Icon: View>(
        title: String,
        selected: Bool,
        rowHeight: CGFloat,
        identifier: String,
        @ViewBuilder icon: () -> Icon,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                icon()
                    .frame(width: 18, height: 18, alignment: .center)
                    .accessibilityHidden(true)

                Text(verbatim: title)
                    .lobsterFont(size: 14, weight: selected ? .medium : .regular)
                    .foregroundColor(selected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 4)

                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(DrawerFilterPopoverRowButtonStyle(selected: selected))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    private func dismissFilterMenu() {
        guard isFilterMenuPresented else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
            isFilterMenuPresented = false
        }
    }

    private func selectDrawerFilter(_ next: DrawerTaskFilter) {
        if next != effectiveFilter {
            LobsterHaptics.play(.selectionChanged)
        }
        withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
            onSelectFilter(next)
        }
    }

    private func clearDrawerFilter() {
        LobsterHaptics.play(.selectionChanged)
        withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
            onSelectFilter(.all)
        }
    }

    private var hasMultipleAgents: Bool {
        agentsPresentationMode == .multiDock
    }

    private func isSessionFailedUnread(_ session: RemoteSessionSummary, at date: Date = Date()) -> Bool {
        failedUnreadSessionIDs.contains(session.sessionId)
            && !isSessionNeedsAttention(session)
            && !isSessionInFlight(session, at: date)
    }

    private func isSessionCompletedUnread(_ session: RemoteSessionSummary, at date: Date = Date()) -> Bool {
        completedUnreadSessionIDs.contains(session.sessionId)
            && !isSessionNeedsAttention(session)
            && !isSessionInFlight(session, at: date)
    }

    private var orderedAgentGroups: [DrawerAgentGroup] {
        guard !agentGroups.isEmpty else { return [] }
        let now = Date()
        var resolvedByID: [String: DrawerAgentGroup] = [:]
        let items = agentGroups.enumerated().map { index, group in
            let failed = group.hasFailed || group.sessions.contains { isSessionFailedUnread($0, at: now) }
            let needsAttention = group.hasNeedsAttention || group.sessions.contains { isSessionNeedsAttention($0) }
            let active = group.hasActiveRun || group.sessions.contains { isSessionInFlight($0, at: now) }
            let unread = group.hasUnread || group.sessions.contains { isSessionCompletedUnread($0, at: now) }
            let latest = group.latestActivityDate ?? group.sessions.compactMap { RemoteCommandDate.date($0.updatedAt) }.max()
            var resolved = group
            resolved.hasFailed = failed
            resolved.hasNeedsAttention = needsAttention
            resolved.hasActiveRun = active
            resolved.hasUnread = unread
            resolvedByID[group.id] = resolved
            return DrawerAgentOrderItem(
                id: group.id,
                isMain: group.isDefault || group.id == "main",
                hasFailed: failed,
                hasNeedsAttention: needsAttention,
                hasActiveRun: active,
                hasUnread: unread,
                latestActivityDate: latest,
                catalogIndex: index
            )
        }
        let orderedIDs = DrawerAgentOrderPolicy.orderedIDs(items: items, pinnedIDs: pinnedAgentIDs)
        return orderedIDs.compactMap { resolvedByID[$0] }
    }

    private var dockAgentGroups: [DrawerAgentGroup] {
        let ordered = orderedAgentGroups
        let pinnedSet = Set(pinnedAgentIDs)
        let pinnedCount = ordered.filter { pinnedSet.contains($0.id) }.count
        let count = DrawerAgentOrderPolicy.visibleCount(totalCount: ordered.count, pinnedCount: pinnedCount, limit: 8)
        return Array(ordered.prefix(count))
    }

    private var agentsSection: some View {
        let ordered = orderedAgentGroups
        let visible = dockAgentGroups
        let pinnedSet = Set(pinnedAgentIDs)
        let hiddenCount = max(0, ordered.count - visible.count)
        let now = Date()
        let scopedSessionIDs = Set(activeScopedGroup?.sessions.map(\.sessionId) ?? [])
        let unattributedSessions = remoteSessions.filter { $0.agent == nil && !scopedSessionIDs.contains($0.sessionId) }
        let otherAgents = activeScopedGroup.map { scoped in ordered.filter { $0.id != scoped.id } } ?? ordered
        let cloudNeedsAttention = hasCloud && effectiveFunnelFilter.includesCloud
            && cloudTasks.contains { $0.run?.needsAttention == true }
        let otherHasFailed = otherAgents.contains { $0.hasFailed }
            || unattributedSessions.contains { isSessionFailedUnread($0, at: now) }
        let otherHasNeedsAttention = otherAgents.contains { $0.hasNeedsAttention }
            || unattributedSessions.contains { isSessionNeedsAttention($0) }
            || cloudNeedsAttention
        let otherHasUnread = otherAgents.contains { $0.hasUnread }
            || unattributedSessions.contains { isSessionCompletedUnread($0, at: now) }
        let isDockSelectionActive = selectedMenuID != "devices"
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                if DrawerAgentOrderPolicy.showsDirectoryHeaderAction(
                    totalCount: ordered.count,
                    visibleCount: visible.count,
                    hasRowActions: togglePinAgent != nil || remoteSessionsViewModel != nil
                ) {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        isShowingAllAgents = true
                    } label: {
                        HStack(spacing: 3) {
                            Text(L10n.text("drawer.agents.sectionTitle"))
                                .lobsterFont(size: 13, weight: .semibold)
                            LobsterIcon(.chevronRight, size: 11)
                                .accessibilityHidden(true)
                        }
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.trailing, 8)
                        .frame(minHeight: 28, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(HomeRecentTaskButtonStyle())
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("drawer.agents.all")
                } else {
                    Text(L10n.text("drawer.agents.sectionTitle"))
                        .lobsterFont(size: 13, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(minHeight: 28, alignment: .leading)
                        .accessibilityAddTraits(.isHeader)
                }
                Spacer(minLength: 4)
                if readableDevices.count >= 2,
                   effectiveFilter.desktopDeviceID == nil,
                   let activeAgentDevice = device,
                   let onSelectAgentDevice {
                    Menu {
                        ForEach(readableDevices) { desktop in
                            let name = DrawerDeviceNameFormatter.compactDisplayName(desktop.displayName)
                            Button {
                                LobsterHaptics.play(.selectionChanged)
                                onSelectAgentDevice(desktop.deviceId)
                            } label: {
                                if desktop.deviceId == activeAgentDevice.deviceId {
                                    Label(name, systemImage: "checkmark")
                                } else {
                                    Text(name)
                                }
                            }
                        }
                    } label: {
                        HStack(spacing: 3) {
                            Text(verbatim: DrawerDeviceNameFormatter.compactDisplayName(activeAgentDevice.displayName))
                                .lobsterFont(size: 11.5, weight: .medium)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.system(size: 8.5, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .frame(maxWidth: 112, alignment: .trailing)
                        .frame(minHeight: 28)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("drawer.agents.deviceSwitcher")
                }
                if showsSourceFilter {
                    drawerFilterMenuButton
                }
            }
            .padding(.horizontal, LobsterTheme.Spacing.large + 4)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    let isAllSelected = isDockSelectionActive && activeScopedGroup == nil
                    DrawerAllFilterDockCard(
                        isSelected: isAllSelected,
                        hasFailed: otherHasFailed,
                        hasNeedsAttention: otherHasNeedsAttention,
                        hasUnread: otherHasUnread,
                        isActive: isActive,
                        selectionNamespace: agentDockSelectionNamespace
                    ) {
                        if isAllSelected {
                            LobsterHaptics.play(.primaryAction)
                            openAllAgentHome?()
                        } else {
                            LobsterHaptics.play(.selectionChanged)
                            withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                                clearDrawerAgentScope?()
                            }
                        }
                    }
                    .zIndex(isAllSelected ? 0 : 1)

                    ForEach(visible) { group in
                        let isPinned = pinnedSet.contains(group.id)
                        let isScoped = isDockSelectionActive && activeScopedGroup?.id == group.id
                        DrawerAgentDockCard(
                            group: group,
                            isPinned: isPinned,
                            isSelected: isScoped,
                            hasFailed: group.hasFailed,
                            hasNeedsAttention: group.hasNeedsAttention,
                            hasUnread: group.hasUnread,
                            isActive: isActive,
                            selectionNamespace: agentDockSelectionNamespace,
                            onTap: {
                                if isScoped {
                                    guard !group.isHistoryOnly else { return }
                                    LobsterHaptics.play(.primaryAction)
                                    if let openAgentSpace { openAgentSpace(group.id) }
                                    else { createAgentTask(group.id) }
                                } else {
                                    LobsterHaptics.play(.selectionChanged)
                                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                                        selectDrawerAgentScope?(group.id)
                                    }
                                }
                            },
                            onOpenSpace: {
                                if group.isHistoryOnly {
                                    LobsterHaptics.play(.selectionChanged)
                                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                                        selectDrawerAgentScope?(group.id)
                                    }
                                } else {
                                    LobsterHaptics.play(.primaryAction)
                                    if let openAgentSpace { openAgentSpace(group.id) }
                                    else { createAgentTask(group.id) }
                                }
                            },
                            onTogglePin: togglePinAgent.map { toggle in
                                {
                                    LobsterHaptics.play(.selectionChanged)
                                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                                        toggle(group.id)
                                    }
                                }
                            },
                            onNewTask: { createAgentTask(group.id) }
                        )
                        .zIndex(isScoped ? 0 : 1)
                    }

                    if hiddenCount > 0 {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            isShowingAllAgents = true
                        } label: {
                            VStack(spacing: 7) {
                                Image(systemName: "square.grid.2x2")
                                    .font(.system(size: 15, weight: .medium))
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .frame(width: 34, height: 34)
                                    .background(Circle().fill(LobsterTheme.Colors.drawerDockIconBadgeSurface))
                                    .scaleEffect(0.96)
                                    .accessibilityHidden(true)
                                Text(L10n.text("drawer.agents.allCount", ordered.count))
                                    .lobsterFont(size: 12, weight: .medium)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .lineLimit(1)
                            }
                            .frame(width: 72, height: 84)
                            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(DrawerDockTileButtonStyle(isSelected: false))
                        .zIndex(1)
                        .accessibilityIdentifier("drawer.agents.more")
                    }
                }
                .padding(.horizontal, LobsterTheme.Spacing.large)
                .padding(.vertical, 4)
            }
        }
    }

    private var desktopTimelineSessions: [RemoteSessionSummary] {
        if let scoped = activeScopedGroup { return scoped.sessions }
        if !remoteSessions.isEmpty { return remoteSessions }
        guard effectiveFilter.desktopDeviceID != nil else { return [] }
        var seen = Set<String>()
        return agentGroups.flatMap(\.sessions)
            .filter { seen.insert($0.sessionId).inserted }
            .sorted {
                if $0.updatedAt != $1.updatedAt { return $0.updatedAt > $1.updatedAt }
                return $0.sessionId > $1.sessionId
            }
    }

    private var unifiedTimelineItems: [DrawerUnifiedTaskItem] {
        switch effectiveFilter {
        case .cloud:
            return DrawerUnifiedTimelineMerger.merge(
                cloudTasks: cloudTasks,
                desktopSessions: [],
                cloudDate: { $0.updatedAt.flatMap(RemoteISO8601.date) },
                desktopDate: { taskActivity($0).displayUpdatedAt }
            )
        case .all:
            return DrawerUnifiedTimelineMerger.merge(
                cloudTasks: hasCloud ? cloudTasks : [],
                desktopSessions: desktopTimelineSessions,
                cloudDate: { $0.updatedAt.flatMap(RemoteISO8601.date) },
                desktopDate: { taskActivity($0).displayUpdatedAt }
            )
        case .allDesktops, .desktop, .agent:
            return DrawerUnifiedTimelineMerger.merge(
                cloudTasks: [],
                desktopSessions: desktopTimelineSessions,
                cloudDate: { $0.updatedAt.flatMap(RemoteISO8601.date) },
                desktopDate: { taskActivity($0).displayUpdatedAt }
            )
        }
    }

    private func isSessionNeedsAttention(_ session: RemoteSessionSummary) -> Bool {
        let activity = taskActivity(session)
        guard let run = activity.session.run, !run.runId.isEmpty,
              RemoteDecimalString.normalized(run.statusVersion) != nil else { return false }
        return ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status)
    }

    private func isSessionInFlight(_ session: RemoteSessionSummary, at date: Date = Date()) -> Bool {
        let activity = taskActivity(session)
        let updatedAt = activity.lastProgressAt ?? RemoteCommandDate.date(activity.session.updatedAt)
        if activity.isPendingExecution && RemoteSessionLoadingPolicy.isLoading(
            status: "starting", finishedAt: nil, updatedAt: updatedAt, now: date
        ) {
            return true
        }
        if let run = activity.session.run, !run.runId.isEmpty,
           RemoteDecimalString.normalized(run.statusVersion) != nil {
            if ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status) {
                return false
            }
            if RemoteSessionLoadingPolicy.isLoading(
                status: run.status, finishedAt: run.finishedAt, updatedAt: updatedAt, now: date
            ) {
                return true
            }
        }
        return false
    }

    private func timelineBucket(for item: DrawerUnifiedTaskItem, now: Date) -> DrawerTimelineBucket {
        switch item {
        case .cloud(let task, let date):
            let activeWithoutDate = date == nil && (task.run?.needsAttention == true || task.run?.isRunning == true)
            return DrawerTimelineBucket.classify(updatedAt: date, isActive: activeWithoutDate, now: now)
        case .desktop(let session, let date):
            let activeWithoutDate = date == nil && (isSessionNeedsAttention(session) || isSessionInFlight(session, at: now))
            return DrawerTimelineBucket.classify(updatedAt: date, isActive: activeWithoutDate, now: now)
        }
    }

    private var isDesktopListInitialLoading: Bool {
        if let scoped = activeScopedGroup { return scoped.isLoading && !scoped.hasLoaded }
        guard !readableDevices.isEmpty || isAwaitingInitialRemoteSessions else { return false }
        return DrawerRecentListLoadingPolicy.showsInitialSkeleton(
            isLoading: isLoadingRemoteSessions,
            hasLoaded: hasLoadedRemoteSessions,
            isAwaitingInitialSync: isAwaitingInitialRemoteSessions
        )
    }

    private var isCloudListInitialLoading: Bool {
        hasCloud && isLoadingCloudTasks && !hasLoadedCloudTasks
    }

    private var isActiveListLoading: Bool {
        switch effectiveFilter {
        case .cloud:
            return isCloudListInitialLoading
        case .all:
            return isCloudListInitialLoading || isDesktopListInitialLoading
        case .allDesktops, .desktop, .agent:
            return isDesktopListInitialLoading
        }
    }

    private var activeListError: String? {
        switch effectiveFilter {
        case .cloud:
            return cloudTasksError
        case .all:
            if hasCloud, !readableDevices.isEmpty {
                if cloudTasksError != nil && remoteSessionsError != nil {
                    return remoteSessionsError ?? cloudTasksError
                }
                return nil
            }
            return hasCloud ? cloudTasksError : remoteSessionsError
        case .allDesktops, .desktop, .agent:
            if let scoped = activeScopedGroup { return scoped.error }
            return remoteSessionsError
        }
    }

    private var activeHasMore: Bool {
        switch effectiveFilter {
        case .cloud:
            return hasMoreCloudTasks
        case .all:
            return (hasCloud && hasMoreCloudTasks) || (!readableDevices.isEmpty && hasMoreRemoteSessions)
        case .allDesktops, .desktop:
            return hasMoreRemoteSessions
        case .agent:
            return activeScopedGroup?.hasMore ?? false
        }
    }

    private var activeIsLoadingMore: Bool {
        switch effectiveFilter {
        case .cloud:
            return isLoadingMoreCloudTasks || isLoadingCloudTasks
        case .all:
            return isLoadingMoreCloudTasks || isLoadingRemoteSessions
        case .allDesktops, .desktop:
            return isLoadingRemoteSessions
        case .agent:
            return activeScopedGroup?.isLoading ?? false
        }
    }

    private var showsSourceIconInTimeline: Bool {
        effectiveFilter.showsSourceIconInTimeline && hasCloud && !readableDevices.isEmpty
    }

    @ViewBuilder private func timelineSection(minHeight: CGFloat, showsInlineFilterSummary: Bool) -> some View {
        let items = unifiedTimelineItems
        let scoped = activeScopedGroup
        let hasMore = activeHasMore
        let showSourceIcon = showsSourceIconInTimeline

        VStack(alignment: .leading, spacing: 6) {
            if showsInlineFilterSummary, let summary = activeFilterDisplayName {
                activeFilterSummaryBanner(summary)
            }

            if effectiveFilter == .all && !items.isEmpty {
                if hasCloud, cloudTasksError != nil {
                    partialSyncErrorBanner(
                        message: L10n.text("drawer.partialError.cloud"),
                        isLoading: isLoadingCloudTasks,
                        retry: retryCloudTasks
                    )
                }
                if !readableDevices.isEmpty, remoteSessionsError != nil, let retryRecentSessions {
                    partialSyncErrorBanner(
                        message: L10n.text("drawer.partialError.desktop"),
                        isLoading: isLoadingRemoteSessions,
                        retry: retryRecentSessions
                    )
                }
            }

            if items.isEmpty && !hasMore {
                if isActiveListLoading {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(0..<5, id: \.self) { index in
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .fill(LobsterTheme.Colors.drawerSelectedSurface.opacity(0.65))
                                .frame(height: 16)
                                .frame(maxWidth: index % 2 == 0 ? 195 : 145)
                                .padding(.horizontal, 10)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(L10n.source("正在同步任务…")))
                } else if let error = activeListError {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.horizontal, 10)
                        TaskListPageButton(
                            title: L10n.text("drawer.agent.retry"),
                            isLoading: activeIsLoadingMore,
                            leadingInset: 10,
                            action: retryActiveList
                        )
                    }
                    .padding(.vertical, 6)
                } else if effectiveFilter == .all, (cloudTasksError != nil || remoteSessionsError != nil) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(cloudTasksError ?? remoteSessionsError ?? L10n.source("任务同步失败"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.horizontal, 10)
                        TaskListPageButton(
                            title: L10n.text("drawer.agent.retry"),
                            isLoading: activeIsLoadingMore,
                            leadingInset: 10,
                            action: retryActiveList
                        )
                    }
                    .padding(.vertical, 6)
                } else if let emptyAgent = scoped {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(L10n.text("drawer.agent.empty"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                        if emptyAgent.canCreate {
                            Button {
                                LobsterHaptics.play(.primaryAction)
                                createAgentTask(emptyAgent.id)
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "plus")
                                        .font(.system(size: 12, weight: .semibold))
                                    Text(L10n.text("drawer.agent.startFirst", emptyAgent.name))
                                        .lobsterFont(size: 13, weight: .medium)
                                }
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .padding(.horizontal, 12)
                                .frame(height: 34)
                                .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                                .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                                .contentShape(Capsule())
                            }
                            .buttonStyle(LobsterScalePressStyle())
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 10)
                } else if effectiveFilter == .cloud {
                    centeredEmptyState(
                        isCloudIcon: true,
                        title: L10n.text("cloud.history.empty"),
                        subtitle: L10n.text("drawer.cloud.emptySubtitle"),
                        minHeight: max(minHeight, 220)
                    )
                } else if agentsPresentationMode == .hidden {
                    centeredEmptyState(
                        isCloudIcon: false,
                        title: L10n.text("drawer.agent.empty"),
                        subtitle: L10n.text("drawer.timeline.emptySubtitle"),
                        minHeight: max(minHeight, 220)
                    )
                } else {
                    Text(L10n.text("drawer.agent.empty"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 10)
                }
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    DrawerHistoryRows(items: items, bucket: timelineBucket) { item in
                        unifiedTaskRow(item, showsSourceIcon: showSourceIcon)
                    }

                    let footerError = activeListError
                    if hasMore || footerError != nil {
                        TaskListPageButton(
                            title: L10n.text(footerError == nil ? "drawer.timeline.showMore" : "drawer.agent.retry"),
                            isLoading: activeIsLoadingMore,
                            leadingInset: 10
                        ) {
                            AppAnalytics.record(.drawer, [.operation: footerError == nil ? "load_more" : "retry"])
                            if footerError != nil {
                                retryActiveList()
                            } else {
                                loadMoreActiveList()
                            }
                        }
                        .padding(.top, 4)
                        .accessibilityIdentifier(scoped.map { "drawer.agent.more.\($0.id)" } ?? "drawer.timeline.showMore")
                    }
                }
            }
        }
    }

    /// Desktop-aligned active filter summary bar (`AgentSidebarFilteredView.tsx`):
    /// `已筛选：<summary>` on the left, lightweight `清除` action on the right.
    private func activeFilterSummaryBanner(_ summary: String) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 0) {
                Text(L10n.text("drawer.filter.activePrefix"))
                    .lobsterFont(size: 12, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Text(verbatim: summary)
                    .lobsterFont(size: 12, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("drawer.filter.activeSummary")

            Spacer(minLength: 4)

            Button {
                clearDrawerFilter()
            } label: {
                Text(L10n.text("drawer.filter.clearShort"))
                    .lobsterFont(size: 12, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .contentShape(Rectangle())
            }
            .buttonStyle(HomeRecentTaskButtonStyle())
            .accessibilityIdentifier("drawer.filter.clear")
        }
        .padding(.horizontal, 10)
    }

    private func partialSyncErrorBanner(
        message: String,
        isLoading: Bool,
        retry: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 8) {
            Text(message)
                .lobsterFont(size: 12, weight: .regular)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button(action: retry) {
                if isLoading {
                    LobsterActivityIndicator()
                        .scaleEffect(0.75)
                } else {
                    Text(L10n.source("重试"))
                        .lobsterFont(size: 12, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.accent)
                }
            }
            .disabled(isLoading)
            .buttonStyle(HomeRecentTaskButtonStyle())
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(LobsterTheme.Colors.drawerSelectedSurface.opacity(0.6))
        )
    }

    private func centeredEmptyState(
        isCloudIcon: Bool,
        title: String,
        subtitle: String,
        minHeight: CGFloat
    ) -> some View {
        VStack(spacing: 0) {
            Spacer(minLength: LobsterTheme.Spacing.large)
            VStack(spacing: LobsterTheme.Spacing.medium) {
                Group {
                    if isCloudIcon {
                        Image(systemName: "cloud")
                            .font(.system(size: 18, weight: .medium))
                    } else {
                        LobsterIcon(.messages, size: 19)
                    }
                }
                .foregroundColor(LobsterTheme.Colors.supportingIcon)
                .frame(width: 44, height: 44)
                .background(LobsterTheme.Colors.homeAuxiliarySurface)
                .clipShape(Circle())
                .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                .accessibilityHidden(true)

                VStack(spacing: 6) {
                    Text(title)
                        .lobsterFont(.emphasis)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(subtitle)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .lineSpacing(3)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, LobsterTheme.Spacing.large)
            .frame(maxWidth: .infinity)
            Spacer(minLength: LobsterTheme.Spacing.large)
        }
        .frame(maxWidth: .infinity, minHeight: minHeight)
    }

    private func retryActiveList() {
        switch effectiveFilter {
        case .cloud:
            retryCloudTasks()
        case .all:
            if hasCloud, cloudTasksError != nil { retryCloudTasks() }
            if !readableDevices.isEmpty, remoteSessionsError != nil { retryRecentSessions?() }
        case .allDesktops, .desktop:
            retryRecentSessions?()
        case .agent(_, let agentId):
            loadMoreAgentTasks(agentId)
        }
    }

    private func loadMoreActiveList() {
        switch effectiveFilter {
        case .cloud:
            loadMoreCloudTasks()
        case .all:
            let cloudOldest = cloudTasks.compactMap { $0.updatedAt.flatMap(RemoteISO8601.date) }.min()
            let desktopOldest = desktopTimelineSessions.compactMap { taskActivity($0).displayUpdatedAt }.min()
            let decision = DrawerUnifiedPaginationPolicy.sourcesToLoadMore(
                cloudHasMore: hasCloud && hasMoreCloudTasks,
                cloudOldestDate: cloudOldest,
                desktopHasMore: !readableDevices.isEmpty && hasMoreRemoteSessions,
                desktopOldestDate: desktopOldest
            )
            if decision.loadCloud { loadMoreCloudTasks() }
            if decision.loadDesktop { loadMoreRemoteSessions() }
        case .allDesktops, .desktop:
            loadMoreRemoteSessions()
        case .agent(_, let agentId):
            loadMoreAgentTasks(agentId)
        }
    }

    @ViewBuilder private func unifiedTaskRow(_ item: DrawerUnifiedTaskItem, showsSourceIcon: Bool) -> some View {
        switch item {
        case .cloud(let task, _):
            let selected = selectedCloudTaskID == task.id
            let status = task.run?.status.lowercased()
            let needsAttention = task.run?.needsAttention == true
            let loading = task.run?.isRunning == true
            let row = DrawerTimelineRowLabel(
                title: task.title,
                selected: selected,
                sourceIsCloud: showsSourceIcon ? true : nil,
                isScheduledTask: task.isScheduledTask
            ) {
                DrawerTaskStatusIcon(
                    loading: loading, needsAttention: needsAttention, unread: false, isActive: isActive,
                    statusLabel: needsAttention
                        ? L10n.text("drawer.status.pendingConfirmation")
                        : (loading ? L10n.text("drawer.status.running") : (status.flatMap(CloudTaskDetailView.statusLabel) ?? L10n.source("状态待确认"))),
                    leadingSpacing: 8
                )
            }
            Button {
                if !selected { LobsterHaptics.play(.primaryAction) }
                openCloudTask(task)
            } label: {
                row
            }
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .buttonStyle(RemoteSessionListButtonStyle(
                target: .cloud(id: task.id, version: task.version, title: task.title),
                cornerRadius: 11, menuLeadingOffset: 10, preview: AnyView(row)
            ))
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("drawer.cloudTask.\(task.id)")

        case .desktop(let session, _):
            let row = timelineRowLabel(session, activity: taskActivity(session), showsSourceIcon: showsSourceIcon)
            Button {
                if selectedSessionID != session.sessionId { LobsterHaptics.play(.primaryAction) }
                openRemoteSession(session)
            } label: {
                row
            }
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .buttonStyle(RemoteSessionListButtonStyle(
                target: .computer(session), cornerRadius: 11, menuLeadingOffset: 10, preview: AnyView(row)
            ))
            .accessibilityAddTraits(selectedSessionID == session.sessionId ? .isSelected : [])
            .accessibilityIdentifier("drawer.session.\(session.sessionId)")
        }
    }

    private func timelineRowLabel(
        _ session: RemoteSessionSummary,
        activity: DrawerTaskActivity,
        showsSourceIcon: Bool
    ) -> some View {
        let isUnread = completedUnreadSessionIDs.contains(session.sessionId)
        let isFailedUnread = failedUnreadSessionIDs.contains(session.sessionId)
        let needsAttention = isSessionNeedsAttention(session)
        return DrawerTimelineRowLabel(
            title: session.title,
            selected: selectedSessionID == session.sessionId,
            sourceIsCloud: showsSourceIcon ? false : nil
        ) {
            DrawerSessionActivityIcon(
                session: activity.session,
                lastProgressAt: activity.lastProgressAt,
                isPendingExecution: activity.isPendingExecution,
                needsAttention: needsAttention,
                isFailedUnread: isFailedUnread,
                isCompletedUnread: isUnread,
                isActive: isActive,
                leadingSpacing: 8
            )
        }
    }

    private var profile: some View {
        HStack(spacing: 4) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                // Signed-in account row opens Credits & Usage; Settings has its own gear entry.
                if currentUser != nil, let openCredits { openCredits() } else { accountAction() }
            } label: {
                HStack(spacing: 10) {
                    accountAvatar
                    VStack(alignment: .leading, spacing: 2) {
                        Text(accountTitle)
                            .lobsterFont(size: 15, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if let subtitle = accountSubtitle {
                            Text(subtitle)
                                .lobsterFont(size: 12, weight: .regular)
                                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
                                .truncationMode(.tail)
                                .fixedSize(horizontal: false, vertical: true)
                                .foregroundColor(currentUser == nil && loginErrorMessage != nil
                                    ? LobsterTheme.Colors.notification : LobsterTheme.Colors.secondaryText)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if currentUser == nil {
                        if isLoginInProgress {
                            LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.supportingIcon))
                                .scaleEffect(0.85)
                                .accessibilityHidden(true)
                        } else {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(DrawerProfileRowButtonStyle())
            .disabled(isLoginInProgress)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(currentUser == nil
                ? accountTitle : (accountSubtitle.map { "\(accountTitle)，\($0)" } ?? accountTitle)))
            .accessibilityHint(Text(currentUser == nil
                ? L10n.source("登录后同步任务")
                : (openCredits != nil ? L10n.text("drawer.account.credits_hint") : L10n.source("打开个人中心"))))
            .accessibilityIdentifier("drawer.account")

            if let user = currentUser {
                HStack(spacing: 0) {
                    DailyCheckInView(
                        user: user,
                        isActive: isActive,
                        onLoginRequired: onCheckInLogin,
                        onBalanceChanged: onCheckInBalanceChanged,
                        sharedStore: dailyCheckInStore,
                        hidesWhenClaimed: true
                    )
                    .id(RemoteAuthService.ownerKey(for: user))

                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        accountAction()
                    } label: {
                        Image(systemName: "gearshape")
                            .font(.system(size: 19, weight: .regular))
                            .foregroundColor(LobsterTheme.Colors.supportingIcon)
                            .frame(width: 40, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(LobsterScalePressStyle(scale: 0.92))
                    .disabled(isLoginInProgress)
                    .accessibilityLabel(Text(L10n.text("drawer.settings.open")))
                    .accessibilityIdentifier("drawer.settings")
                }
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, currentUser == nil ? 18 : 6)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .background {
            GeometryReader { geometry in
                Color.clear.preference(key: DrawerProfileBarHeightKey.self, value: geometry.size.height)
            }
        }
        .background(
            LobsterTheme.Colors.drawerCanvas
                .ignoresSafeArea(edges: .bottom)
        )
        .overlay(alignment: .top) {
            if reduceTransparency {
                Rectangle()
                    .fill(LobsterTheme.Colors.subtleBorder)
                    .frame(height: 0.5)
                    .padding(.horizontal, LobsterTheme.Spacing.large)
            } else {
                LinearGradient(
                    colors: [LobsterTheme.Colors.drawerCanvas.opacity(0), LobsterTheme.Colors.drawerCanvas],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .frame(height: 20)
                .offset(y: -20)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .onPreferenceChange(DailyCheckInFeedbackPreferenceKey.self) { value in
            withAnimation(.easeOut(duration: reduceMotion ? 0.12 : 0.2)) { checkInFeedback = value }
        }
        .onPreferenceChange(DrawerProfileBarHeightKey.self) { height in
            if height > 0, abs(profileBarHeight - height) > 0.5 { profileBarHeight = height }
        }
        // Fallback presentation for standalone drawer hosts without AppRootView.
        .overlay(alignment: .bottom) {
            if let feedback = checkInFeedback {
                DailyCheckInCelebrationOverlay(feedback: feedback)
                    .id(feedback.id)
                    .padding(.bottom, (profileBarHeight > 0 ? profileBarHeight : 66) + 12)
                    .transition(reduceMotion
                        ? .opacity
                        : .asymmetric(
                            insertion: .opacity.combined(with: .scale(scale: 0.88, anchor: .bottom)),
                            removal: .opacity.combined(with: .offset(y: -10))
                        ))
                    .allowsHitTesting(false)
            }
        }
    }

    private var resolvedAccountName: String? {
        guard let currentUser else { return nil }
        return DrawerAccountPresentation.resolvedDisplayName(
            profileDisplayName: profileDisplayName,
            fallbackDisplayName: currentUser.maskedDisplayName
        )
    }

    private var resolvedAvatarURL: URL? {
        guard let currentUser else { return nil }
        return DrawerAccountPresentation.resolvedAvatarURL(
            profileAvatarURL: profileAvatarURL,
            fallbackAvatarURL: currentUser.avatarURL
        )
    }

    private var accountAvatar: some View {
        let size = min(profileAvatarSize, 34)
        return Group {
            if let avatarURL = resolvedAvatarURL {
                AsyncImage(url: avatarURL) { phase in
                    if let image = phase.image {
                        image
                            .resizable()
                            .scaledToFill()
                            .frame(width: size, height: size)
                            .background(LobsterTheme.Colors.drawerAvatarSurface)
                            .clipShape(Circle())
                            .overlay(
                                Circle()
                                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                    .allowsHitTesting(false)
                            )
                    } else {
                        DrawerUserAvatarIcon(size: size)
                    }
                }
                .id(avatarURL)
                .frame(width: size, height: size)
            } else {
                DrawerUserAvatarIcon(size: size)
            }
        }
        .accessibilityHidden(true)
    }

    private var accountTitle: String {
        if let resolvedAccountName {
            return resolvedAccountName
        }
        return isLoginInProgress ? L10n.source("登录中...") : L10n.source("登录")
    }

    private var accountSubtitle: String? {
        if currentUser == nil, loginErrorMessage != nil {
            return L10n.source("登录未完成，请重试")
        }
        guard currentUser != nil else { return L10n.source("登录后同步任务") }
        guard let membership = subscription.entitlements?.membership else {
            return nil
        }
        guard membership.active else { return L10n.text("iap.membership.free") }
        return membership.localizedPlanName ?? "—"
    }
}

/// Neutral circular person silhouette matching desktop `UserAvatarIcon`
/// (32×32 viewBox: circle backdrop + head r=6 at (16,12) + shoulders r=14 at (16,35)).
private struct DrawerUserAvatarIcon: View {
    let size: CGFloat

    var body: some View {
        ZStack {
            Circle()
                .fill(LobsterTheme.Colors.drawerAvatarSurface)
            DrawerUserAvatarSilhouette()
                .fill(LobsterTheme.Colors.drawerAvatarForeground)
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
    }
}

private struct DrawerUserAvatarSilhouette: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 32
        let originX = rect.midX - 16 * scale
        let originY = rect.midY - 16 * scale
        var path = Path()
        path.addEllipse(in: CGRect(
            x: originX + 10 * scale,
            y: originY + 6 * scale,
            width: 12 * scale,
            height: 12 * scale
        ))
        path.addEllipse(in: CGRect(
            x: originX + 2 * scale,
            y: originY + 21 * scale,
            width: 28 * scale,
            height: 28 * scale
        ))
        return path
    }
}

private struct DrawerProfileRowButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(configuration.isPressed ? LobsterTheme.Colors.drawerSelectedSurface.opacity(0.75) : Color.clear)
                    .padding(.horizontal, -8)
                    .padding(.vertical, -4)
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.985 : 1)
            .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: configuration.isPressed)
    }
}

struct DrawerAgentHeader: View {
    let id, name: String
    let icon: String?
    let isMain: Bool
    var hasActiveRun = false
    @Binding var collapsedIDs: Set<String>
    let create: (() -> Void)?
    var createEnabled = true
    @ScaledMetric(relativeTo: .body) private var agentIconSize: CGFloat = 34
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: LobsterTheme.Spacing.small) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                    if collapsedIDs.contains(id) { collapsedIDs.remove(id) }
                    else { collapsedIDs.insert(id) }
                    AppAnalytics.record(.drawer, [.operation: "toggle_group", .outcome: collapsedIDs.contains(id) ? "collapsed" : "expanded"])
                }
            } label: {
                DrawerTaskGroupLabel(title: name) {
                    AgentAvatarIcon(icon: icon, size: min(agentIconSize, 44), isMainAgent: isMain)
                } accessory: {
                    LobsterIcon(collapsedIDs.contains(id) ? .chevronRight : .chevronDown, size: 13)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                }
            }
            .buttonStyle(HomeRecentTaskButtonStyle())
            .accessibilityValue(Text(L10n.text(collapsedIDs.contains(id) ? "drawer.agent.collapsed" : "drawer.agent.expanded")))
            .accessibilityIdentifier("drawer.agent.\(id)")
            if let create {
                Button(action: create) {
                    Image(systemName: "plus")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.supportingIcon)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(LobsterTheme.Colors.elevatedSurface))
                        .overlay(Circle().stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75))
                        .frame(width: 40, height: 40)
                        .contentShape(Circle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .disabled(!createEnabled)
                .accessibilityLabel(Text(L10n.text("home.menu.new_task") + " · " + name))
                .accessibilityIdentifier("drawer.newTask.\(id)")
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
    }
}

/// Reserve the exact height of single-line sections while keeping offscreen rows lazy.
/// Accessibility titles can wrap, so measure those rows at their natural height.
struct DrawerHistoryRows<Item: Identifiable, Row: View>: View {
    let items: [Item]
    let bucket: (Item, Date) -> DrawerTimelineBucket
    @ViewBuilder let row: (Item) -> Row
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var scaledRowHeight: CGFloat = 44

    var body: some View {
        let now = Date()
        let groups = Dictionary(grouping: items) { bucket($0, now) }
        let order = DrawerTimelineBucket.allCases.filter { groups[$0] != nil }
        VStack(alignment: .leading, spacing: 2) {
            ForEach(order, id: \.self) { group in
                Text(L10n.text(group.localizationKey))
                    .lobsterFont(size: 13, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.leading, 10)
                    .padding(.top, group == order.first ? 2 : 18)
                    .padding(.bottom, 4)
                    .accessibilityAddTraits(.isHeader)
                if let records = groups[group] {
                    if sizeCategory.isAccessibilityCategory {
                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(records, content: row)
                        }
                    } else {
                        let height = max(44, scaledRowHeight)
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(records) { item in row(item).frame(height: height) }
                        }
                        .frame(height: CGFloat(records.count) * height + CGFloat(records.count - 1) * 2, alignment: .top)
                    }
                }
            }
        }
    }
}

struct TaskListPageButton: View {
    let title: String
    let isLoading: Bool
    var leadingInset: CGFloat = LobsterTheme.Spacing.small
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: LobsterTheme.Spacing.small) {
                if isLoading { LobsterActivityIndicator().accessibilityHidden(true) }
                Text(isLoading ? L10n.source("正在加载更多…") : title)
                    .lobsterFont(.secondaryBody)
                if !isLoading { LobsterIcon(.chevronDown, size: 14).accessibilityHidden(true) }
            }
            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            .padding(.leading, leadingInset)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .disabled(isLoading)
    }
}

struct DrawerTaskGroupLabel<Icon: View, Accessory: View>: View {
    let title: String
    @ViewBuilder let icon: () -> Icon
    @ViewBuilder let accessory: () -> Accessory
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        HStack(spacing: LobsterTheme.Spacing.medium) {
            icon()
            Text(title)
                .lobsterFont(size: 16, weight: .semibold)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
            accessory()
            Spacer(minLength: 0)
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .padding(.leading, LobsterTheme.Spacing.small)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .contentShape(Rectangle())
    }
}

struct DrawerTaskRowLabel<Icon: View>: View {
    let title: String
    let selected: Bool
    var leadingSlotWidth: CGFloat = 22
    @ViewBuilder let icon: () -> Icon
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        HStack(spacing: LobsterTheme.Spacing.medium) {
            icon()
                .frame(width: leadingSlotWidth, alignment: .center)
            Text(title.isEmpty ? L10n.source("未命名会话") : title)
                .lobsterFont(size: 16, weight: selected ? .medium : .regular)
                .foregroundColor(selected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.primaryText)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
                .truncationMode(.tail)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, LobsterTheme.Spacing.small)
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .modifier(RemoteSessionListSelectionSurface(selected: selected))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
        .contentShape(Rectangle())
    }
}

private struct DrawerMenuHeaderHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

private struct DrawerProfileBarHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

struct HomeRecentTaskButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Deep conversation surfaces keep their own back gesture instead of opening
/// the global drawer over a preview or an editor.
struct AppDrawerOpeningDisabledKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// Re-evaluate even when no network event arrives, so a lost terminal event cannot
/// leave the drawer spinning forever. The timer does not mutate execution state.
private struct DrawerSessionActivityIcon: View {
    let session: RemoteSessionSummary
    let lastProgressAt: Date?
    var isPendingExecution = false
    var needsAttention = false
    var isFailedUnread = false
    let isCompletedUnread: Bool
    var isActive = true
    var leadingSpacing: CGFloat = 0
    var trailingSpacing: CGFloat = 0

    var body: some View {
        TimelineView(.animation(minimumInterval: 5.0, paused: !isActive)) { context in
            iconBody(at: context.date)
        }
    }

    private func iconBody(at date: Date) -> some View {
        let updatedAt = lastProgressAt ?? RemoteCommandDate.date(session.updatedAt)
        let pendingLoading = isPendingExecution && RemoteSessionLoadingPolicy.isLoading(
            status: "starting", finishedAt: nil, updatedAt: updatedAt, now: date
        )
        let loading = !needsAttention && (pendingLoading || RemoteSessionLoadingPolicy.isLoading(
            status: validRunStatus, finishedAt: session.run?.finishedAt,
            updatedAt: updatedAt, now: date
        ))
        let failed = isFailedUnread && !loading && !needsAttention
        let unread = isCompletedUnread && !loading && !needsAttention && !failed
        return DrawerTaskStatusIcon(loading: loading, needsAttention: needsAttention, failed: failed, unread: unread, isActive: isActive,
                                    statusLabel: needsAttention
                                        ? L10n.text("drawer.status.pendingConfirmation")
                                        : (loading ? L10n.text("drawer.status.running") : L10n.source(statusLabel)),
                                    leadingSpacing: leadingSpacing,
                                    trailingSpacing: trailingSpacing)
    }

    private var validRunStatus: String? {
        guard let run = session.run, !run.runId.isEmpty,
              RemoteDecimalString.normalized(run.statusVersion) != nil else { return nil }
        return run.status
    }

    private var statusLabel: String {
        if ["starting", "queued", "running", "cancelling", "reconciling"].contains(session.run?.status ?? "") {
            return "状态待确认"
        }
        return session.statusPresentation?.title ?? "状态待确认"
    }
}

struct DrawerTaskStatusIcon: View {
    let loading: Bool
    var needsAttention: Bool = false
    var failed: Bool = false
    let unread, isActive: Bool
    let statusLabel: String
    var leadingSpacing: CGFloat = 0
    var trailingSpacing: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if needsAttention {
                HStack(spacing: 4) {
                    LobsterSubtlePulseDot(
                        color: LobsterTheme.Colors.sidebarStatusAttentionDot,
                        size: 4.5,
                        isPulsing: isActive && !reduceMotion
                    )
                    Text(L10n.text("drawer.status.pendingConfirmation"))
                        .lobsterFont(size: 11, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.sidebarStatusAttentionText)
                        .lineLimit(1)
                        .fixedSize()
                }
                .padding(.horizontal, 6.5)
                .padding(.vertical, 3)
                .background(Capsule().fill(LobsterTheme.Colors.sidebarStatusAttentionSurface))
                .fixedSize()
                .padding(.leading, leadingSpacing)
                .padding(.trailing, trailingSpacing)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(statusLabel))
            } else if loading {
                LobsterSidebarSpinner(
                    color: LobsterTheme.Colors.secondaryText,
                    size: 13,
                    lineWidth: 1.5,
                    isActive: isActive
                )
                .padding(.leading, leadingSpacing)
                .padding(.trailing, trailingSpacing)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(statusLabel))
            } else if failed {
                LobsterStatusErrorBadge(size: 13, accessibilityText: statusLabel)
                    .padding(.leading, leadingSpacing)
                    .padding(.trailing, trailingSpacing)
            } else if unread {
                RemoteCompletedUnreadDot()
                    .padding(.leading, leadingSpacing)
                    .padding(.trailing, trailingSpacing)
            } else {
                // Keep idle rows visually clean while preserving VoiceOver status announcements.
                Color.clear
                    .frame(width: 0, height: 0)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(statusLabel))
            }
        }
    }
}

/// Unified soft-gray selection surface matching primary nav rows and timeline rows across the drawer.
private struct DrawerDockSelectedCardSurface: View {
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    var body: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(LobsterTheme.Colors.drawerSelectedSurface)
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(
                        colorSchemeContrast == .increased
                            ? LobsterTheme.Colors.primaryText.opacity(0.28)
                            : Color.clear,
                        lineWidth: 0.75
                    )
                    .allowsHitTesting(false)
            )
    }
}

private struct DrawerDockTileButtonStyle: ButtonStyle {
    let isSelected: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(
                        configuration.isPressed && !isSelected
                            ? LobsterTheme.Colors.drawerSelectedSurface.opacity(0.65)
                            : Color.clear
                    )
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
            .opacity(configuration.isPressed && isSelected ? 0.88 : 1)
            .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: configuration.isPressed)
    }
}

/// Leading "All" scope tile in the Horizontal Agent Dock.
private struct DrawerAllFilterDockCard: View {
    let isSelected: Bool
    let hasFailed: Bool
    let hasNeedsAttention: Bool
    let hasUnread: Bool
    let isActive: Bool
    let selectionNamespace: Namespace.ID
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: action) {
            VStack(spacing: 7) {
                Image(systemName: isSelected ? "square.stack.fill" : "square.stack")
                    .font(.system(size: 15, weight: isSelected ? .semibold : .medium))
                    .foregroundColor(isSelected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                    .frame(width: 34, height: 34)
                    .background(
                        Circle()
                            .fill(isSelected
                                  ? LobsterTheme.Colors.drawerDockSelectedIconBadgeSurface
                                  : LobsterTheme.Colors.drawerDockIconBadgeSurface)
                    )
                    .scaleEffect(isSelected ? 1.0 : 0.96)
                    .accessibilityHidden(true)

                Text(L10n.text("drawer.agents.scopeAll"))
                    .lobsterFont(size: 12, weight: isSelected ? .semibold : .medium)
                    .foregroundColor(isSelected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                    .lineLimit(1)
            }
            .frame(width: 64, height: 84)
            .background {
                if isSelected {
                    DrawerDockSelectedCardSurface()
                        .matchedGeometryEffect(id: "drawer.agentDock.selection", in: selectionNamespace)
                }
            }
            .overlay(alignment: .topTrailing) {
                if !isSelected {
                    allBadgeView
                        .allowsHitTesting(false)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(DrawerDockTileButtonStyle(isSelected: isSelected))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("drawer.agent.scopeAll")
    }

    @ViewBuilder private var allBadgeView: some View {
        if hasFailed {
            LobsterStatusErrorBadge(size: 12)
                .padding(5)
        } else if hasNeedsAttention {
            LobsterSubtlePulseDot(
                color: LobsterTheme.Colors.sidebarStatusAttentionDot,
                size: 6,
                isPulsing: isActive && !reduceMotion
            )
            .padding(7)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(L10n.text("drawer.status.pendingConfirmation")))
        } else if hasUnread {
            RemoteCompletedUnreadDot(size: 6)
                .padding(7)
        }
    }
}

/// Horizontal Bento-style Agent Space card in the drawer dock (Arc / OpenClaw / Orca inspired).
/// Keeps Agent avatars calm during background execution; surfaces high-signal corner badges
/// strictly for unread failures, pending confirmation, or unread completed results.
private struct DrawerAgentDockCard: View {
    let group: DrawerAgentGroup
    let isPinned: Bool
    let isSelected: Bool
    let hasFailed: Bool
    let hasNeedsAttention: Bool
    let hasUnread: Bool
    let isActive: Bool
    let selectionNamespace: Namespace.ID
    let onTap: () -> Void
    let onOpenSpace: () -> Void
    let onTogglePin: (() -> Void)?
    let onNewTask: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: onTap) {
            VStack(spacing: 7) {
                AgentAvatarIcon(icon: group.icon, size: 34, isMainAgent: group.isDefault || group.id == "main")
                    .scaleEffect(isSelected ? 1.0 : 0.96)
                    .opacity(group.isHistoryOnly ? 0.72 : 1)
                    .accessibilityHidden(true)

                Text(group.name)
                    .lobsterFont(size: 12, weight: isSelected ? .semibold : .medium)
                    .foregroundColor(isSelected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .padding(.horizontal, 6)
            }
            .frame(width: 76, height: 84)
            .background {
                if isSelected {
                    DrawerDockSelectedCardSurface()
                        .matchedGeometryEffect(id: "drawer.agentDock.selection", in: selectionNamespace)
                }
            }
            .overlay(alignment: .topTrailing) {
                badgeView
                    .allowsHitTesting(false)
            }
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
        .buttonStyle(DrawerDockTileButtonStyle(isSelected: isSelected))
        .contextMenu {
            if !group.isHistoryOnly {
                Button(action: onOpenSpace) {
                    Label(L10n.text("drawer.agent.openSpace"), systemImage: "arrow.up.right.square")
                }
            }
            if let onTogglePin {
                Button(action: onTogglePin) {
                    Label(
                        L10n.text(isPinned ? "drawer.agent.unpin" : "drawer.agent.pin"),
                        systemImage: isPinned ? "pin.slash" : "pin"
                    )
                }
            }
            if group.canCreate && !group.isHistoryOnly {
                Button(action: onNewTask) {
                    Label(L10n.text("home.menu.new_task"), systemImage: "square.and.pencil")
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityAction(named: Text(L10n.text("drawer.agent.openSpace")), onOpenSpace)
        .accessibilityAction(named: Text(L10n.text(isPinned ? "drawer.agent.unpin" : "drawer.agent.pin"))) {
            onTogglePin?()
        }
        .accessibilityIdentifier("drawer.agent.\(group.id)")
    }

    @ViewBuilder private var badgeView: some View {
        if hasFailed {
            LobsterStatusErrorBadge(size: 12)
                .padding(5)
        } else if hasNeedsAttention {
            LobsterSubtlePulseDot(
                color: LobsterTheme.Colors.sidebarStatusAttentionDot,
                size: 6,
                isPulsing: isActive && !reduceMotion
            )
            .padding(7)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(L10n.text("drawer.status.pendingConfirmation")))
        } else if hasUnread {
            RemoteCompletedUnreadDot(size: 6)
                .padding(7)
        } else if isPinned {
            Image(systemName: "pin.fill")
                .font(.system(size: 8.5, weight: .semibold))
                .foregroundColor(isSelected ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.tertiaryText)
                .rotationEffect(.degrees(35))
                .padding(7)
                .accessibilityHidden(true)
        }
    }
}

/// Clean single-line recent task row aligned with the desktop sidebar (`AgentTaskRow`):
/// optional source and schedule glyphs share a leading slot,
/// compact inline status indicator on the trailing edge.
struct DrawerTimelineRowLabel<StatusIcon: View>: View {
    let title: String
    let selected: Bool
    var sourceIsCloud: Bool? = nil
    var isScheduledTask = false
    @ViewBuilder let statusIcon: () -> StatusIcon
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.isSessionListMenuPreview) private var isPreview

    @ViewBuilder private var scheduleIcon: some View {
        if sourceIsCloud == true {
            // Cut out the cloud behind the clock, including on selected and menu preview surfaces.
            ZStack(alignment: .bottomTrailing) {
                ExecutionLocationIcon(isCloud: true, size: 12.5)
                    .frame(width: 22, height: 18, alignment: .topLeading)
                Image(systemName: "clock.fill")
                    .font(.system(size: 12, weight: .semibold))
                    .background(Circle().inset(by: -1).blendMode(.destinationOut))
            }
            .compositingGroup()
        } else {
            LobsterIcon(.activitySchedule, size: 16)
        }
    }

    var body: some View {
        HStack(alignment: .center, spacing: 0) {
            if isScheduledTask {
                scheduleIcon
                    .foregroundColor(selected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                    .frame(width: 16)
                    .padding(.trailing, 8)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(L10n.text("cloud.schedule.title")))
            } else if let sourceIsCloud {
                ExecutionLocationIcon(isCloud: sourceIsCloud, size: 12.5)
                    .foregroundColor(selected ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.tertiaryText)
                    .frame(width: 16, alignment: .center)
                    .padding(.trailing, 8)
                    .accessibilityHidden(true)
            }
            Text(title.isEmpty ? L10n.source("未命名会话") : title)
                .lobsterFont(size: 16, weight: selected ? .medium : .regular)
                .foregroundColor(selected
                                 ? LobsterTheme.Colors.titleText
                                 : LobsterTheme.Colors.primaryText)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
                .truncationMode(.tail)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            statusIcon()
                .fixedSize()
                .layoutPriority(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .background(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(isPreview ? LobsterTheme.Colors.listMenuPreviewSurface
                      : (selected ? LobsterTheme.Colors.drawerSelectedSurface : Color.clear))
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .accessibilityElement(children: .combine)
        .contentShape(Rectangle())
    }
}

/// Directory of Agents on the current computer with quick switching, 1-tap Pin/Unpin, and Agent Settings access.
private struct DrawerAllAgentsSheet: View {
    let agents: [DrawerAgentGroup]
    let pinnedIDs: [String]
    let selectedAgentSpaceID: String?
    let deviceID: String
    var remoteSessionsViewModel: RemoteSessionsViewModel? = nil
    let selectAgent: (String) -> Void
    let togglePin: ((String) -> Void)?
    let dismiss: () -> Void
    @State private var query = ""
    @State private var settingsNavigation = AgentSheetSettingsNavigationState<AgentSettingsContext>()
    @State private var settingsPresentationProgress: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.openPurchasePage) private var openPurchasePage

    private var pinnedSet: Set<String> { Set(pinnedIDs) }

    private var showsSearch: Bool {
        DrawerAgentOrderPolicy.showsDirectorySearch(totalCount: agents.count)
    }

    private var activeQuery: String {
        guard showsSearch else { return "" }
        return query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var filteredAgents: [DrawerAgentGroup] {
        let keyword = activeQuery
        guard !keyword.isEmpty else { return agents }
        return agents.filter {
            $0.name.localizedCaseInsensitiveContains(keyword)
                || $0.id.localizedCaseInsensitiveContains(keyword)
        }
    }

    private var pinnedAgents: [DrawerAgentGroup] {
        guard activeQuery.isEmpty else { return [] }
        return filteredAgents.filter { pinnedSet.contains($0.id) }
    }

    private var activeUnpinnedAgents: [DrawerAgentGroup] {
        guard activeQuery.isEmpty else { return filteredAgents }
        return filteredAgents.filter { !pinnedSet.contains($0.id) && !$0.isHistoryOnly }
    }

    private var historyOnlyUnpinnedAgents: [DrawerAgentGroup] {
        guard activeQuery.isEmpty else { return [] }
        return filteredAgents.filter { !pinnedSet.contains($0.id) && $0.isHistoryOnly }
    }

    var body: some View {
        sheetContainer
    }

    @ViewBuilder
    private var sheetContainer: some View {
        let content = GeometryReader { geometry in
            ZStack {
                directoryContent
                    .frame(width: geometry.size.width, height: geometry.size.height)
                    .offset(x: reduceMotion ? 0 : -geometry.size.width * 0.25 * settingsPresentationProgress)
                    .allowsHitTesting(!settingsNavigation.isPresented)
                    .accessibilityHidden(settingsNavigation.isPresented)

                if let context = settingsNavigation.activeContext, let remoteSessionsViewModel {
                    RemoteAgentSettingsContainerView(
                        viewModel: remoteSessionsViewModel,
                        context: context,
                        handlesRootEdgeSwipeBack: false,
                        embeddedInSheet: true,
                        onDetailPresentationChanged: { settingsNavigation.setDetailPresented($0) },
                        close: closeSettings
                    )
                    .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
                    .lobsterRetainedPush(
                        isPresented: settingsNavigation.isPresented,
                        isInteractive: settingsNavigation.allowsRootEdgeSwipeBack,
                        width: geometry.size.width,
                        presentationProgress: $settingsPresentationProgress,
                        back: closeSettings,
                        onDismiss: finishSettingsDismissal
                    )
                    .id(context.id)
                    .allowsHitTesting(settingsNavigation.isPresented)
                    .accessibilityHidden(!settingsNavigation.isPresented)
                    .zIndex(1)
                }
            }
            .mask { Rectangle().ignoresSafeArea() }
        }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .interactiveDismissDisabled(settingsNavigation.locksSheetPresentation)
        .environment(\.openPurchasePage) {
            dismiss()
            DispatchQueue.main.async {
                openPurchasePage()
            }
        }
        .onChange(of: showsSearch) { visible in
            if !visible && !query.isEmpty { query = "" }
        }

        if #available(iOS 16.0, *) {
            content.modifier(DrawerAllAgentsSheetDetentsModifier(expandsForSettings: settingsNavigation.locksSheetPresentation))
        } else {
            content
        }
    }

    private var directoryContent: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(L10n.text("drawer.agents.allTitle"))
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(LobsterTheme.Colors.secondarySurface))
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityLabel(Text(L10n.text("common.done")))
                .accessibilityIdentifier("drawer.allAgents.close")
            }
            .padding(.leading, 20)
            .padding(.trailing, 10)
            .padding(.top, 14)
            .padding(.bottom, showsSearch ? 6 : 8)

            if showsSearch {
                HStack(spacing: 8) {
                    LobsterIcon(.search, size: 15)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                    TextField(L10n.text("drawer.agents.searchPlaceholder"), text: $query)
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .disableAutocorrection(true)
                        .autocapitalization(.none)
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            LobsterIcon(.closeCircleFilled, size: 16)
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        }
                        .buttonStyle(PlainButtonStyle())
                    }
                }
                .padding(.horizontal, 12)
                .frame(height: 38)
                .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(LobsterTheme.Colors.secondarySurface))
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if filteredAgents.isEmpty {
                        VStack(spacing: 8) {
                            LobsterIcon(.search, size: 24)
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            Text(L10n.text("drawer.agents.searchEmpty"))
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 48)
                    } else {
                        if !pinnedAgents.isEmpty {
                            sectionBlock(title: L10n.text("drawer.agents.pinnedSection"), items: pinnedAgents)
                        }
                        if !activeUnpinnedAgents.isEmpty {
                            sectionBlock(
                                title: pinnedAgents.isEmpty ? nil : L10n.text("drawer.agents.otherSection"),
                                items: activeUnpinnedAgents
                            )
                        }
                        if !historyOnlyUnpinnedAgents.isEmpty {
                            sectionBlock(
                                title: L10n.text("drawer.agents.historySection"),
                                items: historyOnlyUnpinnedAgents
                            )
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, showsSearch ? 0 : 4)
                .padding(.bottom, 24)
                .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity)
                .frame(maxWidth: .infinity)
            }
        }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
    }

    private func presentSettings(for group: DrawerAgentGroup) {
        AppAnalytics.record(.navigation, [.page: "agent_settings", .entry: "drawer"])
        RemoteSyncDiagnostics.record("settings_view open_requested")
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let context = AgentSettingsContext(
            deviceID: deviceID,
            agentID: group.id,
            name: group.name,
            icon: group.icon
        )
        if settingsNavigation.activeContext?.id != context.id {
            settingsPresentationProgress = 0
        }
        settingsNavigation.present(context)
    }

    private func closeSettings() {
        settingsNavigation.dismiss()
    }

    private func finishSettingsDismissal() {
        settingsNavigation.finishDismissal()
        if !settingsNavigation.locksSheetPresentation {
            settingsPresentationProgress = 0
        }
    }

    @ViewBuilder
    private func sectionBlock(title: String?, items: [DrawerAgentGroup]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title {
                Text(title)
                    .lobsterFont(size: 12, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.horizontal, 6)
                    .accessibilityAddTraits(.isHeader)
            }
            VStack(spacing: 0) {
                ForEach(items) { group in
                    agentRow(group)
                    if group.id != items.last?.id {
                        Rectangle()
                            .fill(LobsterTheme.Colors.separator)
                            .frame(height: 0.5)
                            .padding(.leading, 58)
                    }
                }
            }
            .background(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(LobsterTheme.Colors.elevatedSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
        }
    }

    private func agentRow(_ group: DrawerAgentGroup) -> some View {
        let isPinned = pinnedSet.contains(group.id)
        let isSelected = selectedAgentSpaceID == group.id
        return HStack(spacing: 4) {
            Button {
                LobsterHaptics.play(.primaryAction)
                selectAgent(group.id)
            } label: {
                HStack(spacing: 12) {
                    AgentAvatarIcon(icon: group.icon, size: 32, isMainAgent: group.isDefault || group.id == "main")
                        .opacity(group.isHistoryOnly ? 0.72 : 1)
                        .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.name)
                            .lobsterFont(size: 15, weight: isSelected ? .semibold : .medium)
                            .foregroundColor(group.isHistoryOnly ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.titleText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        if let statusText = group.unavailableStatusText {
                            Text(statusText)
                                .lobsterFont(.badge)
                                .foregroundColor(group.isHistoryOnly ? LobsterTheme.Colors.tertiaryText : LobsterTheme.Colors.catalogWarning)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if group.hasFailed || group.hasNeedsAttention || group.hasUnread {
                        DrawerTaskStatusIcon(
                            loading: false,
                            needsAttention: group.hasNeedsAttention && !group.hasFailed,
                            failed: group.hasFailed,
                            unread: group.hasUnread && !group.hasFailed && !group.hasNeedsAttention,
                            isActive: true,
                            statusLabel: group.hasFailed
                                ? L10n.source("执行失败")
                                : (group.hasNeedsAttention ? L10n.text("drawer.status.pendingConfirmation") : L10n.text("remote.session.completed_unread"))
                        )
                        .padding(.trailing, 4)
                    }
                }
                .padding(.leading, 14)
                .padding(.vertical, 9)
                .frame(minHeight: 52)
                .contentShape(Rectangle())
            }
            .buttonStyle(HomeRecentTaskButtonStyle())
            .accessibilityIdentifier("drawer.allAgents.row.\(group.id)")

            if togglePin != nil || remoteSessionsViewModel != nil {
                HStack(spacing: 2) {
                    if let togglePin {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                                togglePin(group.id)
                            }
                        } label: {
                            Image(systemName: isPinned ? "pin.fill" : "pin")
                                .font(.system(size: 14.5, weight: isPinned ? .semibold : .regular))
                                .foregroundColor(isPinned ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.tertiaryText)
                                .rotationEffect(.degrees(isPinned ? 35 : 0))
                                .frame(width: 38, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(LobsterScalePressStyle())
                        .accessibilityLabel(Text(L10n.text(isPinned ? "drawer.agent.unpin" : "drawer.agent.pin")))
                        .accessibilityIdentifier("drawer.allAgents.pin.\(group.id)")
                    }

                    if remoteSessionsViewModel != nil && !group.isHistoryOnly {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            presentSettings(for: group)
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.system(size: 15.5, weight: .medium))
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                .frame(width: 38, height: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(LobsterScalePressStyle())
                        .accessibilityLabel(Text(L10n.text("drawer.agent.settings")))
                        .accessibilityIdentifier("drawer.allAgents.settings.\(group.id)")
                    }
                }
            }
        }
        .padding(.trailing, 8)
        .contextMenu {
            if let togglePin {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                        togglePin(group.id)
                    }
                } label: {
                    Label(
                        L10n.text(isPinned ? "drawer.agent.unpin" : "drawer.agent.pin"),
                        systemImage: isPinned ? "pin.slash" : "pin"
                    )
                }
            }
            if remoteSessionsViewModel != nil && !group.isHistoryOnly {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    presentSettings(for: group)
                } label: {
                    Label(L10n.text("drawer.agent.settings"), systemImage: "ellipsis")
                }
            }
        }
    }
}

@available(iOS 16.0, *)
private struct DrawerAllAgentsSheetDetentsModifier: ViewModifier {
    let expandsForSettings: Bool
    @State private var userDetent: PresentationDetent = .medium

    private var activeDetent: Binding<PresentationDetent> {
        Binding(
            get: { expandsForSettings ? .large : userDetent },
            set: { next in
                if !expandsForSettings { userDetent = next }
            }
        )
    }

    func body(content: Content) -> some View {
        content
            .presentationDetents(expandsForSettings ? [.large] : [.medium, .large], selection: activeDetent)
            .presentationDragIndicator(expandsForSettings ? .hidden : .visible)
            .onChange(of: expandsForSettings) { expanded in
                if expanded { userDetent = .large }
            }
    }
}

private struct DrawerPrimaryNavRow<Trailing: View>: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let icon: LobsterIconName
    let title: String
    let isSelected: Bool
    let action: () -> Void
    let trailing: Trailing

    init(
        icon: LobsterIconName,
        title: String,
        isSelected: Bool,
        action: @escaping () -> Void,
        @ViewBuilder trailing: () -> Trailing
    ) {
        self.icon = icon
        self.title = title
        self.isSelected = isSelected
        self.action = action
        self.trailing = trailing()
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 11) {
                LobsterIcon(icon, size: 18)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .frame(width: 22, height: 22, alignment: .center)
                    .accessibilityHidden(true)

                Text(title)
                    .lobsterFont(size: 16, weight: isSelected ? .semibold : .medium)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? 2 : 1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity, alignment: .leading)

                trailing
            }
            .padding(.horizontal, 10)
            .padding(.vertical, sizeCategory.isAccessibilityCategory ? 10 : 8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        }
        .buttonStyle(DrawerPrimaryNavButtonStyle(isSelected: isSelected))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private extension DrawerPrimaryNavRow where Trailing == EmptyView {
    init(
        icon: LobsterIconName,
        title: String,
        isSelected: Bool,
        action: @escaping () -> Void
    ) {
        self.init(icon: icon, title: title, isSelected: isSelected, action: action) {
            EmptyView()
        }
    }
}

private struct DrawerPrimaryNavButtonStyle: ButtonStyle {
    let isSelected: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(
                        configuration.isPressed
                            ? LobsterTheme.Colors.drawerSelectedSurface.opacity(0.95)
                            : (isSelected ? LobsterTheme.Colors.drawerSelectedSurface : Color.clear)
                    )
            )
            .scaleEffect(configuration.isPressed ? 0.99 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Desktop-isomorphic 16×16 funnel filter icon (`SidebarFilterIcon.tsx`):
/// hollow outline when unfiltered, filled silhouette when any filter is active.
private struct DrawerFunnelIcon: View {
    let isActive: Bool
    var size: CGFloat = 15.5

    var body: some View {
        ZStack {
            if isActive {
                DrawerFunnelShape()
                    .fill(style: FillStyle(eoFill: false))
            }
            DrawerFunnelShape()
                .stroke(style: StrokeStyle(lineWidth: 1.25, lineCap: .round, lineJoin: .round))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

private struct DrawerFunnelShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16
        let sy = rect.height / 16
        let ox = rect.minX
        let oy = rect.minY
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: ox + x * sx, y: oy + y * sy)
        }
        var path = Path()
        path.move(to: p(8, 2))
        path.addCurve(to: p(13.39, 2.45), control1: p(9.84, 2), control2: p(11.64, 2.16))
        path.addCurve(to: p(14, 3.18), control1: p(13.74, 2.51), control2: p(14, 2.82))
        path.addLine(to: p(14, 3.88))
        path.addCurve(to: p(13.56, 4.94), control1: p(14, 4.28), control2: p(13.84, 4.66))
        path.addLine(to: p(9.94, 8.56))
        path.addCurve(to: p(9.5, 9.62), control1: p(9.66, 8.84), control2: p(9.5, 9.22))
        path.addLine(to: p(9.5, 11.57))
        path.addCurve(to: p(8.67, 12.91), control1: p(9.5, 12.13), control2: p(9.19, 12.64))
        path.addLine(to: p(6.5, 14))
        path.addLine(to: p(6.5, 9.62))
        path.addCurve(to: p(6.06, 8.56), control1: p(6.5, 9.22), control2: p(6.34, 8.84))
        path.addLine(to: p(2.44, 4.94))
        path.addCurve(to: p(2, 3.88), control1: p(2.16, 4.66), control2: p(2, 4.28))
        path.addLine(to: p(2, 3.18))
        path.addCurve(to: p(2.61, 2.45), control1: p(2, 2.82), control2: p(2.26, 2.51))
        path.addCurve(to: p(8, 2), control1: p(4.36, 2.16), control2: p(6.16, 2))
        path.closeSubpath()
        return path
    }
}

private struct DrawerFilterTriggerFrameKey: PreferenceKey {
    static var defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) {
        let next = nextValue()
        if next != .zero { value = next }
    }
}

/// Matches `ProfileView`'s `ThemePopoverGlassSurface` so sidebar dropdowns share the app's
/// native translucent glass surface, crisp hairline border, and soft elevation shadow.
private struct DrawerPopoverGlassSurface<S: InsettableShape>: ViewModifier {
    let shape: S
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background(shape.fill(LobsterTheme.Colors.modalSurface))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5).allowsHitTesting(false))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.34 : 0.09), radius: 18, x: 0, y: 8)
        } else if #available(iOS 26, *) {
            content
                .glassEffect(.regular, in: shape)
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.34 : 0.09), radius: 18, x: 0, y: 8)
        } else {
            content
                .background(.ultraThinMaterial, in: shape)
                .background(shape.fill(LobsterTheme.Colors.modalSurface.opacity(colorScheme == .dark ? 0.74 : 0.84)))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5).allowsHitTesting(false))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.36 : 0.10), radius: 18, x: 0, y: 8)
        }
    }
}

private struct DrawerFilterPopoverRowButtonStyle: ButtonStyle {
    let selected: Bool
    @Environment(\.colorScheme) private var colorScheme

    func makeBody(configuration: Configuration) -> some View {
        let fill: Color = {
            if configuration.isPressed {
                return colorScheme == .dark ? Color.white.opacity(0.10) : Color.black.opacity(0.06)
            }
            return selected ? LobsterTheme.Colors.drawerSelectedSurface.opacity(colorScheme == .dark ? 0.85 : 0.72) : Color.clear
        }()
        configuration.label
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(fill))
            .scaleEffect(configuration.isPressed ? 0.985 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
