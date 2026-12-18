import XCTest

final class PrivacyUITests: XCTestCase {
    private let toggleID = "profile.privacy.usage_analytics"
    override func setUp() { super.setUp(); continueAfterFailure = false }
    private func expect(_ app: XCUIApplication, _ id: String, _ value: String) {
        let predicate = NSPredicate(format: "label == %@", value)
        expectation(for: predicate, evaluatedWith: app.staticTexts[id])
        waitForExpectations(timeout: 5)
    }
    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testRuntimePreferenceSurvivesRelaunchAndRestoresIdentity() {
        let app = XCUIApplication()
        app.launchArguments = ["runtime", "reset-off", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        let toggle = app.switches[toggleID]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        expect(app, "fixture.events", "0")
        toggle.tap()
        expect(app, "fixture.events", "1")
        app.buttons["Authorize"].tap()
        expect(app, "fixture.identity_reads", "2")
        app.buttons["Record"].tap()
        expect(app, "fixture.events", "2")
        expect(app, "fixture.last_user", "fixture-yid")
        toggle.tap()
        app.buttons["Record"].tap()
        app.buttons["Authorize"].tap()
        expect(app, "fixture.events", "2")
        expect(app, "fixture.identity_reads", "2")
        toggle.tap()
        app.buttons["Authorize"].tap()
        expect(app, "fixture.identity_reads", "4")
        app.buttons["Record"].tap()
        expect(app, "fixture.events", "3") // No second app-start event in the same process.
        expect(app, "fixture.last_user", "fixture-yid")
        toggle.tap()
        app.terminate()
        app.launchArguments = ["runtime", "-AppleLanguages", "(zh-Hans)"]
        app.launch()
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        expect(app, "fixture.events", "0")
        toggle.tap()
        expect(app, "fixture.events", "1")
        app.buttons["Record"].tap()
        expect(app, "fixture.events", "2")
        app.terminate()
    }
    func testPageActionsRespectOptOutAndDeduplicateLateCompletion() {
        let app = XCUIApplication()
        app.launchArguments = ["runtime", "page-actions", "reset-off", "-AppleLanguages", "(en)"]
        app.launch()
        let toggle = app.switches[toggleID]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        app.buttons["Begin Save"].tap()
        app.buttons["End Save"].tap()
        app.buttons["New Actions"].tap()
        expect(app, "fixture.events", "0")
        toggle.tap()
        expect(app, "fixture.events", "1")
        app.buttons["Begin Save"].tap()
        expect(app, "fixture.events", "2")
        toggle.tap()
        toggle.tap()
        app.buttons["End Save"].tap()
        expect(app, "fixture.events", "2") // Old snapshot cannot revive after re-enable.
        app.buttons["Begin Save"].tap()
        app.buttons["End Save"].tap()
        app.buttons["Late End"].tap()
        expect(app, "fixture.events", "4")
        expect(app, "fixture.last_outcome", "applied")
        app.buttons["New Actions"].tap()
        expect(app, "fixture.events", "11")
        expect(app, "fixture.identity_reads", "0")
        app.terminate()
    }
    func testNoConsentNeverSendsPageActionsOrIdentityReads() {
        let app = XCUIApplication()
        app.launchArguments = ["runtime", "page-actions", "no-consent", "-AppleLanguages", "(en)"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["Begin Save"].waitForExistence(timeout: 5))
        if app.switches[toggleID].value as? String == "0" { app.switches[toggleID].tap() }
        XCTAssertEqual(app.switches[toggleID].value as? String, "1")
        app.buttons["Begin Save"].tap(); app.buttons["End Save"].tap()
        app.buttons["New Actions"].tap(); app.buttons["Authorize"].tap()
        expect(app, "fixture.privacy_consent", "false")
        expect(app, "fixture.events", "0")
        expect(app, "fixture.identity_reads", "0")
    }

    func testBurstActionsReturnWithStalledTransportAndOptOut() throws {
        let app = XCUIApplication()
        app.launchArguments = ["runtime", "performance", "stall-events", "reset-off", "-AppleLanguages", "(en)"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["Burst Actions"].waitForExistence(timeout: 5))
        app.buttons["Burst Actions"].tap()
        expect(app, "fixture.probe_callbacks", "1000")
        expect(app, "fixture.events", "0")
        let disabled = try XCTUnwrap(Double(app.staticTexts["fixture.probe_ms"].label))
        app.switches[toggleID].tap()
        expect(app, "fixture.events", "1") // Start request deliberately never completes.
        app.buttons["Burst Actions"].tap()
        expect(app, "fixture.probe_callbacks", "2000")
        let enabled = try XCTUnwrap(Double(app.staticTexts["fixture.probe_ms"].label))
        let maximum = try XCTUnwrap(Double(app.staticTexts["fixture.probe_max_ms"].label))
        print("ANALYTICS_PROBE operations=1000 disabled_ms=\(disabled) stalled_enabled_ms=\(enabled) max_operation_ms=\(maximum)")
        // Generous hang guard, not a universal frame-time/performance promise.
        XCTAssertLessThan(disabled, 2_000)
        XCTAssertLessThan(enabled, 2_000)
        app.switches[toggleID].tap()
        XCTAssertEqual(app.switches[toggleID].value as? String, "0")
        expect(app, "fixture.identity_reads", "0")
    }

    func testPrivacyLayoutAndLocalizedCopy() {
        let app = XCUIApplication()
        for (language, mode) in [("zh-Hans", []), ("zh-Hans", ["dark"]), ("en", []), ("en", ["large"])] {
            app.launchArguments = ["narrow", "-AppleLanguages", "(\(language))"] + mode
            app.launch()
            let toggle = app.switches[toggleID]
            XCTAssertTrue(toggle.waitForExistence(timeout: 5))
            // Large accessibility text can put the switch several screens down.
            for _ in 0..<8 where !toggle.isHittable { app.scrollViews.firstMatch.swipeUp() }
            XCTAssertTrue(toggle.isHittable)
            // XCTest exposes the native switch track, not the enclosing 44pt row.
            XCTAssertGreaterThan(toggle.frame.height, 0)
            XCTAssertLessThanOrEqual(toggle.frame.maxX, app.frame.maxX)
            XCTAssertTrue(toggle.label.contains(language == "en" ? "Help improve LobsterAI" : "帮助改进 LobsterAI"))
            capture("privacy-\(language)-\(mode.first ?? "light")")
            app.terminate()
        }
        XCUIDevice.shared.orientation = .landscapeLeft
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)"]
        app.launch()
        app.swipeUp()
        XCTAssertTrue(app.switches[toggleID].isHittable)
        capture("privacy-landscape")
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
    }

    func testOptOutSurvivesBackgroundAndAccountChangesWithoutRevokingConsent() {
        let app = XCUIApplication()
        app.launchArguments = ["runtime", "accounts", "reset-off", "-AppleLanguages", "(en)"]
        app.launch()
        let toggle = app.switches[toggleID]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        expect(app, "fixture.privacy_consent", "true")
        app.buttons["Switch Account"].tap()
        app.buttons["Authorize"].tap()
        XCUIDevice.shared.press(.home)
        app.activate()
        expect(app, "fixture.events", "0")
        expect(app, "fixture.identity_reads", "0")
        XCTAssertEqual(toggle.value as? String, "0")

        toggle.tap()
        expect(app, "fixture.events", "1")
        app.buttons["Authorize"].tap()
        expect(app, "fixture.identity_reads", "2")
        app.buttons["Record"].tap()
        expect(app, "fixture.events", "2")
        expect(app, "fixture.last_user", "fixture-other-yid")

        toggle.tap()
        app.buttons["Log Out"].tap()
        XCUIDevice.shared.press(.home)
        app.activate()
        expect(app, "fixture.events", "2")
        expect(app, "fixture.identity_reads", "2")
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.tap()
        app.buttons["Authorize"].tap()
        app.buttons["Record"].tap()
        expect(app, "fixture.events", "3")
        expect(app, "fixture.last_user", "none")
        expect(app, "fixture.identity_reads", "2")
        expect(app, "fixture.privacy_consent", "true")
        app.terminate()
    }
}
