import XCTest

final class FeedbackUITests: XCTestCase {
    private let app = XCUIApplication()
    override func tearDown() {
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
    }
    private func launch(_ flags: [String] = []) {
        app.launchArguments = flags + ["-AppleLanguages","(zh-Hans)","-AppleLocale","zh_CN"]
        app.launch()
        XCTAssertTrue(app.staticTexts["意见反馈"].waitForExistence(timeout:5))
    }
    private func screenshot(_ name: String) {
        let attachment = XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }
    private func reveal(_ element: XCUIElement) {
        for _ in 0..<6 {
            if element.isHittable { return }
            app.scrollViews.firstMatch.swipeUp()
        }
    }
    func testErrorAppearancePreviews() {
        let cases = [
            ("imageSize", "单张图片不能超过 5 MB，请压缩或更换图片。此次选择未添加。"),
            ("textLimit", "反馈内容不能超过 10,000 个字符，超出部分未保留。"),
            ("offline", "网络未连接，请检查网络后重试，内容已保留。"),
            ("logsSize", "诊断日志超过 50 MB。可关闭“附上诊断日志”后重新提交。")
        ]
        for (name, message) in cases {
            launch(["--preview-error", name])
            XCTAssertTrue(app.staticTexts[message].firstMatch.waitForExistence(timeout: 5))
            // Capture after the short production opacity transition, before the toast expires.
            Thread.sleep(forTimeInterval: 0.3)
            XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", message)).count, 1)
            let toast = app.staticTexts["feedback.toast"]
            XCTAssertTrue(toast.exists)
            XCTAssertGreaterThan(toast.frame.midY, app.frame.midY)
            XCTAssertLessThan(toast.frame.maxY, app.buttons["提交反馈"].frame.minY)
            screenshot("error-preview-" + name)
            XCTAssertTrue(app.buttons["提交反馈"].isEnabled)
            app.terminate()
        }
    }
    func testDraftDiscardAndPickerCancel() {
        launch()
        screenshot("form-light")
        app.buttons["添加图片"].tap()
        let cancel = app.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout:5)); cancel.tap()
        screenshot("after-picker-cancel")
        let editable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: app.textViews.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [editable], timeout: 5), .completed)
        app.textViews.firstMatch.tap(); app.textViews.firstMatch.typeText("An issue to investigate")
        app.toolbars.buttons.firstMatch.tap()
        app.buttons.matching(NSPredicate(format: "label == %@ AND enabled == true", "返回")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["放弃这次反馈？"].waitForExistence(timeout:3))
        app.buttons["继续编辑"].tap()
        XCTAssertEqual(app.textViews.firstMatch.value as? String,"An issue to investigate")
        app.buttons.matching(NSPredicate(format: "label == %@ AND enabled == true", "返回")).firstMatch.tap(); app.buttons["放弃反馈"].tap()
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout:3))
    }
    func testPickerWhileKeyboardVisibleAndRepeatedOpen() {
        launch()
        app.textViews.firstMatch.tap()
        app.textViews.firstMatch.typeText("Draft before choosing a photo")
        screenshot("keyboard-input")
        let add = app.buttons["添加图片"]
        reveal(add); add.tap()
        let cancel = app.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        screenshot("native-photo-picker")
        cancel.tap()
        let editable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: app.textViews.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [editable], timeout: 5), .completed)
        XCTAssertEqual(app.textViews.firstMatch.value as? String, "Draft before choosing a photo")
        reveal(add); add.tap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 5)); cancel.tap()
        XCTAssertTrue(app.textViews.firstMatch.waitForExistence(timeout: 5))
    }
    func testPhotoSelectionImportsIntoInputCard() {
        launch()
        app.buttons["添加图片"].tap()
        XCTAssertTrue(app.buttons["取消"].waitForExistence(timeout: 5))
        let onboardingClose = app.buttons["关闭"]
        if onboardingClose.waitForExistence(timeout: 2) { onboardingClose.tap() }
        let photos = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "照片"))
        let photo = photos.firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 8))
        // PHPicker's remote view can expose a visible photo as non-hittable to XCTest.
        // Use its reported on-screen frame, then verify selection and the actual import.
        let visiblePhoto = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            photo.frame.minY >= self.app.navigationBars.firstMatch.frame.maxY &&
                self.app.frame.contains(photo.frame)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [visiblePhoto], timeout: 8), .completed)
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let done = app.navigationBars.buttons.matching(NSPredicate(format: "label IN %@", ["完成", "添加"])).firstMatch
        XCTAssertTrue(done.isEnabled)
        done.tap()
        XCTAssertTrue(app.buttons["预览第 1 张图片"].waitForExistence(timeout: 10))
        screenshot("photo-imported")
        XCTAssertTrue(app.staticTexts["1/10"].exists)
    }
    func testSlowImageReadKeepsFormEditableAndCanCancel() {
        launch(["--pending-image"])
        let cancel = app.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["添加图片"].exists)
        XCTAssertFalse(app.buttons["添加图片"].isEnabled)
        app.buttons["功能建议"].tap()
        let editor = app.textViews.firstMatch
        editor.tap(); editor.typeText(" More detail")
        app.toolbars.buttons.firstMatch.tap()
        let edited = editor.value as? String ?? ""
        XCTAssertTrue(edited.contains(" More detail"))
        XCTAssertEqual(edited.replacingOccurrences(of: " More detail", with: ""), "Draft during photo loading")
        XCTAssertFalse(app.buttons["提交反馈"].isEnabled)
        reveal(cancel); screenshot("slow-image-read"); cancel.tap()
        XCTAssertTrue(app.buttons["添加图片"].isEnabled)
        XCTAssertTrue(app.buttons["提交反馈"].isEnabled)
        XCTAssertEqual(editor.value as? String, edited)
    }
    func testInlinePrivacyUsesAboutDocument() {
        launch()
        let link = app.links["《个人信息处理规则》"]
        reveal(link)
        XCTAssertTrue(link.isHittable)
        link.tap()
        XCTAssertTrue(app.alerts["个人信息处理规则"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.alerts.staticTexts["https://c.youdao.com/dict/hardware/law/personal_information_processing.html"].exists)
    }
    func testFailureRetainsDraftAndShowsError() {
        launch(["--failure"])
        app.buttons["功能建议"].tap()
        app.textViews.firstMatch.tap(); app.textViews.firstMatch.typeText("Feature suggestion")
        app.toolbars.buttons.firstMatch.tap()
        let submit = app.buttons["提交反馈"]
        reveal(submit); XCTAssertTrue(submit.isEnabled); submit.tap()
        let error = app.staticTexts["网络未连接，请检查网络后重试，内容已保留。"].firstMatch
        XCTAssertTrue(error.waitForExistence(timeout:5))
        screenshot("offline-toast-and-inline")
        XCTAssertEqual(app.textViews.firstMatch.value as? String,"Feature suggestion")
        XCTAssertTrue(submit.isEnabled)
    }
    func testSuccessReceipt() {
        launch()
        app.textViews.firstMatch.tap(); app.textViews.firstMatch.typeText("Test feedback")
        app.toolbars.buttons.firstMatch.tap()
        let submit = app.buttons["提交反馈"]; reveal(submit); submit.tap()
        XCTAssertTrue(app.staticTexts["反馈编号：12345"].waitForExistence(timeout:5))
        screenshot("success")
        app.buttons["完成"].tap()
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout:3))
    }
    func testSubmittingBlocksBackAndSuccessAllowsSwipe() {
        launch(["--draft", "--slow-submit"])
        let submit = app.buttons["提交反馈"]
        reveal(submit); submit.tap()
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@ AND enabled == true", "返回")).count, 0)
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: end)
        XCTAssertFalse(app.staticTexts["Closed"].exists)
        XCTAssertFalse(app.staticTexts["放弃这次反馈？"].exists)
        XCTAssertTrue(app.staticTexts["反馈编号：12345"].waitForExistence(timeout: 8))
        start.press(forDuration: 0.1, thenDragTo: end)
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["放弃这次反馈？"].exists)
    }
    func testImagePreviewAndRemove() {
        launch(["--images"])
        let preview = app.buttons["预览第 1 张图片"]; reveal(preview); screenshot("form-with-images"); preview.tap()
        XCTAssertTrue(app.navigationBars["图片预览"].waitForExistence(timeout:5))
        screenshot("image-preview"); app.navigationBars.buttons["完成"].tap()
        let remove = app.buttons["移除第 1 张图片"]; reveal(remove); remove.tap()
        XCTAssertFalse(app.buttons["预览第 1 张图片"].exists)
    }
    func testLogLimitCanRetryWithoutLogs() {
        launch(["--logs-too-large"])
        app.textViews.firstMatch.tap(); app.textViews.firstMatch.typeText("Log size retry")
        app.toolbars.buttons.firstMatch.tap()
        let submit = app.buttons["提交反馈"]; reveal(submit); submit.tap()
        XCTAssertTrue(app.staticTexts["诊断日志超过 50 MB。可关闭“附上诊断日志”后重新提交。"].firstMatch.waitForExistence(timeout:5))
        screenshot("logs-too-large")
        let toggle = app.switches.firstMatch; reveal(toggle); toggle.tap()
        reveal(submit); submit.tap()
        XCTAssertTrue(app.staticTexts["反馈编号：12345"].waitForExistence(timeout:5))
    }
    func testEdgeBackProtectsDraft() {
        launch(["--draft"])
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: app.textViews.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
        XCTAssertEqual(app.textViews.firstMatch.value as? String, "Unsaved draft")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: end)
        XCTAssertTrue(app.staticTexts["放弃这次反馈？"].waitForExistence(timeout: 3))
        app.buttons["继续编辑"].tap()
        XCTAssertEqual(app.textViews.firstMatch.value as? String, "Unsaved draft")
        start.press(forDuration: 0.1, thenDragTo: end)
        XCTAssertTrue(app.staticTexts["放弃这次反馈？"].waitForExistence(timeout: 3))
        app.buttons["放弃反馈"].tap()
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout: 3))
    }
    func testEmptyFeedbackEdgeBackCanCancelAndExit() {
        launch()
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 0.5)
        XCTAssertTrue(app.buttons["提交反馈"].isHittable)
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout: 3))
        XCTAssertFalse(app.staticTexts["放弃这次反馈？"].exists)
    }
    func testFeedbackReturnRevealsHelpWithoutRestart() {
        launch()
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        start.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)),
                    withVelocity: .slow, thenHoldForDuration: 3)
        XCTAssertTrue(app.staticTexts["Closed"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.staticTexts["feedback.return.frames"].label, "clean",
                       "The feedback page must finish from its dragged position without restarting at zero")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@ AND enabled == true", "帮助与反馈")).firstMatch.isHittable)
    }
    func testCompactLayout() {
        launch(["--compact"])
        XCTAssertTrue(app.buttons["AI 内容举报"].isHittable)
        screenshot("compact-320-top")
        app.buttons["AI 内容举报"].tap()
        app.textViews.firstMatch.tap(); app.textViews.firstMatch.typeText("Reported content")
        app.toolbars.buttons.firstMatch.tap()
        let submit = app.buttons["提交反馈"]; reveal(submit)
        XCTAssertTrue(submit.isHittable); XCTAssertTrue(submit.isEnabled)
        screenshot("compact-320-bottom")
    }
    func testDarkAccessibilityAndLandscape() {
        launch(["--dark","--large"])
        screenshot("dark-accessibility-top")
        let images = app.buttons["添加图片"]; reveal(images)
        screenshot("dark-accessibility-images")
        let submit = app.buttons["提交反馈"]; reveal(submit)
        XCTAssertTrue(submit.isHittable); XCTAssertFalse(submit.isEnabled)
        screenshot("dark-accessibility-bottom")
        app.terminate()
        XCUIDevice.shared.orientation = .landscapeLeft
        launch(["--dark", "--large", "--landscape"])
        XCTAssertTrue(app.staticTexts["意见反馈"].waitForExistence(timeout: 3))
        let landscape = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in self.app.frame.width > self.app.frame.height }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [landscape], timeout: 5), .completed)
        screenshot("landscape-accessibility")
    }
    func testTypographyAtMatched375Width() {
        for flags in [["--comparison"], ["--comparison", "--dark"]] {
            launch(flags)
            screenshot(flags.contains("--dark") ? "typography-375-dark" : "typography-375-light")
            app.textViews.firstMatch.tap()
            app.textViews.firstMatch.typeText("First line\nSecond line\nThird line")
            app.toolbars.buttons.firstMatch.tap()
            XCTAssertEqual(app.textViews.firstMatch.value as? String, "First line\nSecond line\nThird line")
            screenshot(flags.contains("--dark") ? "typography-input-dark" : "typography-input-light")
            app.terminate()
        }
    }

}
