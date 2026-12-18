import XCTest

final class AvatarUITests: XCTestCase {
    func testCacheEvictionDoesNotReloadOrReplaceVisibleImage() {
        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.staticTexts["loaded"].waitForExistence(timeout: 5))
        let row = app.descendants(matching: .any)["expert.row"].firstMatch
        let before = row.screenshot().pngRepresentation
        app.buttons["evict"].tap()
        let count = app.staticTexts["image.requests"]
        let finished = expectation(for: NSPredicate(format: "label == '2'"), evaluatedWith: count)
        wait(for: [finished], timeout: 5)
        XCTAssertEqual(row.screenshot().pngRepresentation, before, "A visible avatar must survive shared-cache eviction")
        XCTAssertEqual(count.label, "2", "Another image completion must not re-download the visible image")
        snapshot("expert-cache-eviction")
    }
    func testLoadedImageReplacementAndEnvironmentSwitch() {
        let app = XCUIApplication(); app.launch()
        let loaded = app.staticTexts["loaded"]
        XCTAssertTrue(loaded.waitForExistence(timeout: 5))
        let row = app.descendants(matching: .any)["expert.row"].firstMatch
        XCTAssertTrue(row.exists)
        let initialFrame = row.frame
        snapshot("expert-light-loaded")
        app.buttons["replace"].tap()
        XCTAssertTrue(app.staticTexts["fallback"].waitForExistence(timeout: 3))
        XCTAssertEqual(row.frame, initialFrame)
        app.buttons["replace"].tap()
        XCTAssertTrue(loaded.waitForExistence(timeout: 3))
        app.buttons["environment"].tap()
        XCTAssertTrue(app.staticTexts["fallback"].waitForExistence(timeout: 3))
        snapshot("expert-environment-fallback")
        app.buttons["environment"].tap()
        XCTAssertTrue(loaded.waitForExistence(timeout: 3))
    }
    func testDarkLargeText() {
        let app = XCUIApplication(); app.launchArguments = ["dark", "large"]; app.launch()
        XCTAssertTrue(app.staticTexts["loaded"].waitForExistence(timeout: 5))
        snapshot("expert-dark-large")
        XCTAssertEqual(app.descendants(matching: .any)["expert.row"].firstMatch.label, "内容创作")
    }
    private func snapshot(_ name: String) {
        let item = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        item.name = name; item.lifetime = .keepAlways; add(item)
    }
}
