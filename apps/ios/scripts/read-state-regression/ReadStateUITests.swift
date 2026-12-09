import XCTest

final class ReadStateUITests: XCTestCase {
    private let app = XCUIApplication()
    private let unread = "已完成，未查看"
    override func tearDown() { app.terminate(); XCUIDevice.shared.orientation = .portrait }
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    private func verify(drawer: Bool, dark: Bool, large: Bool = false, landscape: Bool = false) {
        app.launchArguments = ["--compact"] + (drawer ? ["--drawer"] : []) + (dark ? ["--dark"] : []) + (large ? ["--large"] : [])
        if landscape { XCUIDevice.shared.orientation = .landscapeLeft }
        app.launch()
        let first = app.buttons[drawer ? "drawer.session.1" : "history.1"]
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        XCTAssertTrue(first.label.contains(unread), first.label)
        capture("unread-\(drawer ? "drawer" : "history")-\(dark ? "dark" : "light")-\(large ? "large" : "normal")-\(landscape ? "landscape" : "portrait")")
        first.tap()
        XCTAssertFalse(first.label.contains(unread))
    }
    func testDrawerLight() { verify(drawer: true, dark: false) }
    func testDrawerDark() { verify(drawer: true, dark: true) }
    func testHistoryLight() { verify(drawer: false, dark: false) }
    func testHistoryDark() { verify(drawer: false, dark: true) }
    func testLargeTypeDarkHistory() { verify(drawer: false, dark: true, large: true) }
    func testLargeTypeDarkDrawer() { verify(drawer: true, dark: true, large: true) }
    func testLandscapeHistory() { verify(drawer: false, dark: true, landscape: true) }
}
