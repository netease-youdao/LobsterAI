import XCTest

final class ModalUITests: XCTestCase {
    private let app = XCUIApplication()
    override func tearDown() { app.terminate(); XCUIDevice.shared.orientation = .portrait }
    private func launch(_ flags: [String] = []) {
        app.launchArguments = flags + ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launch()
        XCTAssertTrue(app.buttons["连续确认"].waitForExistence(timeout: 5))
    }
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.windows.firstMatch.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    func testLightAndDarkActions() {
        for dark in [false, true] {
            launch(dark ? ["--dark"] : [])
            app.buttons["连续确认"].tap()
            XCTAssertTrue(app.staticTexts["第一次确认"].waitForExistence(timeout: 3))
            XCTAssertLessThan(app.scrollViews.firstMatch.frame.height, 400, "Short dialogs must fit content, not fill the screen")
            screenshot(dark ? "dialog-dark" : "dialog-light")
            app.buttons["取消"].tap()
            XCTAssertEqual(app.textFields.firstMatch.value as? String, "保留输入")
            app.buttons["连续确认"].tap()
            app.buttons["继续"].tap()
            XCTAssertTrue(app.staticTexts["第二次确认"].waitForExistence(timeout: 3))
            app.buttons["执行"].tap()
            XCTAssertTrue(app.staticTexts["执行次数：1"].waitForExistence(timeout: 3))
            for _ in 0..<2 {
                app.buttons["条目提示"].tap()
                XCTAssertTrue(app.buttons["知道了"].waitForExistence(timeout: 3))
                app.buttons["知道了"].tap()
            }
            app.terminate()
        }
    }
    func testNativeLoginLightAndDark() {
        for dark in [false, true] {
            launch(dark ? ["--dark"] : [])
            app.buttons["登录提示"].tap()
            let phone = app.buttons["手机号登录"]
            XCTAssertTrue(phone.waitForExistence(timeout: 4))
            phone.tap()
            XCTAssertTrue(app.staticTexts["同意协议与隐私保护"].waitForExistence(timeout: 3))
            screenshot(dark ? "login-dialog-dark" : "login-dialog-light")
            app.buttons["不同意"].tap()
            XCTAssertEqual(app.buttons["login.consent"].value as? String, "○ 我已阅读并同意服务协议和个人信息处理规则")
            XCTAssertTrue(phone.isHittable)
            phone.tap()
            XCTAssertTrue(app.buttons["同意并登录"].waitForExistence(timeout: 3))
            app.buttons["同意并登录"].tap()
            XCTAssertTrue(app.textFields["login.phone"].waitForExistence(timeout: 3))
            app.buttons["login.back.phone"].tap()
            XCTAssertTrue(app.buttons["login.consent"].waitForExistence(timeout: 4))
            XCTAssertEqual(app.buttons["login.consent"].value as? String, "● 我已阅读并同意服务协议和个人信息处理规则")
            phone.tap()
            XCTAssertTrue(app.textFields["login.phone"].waitForExistence(timeout: 3))
            XCTAssertFalse(app.buttons["同意并登录"].exists)
            app.terminate()
        }
    }
    func testEmployeeLoginConsentCancelAndSuccess() {
        for dark in [false, true] {
            launch(dark ? ["--dark", "--employee-success"] : [])
            app.buttons["登录提示"].tap()
            let other = app.buttons["login.otherMethods"]
            let employee = app.buttons["login.employeeMethod"]
            let cancel = app.buttons["login.dismissMethods"]
            XCTAssertTrue(other.waitForExistence(timeout: 4))
            XCTAssertLessThan(app.buttons["login.phoneMethod"].frame.maxY, other.frame.minY)
            XCTAssertGreaterThanOrEqual(other.frame.height, 44)
            XCTAssertFalse(employee.exists)
            screenshot(dark ? "other-methods-home-dark" : "other-methods-home-light")
            other.tap()
            XCTAssertTrue(employee.isHittable)
            XCTAssertGreaterThanOrEqual(employee.frame.height, 44)
            XCTAssertGreaterThanOrEqual(cancel.frame.height, 44)
            XCTAssertLessThan(cancel.frame.maxY, employee.frame.minY)
            screenshot(dark ? "other-methods-sheet-dark" : "other-methods-sheet-light")
            cancel.tap()
            XCTAssertFalse(employee.exists)
            XCTAssertTrue(other.isHittable)
            other.tap()
            employee.tap()
            app.buttons["不同意"].tap()
            XCTAssertTrue(other.isHittable)
            other.tap()
            employee.tap()
            app.buttons["同意并登录"].tap()
            if dark {
                XCTAssertTrue(app.buttons["登录提示"].waitForExistence(timeout: 3))
            } else {
                XCTAssertTrue(other.waitForExistence(timeout: 3))
                app.buttons["login.phoneMethod"].tap()
                XCTAssertTrue(app.textFields["login.phone"].waitForExistence(timeout: 3))
            }
            app.terminate()
        }
    }

    func testOtherMethodsAtLargeTextInLandscape() {
        launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"])
        app.buttons["登录提示"].tap()
        app.buttons["login.otherMethods"].tap()
        XCUIDevice.shared.orientation = .landscapeLeft
        let employee = app.buttons["login.employeeMethod"]
        let cancel = app.buttons["login.dismissMethods"]
        let layout = NSPredicate { _, _ in
            let window = self.app.windows.firstMatch.frame
            return window.width > window.height
                && window.contains(employee.frame)
                && employee.frame.minY >= cancel.frame.maxY + 8
        }
        let rotated = XCTNSPredicateExpectation(predicate: layout, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [rotated], timeout: 5), .completed)
        XCTAssertTrue(employee.isHittable)
        XCTAssertTrue(cancel.isHittable)
        cancel.tap()
        XCTAssertFalse(employee.exists)
    }

    func testSMSActionsLightAndDark() {
        for dark in [false, true] {
            launch(["--sms"] + (dark ? ["--dark"] : []))
            app.buttons["登录提示"].tap()
            app.buttons["login.consent"].tap()
            app.buttons["login.phoneMethod"].tap()
            let phone = app.textFields["login.phone"]
            XCTAssertTrue(phone.waitForExistence(timeout: 3))
            phone.typeText("13800138000")
            app.buttons["login.sendCode"].tap()
            XCTAssertTrue(app.buttons["我已发送"].waitForExistence(timeout: 3))
            screenshot(dark ? "sms-dark" : "sms-light")
            app.buttons["取消"].tap()
            XCTAssertEqual(phone.value as? String, "13800138000")
            XCTAssertTrue(app.buttons["login.sendCode"].isEnabled)
            app.buttons["login.sendCode"].tap()
            XCTAssertTrue(app.buttons["我已发送"].waitForExistence(timeout: 3))
            app.buttons["我已发送"].tap()
            XCTAssertTrue(app.buttons["重新验证"].waitForExistence(timeout: 3))
            XCTAssertTrue(app.staticTexts["验证次数：1，空验证码：true"].firstMatch.exists)
            screenshot(dark ? "sms-retry-dark" : "sms-retry-light")
            app.buttons["重新验证"].tap()
            XCTAssertTrue(app.staticTexts["验证次数：2，空验证码：true"].firstMatch.waitForExistence(timeout: 3))
            app.buttons["取消"].tap()
            XCTAssertEqual(phone.value as? String, "13800138000")
            XCTAssertFalse(app.buttons["login.back.code"].exists)
            app.terminate()
        }
    }

    func testConsentAdaptsWhileRotating() {
        launch()
        app.buttons["登录提示"].tap()
        app.buttons["login.phoneMethod"].tap()
        for (name, orientation) in [("portrait", UIDeviceOrientation.portrait),
                                     ("landscape-left", .landscapeLeft),
                                     ("landscape-right", .landscapeRight),
                                     ("portrait-upside-down", .portraitUpsideDown),
                                     ("portrait-return", .portrait)] {
            XCUIDevice.shared.orientation = orientation
            let accept = app.buttons["同意并登录"]
            let decline = app.buttons["不同意"]
            XCTAssertTrue(accept.waitForExistence(timeout: 3))
            XCTAssertTrue(accept.isHittable)
            XCTAssertTrue(decline.isHittable)
            let privacy = app.descendants(matching: .any).matching(identifier: "lobster.alert").firstMatch.links["个人信息处理规则"].firstMatch
            let terms = app.descendants(matching: .any).matching(identifier: "lobster.alert").firstMatch.links["服务协议"].firstMatch
            XCTAssertTrue(privacy.isHittable)
            XCTAssertTrue(terms.isHittable)
            XCTAssertEqual(privacy.frame.midY, terms.frame.midY, accuracy: 3, "Protocol names should not leave orphaned text")
            XCTAssertTrue(app.windows.allElementsBoundByIndex.contains { $0.frame.contains(accept.frame) })
            XCTAssertTrue(app.windows.allElementsBoundByIndex.contains { $0.frame.contains(decline.frame) })
            screenshot("consent-" + name)
        }
        app.buttons["同意并登录"].tap()
        XCTAssertTrue(app.textFields["login.phone"].waitForExistence(timeout: 3))
    }

    func testConsentLinksReturnWithoutAccepting() {
        launch()
        app.buttons["登录提示"].tap()
        app.buttons["login.phoneMethod"].tap()
        for title in ["个人信息处理规则", "服务协议"] {
            let link = app.descendants(matching: .any).matching(identifier: "lobster.alert").firstMatch.links[title].firstMatch
            XCTAssertTrue(link.waitForExistence(timeout: 3))
            link.tap()
            XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 3))
            app.buttons["legal.close"].tap()
            XCTAssertTrue(app.buttons["不同意"].waitForExistence(timeout: 3))
        }
        app.buttons["不同意"].tap()
        XCTAssertEqual(app.buttons["login.consent"].value as? String, "○ 我已阅读并同意服务协议和个人信息处理规则")
        app.buttons["login.phoneMethod"].tap()
        app.buttons["同意并登录"].doubleTap()
        XCTAssertTrue(app.textFields["login.phone"].waitForExistence(timeout: 3))
    }

    func testPrecheckedPhoneFlowAndCooldown() {
        launch(["--accepted-at-launch"])
        app.buttons["登录提示"].tap()
        XCTAssertEqual(app.buttons["login.consent"].value as? String, "● 我已阅读并同意服务协议和个人信息处理规则")
        app.buttons["login.phoneMethod"].tap()
        let phone = app.textFields["login.phone"]
        XCTAssertTrue(phone.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["同意并登录"].exists)
        XCTAssertFalse(app.buttons["login.sendCode"].isEnabled)
        phone.typeText("138")
        XCTAssertFalse(app.buttons["login.sendCode"].isEnabled)
        phone.typeText("00138000")
        XCTAssertTrue(app.buttons["login.sendCode"].isEnabled)
        app.buttons["login.sendCode"].tap()
        XCTAssertTrue(app.buttons["login.back.code"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["login.resendCode"].isEnabled)
        app.buttons["login.back.code"].tap()
        XCTAssertEqual(phone.value as? String, "13800138000")
        app.buttons["login.back.phone"].tap()
        app.buttons["login.consent"].tap()
        app.buttons["login.phoneMethod"].tap()
        XCTAssertTrue(app.buttons["不同意"].waitForExistence(timeout: 3))
        app.buttons["不同意"].tap()
        app.buttons["login.close"].tap()
        XCTAssertTrue(app.buttons["登录提示"].waitForExistence(timeout: 3))
    }

    func testAlertInsideSystemSheet() {
        launch()
        app.buttons["Sheet 内提示"].tap()
        XCTAssertTrue(app.buttons["打开 Sheet 提示"].waitForExistence(timeout: 3))
        app.buttons["打开 Sheet 提示"].tap()
        XCTAssertTrue(app.buttons["知道了"].waitForExistence(timeout: 3))
        app.buttons["知道了"].tap()
        app.buttons["关闭 Sheet"].tap()
        XCTAssertTrue(app.buttons["连续确认"].waitForExistence(timeout: 3))
    }
    func testRepeatedDialogsReleaseTheirControllers() {
        launch()
        for count in 1...8 {
            app.buttons["释放检查"].tap()
            XCTAssertTrue(app.buttons["完成检查"].waitForExistence(timeout: 3))
            app.buttons["完成检查"].tap()
            XCTAssertTrue(app.staticTexts["释放次数：\(count)"].waitForExistence(timeout: 3))
        }
    }
    func testLargeTextLandscapeScrollsToActions() {
        launch(["--large", "--dark"])
        XCUIDevice.shared.orientation = .landscapeLeft
        app.buttons["连续确认"].tap()
        XCTAssertTrue(app.staticTexts["第一次确认"].waitForExistence(timeout: 3))
        for _ in 0..<15 {
            if app.buttons["继续"].isHittable { break }
            app.scrollViews.firstMatch.swipeUp()
        }
        XCTAssertTrue(app.buttons["继续"].isHittable)
        screenshot("dialog-large-landscape")
        app.buttons["继续"].tap()
        XCTAssertTrue(app.staticTexts["第二次确认"].waitForExistence(timeout: 3))
    }
}
