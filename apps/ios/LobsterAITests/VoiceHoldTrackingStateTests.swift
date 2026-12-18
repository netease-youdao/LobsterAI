import XCTest

final class VoiceHoldTrackingStateTests: XCTestCase {
    func testOwnerReleaseFinishesExactlyOnce() {
        var state = VoiceHoldTrackingState<Int>()
        XCTAssertEqual(state.began(1), .wait)
        XCTAssertTrue(state.recognize(1))
        XCTAssertTrue(state.ended(1))
        XCTAssertFalse(state.ended(1))
        XCTAssertNil(state.owner)
        XCTAssertTrue(state.contacts.isEmpty)
    }

    func testShortTapAndLateTimerNeverStartRecording() {
        var state = VoiceHoldTrackingState<Int>()
        _ = state.began(1)
        XCTAssertFalse(state.ended(1))
        XCTAssertFalse(state.recognize(1))
    }

    func testSecondFingerCancelsAndCannotInheritRecording() {
        var state = VoiceHoldTrackingState<Int>()
        _ = state.began(1)
        XCTAssertTrue(state.recognize(1))
        XCTAssertEqual(state.began(2), .cancel)
        XCTAssertFalse(state.ended(1))
        XCTAssertFalse(state.recognize(2))
        XCTAssertFalse(state.ended(2))
        XCTAssertNil(state.owner)
        XCTAssertTrue(state.contacts.isEmpty)
        XCTAssertFalse(state.blocked)
        XCTAssertEqual(state.began(3), .wait)
        XCTAssertTrue(state.recognize(3))
        XCTAssertTrue(state.ended(3))
    }

    func testRapidFingerReplacementCannotRestartBeforeAllTouchesEnd() {
        var state = VoiceHoldTrackingState<Int>()
        _ = state.began(1); _ = state.recognize(1)
        _ = state.began(2); _ = state.ended(2)
        XCTAssertEqual(state.began(3), .cancel)
        XCTAssertFalse(state.recognize(3))
        XCTAssertFalse(state.ended(1))
        XCTAssertFalse(state.ended(3))
        XCTAssertNil(state.owner)
        XCTAssertFalse(state.blocked)
    }

    func testCancellationBeforeAndAfterRecognitionNeverFinishes() {
        for recognized in [false, true] {
            var state = VoiceHoldTrackingState<Int>()
            _ = state.began(1)
            if recognized { _ = state.recognize(1) }
            state.invalidate()
            XCTAssertFalse(state.recognize(1))
            XCTAssertFalse(state.ended(1))
            XCTAssertFalse(state.blocked)
        }
    }

    func testLifecycleResetInvalidatesPendingAndActiveSessions() {
        for recognized in [false, true] {
            var state = VoiceHoldTrackingState<Int>()
            _ = state.began(1)
            if recognized { _ = state.recognize(1) }
            state.reset()
            XCTAssertFalse(state.recognize(1))
            XCTAssertFalse(state.ended(1))
            XCTAssertNil(state.owner)
            XCTAssertTrue(state.contacts.isEmpty)
        }
    }

    func testRepeatedMultiTouchSessionsAlwaysRecover() {
        var state = VoiceHoldTrackingState<Int>()
        for i in 0..<1000 {
            _ = state.began(i * 2); _ = state.recognize(i * 2)
            _ = state.began(i * 2 + 1)
            XCTAssertFalse(state.ended(i * 2))
            XCTAssertFalse(state.ended(i * 2 + 1))
            XCTAssertTrue(state.contacts.isEmpty)
            XCTAssertNil(state.owner)
            XCTAssertFalse(state.blocked)
        }
    }
}
