import SwiftUI
import XCTest
import UIKit
import WebKit

private final class ControlledList: UITableView {
    var simulatedDragging = false
    var simulatedDecelerating = false
    var bottomScrollCalls = 0
    override func setContentOffset(_ contentOffset: CGPoint, animated: Bool) {
        bottomScrollCalls += 1
        super.setContentOffset(contentOffset, animated: animated)
    }
    override var isDragging: Bool { simulatedDragging }
    override var isDecelerating: Bool { simulatedDecelerating }
    override func layoutSubviews() {} // Keep deterministic geometry, independent of cell estimates.
}

private final class ControlledConversationPan: UIPanGestureRecognizer {
    var simulatedVelocity = CGPoint.zero
    override func velocity(in view: UIView?) -> CGPoint { simulatedVelocity }
    var simulatedState: UIGestureRecognizer.State = .ended
    override var state: UIGestureRecognizer.State {
        get { simulatedState }
        set { simulatedState = newValue }
    }
}

private final class ControlledCollectionList: UICollectionView {
    override func layoutSubviews() {}
}

final class RemoteConversationListBridgeTests: XCTestCase {
    private func settle(_ duration: TimeInterval = 0.5) {
        // Start the observation window after queued configuration has run.
        let done = expectation(description: "main queue drained")
        DispatchQueue.main.async { done.fulfill() }
        wait(for: [done], timeout: 2)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: duration))
    }

    private func assertScrolls(_ list: UIScrollView, to target: CGFloat,
                               file: StaticString = #filePath, line: UInt = #line) {
        // Coalesced layout and CADisplayLink ticks can start late on a busy simulator.
        // Observe the actual offset, keeping the same overall time budget and tolerance.
        let reached = XCTKeyPathExpectation(keyPath: \.contentOffset, observedObject: list,
            options: [.initial, .new], filter: { _, change in
                guard let offset = change.newValue else { return false }
                return abs(offset.y - target) <= 0.5
            })
        wait(for: [reached], timeout: 2.5)
        XCTAssertEqual(list.contentOffset.y, target, accuracy: 0.5, file: file, line: line)
    }

    private func configuration(_ request: Int = 0, force: Int = 0, loading: Bool = false, token: String = "test",
                               reading: @escaping (Bool) -> Void = { _ in }) -> RemoteConversationListBridge {
        RemoteConversationListBridge(snapshotToken: token, messageCount: 2, entryCount: 2,
            firstEntryID: "first", canLoadHistory: true, isLoadingHistory: loading,
            scrollToBottomRequest: force, bottomLayoutRequest: request,
            loadHistory: { true }, readingHistoryChanged: reading)
    }

    private func fixture(content: CGFloat = 1000, inset: UIEdgeInsets = .zero,
                         size: CGSize = CGSize(width: 375, height: 600),
                         reduceMotion: @escaping () -> Bool = { false })
        -> (ControlledList, UIView, RemoteConversationListBridge.Coordinator) {
        let list = ControlledList(frame: CGRect(origin: .zero, size: size))
        list.contentInsetAdjustmentBehavior = .never
        list.contentInset = inset
        list.contentSize = CGSize(width: size.width, height: content)
        let host = UIView(frame: list.bounds)
        list.addSubview(host)
        let coordinator = RemoteConversationListBridge.Coordinator(reduceMotionEnabled: reduceMotion)
        coordinator.attach(host, token: "test", messageCount: 2, entryCount: 2, initial: true)
        coordinator.configure(configuration())
        return (list, host, coordinator)
    }

    func testScheduleEntryKeepsHistoryPositionUntilExplicitReturn() {
        let list = ControlledList(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        list.contentInsetAdjustmentBehavior = .never
        list.contentSize = CGSize(width: 375, height: 1600)
        let host = UIView(frame: list.bounds)
        list.addSubview(host)
        let coordinator = RemoteConversationListBridge.Coordinator(reduceMotionEnabled: { true })
        defer { coordinator.cancel(); _ = host }
        coordinator.attach(host, token: "test", messageCount: 2, entryCount: 2, initial: true)
        var history = configuration()
        history.startsInHistory = true
        coordinator.configure(history)
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        list.contentOffset.y = 180
        list.contentSize.height = 2200
        var followup = configuration(1, token: "followup")
        followup.startsInHistory = true
        coordinator.configure(followup)
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 180, accuracy: 0.5)
        coordinator.configure(configuration(1, force: 1, token: "followup"))
        settle(0.2)
        XCTAssertEqual(list.contentOffset.y, 1600, accuracy: 0.5)
    }

    func testProcessExpansionPreservesShortAndOverflowReadingPositions() {
        for height: CGFloat in [300, 600, 1000] {
            let (list, host, coordinator) = fixture(content: height)
            defer { coordinator.cancel(); _ = host }
            settle()
            let position = list.contentOffset.y
            coordinator.preservePositionForExpansion()
            list.contentSize.height = 1600
            coordinator.configure(configuration()) // Unrelated SwiftUI update.
            settle()
            XCTAssertEqual(list.contentOffset.y, position, accuracy: 0.5)
            list.contentSize.height = 1800 // Delayed Markdown/estimated row sizing.
            settle()
            XCTAssertEqual(list.contentOffset.y, position, accuracy: 0.5)
            coordinator.configure(configuration(token: "new-message-revision"))
            assertScrolls(list, to: 1200)
            list.contentSize.height = 1900
            assertScrolls(list, to: 1300)
        }
    }

    func testExpansionCancelsQueuedAndActiveBottomFollow() {
        for delay in [0.0, 0.1] {
            let (list, host, coordinator) = fixture()
            defer { coordinator.cancel(); _ = host }
            settle()
            list.contentSize.height = 1800
            if delay > 0 { settle(delay) }
            let position = list.contentOffset.y
            coordinator.preservePositionForExpansion()
            list.contentSize.height = 2200
            settle()
            XCTAssertEqual(list.contentOffset.y, position, accuracy: 0.5)
        }
    }

    func testExpansionDoesNotResumeFollowingWhenUserWasReadingHistory() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 100
        list.simulatedDragging = false
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 1800
        coordinator.configure(configuration(1, token: "new-message"))
        settle()
        XCTAssertEqual(list.contentOffset.y, 100, accuracy: 0.5)
        coordinator.configure(configuration(1, force: 1, token: "new-message"))
        assertScrolls(list, to: 1200)
    }

    func testExplicitReturnAndNewConversationResumeAfterExpansion() {
        for force in [false, true] {
            let (list, host, coordinator) = fixture(content: 300)
            defer { coordinator.cancel(); _ = host }
            settle()
            coordinator.preservePositionForExpansion()
            list.contentSize.height = 1600
            settle()
            coordinator.configure(configuration(force ? 0 : 1, force: force ? 1 : 0,
                token: force ? "test" : "new-message"))
            assertScrolls(list, to: 1000)
        }
    }

    func testAsyncProcessContentLayoutRequestsCannotResumeBottomFollow() {
        let (list, host, coordinator) = fixture(content: 300)
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 1600
        settle()
        // replyContentStates changes schedule bottomLayoutRequest without a new message.
        for request in 1...3 {
            coordinator.configure(configuration(request))
            list.contentSize.height += 100
            settle()
            XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        }
        coordinator.configure(configuration(4, token: "new-message"))
        assertScrolls(list, to: 1300)
    }

    func testCollapseWhileReadingHistoryDoesNotTakeScrollOwnership() {
        let (list, host, coordinator) = fixture(content: 1800)
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 100
        list.simulatedDragging = false
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 2400
        settle()
        coordinator.resumeAfterCollapse()
        list.contentSize.height = 1800
        coordinator.configure(configuration(1, token: "new-message"))
        settle()
        XCTAssertEqual(list.contentOffset.y, 100, accuracy: 0.5)
    }

    func testKeyboardDismissalDuringExpansionDoesNotOverrideReadingPosition() {
        let (list, host, coordinator) = fixture(content: 300)
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 1800
        list.bounds.size.height = 700 // The same tap also dismisses the keyboard.
        settle()
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        coordinator.configure(configuration(1, token: "new-message"))
        assertScrolls(list, to: 1100)
    }

    func testManualScrollAfterExpansionKeepsOwnershipOnNewMessage() {
        let (list, host, coordinator) = fixture(content: 300)
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 1800
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 200
        list.simulatedDragging = false
        coordinator.configure(configuration(1, token: "new-message"))
        list.contentSize.height = 1900
        settle()
        XCTAssertEqual(list.contentOffset.y, 200, accuracy: 0.5)
        list.simulatedDragging = true
        list.contentOffset.y = 1300
        list.simulatedDragging = false
        list.contentSize.height = 2000
        assertScrolls(list, to: 1400)
    }

    func testCollapseRestoresExistingBottomFollow() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.preservePositionForExpansion()
        list.contentSize.height = 1800
        settle()
        coordinator.resumeAfterCollapse()
        list.contentSize.height = 900
        assertScrolls(list, to: 300)
    }

    func testConversationLocalInteractionRoutesToItsOwnCoordinator() {
        let (list, host, coordinator) = fixture(content: 300)
        let (otherList, otherHost, otherCoordinator) = fixture(content: 300)
        defer { coordinator.cancel(); otherCoordinator.cancel(); _ = host; _ = otherHost }
        let interaction = RemoteConversationScrollInteraction()
        var config = configuration()
        config.scrollInteraction = interaction
        coordinator.configure(config)
        settle()
        interaction.setProcessExpanded(true)
        list.contentSize.height = 1600
        otherList.contentSize.height = 1600
        settle()
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        XCTAssertEqual(otherList.contentOffset.y, 1000, accuracy: 0.5)
        interaction.setProcessExpanded(false)
        list.contentSize.height = 300
        settle()
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
    }

    func testShortExactAndOverflowContentStayWithinLegalRange() {
        for height: CGFloat in [0, 1, 550, 599, 600, 601, 650, 2000] {
            let (list, host, coordinator) = fixture(content: height)
            defer { coordinator.cancel(); _ = host }
            settle()
            XCTAssertEqual(list.contentOffset.y, max(0, height - 600), accuracy: 0.5, "height=\(height)")
            list.contentSize.height += 1
            settle()
            XCTAssertEqual(list.contentOffset.y, max(0, height + 1 - 600), accuracy: 0.5)
        }
    }

    func testInsetsAndViewportResizeFollowBottom() {
        let (list, host, coordinator) = fixture(content: 1000,
            inset: UIEdgeInsets(top: 20, left: 0, bottom: 30, right: 0))
        defer { coordinator.cancel(); _ = host }
        settle()
        XCTAssertEqual(list.contentOffset.y, 430, accuracy: 0.5)
        list.bounds.size.height = 350 // Keyboard/composer appears.
        assertScrolls(list, to: 680)
        list.bounds.size.height = 600
        assertScrolls(list, to: 430)
        list.contentSize.height = 300
        assertScrolls(list, to: -20)
    }

    func testStreamingGrowthMovesThroughIntermediateOffsetsAndRetargets() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.contentSize.height = 1400
        settle(0.1)
        XCTAssertGreaterThan(list.contentOffset.y, 400)
        XCTAssertLessThan(list.contentOffset.y, 800)
        list.contentSize.height = 1600
        assertScrolls(list, to: 1000)
    }

    func testReduceMotionSkipsAndStopsAnimatedFollow() {
        var reduced = true
        let (list, host, coordinator) = fixture(reduceMotion: { reduced })
        defer { coordinator.cancel(); _ = host }
        settle()
        list.contentSize.height = 1400
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 800, accuracy: 0.5)
        reduced = false
        list.contentSize.height = 1800
        settle(0.1)
        XCTAssertLessThan(list.contentOffset.y, 1200)
        reduced = true
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)
    }

    func testContinuousGeometryUpdatesDoNotStarveBottomFollow() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        for index in 1...12 {
            list.contentSize.height = 1000 + CGFloat(index * 10)
            settle(0.02) // Faster than the layout coalescing interval.
        }
        XCTAssertGreaterThan(list.contentOffset.y, 440)
        assertScrolls(list, to: 520)
    }

    func testUserScrollAndDisposalStopInFlightAnimation() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.contentSize.height = 1800
        settle(0.1)
        list.simulatedDragging = true
        list.contentOffset.y = 380
        list.simulatedDragging = false
        settle()
        XCTAssertEqual(list.contentOffset.y, 380, accuracy: 0.5)
        coordinator.configure(configuration(force: 1))
        settle()
        list.contentSize.height = 2200
        settle(0.1)
        coordinator.cancel()
        let stoppedOffset = list.contentOffset.y
        settle()
        XCTAssertEqual(list.contentOffset.y, stoppedOffset, accuracy: 0.5)
    }

    func testReadingHistoryDoesNotGetPulledDownAndButtonResumesFollow() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 100
        settle()
        list.simulatedDragging = false
        list.contentSize.height = 1200
        coordinator.configure(configuration(1))
        settle()
        XCTAssertEqual(list.contentOffset.y, 100, accuracy: 0.5)
        coordinator.configure(configuration(1, force: 1))
        assertScrolls(list, to: 600)
        list.contentSize.height = 1300
        assertScrolls(list, to: 700)
    }

    func testHistoryControlFinishesAndDetachesAfterLastPage() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        let control = list.refreshControl
        XCTAssertNotNil(control)
        control?.beginRefreshing()
        coordinator.perform(NSSelectorFromString("loadHistory"))
        func endPage(loading: Bool) -> RemoteConversationListBridge {
            RemoteConversationListBridge(snapshotToken: "s", messageCount: 3, entryCount: 3,
                firstEntryID: "older", canLoadHistory: false, isLoadingHistory: loading,
                scrollToBottomRequest: 0, bottomLayoutRequest: 0, loadHistory: { false }, readingHistoryChanged: { _ in })
        }
        coordinator.configure(endPage(loading: true))
        XCTAssertTrue(list.refreshControl === control)
        coordinator.configure(endPage(loading: false))
        XCTAssertNil(list.refreshControl)
        XCTAssertFalse(control?.isRefreshing ?? true)
        coordinator.configure(configuration())
        XCTAssertTrue(list.refreshControl === control)
    }

    func testHistoryPrependDoesNotFollowBottom() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.perform(NSSelectorFromString("loadHistory"))
        coordinator.configure(configuration(loading: true))
        list.contentSize.height = 1800
        coordinator.configure(configuration(loading: false))
        settle()
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)
    }

    func testInitialLoadingTransitionAnchorsLongConversationToBottom() {
        let list = ControlledList(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        list.contentInsetAdjustmentBehavior = .never
        list.contentSize = CGSize(width: 375, height: 1800)
        let host = UIView(frame: list.bounds)
        list.addSubview(host)
        let coordinator = RemoteConversationListBridge.Coordinator(reduceMotionEnabled: { true })
        defer { coordinator.cancel(); _ = host }

        coordinator.configure(configuration(loading: true))
        coordinator.attach(host, token: "test", messageCount: 2, entryCount: 2, initial: true)
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)

        // The rows were laid out while the detail was loading. Finishing the
        // initial sync must perform the first bottom correction.
        coordinator.configure(configuration(loading: false))
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)
    }

    func testLateListDiscoveryStillHonorsInitialPosition() {
        let list = ControlledList(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        list.contentInsetAdjustmentBehavior = .never
        list.contentSize = CGSize(width: 375, height: 1400)
        let host = UIView(frame: list.bounds)
        let coordinator = RemoteConversationListBridge.Coordinator()
        defer { coordinator.cancel() }
        coordinator.attach(host, token: "test", messageCount: 2, entryCount: 2, initial: true)
        coordinator.configure(configuration())
        settle(0.2) // Attach before the discovery snapshot at 0.35 seconds.
        list.addSubview(host)
        settle(0.35) // Later layout discovers the List, without a contentSize change.
        XCTAssertEqual(list.contentOffset.y, 800, accuracy: 0.5)
    }

    func testReturnToBottomWaitsForDecelerationToFinish() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDecelerating = true
        list.contentSize.height = 1400
        coordinator.configure(configuration(1, force: 1))
        settle()
        list.simulatedDecelerating = false
        assertScrolls(list, to: 800)
    }

    func testSmallManualScrollBelowButtonThresholdMustNotSnapToBottom() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 380 // Only 20pt above bottom: below the 80pt button threshold.
        list.simulatedDragging = false
        list.contentSize.height = 1100 // Markdown/estimated cell height changes.
        coordinator.configure(configuration(1)) // Delayed automatic follow request.
        settle()
        XCTAssertEqual(list.contentOffset.y, 380, accuracy: 0.5)
    }

    func testReturningInsideButtonThresholdDoesNotResumeFollowUntilActualBottom() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentOffset.y = 100
        settle()
        list.contentOffset.y = 380
        list.simulatedDragging = false
        coordinator.configure(configuration(1))
        settle()
        XCTAssertEqual(list.contentOffset.y, 380, accuracy: 0.5)
        list.simulatedDragging = true
        list.contentOffset.y = 400 // Actual bottom resumes automatic follow.
        list.simulatedDragging = false
        list.contentSize.height = 1100
        assertScrolls(list, to: 500)
    }

    func testDisposalBeforeInstallationDoesNotReattachRefreshControl() {
        let (list, host, coordinator) = fixture()
        coordinator.cancel()
        settle()
        XCTAssertNil(list.refreshControl)
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        _ = host
    }

    func testUserMovingIntoHistoryCancelsDeferredBottomFollow() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentSize.height = 1400
        settle()
        list.contentOffset.y = 100
        list.simulatedDragging = false
        settle()
        XCTAssertEqual(list.contentOffset.y, 100, accuracy: 0.5)
    }

    func testDisposalCancelsPendingScroll() {
        let (list, host, coordinator) = fixture()
        settle()
        list.contentSize.height = 1400
        coordinator.cancel()
        settle()
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)
        _ = host
    }
    func testStableLayoutDoesNotIssueRedundantBottomScrolls() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        let calls = list.bottomScrollCalls
        for request in 1...5 { coordinator.configure(configuration(request)) }
        list.contentSize.width += 1
        settle()
        XCTAssertEqual(list.bottomScrollCalls, calls)
    }

    func testKeyboardDismissalObservesOnlyVerticalPanBeginning() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host; _ = list }
        var dismissals = 0
        var config = configuration()
        config.verticalDragBegan = { dismissals += 1 }
        coordinator.configure(config)
        let pan = ControlledConversationPan()
        pan.simulatedState = .began
        pan.simulatedVelocity = CGPoint(x: 400, y: 10)
        coordinator.perform(NSSelectorFromString("conversationPanChanged:"), with: pan)
        XCTAssertEqual(dismissals, 0)
        pan.simulatedVelocity = CGPoint(x: 10, y: -400)
        coordinator.perform(NSSelectorFromString("conversationPanChanged:"), with: pan)
        XCTAssertEqual(dismissals, 1)
        pan.simulatedState = .changed
        coordinator.perform(NSSelectorFromString("conversationPanChanged:"), with: pan)
        XCTAssertEqual(dismissals, 1)
    }

    func testHeldDragWaitsForPanEndAndCancelRemovesDeferredWork() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        list.simulatedDragging = true
        list.contentSize.height = 1400
        coordinator.configure(configuration(force: 1))
        settle(0.35)
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)
        list.simulatedDragging = false
        let pan = ControlledConversationPan()
        coordinator.perform(NSSelectorFromString("conversationPanChanged:"), with: pan)
        assertScrolls(list, to: 800)
        coordinator.cancel()
        list.contentSize.height = 1800
        coordinator.perform(NSSelectorFromString("conversationPanChanged:"), with: pan)
        settle()
        XCTAssertEqual(list.contentOffset.y, 800, accuracy: 0.5)
    }

    func testPendingWorkAndObserversDoNotRetainCoordinator() {
        let list: ControlledList
        let host: UIView
        weak var releasedCoordinator: RemoteConversationListBridge.Coordinator?
        do {
            let fixture = fixture()
            list = fixture.0
            host = fixture.1
            releasedCoordinator = fixture.2
        }
        XCTAssertNil(releasedCoordinator)
        settle()
        XCTAssertNil(list.refreshControl)
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        _ = host
    }

    func testSmallPhonesLandscapeAndTabletUseActualViewport() {
        for size in [CGSize(width: 320, height: 400), CGSize(width: 430, height: 750),
                     CGSize(width: 844, height: 300), CGSize(width: 1024, height: 700)] {
            let (list, host, coordinator) = fixture(size: size)
            defer { coordinator.cancel(); _ = host }
            settle()
            XCTAssertEqual(list.contentOffset.y, 1000 - size.height, accuracy: 0.5)
            list.simulatedDragging = true
            list.contentOffset.y -= 20
            list.simulatedDragging = false
            let position = list.contentOffset.y
            // Grow content first so UIKit does not legitimately clamp the old
            // position while the viewport temporarily exceeds the old content.
            list.contentSize.height = 1800
            list.bounds.size = CGSize(width: size.height, height: size.width)
            coordinator.configure(configuration(1))
            settle()
            XCTAssertEqual(list.contentOffset.y, position, accuracy: 0.5)
        }
    }

    func testCollectionListBackendFollowsAndDetaches() {
        let list = ControlledCollectionList(frame: CGRect(x: 0, y: 0, width: 390, height: 600),
                                            collectionViewLayout: UICollectionViewFlowLayout())
        list.contentInsetAdjustmentBehavior = .never
        list.contentSize = CGSize(width: 390, height: 1000)
        let host = UIView(frame: list.bounds)
        list.addSubview(host)
        let coordinator = RemoteConversationListBridge.Coordinator()
        coordinator.attach(host, token: "test", messageCount: 2, entryCount: 2, initial: true)
        coordinator.configure(configuration())
        settle()
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)
        list.contentSize.height = 1400
        assertScrolls(list, to: 800)
        coordinator.cancel()
        XCTAssertNil(list.refreshControl)
        list.contentSize.height = 1800
        settle()
        XCTAssertEqual(list.contentOffset.y, 800, accuracy: 0.5)
    }

    func testInstalledObserversAndGestureTargetsDoNotRetainCoordinator() {
        let list: ControlledList
        let host: UIView
        weak var releasedCoordinator: RemoteConversationListBridge.Coordinator?
        do {
            let fixture = fixture()
            list = fixture.0
            host = fixture.1
            releasedCoordinator = fixture.2
            withExtendedLifetime(fixture.2) {
                settle()
                XCTAssertNotNil(list.refreshControl)
            }
        }
        XCTAssertNil(releasedCoordinator)
        XCTAssertNil(list.refreshControl)
        let position = list.contentOffset.y
        list.contentSize.height = 1800
        settle()
        XCTAssertEqual(list.contentOffset.y, position, accuracy: 0.5)
        _ = host
    }

    func testRejectedHistoryRequestDoesNotDisableBottomFollow() {
        let (list, host, coordinator) = fixture()
        defer { coordinator.cancel(); _ = host }
        settle()
        coordinator.configure(RemoteConversationListBridge(snapshotToken: "test", messageCount: 2,
            entryCount: 2, firstEntryID: "first", canLoadHistory: true, isLoadingHistory: false,
            scrollToBottomRequest: 0, bottomLayoutRequest: 0, loadHistory: { false },
            readingHistoryChanged: { _ in }))
        coordinator.perform(NSSelectorFromString("loadHistory"))
        list.contentSize.height = 1400
        assertScrolls(list, to: 800)
        XCTAssertFalse(list.refreshControl?.isRefreshing ?? false)
    }

    func testReturnToBottomAnimatesSmoothlyAndRespectsReduceMotion() {
        var reduced = false
        let (list, host, coordinator) = fixture(content: 1600, reduceMotion: { reduced })
        defer { coordinator.cancel(); _ = host }
        settle()
        XCTAssertEqual(list.contentOffset.y, 1000, accuracy: 0.5)

        list.simulatedDragging = true
        list.contentOffset.y = 100
        list.simulatedDragging = false
        coordinator.configure(configuration(force: 1))
        settle(0.06)
        XCTAssertGreaterThan(list.contentOffset.y, 100)
        XCTAssertLessThan(list.contentOffset.y, 1000)
        assertScrolls(list, to: 1000)

        reduced = true
        list.simulatedDragging = true
        list.contentOffset.y = 100
        list.simulatedDragging = false
        coordinator.configure(configuration(force: 2))
        settle(0.05)
        XCTAssertEqual(list.contentOffset.y, 1000, accuracy: 0.5)
    }

    func testReadingHistoryButtonThresholdUsesHysteresis() {
        var readingStates: [Bool] = []
        let (list, host, coordinator) = fixture(content: 1000)
        defer { coordinator.cancel(); _ = host }
        coordinator.configure(configuration(reading: { readingStates.append($0) }))
        settle()

        list.simulatedDragging = true
        list.contentOffset.y = 350 // 50pt above bottom: below 80pt show threshold.
        settle(0.05)
        XCTAssertEqual(readingStates, [])

        list.contentOffset.y = 310 // 90pt above bottom: crosses 80pt show threshold.
        settle(0.05)
        XCTAssertEqual(readingStates, [true])

        list.contentOffset.y = 330 // 70pt above bottom: stays visible inside 40pt..80pt hysteresis band.
        settle(0.05)
        XCTAssertEqual(readingStates, [true])

        list.contentOffset.y = 370 // 30pt above bottom: crosses 40pt hide threshold.
        list.simulatedDragging = false
        settle(0.05)
        XCTAssertEqual(readingStates, [true, false])
    }

    func testReturnToBottomHaltsUpwardDeceleration() {
        var readingStates: [Bool] = []
        let (list, host, coordinator) = fixture(content: 1400)
        defer { coordinator.cancel(); _ = host }
        coordinator.configure(configuration(reading: { readingStates.append($0) }))
        settle()

        list.simulatedDragging = true
        list.contentOffset.y = 200
        list.simulatedDragging = false
        list.simulatedDecelerating = true
        settle(0.05)
        XCTAssertEqual(readingStates, [true])

        let callsBeforeTap = list.bottomScrollCalls
        coordinator.configure(configuration(force: 1, reading: { readingStates.append($0) }))
        XCTAssertGreaterThan(list.bottomScrollCalls, callsBeforeTap)
        list.simulatedDecelerating = false
        assertScrolls(list, to: 800)
        XCTAssertEqual(readingStates, [true])
    }

    func testInitialPositionAnchorsImmediatelyWithoutDelayWhenMeasurable() {
        let (list, host, coordinator) = fixture(content: 1800)
        defer { coordinator.cancel(); _ = host }
        // Only a single runloop turn (well before the 50ms streaming coalesce window).
        settle(0.015)
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)
    }

    func testZeroContentSizeOnAttachDoesNotConsumeInitialImmediateAnchor() {
        let (list, host, coordinator) = fixture(content: 0)
        defer { coordinator.cancel(); _ = host }
        settle(0.08)
        XCTAssertEqual(list.contentOffset.y, 0, accuracy: 0.5)
        // First real layout pass delivers contentSize: must snap immediately without animation.
        list.contentSize.height = 1800
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)
    }

    func testInitialSettlingPinsAsyncRowGrowthImmediatelyWithoutAnimatedJump() {
        let (list, host, coordinator) = fixture(content: 1000)
        defer { coordinator.cancel(); _ = host }
        settle(0.03)
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)

        // Simulate async self-sizing / WKWebView height reports arriving during initial entry.
        list.contentSize.height = 1400
        XCTAssertEqual(list.contentOffset.y, 800, accuracy: 0.5)
        settle(0.08)
        list.contentSize.height = 1800
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)

        // Once the initial settling window expires, streaming growth resumes smooth animation.
        settle(0.5)
        list.contentSize.height = 2200
        settle(0.1)
        XCTAssertGreaterThan(list.contentOffset.y, 1200)
        XCTAssertLessThan(list.contentOffset.y, 1600)
        assertScrolls(list, to: 1600)
    }

    func testUserScrollDuringInitialSettlingImmediatelyTakesOwnership() {
        let (list, host, coordinator) = fixture(content: 1000)
        defer { coordinator.cancel(); _ = host }
        settle(0.03)
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)

        list.simulatedDragging = true
        list.contentOffset.y = 100
        list.simulatedDragging = false

        // Delayed height growth during initial entry must not pull the user back down.
        list.contentSize.height = 1600
        settle(0.1)
        XCTAssertEqual(list.contentOffset.y, 100, accuracy: 0.5)
    }

    func testHostedListStartsAtBottomForLongAndTopForShort() {
        final class Model: ObservableObject {
            @Published var count: Int
            @Published var tailHeight: CGFloat
            init(count: Int, tailHeight: CGFloat = 90) {
                self.count = count
                self.tailHeight = tailHeight
            }
        }
        struct HostedList: View {
            @ObservedObject var model: Model
            let useDefaultAnchor: Bool
            var body: some View {
                listBody
                    .background(RemoteConversationListBridge(
                        snapshotToken: "s-\(model.count)",
                        messageCount: model.count,
                        entryCount: model.count,
                        firstEntryID: "row-0",
                        canLoadHistory: false,
                        isLoadingHistory: false,
                        scrollToBottomRequest: 0,
                        bottomLayoutRequest: 0,
                        loadHistory: { false },
                        readingHistoryChanged: { _ in }
                    ))
            }

            @ViewBuilder
            private var listBody: some View {
                if useDefaultAnchor, #available(iOS 18.0, *) {
                    List {
                        rows
                    }
                    .listStyle(.plain)
                    .defaultScrollAnchor(.bottom, for: .initialOffset)
                } else {
                    List {
                        rows
                    }
                    .listStyle(.plain)
                }
            }

            private var rows: some View {
                ForEach(0..<model.count, id: \.self) { index in
                    Text("Message \(index)")
                        .frame(maxWidth: .infinity,
                               minHeight: index == model.count - 1 ? model.tailHeight : 90,
                               alignment: .leading)
                        .id("row-\(index)")
                }
            }
        }
        func findListScrollView(in view: UIView) -> UIScrollView? {
            if let list = view as? UICollectionView { return list }
            if let table = view as? UITableView { return table }
            for subview in view.subviews {
                if let found = findListScrollView(in: subview) { return found }
            }
            return nil
        }

        func listWindow() -> UIWindow {
            let frame = CGRect(x: 0, y: 0, width: 393, height: 700)
            guard Bundle.main.bundleURL.pathExtension == "app",
                  let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .first(where: { $0.activationState == .foregroundActive }) else {
                return UIWindow(frame: frame)
            }
            let window = UIWindow(windowScene: scene)
            window.frame = frame
            return window
        }

        for useDefaultAnchor in [true, false] {
            // Part A: Long conversation must open directly anchored at the bottom and stay
            // flush as the last row grows asynchronously (simulating Markdown WKWebView measurement).
            let longModel = Model(count: 30, tailHeight: 90)
            let longWindow = listWindow()
            let longHost = UIHostingController(rootView: HostedList(model: longModel, useDefaultAnchor: useDefaultAnchor))
            longWindow.rootViewController = longHost
            longWindow.makeKeyAndVisible()
            longHost.view.layoutIfNeeded()
            defer { longWindow.isHidden = true }

            guard let longScroll = findListScrollView(in: longHost.view) else {
                XCTFail("Expected underlying List scroll view (defaultAnchor=\(useDefaultAnchor))")
                return
            }
            let initialBottom = max(-longScroll.adjustedContentInset.top,
                                    longScroll.contentSize.height - longScroll.bounds.height + longScroll.adjustedContentInset.bottom)
            XCTAssertGreaterThan(initialBottom, 500, "Long conversation should overflow viewport (defaultAnchor=\(useDefaultAnchor))")
            XCTAssertEqual(longScroll.contentOffset.y, initialBottom, accuracy: 2.0,
                           "Long conversation should start directly at bottom without flashing top (defaultAnchor=\(useDefaultAnchor))")

            // Observe the actual SwiftUI tail measurement before checking its position.
            // Assert the anchor immediately after layout, without waiting for it to scroll.
            let initialHeight = longScroll.contentSize.height
            let measured = XCTKeyPathExpectation(keyPath: \.contentSize, observedObject: longScroll,
                options: [.new], filter: { _, change in
                    guard let size = change.newValue else { return false }
                    return size.height > initialHeight + 150
                })
            longModel.tailHeight = 360
            wait(for: [measured], timeout: 2)
            longHost.view.layoutIfNeeded()
            let grownBottom = max(-longScroll.adjustedContentInset.top,
                                  longScroll.contentSize.height - longScroll.bounds.height + longScroll.adjustedContentInset.bottom)
            XCTAssertGreaterThan(grownBottom, initialBottom + 150, "Tail growth should increase content height (defaultAnchor=\(useDefaultAnchor))")
            XCTAssertEqual(longScroll.contentOffset.y, grownBottom, accuracy: 2.0,
                           "Initial tail growth should remain anchored to bottom without lag (defaultAnchor=\(useDefaultAnchor))")

            // Part B: Short conversation must stay top-aligned (not pushed to the bottom).
            let shortModel = Model(count: 2, tailHeight: 60)
            let shortWindow = listWindow()
            let shortHost = UIHostingController(rootView: HostedList(model: shortModel, useDefaultAnchor: useDefaultAnchor))
            shortWindow.rootViewController = shortHost
            shortWindow.makeKeyAndVisible()
            shortHost.view.layoutIfNeeded()
            settle(0.1)
            defer { shortWindow.isHidden = true }

            guard let shortScroll = findListScrollView(in: shortHost.view) else {
                XCTFail("Expected underlying short List scroll view (defaultAnchor=\(useDefaultAnchor))")
                return
            }
            XCTAssertEqual(shortScroll.contentOffset.y, -shortScroll.adjustedContentInset.top, accuracy: 2.0,
                           "Short conversation offset should stay at top (defaultAnchor=\(useDefaultAnchor))")
            if let collection = shortScroll as? UICollectionView,
               let firstMinY = collection.visibleCells.map(\.frame.minY).min() {
                XCTAssertLessThan(firstMinY, 120, "Short conversation should remain top-aligned (defaultAnchor=\(useDefaultAnchor))")
            }
        }
    }

    func testRevealPolicyRequiresBottomAnchorAndZeroPendingMarkdown() {
        var policy = ConversationTranscriptRevealPolicy()
        XCTAssertFalse(policy.canScheduleReveal)

        policy.setPendingMarkdownCount(2)
        policy.markPositionAnchored()
        XCTAssertFalse(policy.canScheduleReveal)

        policy.setPendingMarkdownCount(1)
        XCTAssertFalse(policy.canScheduleReveal)

        policy.setPendingMarkdownCount(0)
        XCTAssertTrue(policy.canScheduleReveal)

        policy.markRevealed()
        XCTAssertFalse(policy.canScheduleReveal)
    }

    func testHiddenCurtainSnapsImmediatelyPastDeadlineAndReportsReadiness() {
        let list = ControlledList(frame: CGRect(x: 0, y: 0, width: 375, height: 600))
        list.contentInsetAdjustmentBehavior = .never
        list.contentSize = CGSize(width: 375, height: 1000)
        let host = UIView(frame: list.bounds)
        list.addSubview(host)

        var readyCount = 0
        var layoutMutationCount = 0
        let coordinator = RemoteConversationListBridge.Coordinator(
            reduceMotionEnabled: { false },
            initialBottomSettleDuration: 0.08
        )
        defer { coordinator.cancel(); _ = host }

        func hiddenConfig(revealed: Bool) -> RemoteConversationListBridge {
            RemoteConversationListBridge(
                snapshotToken: "hidden-test", messageCount: 2, entryCount: 2,
                firstEntryID: "first", canLoadHistory: false, isLoadingHistory: false,
                scrollToBottomRequest: 0, bottomLayoutRequest: 0,
                loadHistory: { false }, readingHistoryChanged: { _ in },
                isRevealed: revealed,
                onInitialPositionReady: { readyCount += 1 },
                onInitialLayoutMutated: { layoutMutationCount += 1 }
            )
        }

        coordinator.attach(host, token: "hidden-test", messageCount: 2, entryCount: 2, initial: true)
        coordinator.configure(hiddenConfig(revealed: false))
        settle(0.03)
        XCTAssertEqual(list.contentOffset.y, 400, accuracy: 0.5)
        XCTAssertEqual(readyCount, 1)

        // Even past initialBottomSettleDuration, hidden growth snaps immediately without animation.
        settle(0.12)
        let mutationsBeforeGrowth = layoutMutationCount
        list.contentSize.height = 1600
        XCTAssertEqual(list.contentOffset.y, 1000, accuracy: 0.5)
        XCTAssertGreaterThan(layoutMutationCount, mutationsBeforeGrowth)

        // Lifting the curtain refreshes the settle window briefly, then streaming animates normally.
        coordinator.configure(hiddenConfig(revealed: true))
        list.contentSize.height = 1800
        XCTAssertEqual(list.contentOffset.y, 1200, accuracy: 0.5)

        settle(0.15)
        list.contentSize.height = 2400
        settle(0.08)
        XCTAssertGreaterThan(list.contentOffset.y, 1200)
        XCTAssertLessThan(list.contentOffset.y, 1800)
        assertScrolls(list, to: 1800)
    }

    func testKeyboardDismissPolicyOnlyResignsEditableInputs() {
        let editableTextView = UITextView()
        editableTextView.isEditable = true
        XCTAssertTrue(ConversationKeyboardDismissPolicy.shouldDismiss(editableTextView))

        let selectableReadOnlyTextView = UITextView()
        selectableReadOnlyTextView.isEditable = false
        selectableReadOnlyTextView.isSelectable = true
        XCTAssertFalse(ConversationKeyboardDismissPolicy.shouldDismiss(selectableReadOnlyTextView))

        XCTAssertTrue(ConversationKeyboardDismissPolicy.shouldDismiss(UITextField()))
        XCTAssertTrue(ConversationKeyboardDismissPolicy.shouldDismiss(UISearchBar()))
        XCTAssertFalse(ConversationKeyboardDismissPolicy.shouldDismiss(nil))

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 120))
        let webChild = UIView(frame: webView.bounds)
        webView.addSubview(webChild)
        XCTAssertFalse(ConversationKeyboardDismissPolicy.shouldDismiss(webChild))
        XCTAssertFalse(ConversationKeyboardDismissPolicy.shouldDismiss(webView))
    }

    func testScopedContextMenuHitPolicyRespectsBoundsAndTrailingPassthrough() {
        let bounds = CGRect(x: 0, y: 0, width: 300, height: 64)

        XCTAssertTrue(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 120, y: 32), in: bounds, passthroughTrailingWidth: 46, isRTL: false
        ))
        XCTAssertFalse(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 270, y: 32), in: bounds, passthroughTrailingWidth: 46, isRTL: false
        ))
        XCTAssertFalse(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 120, y: -1), in: bounds, passthroughTrailingWidth: 46, isRTL: false
        ))
        XCTAssertTrue(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 270, y: 32), in: bounds, passthroughTrailingWidth: 0, isRTL: false
        ))

        // RTL flips the trailing passthrough edge to the left side.
        XCTAssertFalse(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 20, y: 32), in: bounds, passthroughTrailingWidth: 46, isRTL: true
        ))
        XCTAssertTrue(ConversationScopedContextMenuHitPolicy.shouldCapture(
            point: CGPoint(x: 270, y: 32), in: bounds, passthroughTrailingWidth: 46, isRTL: true
        ))
    }

    func testScopedContextMenuSurfaceBuildsMenuOnlyWhenActionsExistAndStaysOutOfVoiceOver() {
        let overlay = ConversationScopedContextMenuOverlay(
            actions: [
                .init(title: "Preview", systemImage: "eye", handler: {}),
                .init(title: "Share", systemImage: "square.and.arrow.up", handler: {}),
                .init(title: "Copy file name", systemImage: "doc.on.doc", handler: {})
            ],
            cornerRadius: 16,
            passthroughTrailingWidth: 46,
            onTap: {}
        )
        let surface = ConversationScopedContextMenuOverlay.SurfaceView(frame: CGRect(x: 0, y: 0, width: 300, height: 64))
        surface.configure(with: overlay)

        XCTAssertFalse(surface.isAccessibilityElement)
        XCTAssertTrue(surface.accessibilityElementsHidden)
        XCTAssertTrue(surface.hitTest(CGPoint(x: 100, y: 32), with: nil) === surface)
        XCTAssertNil(surface.hitTest(CGPoint(x: 280, y: 32), with: nil))

        let interaction = surface.interactions.compactMap { $0 as? UIContextMenuInteraction }.first
        XCTAssertNotNil(interaction)
        let configuration = interaction.flatMap {
            surface.contextMenuInteraction($0, configurationForMenuAtLocation: CGPoint(x: 100, y: 32))
        }
        XCTAssertNotNil(configuration)

        surface.configure(with: ConversationScopedContextMenuOverlay(actions: []))
        let emptyConfiguration = interaction.flatMap {
            surface.contextMenuInteraction($0, configurationForMenuAtLocation: CGPoint(x: 100, y: 32))
        }
        XCTAssertNil(emptyConfiguration)
    }

    func testSelectableTextViewPreservesSelectionAcrossIdenticalUpdates() {
        let dynamicColor = UIColor { traits in
            traits.userInterfaceStyle == .dark ? .white : .black
        }
        let representable = ConversationSelectableTextView(
            text: "Hello LobsterAI selectable reply",
            font: .systemFont(ofSize: 16, weight: .regular),
            textColor: dynamicColor,
            lineSpacing: 5.5
        )
        let textView = ConversationSelectableTextView.SizingTextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        textView.isEditable = false
        textView.isSelectable = true
        textView.isScrollEnabled = false
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        // Simulate initial render + an identical SwiftUI re-render with a freshly boxed UIColor.
        let copyA = ConversationSelectableTextView(
            text: representable.text,
            font: representable.font,
            textColor: UIColor { $0.userInterfaceStyle == .dark ? .white : .black },
            lineSpacing: 5.5
        )
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: 667))
        let host = UIHostingController(rootView: copyA.frame(width: 320))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        settle(0.05)

        func findSelectableTextView(in view: UIView) -> ConversationSelectableTextView.SizingTextView? {
            if let tv = view as? ConversationSelectableTextView.SizingTextView { return tv }
            for subview in view.subviews {
                if let match = findSelectableTextView(in: subview) { return match }
            }
            return nil
        }

        guard let liveTextView = findSelectableTextView(in: host.view) else {
            XCTFail("Expected ConversationSelectableTextView to mount a SizingTextView")
            return
        }
        XCTAssertFalse(liveTextView.isEditable)
        XCTAssertTrue(liveTextView.isSelectable)
        XCTAssertFalse(liveTextView.isScrollEnabled)
        liveTextView.selectedRange = NSRange(location: 6, length: 9)

        host.rootView = ConversationSelectableTextView(
            text: representable.text,
            font: representable.font,
            textColor: UIColor { $0.userInterfaceStyle == .dark ? .white : .black },
            lineSpacing: 5.5
        ).frame(width: 320)
        host.view.layoutIfNeeded()
        settle(0.05)

        XCTAssertEqual(liveTextView.selectedRange, NSRange(location: 6, length: 9))
        XCTAssertGreaterThan(liveTextView.bounds.height, 16)
        _ = textView
    }

    func testScopedContextMenuInsideListRowDoesNotHijackSiblingAIResponseHitTesting() {
        struct MixedRowHost: View {
            var body: some View {
                List {
                    VStack(alignment: .leading, spacing: 12) {
                        ConversationSelectableTextView(
                            text: "这是一段 AI 回复结果，用于验证长按不会触发底部文件卡片的上下文菜单。",
                            font: .systemFont(ofSize: 16),
                            textColor: .label,
                            lineSpacing: 5
                        )
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .fill(Color.secondary.opacity(0.15))
                            .frame(height: 64)
                            .overlay(
                                ConversationScopedContextMenuOverlay(
                                    actions: [
                                        .init(title: "Preview", systemImage: "eye", handler: {}),
                                        .init(title: "Copy file name", systemImage: "doc.on.doc", handler: {})
                                    ],
                                    cornerRadius: 16,
                                    onTap: {}
                                )
                            )
                    }
                    .listRowSeparator(.hidden)
                }
                .listStyle(.plain)
            }
        }

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let host = UIHostingController(rootView: MixedRowHost())
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        settle(0.1)

        func findFirst<T: UIView>(_ type: T.Type, in root: UIView) -> T? {
            if let match = root as? T { return match }
            for child in root.subviews {
                if let match = findFirst(type, in: child) { return match }
            }
            return nil
        }

        guard let textView = findFirst(ConversationSelectableTextView.SizingTextView.self, in: host.view),
              let cardSurface = findFirst(ConversationScopedContextMenuOverlay.SurfaceView.self, in: host.view) else {
            XCTFail("Expected both selectable AI text and scoped card overlay to mount inside List row")
            return
        }

        let textCenterInWindow = textView.convert(CGPoint(x: textView.bounds.midX, y: textView.bounds.midY), to: window)
        let hitOnText = window.hitTest(textCenterInWindow, with: nil)
        XCTAssertNotNil(hitOnText)
        XCTAssertFalse(hitOnText === cardSurface, "Touching AI text must never hit the deliverable card overlay")
        XCTAssertTrue(hitOnText?.isDescendant(of: textView) == true, "Touching AI text must route directly to the selectable text view")

        let cardCenterInWindow = cardSurface.convert(CGPoint(x: cardSurface.bounds.midX, y: cardSurface.bounds.midY), to: window)
        let hitOnCard = window.hitTest(cardCenterInWindow, with: nil)
        XCTAssertTrue(hitOnCard === cardSurface, "Touching the deliverable card must route to its scoped context menu overlay")

        // Verify the enclosing UICollectionView does not return a hoisted cell context menu at the AI text point.
        if let collectionView = findFirst(UICollectionView.self, in: host.view),
           let indexPath = collectionView.indexPathForItem(at: collectionView.convert(textCenterInWindow, from: window)) {
            let hoistedMenu = collectionView.delegate?.collectionView?(
                collectionView,
                contextMenuConfigurationForItemAt: indexPath,
                point: collectionView.convert(textCenterInWindow, from: window)
            )
            XCTAssertNil(hoistedMenu, "List cell must not hoist a deliverable card context menu onto the AI response row")
        }
    }

}
