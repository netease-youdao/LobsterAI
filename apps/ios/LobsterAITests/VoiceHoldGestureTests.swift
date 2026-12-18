import XCTest
import UIKit

private final class VoiceTestTouch: UITouch {
    var point = CGPoint(x: 180, y: 600)
    override func location(in view: UIView?) -> CGPoint { point }
}

// Directly supplied test touches do not enter UIKit's event dispatcher. Drive
// its state/action delivery explicitly; real gesture arbitration is verified on
// device, while these tests cover the hold lifecycle and recording callbacks.
private final class ControlledVoiceHoldGesture: VoiceHoldGestureRecognizer {
    private var currentState: UIGestureRecognizer.State = .possible
    override var state: UIGestureRecognizer.State {
        get { currentState }
        set { currentState = newValue; gestureStateChanged() }
    }
}

final class VoiceHoldGestureTests: XCTestCase {
    private func settle(_ duration: TimeInterval = 0.06) {
        let done = expectation(description: "hold timer settled")
        DispatchQueue.main.asyncAfter(deadline: .now() + duration) { done.fulfill() }
        wait(for: [done], timeout: duration + 1)
    }

    private func fixture() -> (UIWindow, VoiceHoldTouchView) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let controller = UIViewController()
        window.rootViewController = controller
        let surface = VoiceHoldTouchView(frame: CGRect(x: 16, y: 720, width: 358, height: 60),
                                        hold: ControlledVoiceHoldGesture())
        controller.view.addSubview(surface)
        window.isHidden = false
        surface.hold.minimumDuration = 0.01
        return (window, surface)
    }

    func testExcludedControlsOnlyAffectInitialHitTesting() {
        let (window, surface) = fixture()
        defer { window.isHidden = true }
        let control = CGRect(x: 0, y: 0, width: 44, height: 44)
        surface.excludedRects = [control]
        XCTAssertFalse(surface.point(inside: CGPoint(x: 22, y: 22), with: nil))
        XCTAssertTrue(surface.point(inside: CGPoint(x: 100, y: 22), with: nil))
        XCTAssertFalse(surface.point(inside: CGPoint(x: -1, y: 22), with: nil))
        let touch = VoiceTestTouch(), event = UIEvent()
        var ended = 0
        surface.hold.onEnded = { _ in ended += 1 }
        surface.hold.touchesBegan([touch], with: event)
        settle()
        touch.point = surface.convert(CGPoint(x: 22, y: 22), to: nil)
        surface.hold.touchesMoved([touch], with: event)
        XCTAssertEqual(surface.hold.state, .changed)
        surface.hold.touchesEnded([touch], with: event)
        XCTAssertEqual(ended, 1)
        surface.excludedRects = []
        XCTAssertTrue(surface.point(inside: CGPoint(x: 22, y: 22), with: nil))
    }

    func testHoldOwnsGestureAndContinuesAcrossLargeSlideUntilRelease() {
        let (window, surface) = fixture()
        defer { window.isHidden = true }
        let touch = VoiceTestTouch(), event = UIEvent()
        var began = 0, ended = 0, cancelled = 0
        var moved = [CGPoint]()
        surface.hold.onBegan = { began += 1 }
        surface.hold.onMoved = { moved.append($0) }
        surface.hold.onEnded = { _ in ended += 1 }
        surface.hold.onCancelled = { _ in cancelled += 1 }
        surface.hold.touchesBegan([touch], with: event)
        settle()
        XCTAssertEqual(began, 1)
        XCTAssertEqual(surface.hold.state, .began)
        let ancestorDrag = UIPanGestureRecognizer()
        window.rootViewController?.view.addGestureRecognizer(ancestorDrag)
        XCTAssertTrue(surface.hold.canPrevent(ancestorDrag))
        touch.point = CGPoint(x: 40, y: 300)
        surface.hold.touchesMoved([touch], with: event)
        XCTAssertEqual(surface.hold.state, .changed)
        XCTAssertEqual(moved.last, touch.point)
        XCTAssertEqual(cancelled, 0)
        surface.hold.touchesEnded([touch], with: event)
        surface.hold.reset()
        XCTAssertEqual(ended, 1)
        XCTAssertEqual(cancelled, 0)
    }

    func testShortTapOrEarlyMovementNeverStartsRecording() {
        for moves in [false, true] {
            let (window, surface) = fixture()
            defer { window.isHidden = true }
            let touch = VoiceTestTouch(), event = UIEvent()
            var began = 0, ended = 0
            surface.hold.onBegan = { began += 1 }
            surface.hold.onEnded = { _ in ended += 1 }
            surface.hold.touchesBegan([touch], with: event)
            if moves {
                touch.point.y -= 30
                surface.hold.touchesMoved([touch], with: event)
            } else {
                surface.hold.touchesEnded([touch], with: event)
            }
            settle()
            XCTAssertEqual(began, 0)
            XCTAssertEqual(ended, 0)
            XCTAssertEqual(surface.hold.state, .failed)
        }
    }

    func testMultiTouchAndSystemCancellationCancelExactlyOnceWithoutSending() {
        for secondFinger in [false, true] {
            let (window, surface) = fixture()
            defer { window.isHidden = true }
            let first = VoiceTestTouch(), second = VoiceTestTouch(), event = UIEvent()
            var reasons = [String](), ended = 0
            surface.hold.onCancelled = { reasons.append($0) }
            surface.hold.onEnded = { _ in ended += 1 }
            surface.hold.touchesBegan([first], with: event)
            settle()
            if secondFinger { surface.hold.touchesBegan([second], with: event) }
            else { surface.hold.touchesCancelled([first], with: event) }
            surface.hold.touchesEnded([first, second], with: event)
            surface.hold.reset()
            XCTAssertEqual(reasons, [secondFinger ? "multiple_contacts" : "system_touch_cancelled"])
            XCTAssertEqual(ended, 0)
        }
    }

    func testRemovalAndRepeatedInvalidationCleanUpPendingAndActiveHold() {
        for active in [false, true] {
            let (window, surface) = fixture()
            defer { window.isHidden = true }
            let touch = VoiceTestTouch()
            var began = 0, cancelled = 0
            surface.hold.onBegan = { began += 1 }
            surface.hold.onCancelled = { _ in cancelled += 1 }
            surface.hold.touchesBegan([touch], with: UIEvent())
            if active { settle() }
            surface.removeFromSuperview()
            surface.hold.invalidateTouchSession(reason: "surface_dismantled")
            settle()
            XCTAssertEqual(began, active ? 1 : 0)
            XCTAssertEqual(cancelled, 1)
        }
    }

    func testRemovedSurfaceAndPendingTimerDoNotRetainEachOther() {
        weak var releasedSurface: VoiceHoldTouchView?
        weak var releasedGesture: VoiceHoldGestureRecognizer?
        autoreleasepool {
            let (window, surface) = fixture()
            releasedSurface = surface
            releasedGesture = surface.hold
            surface.hold.touchesBegan([VoiceTestTouch()], with: UIEvent())
            surface.removeFromSuperview()
            window.isHidden = true
        }
        settle()
        XCTAssertNil(releasedSurface)
        XCTAssertNil(releasedGesture)
    }

    func testCancellationCallbackCanReenterCleanupWithoutDuplicateCallbacks() {
        let (window, surface) = fixture()
        defer { window.isHidden = true }
        var cancelled = 0
        surface.hold.onCancelled = { [weak surface] _ in
            cancelled += 1
            surface?.hold.invalidateTouchSession(reason: "surface_dismantled")
        }
        surface.hold.touchesBegan([VoiceTestTouch()], with: UIEvent())
        settle()
        surface.hold.invalidateTouchSession(reason: "app_inactive")
        XCTAssertEqual(cancelled, 1)
        XCTAssertEqual(surface.hold.state, .cancelled)
    }
}
