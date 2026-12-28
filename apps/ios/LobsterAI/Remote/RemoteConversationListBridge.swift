import SwiftUI
import UIKit
import WebKit
import os.log

/// A conversation-local, synchronous handoff before SwiftUI expands a row.
/// Weak ownership keeps the List coordinator's lifetime unchanged.
final class RemoteConversationScrollInteraction {
    weak var coordinator: RemoteConversationListBridge.Coordinator?

    func setProcessExpanded(_ expanded: Bool) {
        if expanded {
            coordinator?.preservePositionForExpansion()
        } else {
            coordinator?.resumeAfterCollapse()
        }
    }
}

private struct RemoteProcessExpansionChangedKey: EnvironmentKey {
    static let defaultValue: (Bool) -> Void = { _ in }
}

extension EnvironmentValues {
    var remoteProcessExpansionChanged: (Bool) -> Void {
        get { self[RemoteProcessExpansionChangedKey.self] }
        set { self[RemoteProcessExpansionChangedKey.self] = newValue }
    }
}

/// Pure readiness state machine for initial conversation transcript reveal.
struct ConversationTranscriptRevealPolicy: Equatable {
    private(set) var isPositionAnchored = false
    private(set) var pendingMarkdownCount = 0
    private(set) var isRevealed = false

    var canScheduleReveal: Bool {
        !isRevealed && isPositionAnchored && pendingMarkdownCount == 0
    }

    mutating func markPositionAnchored() {
        isPositionAnchored = true
    }

    mutating func setPendingMarkdownCount(_ count: Int) {
        pendingMarkdownCount = max(0, count)
    }

    mutating func markRevealed() {
        isRevealed = true
    }
}

/// UIKit scroll ownership for the SwiftUI conversation List. Automatic follow,
/// user history reading, pagination and return-button requests share one offset
/// path. Observations and deferred work are scoped to the coordinator lifetime.
struct RemoteConversationListBridge: UIViewRepresentable {
    let snapshotToken: String
    let messageCount: Int
    let entryCount: Int
    let firstEntryID: String?
    let canLoadHistory: Bool
    let isLoadingHistory: Bool
    let scrollToBottomRequest: Int
    let bottomLayoutRequest: Int
    let loadHistory: () -> Bool
    let readingHistoryChanged: (Bool) -> Void
    var scrollInteraction: RemoteConversationScrollInteraction? = nil
    var verticalDragBegan: () -> Void = {}
    var startsInHistory: Bool = false
    var isRevealed: Bool = true
    var onInitialPositionReady: (() -> Void)? = nil
    var onInitialLayoutMutated: (() -> Void)? = nil

    private final class BridgeHostView: UIView {
        var onLayoutOrHierarchyChange: (() -> Void)?

        override func didMoveToSuperview() {
            super.didMoveToSuperview()
            onLayoutOrHierarchyChange?()
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            onLayoutOrHierarchyChange?()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            onLayoutOrHierarchyChange?()
        }

        override func safeAreaInsetsDidChange() {
            super.safeAreaInsetsDidChange()
            onLayoutOrHierarchyChange?()
        }
    }

    final class Coordinator: NSObject {
        private static let defaultInitialBottomSettleDuration: CFTimeInterval = 0.4
        private weak var scrollView: UIScrollView?
        private let refreshControl = UIRefreshControl()
        private var offsetObservation: NSKeyValueObservation?
        private var sizeObservation: NSKeyValueObservation?
        private var boundsObservation: NSKeyValueObservation?
        private var pendingBottomLayout: DispatchWorkItem?
        private var pendingInitialItemScroll: DispatchWorkItem?
        private var bottomDisplayLink: CADisplayLink?
        private var previousFrameTime: CFTimeInterval = 0
        private var hasPositionedBottom = false
        private var reportedInitialPositionReady = false
        private var initialBottomSettleDeadline: CFTimeInterval = 0
        private var isApplyingBottomOffset = false
        private let reduceMotionEnabled: () -> Bool
        private let initialBottomSettleDuration: CFTimeInterval

        init(
            reduceMotionEnabled: @escaping () -> Bool = { UIAccessibility.isReduceMotionEnabled },
            initialBottomSettleDuration: CFTimeInterval = defaultInitialBottomSettleDuration
        ) {
            self.reduceMotionEnabled = reduceMotionEnabled
            self.initialBottomSettleDuration = initialBottomSettleDuration
            super.init()
        }
        // CADisplayLink retains its target. Keep the coordinator weak so leaving
        // the conversation can tear down an in-flight follow animation.
        private final class FrameTarget: NSObject {
            weak var coordinator: Coordinator?
            init(_ coordinator: Coordinator) { self.coordinator = coordinator }
            @objc func tick(_ link: CADisplayLink) { coordinator?.advanceBottomFollow(link) }
        }
        private var hasPendingBottomRequest = false
        private var waitingForDragToEnd = false
        private var isStoppingDecelerationForReturn = false
        private var lastGeometryLogAt: TimeInterval = 0
        private var configuration: RemoteConversationListBridge?
        private var requestedHistory = false
        private var readingHistory = false
        // Button visibility uses 80pt show / 40pt hide hysteresis; scroll ownership
        // must not. Once the user leaves bottom, layout changes cannot take control back.
        private var preservesExpansionPosition = false
        private var followsBottom = true
        private var historyContentHeight: CGFloat?

        func configure(_ value: RemoteConversationListBridge) {
            value.scrollInteraction?.coordinator = self
            if configuration == nil && value.startsInHistory {
                // ScrollViewReader will locate the requested historical response.
                // The UIKit bridge must not race that anchor or follow live updates.
                followsBottom = false
            }
            let conversationChanged = configuration != nil &&
                configuration?.snapshotToken != value.snapshotToken
            let resumeAfterExpansion = preservesExpansionPosition && conversationChanged
            // A layout request can come from asynchronously loaded process content.
            // Only conversation updates or the return button end expansion preservation.
            if let previous = configuration,
               previous.snapshotToken != value.snapshotToken ||
               previous.scrollToBottomRequest != value.scrollToBottomRequest {
                preservesExpansionPosition = false
            }
            let finished = requestedHistory && !value.isLoadingHistory
            // Initial conversation history loading can finish after SwiftUI has already laid out
            // the cached rows. That transition does not change the snapshot token
            // or bottom-layout request, so it must explicitly trigger the first
            // bottom correction instead of leaving the list at its provisional
            // top offset.
            let loadingFinished = configuration?.isLoadingHistory == true && !value.isLoadingHistory
            let followBottom = configuration == nil || resumeAfterExpansion ||
                configuration?.bottomLayoutRequest != value.bottomLayoutRequest || loadingFinished
            let returnToBottom = configuration != nil &&
                configuration?.scrollToBottomRequest != value.scrollToBottomRequest
            // iOS 14+ uses the stable SwiftUI entry anchor. Keep the legacy List
            // viewport by compensating for the height of prepended history.
            if #available(iOS 14.0, *) {} else if
                configuration?.firstEntryID != value.firstEntryID,
                requestedHistory, let scrollView, let height = historyContentHeight {
                DispatchQueue.main.async { [weak self, weak scrollView] in
                    guard let self, let scrollView else { return }
                    let delta = max(0, scrollView.contentSize.height - height)
                    scrollView.contentOffset.y += delta
                    self.historyContentHeight = scrollView.contentSize.height
                }
            }
            let wasRevealed = configuration?.isRevealed ?? true
            configuration = value
            if !wasRevealed && value.isRevealed && hasPositionedBottom {
                // Keep a short immediate-snap settle window right after curtain lift so
                // residual frame adjustments never trigger a late animated scroll.
                initialBottomSettleDeadline = CACurrentMediaTime() + initialBottomSettleDuration
            }
            if finished {
                requestedHistory = false
                historyContentHeight = nil
                if refreshControl.isRefreshing { refreshControl.endRefreshing() }
            }
            updateRefreshControl()
            if returnToBottom {
                endInitialBottomSettling()
                readingHistory = false
                setFollowingBottom(true, reason: "return_button")
                if let list = scrollView, list.isDecelerating, !list.isDragging {
                    // Halt upward momentum immediately so deceleration frames cannot cancel the tap.
                    isStoppingDecelerationForReturn = true
                    list.setContentOffset(list.contentOffset, animated: false)
                    isStoppingDecelerationForReturn = false
                }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.configuration != nil else { return }
                self.installScrollBehavior()
                if returnToBottom {
                    self.followBottomAfterLayout(force: true)
                } else if followBottom || finished {
                    if !self.hasPositionedBottom || self.isSettlingInitialBottom {
                        self.anchorToBottomImmediately(allowItemScroll: !self.hasPositionedBottom)
                    } else {
                        self.followBottomAfterLayout()
                    }
                }
            }
        }

        fileprivate func handleHostLayoutOrHierarchyChange() {
            guard configuration != nil else { return }
            installScrollBehavior()
            if !hasPositionedBottom || isSettlingInitialBottom {
                anchorToBottomImmediately(allowItemScroll: !hasPositionedBottom)
            }
        }

        private func updateRefreshControl() {
            guard let list = scrollView, let configuration else { return }
            // Keep the native control attached during its request. Disabling a
            // spinning control mid-pull can leave its animation running offscreen.
            if requestedHistory || configuration.canLoadHistory {
                if list.refreshControl !== refreshControl { list.refreshControl = refreshControl }
            } else if list.refreshControl === refreshControl {
                if refreshControl.isRefreshing { refreshControl.endRefreshing() }
                list.refreshControl = nil
            }
        }

        private func installScrollBehavior() {
            guard configuration != nil,
                  let list = enclosingListScrollView(), scrollView !== list else { return }
            let bottomRequest = hasPendingBottomRequest
            removeScrollBehavior()
            hasPendingBottomRequest = bottomRequest
            scrollView = list
            list.alwaysBounceVertical = true
            updateRefreshControl()
            refreshControl.addTarget(self, action: #selector(loadHistory), for: .valueChanged)
            list.panGestureRecognizer.addTarget(self, action: #selector(conversationPanChanged(_:)))
            os_log("Remote conversation scroll attached; class=%{public}@", log: AppLog.renderer,
                   type: .info, NSStringFromClass(type(of: list)))
            sizeObservation = list.observe(\.contentSize, options: [.new]) { [weak self] _, _ in
                guard let self, !self.isApplyingBottomOffset else { return }
                if self.configuration?.isRevealed == false {
                    self.configuration?.onInitialLayoutMutated?()
                }
                if !self.hasPositionedBottom || self.isSettlingInitialBottom {
                    self.anchorToBottomImmediately(allowItemScroll: false)
                } else {
                    self.followBottomAfterLayout()
                }
            }
            boundsObservation = list.observe(\.bounds, options: [.old, .new]) { [weak self] _, change in
                guard let self, !self.isApplyingBottomOffset,
                      change.oldValue?.size != change.newValue?.size else { return }
                if self.configuration?.isRevealed == false {
                    self.configuration?.onInitialLayoutMutated?()
                }
                if !self.hasPositionedBottom || self.isSettlingInitialBottom {
                    self.anchorToBottomImmediately(allowItemScroll: false)
                } else {
                    // The keyboard and growing composer resize the viewport without
                    // changing contentSize. Keep following only when already at bottom.
                    self.followBottomAfterLayout()
                }
            }
            offsetObservation = list.observe(\.contentOffset, options: [.new]) { [weak self] list, _ in
                guard let self, !self.isStoppingDecelerationForReturn else { return }
                let bottom = self.bottomOffset(for: list)
                if list.isDragging || list.isDecelerating {
                    self.endInitialBottomSettling()
                    let atBottom = list.contentOffset.y >= bottom - 1
                    if atBottom { self.preservesExpansionPosition = false }
                    self.setFollowingBottom(atBottom, reason: "user_scroll")
                }
                let threshold: CGFloat = self.readingHistory ? 40 : 80
                let reading = list.contentOffset.y < bottom - threshold
                // Layout and automatic scrolling must never reveal the button.
                // A programmatic return to bottom may, however, clear it.
                guard !reading || list.isDragging || list.isDecelerating else { return }
                guard reading != self.readingHistory else { return }
                self.readingHistory = reading
                if reading {
                    self.endInitialBottomSettling()
                    self.pendingBottomLayout?.cancel()
                    self.pendingBottomLayout = nil
                    self.stopBottomAnimation()
                    self.hasPendingBottomRequest = false
                }
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.readingHistory == reading else { return }
                    self.configuration?.readingHistoryChanged(reading)
                }
            }
            // Anchor immediately on attach so the list opens directly at the latest
            // message without flashing the top of the conversation first.
            anchorToBottomImmediately(allowItemScroll: true)
        }

        func preservePositionForExpansion() {
            endInitialBottomSettling()
            preservesExpansionPosition = true
            pendingBottomLayout?.cancel()
            pendingBottomLayout = nil
            stopBottomAnimation()
            hasPendingBottomRequest = false
            waitingForDragToEnd = false
            // Keep followsBottom/readingHistory: a later message must still obey
            // the user's existing scroll ownership, including reading history.
        }

        func resumeAfterCollapse() {
            preservesExpansionPosition = false
            followBottomAfterLayout()
        }

        private var isSettlingInitialBottom: Bool {
            if configuration?.isRevealed == false { return true }
            return hasPositionedBottom && CACurrentMediaTime() < initialBottomSettleDeadline
        }

        private func endInitialBottomSettling() {
            initialBottomSettleDeadline = 0
            pendingInitialItemScroll?.cancel()
            pendingInitialItemScroll = nil
        }

        private func bottomOffset(for list: UIScrollView) -> CGFloat {
            max(-list.adjustedContentInset.top,
                list.contentSize.height - list.bounds.height + list.adjustedContentInset.bottom)
        }

        private func hasMeasurableContent(in list: UIScrollView) -> Bool {
            guard list.bounds.height > 0 else { return false }
            if list.contentSize.height > 0 { return true }
            return (configuration?.entryCount ?? 0) == 0 && (configuration?.messageCount ?? 0) == 0
        }

        private func lastItemIndexPath(in list: UIScrollView) -> (IndexPath, isVisible: Bool)? {
            if let collectionView = list as? UICollectionView {
                let sections = collectionView.numberOfSections
                for section in stride(from: sections - 1, through: 0, by: -1) {
                    let items = collectionView.numberOfItems(inSection: section)
                    if items > 0 {
                        let last = IndexPath(item: items - 1, section: section)
                        guard collectionView.layoutAttributesForItem(at: last) != nil else { return nil }
                        return (last, collectionView.indexPathsForVisibleItems.contains(last))
                    }
                }
            } else if let tableView = list as? UITableView {
                let sections = tableView.numberOfSections
                for section in stride(from: sections - 1, through: 0, by: -1) {
                    let rows = tableView.numberOfRows(inSection: section)
                    if rows > 0 {
                        let last = IndexPath(row: rows - 1, section: section)
                        return (last, tableView.indexPathsForVisibleRows?.contains(last) == true)
                    }
                }
            }
            return nil
        }

        private func scrollLastItemIntoView(in list: UIScrollView) {
            guard list.window != nil, list.bounds.width > 0, list.bounds.height > 0,
                  let (last, isVisible) = lastItemIndexPath(in: list), !isVisible else { return }
            if let collectionView = list as? UICollectionView {
                guard collectionView.collectionViewLayout.collectionViewContentSize.height > 0 else { return }
                collectionView.scrollToItem(at: last, at: .bottom, animated: false)
                collectionView.layoutIfNeeded()
            } else if let tableView = list as? UITableView {
                tableView.scrollToRow(at: last, at: .bottom, animated: false)
                tableView.layoutIfNeeded()
            }
        }

        private func scheduleDeferredInitialItemScrollIfNeeded(for list: UIScrollView) {
            guard pendingInitialItemScroll == nil,
                  list.window != nil,
                  let (_, isVisible) = lastItemIndexPath(in: list), !isVisible else { return }
            let work = DispatchWorkItem { [weak self] in
                guard let self else { return }
                self.pendingInitialItemScroll = nil
                guard self.isSettlingInitialBottom else { return }
                self.anchorToBottomImmediately(allowItemScroll: true)
            }
            pendingInitialItemScroll = work
            DispatchQueue.main.async(execute: work)
        }

        private func logGeometryIfNeeded(list: UIScrollView, bottom: CGFloat) {
            // Streaming can remeasure rows frequently: keep geometry logs
            // off the synchronous on-disk breadcrumb path and limit volume.
            let now = Date.timeIntervalSinceReferenceDate
            if now - lastGeometryLogAt >= 1 {
                lastGeometryLogAt = now
                os_log("Remote conversation bottom layout; offset=%{public}.1f target=%{public}.1f content=%{public}.1f viewport=%{public}.1f inset_top=%{public}.1f inset_bottom=%{public}.1f",
                       log: AppLog.renderer, type: .debug, Double(list.contentOffset.y),
                       Double(bottom), Double(list.contentSize.height), Double(list.bounds.height),
                       Double(list.adjustedContentInset.top), Double(list.adjustedContentInset.bottom))
            }
        }

        private func anchorToBottomImmediately(allowItemScroll: Bool) {
            guard !isApplyingBottomOffset,
                  let list = scrollView,
                  !preservesExpansionPosition, followsBottom, !readingHistory,
                  hasPendingBottomRequest || (!requestedHistory && configuration?.isLoadingHistory == false) else { return }
            if list.isDragging {
                waitingForDragToEnd = true
                return
            }
            guard !list.isDecelerating else {
                followBottomAfterLayout()
                return
            }
            guard hasMeasurableContent(in: list) else { return }

            pendingBottomLayout?.cancel()
            pendingBottomLayout = nil
            stopBottomAnimation()

            isApplyingBottomOffset = true
            defer { isApplyingBottomOffset = false }

            let isFirstPositioning = !hasPositionedBottom
            if allowItemScroll {
                scrollLastItemIntoView(in: list)
            }

            var passes = 0
            while passes < 3 {
                let bottom = bottomOffset(for: list)
                guard abs(list.contentOffset.y - bottom) > 0.5 else { break }
                logGeometryIfNeeded(list: list, bottom: bottom)
                list.setContentOffset(CGPoint(x: list.contentOffset.x, y: bottom), animated: false)
                passes += 1
            }

            if isFirstPositioning {
                hasPositionedBottom = true
                initialBottomSettleDeadline = CACurrentMediaTime() + initialBottomSettleDuration
            }
            hasPendingBottomRequest = false

            if configuration?.isRevealed == false {
                if passes > 0 {
                    configuration?.onInitialLayoutMutated?()
                }
                let finalBottom = bottomOffset(for: list)
                let lastVisible = lastItemIndexPath(in: list)?.isVisible ?? true
                if abs(list.contentOffset.y - finalBottom) <= 1.0 && lastVisible {
                    if !reportedInitialPositionReady {
                        reportedInitialPositionReady = true
                        configuration?.onInitialPositionReady?()
                    }
                }
            }

            if !allowItemScroll && isSettlingInitialBottom {
                scheduleDeferredInitialItemScrollIfNeeded(for: list)
            }
        }

        private func followBottomAfterLayout(force: Bool = false) {
            if force {
                hasPendingBottomRequest = true
                pendingBottomLayout?.cancel()
                pendingBottomLayout = nil
            }
            guard !preservesExpansionPosition, followsBottom, !readingHistory,
                  hasPendingBottomRequest || (!requestedHistory && configuration?.isLoadingHistory == false) else { return }
            if !hasPositionedBottom || isSettlingInitialBottom {
                anchorToBottomImmediately(allowItemScroll: !hasPositionedBottom)
                return
            }
            if force {
                performBottomLayout()
                return
            }
            // Coalesce updates without postponing the deadline on every token.
            guard pendingBottomLayout == nil else { return }
            let work = DispatchWorkItem { [weak self] in
                self?.pendingBottomLayout = nil
                self?.performBottomLayout()
            }
            pendingBottomLayout = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: work)
        }

        private func performBottomLayout() {
            if !hasPositionedBottom || isSettlingInitialBottom {
                anchorToBottomImmediately(allowItemScroll: !hasPositionedBottom)
                return
            }
            guard let list = self.scrollView,
                  !self.preservesExpansionPosition, self.followsBottom, !self.readingHistory,
                  self.hasPendingBottomRequest || (!self.requestedHistory &&
                      self.configuration?.isLoadingHistory == false) else { return }
            if list.isDragging {
                // A held finger must not keep a timer polling the main queue.
                self.waitingForDragToEnd = true
                return
            }
            guard !list.isDecelerating else {
                // Deceleration is finite; a user scroll away cancels this work.
                self.followBottomAfterLayout()
                return
            }
            // Collapse and WebView height changes can leave the message
            // revision unchanged. Manual process expansion is excluded above.
            let bottom = bottomOffset(for: list)
            let forceImmediate = self.reduceMotionEnabled()
                || self.requestedHistory
                || self.configuration?.isLoadingHistory == true
            if abs(list.contentOffset.y - bottom) > 0.5 {
                logGeometryIfNeeded(list: list, bottom: bottom)
                if forceImmediate {
                    self.stopBottomAnimation()
                    list.setContentOffset(CGPoint(x: list.contentOffset.x, y: bottom), animated: false)
                } else {
                    self.startBottomAnimation()
                }
            }
            self.hasPendingBottomRequest = false
        }

        private func startBottomAnimation() {
            guard bottomDisplayLink == nil else { return }
            previousFrameTime = 0
            let link = CADisplayLink(target: FrameTarget(self), selector: #selector(FrameTarget.tick(_:)))
            bottomDisplayLink = link
            link.add(to: .main, forMode: .common)
        }

        private func advanceBottomFollow(_ link: CADisplayLink) {
            guard let list = scrollView, !preservesExpansionPosition, followsBottom, !readingHistory,
                  !requestedHistory, configuration?.isLoadingHistory == false else {
                stopBottomAnimation()
                return
            }
            guard !list.isDragging, !list.isDecelerating else {
                stopBottomAnimation()
                followBottomAfterLayout()
                return
            }
            // Retarget the same animation as rows grow or collapse, rather than
            // restarting a UIScrollView animation for every streaming fragment.
            let bottom = max(-list.adjustedContentInset.top,
                list.contentSize.height - list.bounds.height + list.adjustedContentInset.bottom)
            let distance = bottom - list.contentOffset.y
            let elapsed = previousFrameTime == 0 ? link.duration : link.timestamp - previousFrameTime
            previousFrameTime = link.timestamp
            let finished = abs(distance) <= 0.5 || reduceMotionEnabled()
            let fraction = CGFloat(1 - exp(-min(elapsed, 0.05) / 0.045))
            let next = finished ? bottom : list.contentOffset.y + distance * fraction
            list.setContentOffset(CGPoint(x: list.contentOffset.x, y: next), animated: false)
            if finished { stopBottomAnimation() }
        }

        private func stopBottomAnimation() {
            bottomDisplayLink?.invalidate()
            bottomDisplayLink = nil
            previousFrameTime = 0
        }

        private func setFollowingBottom(_ enabled: Bool, reason: String) {
            guard followsBottom != enabled else { return }
            followsBottom = enabled
            if !enabled {
                endInitialBottomSettling()
                pendingBottomLayout?.cancel()
                pendingBottomLayout = nil
                stopBottomAnimation()
                hasPendingBottomRequest = false
                waitingForDragToEnd = false
            }
            os_log("Remote conversation scroll follow; enabled=%{public}@ reason=%{public}@",
                   log: AppLog.renderer, type: .info, enabled ? "true" : "false", reason)
        }

        @objc private func conversationPanChanged(_ recognizer: UIPanGestureRecognizer) {
            if recognizer.state == .began {
                endInitialBottomSettling()
                let velocity = recognizer.velocity(in: scrollView)
                if abs(velocity.y) > abs(velocity.x) { configuration?.verticalDragBegan() }
            }
            guard waitingForDragToEnd,
                  recognizer.state == .ended || recognizer.state == .cancelled ||
                    recognizer.state == .failed else { return }
            waitingForDragToEnd = false
            followBottomAfterLayout()
        }

        @objc private func loadHistory() {
            guard let configuration, configuration.canLoadHistory,
                  !configuration.isLoadingHistory, !requestedHistory else {
                if !requestedHistory { refreshControl.endRefreshing() }
                return
            }
            requestedHistory = true
            historyContentHeight = scrollView?.contentSize.height
            if configuration.loadHistory() {
                endInitialBottomSettling()
                readingHistory = true
                setFollowingBottom(false, reason: "load_history")
            } else {
                requestedHistory = false
                historyContentHeight = nil
                refreshControl.endRefreshing()
            }
        }

        private func removeScrollBehavior() {
            stopBottomAnimation()
            endInitialBottomSettling()
            hasPositionedBottom = false
            reportedInitialPositionReady = false
            isApplyingBottomOffset = false
            offsetObservation = nil
            sizeObservation = nil
            boundsObservation = nil
            pendingBottomLayout?.cancel()
            pendingBottomLayout = nil
            hasPendingBottomRequest = false
            waitingForDragToEnd = false
            scrollView?.panGestureRecognizer.removeTarget(self, action: #selector(conversationPanChanged(_:)))
            refreshControl.removeTarget(self, action: #selector(loadHistory), for: .valueChanged)
            refreshControl.endRefreshing()
            if scrollView?.refreshControl === refreshControl { scrollView?.refreshControl = nil }
            scrollView = nil
        }
        private weak var hostView: UIView?
        private var snapshotToken: String?
        private var pendingSnapshots = [DispatchWorkItem]()
        private var messageCount = 0
        private var entryCount = 0

        func attach(
            _ view: UIView, token: String, messageCount: Int, entryCount: Int, initial: Bool
        ) {
            hostView = view
            self.messageCount = messageCount
            self.entryCount = entryCount
            guard snapshotToken != token else { return }
            snapshotToken = token
            schedule(initial ? [0.05, 0.35, 1.2, 3.0] : [0.1, 0.6])
        }

        deinit { cancel() }

        func cancel() {
            removeScrollBehavior()
            configuration = nil
            pendingSnapshots.forEach { $0.cancel() }
            pendingSnapshots.removeAll()
        }

        private func schedule(_ delays: [TimeInterval]) {
            pendingSnapshots.forEach { $0.cancel() }
            pendingSnapshots.removeAll()
            for (index, delay) in delays.enumerated() {
                let work = DispatchWorkItem { [weak self] in
                    self?.capture(phase: index == 0 ? "layout" : "settled_\(index)")
                }
                pendingSnapshots.append(work)
                DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
            }
        }

        private func capture(phase: String) {
            installScrollBehavior()
            guard let scrollView = enclosingListScrollView() else {
                os_log(
                    "Remote conversation list geometry unavailable; phase=%{public}@ messages=%{public}d entries=%{public}d",
                    log: AppLog.renderer,
                    type: .error,
                    phase,
                    messageCount,
                    entryCount
                )
                return
            }

            let frames: [CGRect]
            if let tableView = scrollView as? UITableView {
                frames = tableView.visibleCells.map(\.frame)
            } else if let collectionView = scrollView as? UICollectionView {
                frames = collectionView.visibleCells.map(\.frame)
            } else {
                frames = []
            }
            let sortedFrames = frames.sorted { $0.minY < $1.minY }
            let heights = sortedFrames.map(\.height)
            let maximumHeight = heights.max() ?? 0
            let minimumHeight = heights.min() ?? 0
            let maximumGap = zip(sortedFrames, sortedFrames.dropFirst()).map {
                max(0, $1.minY - $0.maxY)
            }.max() ?? 0
            let viewportStart = scrollView.contentOffset.y
            let viewportEnd = viewportStart + scrollView.bounds.height
            let visibleCoverage = sortedFrames.reduce(CGRect.null) { $0.union($1) }

            os_log(
                "Remote conversation list geometry; phase=%{public}@ class=%{public}@ messages=%{public}d entries=%{public}d visible_cells=%{public}d content_height=%{public}.1f viewport=%{public}.1f...%{public}.1f coverage=%{public}.1f...%{public}.1f min_cell=%{public}.1f max_cell=%{public}.1f max_gap=%{public}.1f dragging=%{public}@ decelerating=%{public}@",
                log: AppLog.renderer,
                type: maximumHeight > scrollView.bounds.height * 1.5 || maximumGap > 80 ? .error : .info,
                phase,
                NSStringFromClass(type(of: scrollView)),
                messageCount,
                entryCount,
                sortedFrames.count,
                Double(scrollView.contentSize.height),
                Double(viewportStart),
                Double(viewportEnd),
                Double(visibleCoverage.isNull ? -1 : visibleCoverage.minY),
                Double(visibleCoverage.isNull ? -1 : visibleCoverage.maxY),
                Double(minimumHeight),
                Double(maximumHeight),
                Double(maximumGap),
                scrollView.isDragging ? "true" : "false",
                scrollView.isDecelerating ? "true" : "false"
            )
        }

        private func enclosingListScrollView() -> UIScrollView? {
            guard let hostView = hostView else { return nil }
            var ancestor = hostView.superview
            while let current = ancestor {
                if current is UITableView || current is UICollectionView {
                    return current as? UIScrollView
                }
                let candidates = descendantListScrollViews(in: current).filter {
                    !$0.isHidden && $0.alpha > 0.01 && $0.bounds.width > 0 && $0.bounds.height > 0
                }
                if !candidates.isEmpty {
                    let hostFrame = hostView.convert(hostView.bounds, to: nil)
                    return candidates.max { left, right in
                        let leftFrame = left.convert(left.bounds, to: nil)
                        let rightFrame = right.convert(right.bounds, to: nil)
                        let leftOverlap = leftFrame.intersection(hostFrame).area
                        let rightOverlap = rightFrame.intersection(hostFrame).area
                        return leftOverlap < rightOverlap
                    }
                }
                ancestor = current.superview
            }
            return nil
        }

        private func descendantListScrollViews(in view: UIView) -> [UIScrollView] {
            view.subviews.flatMap { child -> [UIScrollView] in
                let current = (child is UITableView || child is UICollectionView)
                    ? [child as! UIScrollView] : []
                return current + descendantListScrollViews(in: child)
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = BridgeHostView(frame: .zero)
        let coordinator = context.coordinator
        view.onLayoutOrHierarchyChange = { [weak coordinator] in
            coordinator?.handleHostLayoutOrHierarchyChange()
        }
        coordinator.configure(self)
        coordinator.attach(
            view,
            token: snapshotToken,
            messageCount: messageCount,
            entryCount: entryCount,
            initial: true
        )
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        if let host = uiView as? BridgeHostView {
            let coordinator = context.coordinator
            host.onLayoutOrHierarchyChange = { [weak coordinator] in
                coordinator?.handleHostLayoutOrHierarchyChange()
            }
        }
        context.coordinator.configure(self)
        context.coordinator.attach(
            uiView,
            token: snapshotToken,
            messageCount: messageCount,
            entryCount: entryCount,
            initial: false
        )
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        (uiView as? BridgeHostView)?.onLayoutOrHierarchyChange = nil
        coordinator.cancel()
    }
}

private extension CGRect {
    var area: CGFloat { isNull || isInfinite ? 0 : max(0, width) * max(0, height) }
}

enum ConversationKeyboardDismissPolicy {
    /// Returns true only when the active first responder actually hosts a keyboard input.
    /// Read-only WKWebView / UITextView text selections must never be resigned by tap/scroll
    /// keyboard-dismiss hooks, otherwise double-tap selection or scrolling wipes the selection.
    static func shouldDismiss(_ responder: UIResponder?) -> Bool {
        guard let responder else { return false }
        if let textView = responder as? UITextView {
            return textView.isEditable
        }
        if responder is UITextField || responder is UISearchBar {
            return true
        }
        if let view = responder as? UIView, hasWebViewAncestor(view) {
            return false
        }
        return responder is UITextInput
    }

    private static func hasWebViewAncestor(_ view: UIView) -> Bool {
        var current: UIView? = view
        while let node = current {
            if node is WKWebView { return true }
            current = node.superview
        }
        return false
    }
}

extension UIResponder {
    private static weak var lobsterCapturedFirstResponder: UIResponder?

    static func lobsterCurrentFirstResponder() -> UIResponder? {
        lobsterCapturedFirstResponder = nil
        UIApplication.shared.sendAction(
            #selector(lobsterRecordFirstResponder),
            to: nil,
            from: nil,
            for: nil
        )
        let current = lobsterCapturedFirstResponder
        lobsterCapturedFirstResponder = nil
        return current
    }

    @objc private func lobsterRecordFirstResponder() {
        UIResponder.lobsterCapturedFirstResponder = self
    }
}

/// Pure hit-test geometry helper for view-scoped context menu overlays inside SwiftUI Lists.
enum ConversationScopedContextMenuHitPolicy {
    static func shouldCapture(
        point: CGPoint,
        in bounds: CGRect,
        passthroughTrailingWidth: CGFloat,
        isRTL: Bool
    ) -> Bool {
        guard bounds.contains(point) else { return false }
        guard passthroughTrailingWidth > 0 else { return true }
        if isRTL {
            return point.x > passthroughTrailingWidth
        }
        return point.x < bounds.width - passthroughTrailingWidth
    }
}

struct ConversationScopedContextMenuAction {
    let title: String
    let image: UIImage?
    let attributes: UIMenuElement.Attributes
    let handler: () -> Void

    init(
        title: String,
        systemImage: String? = nil,
        image: UIImage? = nil,
        attributes: UIMenuElement.Attributes = [],
        handler: @escaping () -> Void
    ) {
        self.title = title
        self.image = image ?? systemImage.flatMap { UIImage(systemName: $0) }
        self.attributes = attributes
        self.handler = handler
    }
}

/// View-scoped UIKit context menu overlay that never hoists to an enclosing SwiftUI `List` cell.
/// Using SwiftUI `.contextMenu` on child cards inside a `List` row causes iOS to attach that menu
/// to the entire `UICollectionViewCell`, hijacking long-press text selection on AI responses.
struct ConversationScopedContextMenuOverlay: UIViewRepresentable {
    let actions: [ConversationScopedContextMenuAction]
    var fixedOrder = false
    var cornerRadius: CGFloat = 0
    var passthroughTrailingWidth: CGFloat = 0
    var isTapEnabled = true
    var onTap: (() -> Void)? = nil
    var onPressChanged: ((Bool) -> Void)? = nil

    func makeUIView(context: Context) -> SurfaceView {
        let view = SurfaceView()
        view.configure(with: self)
        return view
    }

    func updateUIView(_ uiView: SurfaceView, context: Context) {
        uiView.configure(with: self)
    }

    final class SurfaceView: UIView, UIContextMenuInteractionDelegate {
        private var actions: [ConversationScopedContextMenuAction] = []
        private var fixedOrder = false
        private var cornerRadius: CGFloat = 0
        private var passthroughTrailingWidth: CGFloat = 0
        private var onTap: (() -> Void)?
        private var onPressChanged: ((Bool) -> Void)?
        private var dismissPreviewSnapshot: UIView?
        private var isTrackingPress = false
        private lazy var tapRecognizer: UITapGestureRecognizer = {
            let recognizer = UITapGestureRecognizer(target: self, action: #selector(handleTap))
            recognizer.cancelsTouchesInView = false
            return recognizer
        }()

        override init(frame: CGRect) {
            super.init(frame: frame)
            backgroundColor = .clear
            isOpaque = false
            isAccessibilityElement = false
            accessibilityElementsHidden = true
            addGestureRecognizer(tapRecognizer)
            addInteraction(UIContextMenuInteraction(delegate: self))
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        func configure(with model: ConversationScopedContextMenuOverlay) {
            actions = model.actions
            fixedOrder = model.fixedOrder
            cornerRadius = model.cornerRadius
            passthroughTrailingWidth = model.passthroughTrailingWidth
            onTap = model.onTap
            onPressChanged = model.onPressChanged
            tapRecognizer.isEnabled = model.onTap != nil && model.isTapEnabled
        }

        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            guard !isHidden, alpha > 0.01, isUserInteractionEnabled else { return nil }
            let isRTL = effectiveUserInterfaceLayoutDirection == .rightToLeft
            guard ConversationScopedContextMenuHitPolicy.shouldCapture(
                point: point,
                in: bounds,
                passthroughTrailingWidth: passthroughTrailingWidth,
                isRTL: isRTL
            ) else {
                return nil
            }
            return self
        }

        @objc private func handleTap() {
            setPressed(false)
            onTap?()
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            super.touchesBegan(touches, with: event)
            if tapRecognizer.isEnabled {
                setPressed(true)
            }
        }

        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            super.touchesEnded(touches, with: event)
            setPressed(false)
        }

        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            super.touchesCancelled(touches, with: event)
            setPressed(false)
        }

        private func setPressed(_ pressed: Bool) {
            guard isTrackingPress != pressed else { return }
            isTrackingPress = pressed
            onPressChanged?(pressed)
        }

        func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction,
            configurationForMenuAtLocation location: CGPoint
        ) -> UIContextMenuConfiguration? {
            guard !actions.isEmpty else { return nil }
            setPressed(false)
            let snapshotActions = actions
            let configuration = UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
                let children = snapshotActions.map { item in
                    UIAction(
                        title: item.title,
                        image: item.image,
                        attributes: item.attributes
                    ) { _ in
                        item.handler()
                    }
                }
                return UIMenu(title: "", children: children)
            }
            if #available(iOS 16.0, *), fixedOrder { configuration.preferredMenuElementOrder = .fixed }
            return configuration
        }

        func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction,
            previewForHighlightingMenuWithConfiguration configuration: UIContextMenuConfiguration
        ) -> UITargetedPreview? {
            guard let view = interaction.view,
                  let window = view.window,
                  view.bounds.width > 0, view.bounds.height > 0 else { return nil }
            setPressed(false)
            let rectInWindow = view.convert(view.bounds, to: window)
            guard let highlightSnapshot = window.resizableSnapshotView(
                from: rectInWindow,
                afterScreenUpdates: false,
                withCapInsets: .zero
            ) else { return nil }
            highlightSnapshot.frame = CGRect(origin: .zero, size: view.bounds.size)
            let dismissSnapshot = window.resizableSnapshotView(
                from: rectInWindow,
                afterScreenUpdates: false,
                withCapInsets: .zero
            )
            dismissSnapshot?.frame = CGRect(origin: .zero, size: view.bounds.size)
            dismissPreviewSnapshot = dismissSnapshot
            return makeTargetedPreview(snapshot: highlightSnapshot, in: view)
        }

        func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction,
            previewForDismissingMenuWithConfiguration configuration: UIContextMenuConfiguration
        ) -> UITargetedPreview? {
            guard let view = interaction.view,
                  view.window != nil,
                  let snapshot = dismissPreviewSnapshot else {
                dismissPreviewSnapshot = nil
                return nil
            }
            dismissPreviewSnapshot = nil
            return makeTargetedPreview(snapshot: snapshot, in: view)
        }

        func contextMenuInteraction(
            _ interaction: UIContextMenuInteraction,
            willEndFor configuration: UIContextMenuConfiguration,
            animator: UIContextMenuInteractionAnimating?
        ) {
            dismissPreviewSnapshot = nil
            setPressed(false)
        }

        private func makeTargetedPreview(snapshot: UIView, in view: UIView) -> UITargetedPreview {
            let parameters = UIPreviewParameters()
            parameters.backgroundColor = .clear
            if cornerRadius > 0 {
                parameters.visiblePath = UIBezierPath(roundedRect: snapshot.bounds, cornerRadius: cornerRadius)
            }
            let target = UIPreviewTarget(
                container: view,
                center: CGPoint(x: view.bounds.midX, y: view.bounds.midY)
            )
            return UITargetedPreview(view: snapshot, parameters: parameters, target: target)
        }
    }
}

/// Self-sizing, read-only selectable `UITextView` for non-Markdown AI replies and fallbacks
/// so long-pressing provides native iOS text selection (Copy, Select All, Look Up, Translate, Share)
/// consistent with `RemoteMarkdownView` (`WKWebView`).
struct ConversationSelectableTextView: UIViewRepresentable {
    let text: String
    let font: UIFont
    let textColor: UIColor
    let lineSpacing: CGFloat

    fileprivate struct RenderSignature: Equatable {
        let text: String
        let fontName: String
        let fontSize: CGFloat
        let lineSpacing: CGFloat
        let lightRGBA: Int64
        let darkRGBA: Int64

        init(text: String, font: UIFont, textColor: UIColor, lineSpacing: CGFloat) {
            self.text = text
            self.fontName = font.fontName
            self.fontSize = font.pointSize
            self.lineSpacing = lineSpacing
            self.lightRGBA = Self.rgbaKey(textColor, style: .light)
            self.darkRGBA = Self.rgbaKey(textColor, style: .dark)
        }

        private static func rgbaKey(_ color: UIColor, style: UIUserInterfaceStyle) -> Int64 {
            let resolved = color.resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
            var r: CGFloat = 0
            var g: CGFloat = 0
            var b: CGFloat = 0
            var a: CGFloat = 0
            resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
            let ri = Int64((r * 255).rounded())
            let gi = Int64((g * 255).rounded())
            let bi = Int64((b * 255).rounded())
            let ai = Int64((a * 255).rounded())
            return (ri << 24) | (gi << 16) | (bi << 8) | ai
        }
    }

    final class SizingTextView: UITextView {
        fileprivate var lastSignature: RenderSignature?
        private var lastMeasuredWidth: CGFloat = 0

        override var intrinsicContentSize: CGSize {
            let width = bounds.width > 0
                ? bounds.width
                : (superview?.bounds.width ?? max(UIScreen.main.bounds.width - 40, 1))
            let fitted = sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
            return CGSize(width: UIView.noIntrinsicMetric, height: max(1, ceil(fitted.height)))
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if abs(bounds.width - lastMeasuredWidth) > 0.5 {
                lastMeasuredWidth = bounds.width
                invalidateIntrinsicContentSize()
            }
        }
    }

    func makeUIView(context: Context) -> SizingTextView {
        let view = SizingTextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.isOpaque = false
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = false
        view.dataDetectorTypes = []
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.required, for: .vertical)
        applyContent(to: view)
        return view
    }

    func updateUIView(_ uiView: SizingTextView, context: Context) {
        applyContent(to: uiView)
    }

    @available(iOS 16.0, *)
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: SizingTextView, context: Context) -> CGSize? {
        let proposedWidth = proposal.width
        let hasFiniteProposal = proposedWidth.map { $0 > 0 && $0.isFinite } ?? false
        let measureWidth = hasFiniteProposal
            ? proposedWidth!
            : (uiView.bounds.width > 0 ? uiView.bounds.width : max(UIScreen.main.bounds.width - 40, 1))
        let fitted = uiView.sizeThatFits(CGSize(width: measureWidth, height: .greatestFiniteMagnitude))
        let finalWidth = hasFiniteProposal ? proposedWidth! : ceil(fitted.width)
        return CGSize(width: finalWidth, height: max(1, ceil(fitted.height)))
    }

    private func applyContent(to view: SizingTextView) {
        let signature = RenderSignature(text: text, font: font, textColor: textColor, lineSpacing: lineSpacing)
        guard view.lastSignature != signature else { return }
        view.lastSignature = signature
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = lineSpacing
        paragraph.lineBreakMode = .byWordWrapping
        view.attributedText = NSAttributedString(
            string: normalized,
            attributes: [
                .font: font,
                .foregroundColor: textColor,
                .paragraphStyle: paragraph
            ]
        )
        view.invalidateIntrinsicContentSize()
    }
}
