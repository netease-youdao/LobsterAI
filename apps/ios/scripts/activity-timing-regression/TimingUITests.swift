import XCTest

final class TimingUITests: XCTestCase {
    private let app = XCUIApplication()
    private var counter: XCUIElement { app.staticTexts["remote.activity.elapsed"] }
    private var status: XCUIElement { app.staticTexts["正在处理"] }

    override func setUp() {
        continueAfterFailure = false
        app.launch()
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertFalse(counter.exists)
    }
    override func tearDown() { app.terminate() }

    func testProcessingStatusPersistsWithoutElapsedTimeDuringStreamingAndReconnect() {
        app.buttons["Stream"].tap()
        let condition = NSPredicate { [weak self] _, _ in
            guard let label = self?.app.staticTexts["revision"].label,
                  let value = label.components(separatedBy: " ").last,
                  let revision = Int(value) else { return false }
            return revision > 40
        }
        let expectation = XCTNSPredicateExpectation(predicate: condition, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 5), .completed)
        XCTAssertTrue(status.exists)
        XCTAssertFalse(counter.exists)
        app.buttons["Reconnect"].tap()
        XCTAssertTrue(status.exists)
        XCTAssertFalse(counter.exists)
        app.buttons["Complete"].tap()
        XCTAssertTrue(app.staticTexts["completed"].exists)
        XCTAssertFalse(status.exists)
        XCTAssertFalse(counter.exists)
        app.buttons["New run"].tap()
        XCTAssertTrue(status.waitForExistence(timeout: 2))
        XCTAssertFalse(counter.exists)
    }

    func testBackgroundReturnPreservesStatusWithoutElapsedTime() {
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(status.waitForExistence(timeout: 3))
        XCTAssertFalse(counter.exists)
    }
}
